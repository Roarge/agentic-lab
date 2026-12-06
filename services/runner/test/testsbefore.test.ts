import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

import { watchDisk } from '../src/disk.js';
import { TESTS_COMMAND, verifyDiskDirs } from '../src/runner.js';
import { dataVolume, REPORT_MOUNT, REPORTER_MOUNT, verifySpec } from '../src/sandbox.js';
import { classify, failureKind, readReport, REPORTER_FAILED_EXIT, ReportError, suiteOutcome, TESTS_EXIT_CODES, testsReporter, type ReportFile } from '../src/testsbefore.js';
import { parseTestsBeforeRequest, ValidationError } from '../src/validate.js';

// A report the runner's reporter wrote for the node's suite with Vitest 5.1.2 and QuickPickle, with a set of tests under
// test/acceptance/ROA-90/ that ends in each kind, cut to two other files and to the first lines of each message.
const REAL = readFileSync(path.join(import.meta.dirname, '../../test/fixtures/tests-report.json'), 'utf8');

const file = (name: string, tests: [string, string, string?][], failedToLoad = '', ): ReportFile => ({
  file: name,
  failedToLoad: failedToLoad !== '',
  message: failedToLoad,
  tests: tests.map(([n, status, message]) => ({ file: name, name: n, status, messages: message === undefined ? [] : [message] })),
});

describe('the kinds of failure in a real report', () => {
  const answer = classify(readReport(REAL), readReport(REAL), 'ROA-90');
  const kindOf = (name: string): string | undefined => [...answer.refused, ...answer.unclassified].find((t) => t.name.endsWith(name))?.kind;

  it('reads each kind as the node words it', () => {
    assert.deepEqual(answer.kinds, { passed: 0, assertion: 2, missing_module: 1, undefined_step: 1, ambiguous_step: 1, load: 0, skipped: 0, unclassified: 2 });
    assert.equal(kindOf('Scenario: A step nobody defined'), 'undefined_step');
    assert.equal(kindOf('Scenario: Two steps match'), 'ambiguous_step');
    assert.equal(kindOf('Scenario: A step that throws a type error'), 'unclassified');
    assert.equal(kindOf('probe > fails on a type error'), 'unclassified');
  });

  it('refuses the set for the undefined and the ambiguous step, and only warns of the unclassified ones', () => {
    assert.equal(answer.fit, false);
    assert.deepEqual(answer.reasons, ['undefined_step', 'ambiguous_step']);
    assert.equal(answer.unclassified.length, 2);
  });

  it('strips the container path from the file names', () => {
    assert.ok(answer.refused.every((t) => t.file.startsWith('test/acceptance/ROA-90/')));
  });

  it('finds no test of another issue in the set', () => {
    assert.equal(classify(readReport(REAL), readReport(REAL), 'ROA-91').tests, 0);
  });
});

describe('failureKind', () => {
  const cases: [string, string][] = [
    ['Error: Scenario finished with 1 errors:\n\nx (#3)\nUndefined. No step definition matches', 'undefined_step'],
    ["Error: Scenario finished with 1 errors:\n\nx (#12)\nAmbiguous step: 'x'", 'ambiguous_step'],
    ["Error: Cannot find module '../../../nodes/MetNorwayWeather/Missing.ts' imported from /workspace/test/a.test.mts", 'missing_module'],
    ["Error: Failed to load url ../../credentials/Missing.credentials.ts (resolved id: x)", 'missing_module'],
    ["Error: Cannot find module 'left-pad' imported from /workspace/test/a.test.mts", 'unclassified'],
    ["Error: Cannot find module '../support/helper.mts' imported from /workspace/test/a.test.mts", 'unclassified'],
    ['AssertionError: expected 1 to be 2 // Object.is equality', 'assertion'],
    ['AssertionError: Scenario finished with 1 errors:\n\nthe probe asserts wrongly (#6)\nexpected 1 to be 2', 'assertion'],
    ['AssertionError: Scenario finished with 2 errors:\n\na (#6)\nexpected 1 to be 2\nb (#7)\nTypeError: x is undefined', 'unclassified'],
    ["TypeError: Scenario finished with 1 errors:\n\nx (#9)\nCannot read properties of undefined (reading 'x')", 'unclassified'],
    ['Error: Test timed out in 5000ms.', 'unclassified'],
    ['', 'unclassified'],
  ];
  for (const [message, kind] of cases) {
    it(`${JSON.stringify(message.split('\n')[0])} is ${kind}`, () => assert.equal(failureKind(message), kind));
  }
});

describe('classify', () => {
  const own = 'test/acceptance/ROA-7/';
  const outside = file('test/other.test.mts', [['other works', 'passed'], ['other was red', 'failed', 'AssertionError: x']]);

  it('is fit for a set that fails on assertions and missing modules, with tests that pass already', () => {
    const head = [outside, file(own + 'a.test.mts', [['a', 'failed', 'AssertionError: x'], ['b', 'passed']]), file(own + 'b.test.mts', [], "Error: Cannot find module '../../../nodes/X/Y.ts'")];
    const a = classify([outside], head, 'ROA-7');
    assert.deepEqual([a.fit, a.reasons, a.tests, a.kinds.assertion, a.kinds.passed, a.kinds.missing_module], [true, [], 3, 1, 1, 1]);
  });

  it('refuses a set of which no test fails, as one that asks for no change', () => {
    const a = classify([outside], [outside, file(own + 'a.test.mts', [['a', 'passed'], ['b', 'passed']])], 'ROA-7');
    assert.deepEqual([a.fit, a.reasons], [false, ['none_fail']]);
  });

  it('refuses a set whose every failure is unclassified, such as a TypeError in a step, and takes one beside an assertion', () => {
    const typeError = 'TypeError: Scenario finished with 1 errors:\n\nx (#9)\nCannot read properties of undefined';
    let a = classify([outside], [outside, file(own + 'a.feature', [['s1', 'failed', typeError], ['s2', 'passed']])], 'ROA-7');
    assert.deepEqual([a.fit, a.reasons, a.unclassified.length], [false, ['all_unclassified'], 1]);
    a = classify([outside], [outside, file(own + 'a.feature', [['s1', 'failed', typeError], ['s2', 'failed', 'AssertionError: x']])], 'ROA-7');
    assert.deepEqual([a.fit, a.reasons, a.unclassified.length], [true, [], 1]);
  });

  it('refuses a set with no test', () => {
    const a = classify([outside], [outside], 'ROA-7');
    assert.deepEqual([a.fit, a.reasons], [false, ['no_tests']]);
  });

  it('refuses a skipped or pending test, and a file that does not load for another reason', () => {
    const head = [outside, file(own + 'a.test.mts', [['a', 'skipped'], ['b', 'pending'], ['c', 'failed', 'AssertionError: x']]), file(own + 'b.test.mts', [], 'SyntaxError: Unexpected token')];
    const a = classify([outside], head, 'ROA-7');
    assert.deepEqual([a.fit, a.reasons, a.kinds.skipped, a.kinds.load], [false, ['load', 'skipped'], 2, 1]);
    assert.deepEqual(a.refused.map((t) => [t.file, t.name, t.kind]), [
      [own + 'a.test.mts', 'a', 'skipped'],
      [own + 'a.test.mts', 'b', 'skipped'],
      [own + 'b.test.mts', '', 'load'],
    ]);
  });

  it('refuses a set that breaks a test outside it that passed on the default branch', () => {
    const set = file(own + 'a.test.mts', [['a', 'failed', 'AssertionError: x']]);
    const broken = file('test/other.test.mts', [['other works', 'failed', 'AssertionError: y'], ['other was red', 'failed', 'AssertionError: x']]);
    const a = classify([outside], [broken, set], 'ROA-7');
    assert.deepEqual([a.fit, a.reasons, a.outside_broken], [false, ['outside_broken'], 1]);
    assert.deepEqual(a.refused, [{ file: 'test/other.test.mts', name: 'other works', kind: 'outside_broken' }]);
  });

  it('counts every passing test of an outside file that no longer loads as broken, and not one of a file that is gone', () => {
    const set = file(own + 'a.test.mts', [['a', 'failed', 'AssertionError: x']]);
    assert.equal(classify([outside], [file('test/other.test.mts', [], 'SyntaxError: x'), set], 'ROA-7').outside_broken, 1);
    assert.equal(classify([outside], [set], 'ROA-7').outside_broken, 0);
  });

  it('names at most 20 tests in each list and counts them all', () => {
    const many = file(own + 'a.test.mts', Array.from({ length: 30 }, (_, i): [string, string] => [`t${String(i)}`, 'skipped']));
    const a = classify([], [many], 'ROA-7');
    assert.deepEqual([a.kinds.skipped, a.refused.length], [30, 20]);
  });

  it('refuses a key that is not an issue key, so that no path is built from one', () => {
    assert.throws(() => classify([], [], '../ROA-7'), ReportError);
  });
});

describe('readReport', () => {
  it('refuses what is not a report', () => {
    for (const raw of ['', 'not json', '[]', '{"testResults":{}}', '{"testResults":[1]}', '{"testResults":[{"status":"failed"}]}']) {
      assert.throws(() => readReport(raw), ReportError, raw);
    }
  });
});

describe('a report counts only from the runner and from a suite that ended as Vitest does after writing one', () => {
  const report = JSON.stringify({ testResults: [] });

  it('reads the report of a run that exited with 0 or 1', () => {
    assert.deepEqual(suiteOutcome({ exit_code: 0, timed_out: false, report }), { files: [] });
    assert.deepEqual(suiteOutcome({ exit_code: 1, timed_out: false, report }), { files: [] });
  });

  it('does not read a report left by a run that ended in any other way', () => {
    for (const exit_code of [2, 3, 7, 137, 255, -1, null]) assert.deepEqual(suiteOutcome({ exit_code, timed_out: false, report }), { error: 'no_report' }, String(exit_code));
    assert.deepEqual(suiteOutcome({ exit_code: 0, timed_out: true, report }), { error: 'timed_out' });
    assert.deepEqual(suiteOutcome({ exit_code: 0, timed_out: false, cause: 'disk_limit', report }), { error: 'disk_limit' });
    assert.deepEqual(suiteOutcome({ exit_code: 0, timed_out: false, report: null }), { error: 'no_report' });
    assert.deepEqual(suiteOutcome({ exit_code: 1, timed_out: false, report: '{' }), { error: 'report_unreadable' });
  });

  it('writes the report outside the copy, with a reporter the container can only read', () => {
    assert.ok(TESTS_COMMAND.every((w) => !w.includes('/workspace')), TESTS_COMMAND.join(' '));
    assert.ok(TESTS_COMMAND.some((w) => w === `--reporter=${REPORTER_MOUNT}/reporter.mjs`));
    const spec = verifySpec({ image: 'h', instance: 'i', id: 'v', volume: dataVolume('v'), copyRel: 'c', depsRel: null, reportRel: 'c-report', reporterRel: 'c-reporter', command: [...TESTS_COMMAND], memoryBytes: 1, pidsLimit: 64, nanoCpus: 1e9 });
    const mounts = (spec.HostConfig.Mounts ?? []).map((m) => [m.Target, m.ReadOnly, m.VolumeOptions?.Subpath]);
    assert.deepEqual(mounts, [['/workspace', false, 'c'], [REPORT_MOUNT, false, 'c-report'], [REPORTER_MOUNT, true, 'c-reporter']]);
    assert.ok(!REPORT_MOUNT.startsWith('/workspace') && !REPORTER_MOUNT.startsWith('/workspace'));
  });

  it('leaves the mounts of a plain verify as they were', () => {
    const spec = verifySpec({ image: 'h', instance: 'i', id: 'v', volume: dataVolume('v'), copyRel: 'c', depsRel: null, command: ['npm'], memoryBytes: 1, pidsLimit: 64, nanoCpus: 1e9 });
    assert.deepEqual((spec.HostConfig.Mounts ?? []).map((m) => m.Target), ['/workspace']);
  });
});

describe('the report directory is held to the disk cap of the verify container', () => {
  it('is watched with the copy when there is one, and a plain verify watches the copy alone', () => {
    assert.deepEqual(verifyDiskDirs('/d/c', '/d/c-report'), ['/d/c', '/d/c-report']);
    assert.deepEqual(verifyDiskDirs('/d/c'), ['/d/c']);
  });

  it('ends the run when a large write to the report directory passes the cap, though the copy is small', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'report-cap-'));
    try {
      const copy = path.join(dir, 'c');
      const report = path.join(dir, 'c-report');
      mkdirSync(copy);
      mkdirSync(report);
      writeFileSync(path.join(copy, 'a.txt'), 'x');
      writeFileSync(path.join(report, 'report.json'), Buffer.alloc(64 * 1024));
      let ended = 0;
      const watch = watchDisk(verifyDiskDirs(copy, report), { capBytes: 32 * 1024, maxEntries: 1000, walkMs: 5000 }, () => (ended += 1), 1);
      for (let i = 0; i < 200 && ended === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
      watch.stop();
      assert.equal(ended, 1);
      assert.equal(watch.reason, 'bytes');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the runner's reporter", () => {
  const load = async (dir: string, out: string): Promise<{ onTestRunEnd: (m: unknown[]) => void }> => {
    const src = path.join(dir, 'reporter.mjs');
    writeFileSync(src, testsReporter(out));
    const Reporter = ((await import(pathToFileURL(src).href)) as { default: new () => { onTestRunEnd: (m: unknown[]) => void } }).default;
    return new Reporter();
  };
  const error = (name: string, message: string, stack: string): Error => Object.assign(new Error(message), { name, stack });
  const test = (fullName: string, name: string, state: string, errors: Error[] = []): unknown => ({ fullName, name, result: () => ({ state, errors }) });
  const mod = (moduleId: string, state: string, tests: unknown[], errors: Error[] = []): unknown => ({ moduleId, state: () => state, errors: () => errors, children: { allTests: () => tests } });

  it('keeps the message that a stack without one would lose, in the shape readReport reads', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'reporter-'));
    try {
      const out = path.join(dir, 'report.json');
      const reporter = await load(dir, out);
      reporter.onTestRunEnd([
        mod('/workspace/test/acceptance/ROA-7/a.feature', 'failed', [
          test('F > S', 'S', 'failed', [error('Error', 'Scenario finished with 1 errors:\n\nx (#3)\nUndefined. No step', '    at async /workspace/test/acceptance/ROA-7/a.feature:3:1')]),
          test('F > T', 'T', 'passed'),
        ]),
        mod('/workspace/test/acceptance/ROA-7/b.test.mts', 'failed', [], [error('Error', "Cannot find module '../../../nodes/X/Y.ts'", 'Error: Cannot find module')]),
      ]);
      const files = readReport(readFileSync(out, 'utf8'));
      assert.equal(files[0]?.tests[0]?.messages[0]?.split('\n')[0], 'Error: Scenario finished with 1 errors:');
      const a = classify([], files, 'ROA-7');
      assert.deepEqual([a.kinds.undefined_step, a.kinds.passed, a.kinds.missing_module], [1, 1, 1]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ends the suite outside 0 and 1 when a report is there already, and leaves that file as it was', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'reporter-'));
    try {
      const out = path.join(dir, 'report.json');
      writeFileSync(out, 'planted');
      writeFileSync(path.join(dir, 'reporter.mjs'), testsReporter(out));
      const end = spawnSync(process.execPath, ['--input-type=module', '-e', `const R = (await import(${JSON.stringify(pathToFileURL(path.join(dir, 'reporter.mjs')).href)})).default; new R().onTestRunEnd([]);`]);
      assert.equal(end.status, REPORTER_FAILED_EXIT);
      assert.ok(!TESTS_EXIT_CODES.includes(end.status));
      assert.deepEqual(suiteOutcome({ exit_code: end.status, timed_out: false, report: readFileSync(out, 'utf8') }), { error: 'no_report' });
      assert.equal(readFileSync(out, 'utf8'), 'planted');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('parseTestsBeforeRequest', () => {
  it('takes an issue key and a time', () => {
    assert.deepEqual(parseTestsBeforeRequest({ key: 'ROA-11', timeout_s: 900 }), { key: 'ROA-11', timeout_s: 900 });
  });
  it('refuses anything else', () => {
    for (const body of [{ key: '../x', timeout_s: 900 }, { key: 'ROA-11', timeout_s: 5 }, { key: 'ROA-11', timeout_s: 900, command: ['sh'] }, { key: 'roa-11', timeout_s: 900 }, {}]) {
      assert.throws(() => parseTestsBeforeRequest(body), ValidationError, JSON.stringify(body));
    }
  });
});
