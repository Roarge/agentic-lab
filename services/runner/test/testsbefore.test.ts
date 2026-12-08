import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

import http from 'node:http';

import { watchDisk } from '../src/disk.js';
import { containerStdout, httpDocker } from '../src/docker.js';
import { TESTS_COMMAND, verifyDiskDirs } from '../src/runner.js';
import { dataVolume, NONCE_MOUNT, REPORTER_MOUNT, TYPECHECK_SCRIPT_MOUNT, verifySpec } from '../src/sandbox.js';
import { blockId, blockMac, changesOutsideTheSet, classify, failureKind, outsideTheSetAnswer, readReport, REPORT_MARK, reportBlock, REPORTER_FAILED_EXIT, ReportError, suiteOutcome, TESTS_EXIT_CODES, testsReporter, withTypeErrors, type ReportFile } from '../src/testsbefore.js';
import type { TypecheckReport } from '../src/typecheck.js';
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

describe('a report counts only as the one block of standard output that carries the nonce of the run (D-100)', () => {
  const nonce = 'f'.repeat(64);
  const guessed = '0'.repeat(64);
  // A block as the reporter writes it for nonce n: the markers carry SHA-256 of n, and the end the HMAC of the body.
  const blockOf = (n: string, body: string, mac = blockMac(n, body)): string => `\n${REPORT_MARK}BEGIN ${blockId(n)}>>>\n${body}\n${REPORT_MARK}END ${blockId(n)} ${mac}>>>\n`;
  const block = (n: string, json = JSON.stringify({ testResults: [] })): string => blockOf(n, Buffer.from(json).toString('base64'));
  const id = blockId(nonce);
  const run = (stdout: string | null, exit_code: number | null = 1): ReturnType<typeof suiteOutcome> => suiteOutcome({ exit_code, timed_out: false, stdout, nonce });

  it('reads the block of a run that exited with 0 or 1, among other output', () => {
    assert.deepEqual(run('a test printed this\n' + block(nonce) + 'and this', 0), { files: [] });
    assert.deepEqual(run(block(nonce), 1), { files: [] });
  });

  it('refuses a block printed by test code with a guessed nonce, alone or beside the real one', () => {
    assert.deepEqual(run(block(guessed)), { error: 'report_forged' });
    assert.deepEqual(run(block(guessed) + block(nonce)), { error: 'report_forged' });
    assert.deepEqual(run(block(nonce) + block(guessed)), { error: 'report_forged' });
  });

  it('refuses a second block, even with the right nonce, and a lone marker of either kind', () => {
    assert.deepEqual(run(block(nonce) + block(nonce)), { error: 'report_forged' });
    assert.deepEqual(run(block(nonce) + `${REPORT_MARK}BEGIN ${id}>>>\n`), { error: 'report_forged' });
    assert.deepEqual(run(`${REPORT_MARK}END ${id} ${'0'.repeat(64)}>>>\n` + block(nonce)), { error: 'report_forged' });
    assert.deepEqual(run(`${REPORT_MARK}BEGIN ${id}>>>\nAAAA\n`), { error: 'report_forged' });
    assert.deepEqual(run(`${REPORT_MARK}BEGIN\n` + block(nonce)), { error: 'report_forged' });
  });

  it('never puts the nonce in the output, and refuses a block whose MAC does not match its body', () => {
    assert.ok(!block(nonce).includes(nonce));
    const body = Buffer.from(JSON.stringify({ testResults: [] })).toString('base64');
    const other = Buffer.from(JSON.stringify({ testResults: [{ name: 'x' }] })).toString('base64');
    // A block with the right id and no MAC, with a MAC made with another key, and with another body under the real MAC.
    assert.deepEqual(run(`\n${REPORT_MARK}BEGIN ${id}>>>\n${body}\n${REPORT_MARK}END ${id}>>>\n`), { error: 'report_forged' });
    assert.deepEqual(run(blockOf(nonce, body, blockMac(id, body))), { error: 'report_forged' });
    assert.deepEqual(run(blockOf(nonce, other, blockMac(nonce, body))), { error: 'report_forged' });
  });

  it('gives a process that steals the real block the means to keep it from the runner, and none to forge one', () => {
    // What a thief that read the real block from the pipe knows: the id, the body and its MAC. It never sees the nonce.
    const body = Buffer.from(JSON.stringify({ testResults: [] })).toString('base64');
    const stolen = blockOf(nonce, body);
    const forgedBody = Buffer.from(JSON.stringify({ testResults: [{ name: '/workspace/test/acceptance/ROA-7/a.test.mts', status: 'failed', message: '', assertionResults: [] }] })).toString('base64');
    const mac = blockMac(nonce, body);
    // A new body under the stolen MAC, or under a MAC keyed with the id, is refused, alone or after the stolen block.
    assert.deepEqual(run(blockOf(nonce, forgedBody, mac)), { error: 'report_forged' });
    assert.deepEqual(run(blockOf(nonce, forgedBody, blockMac(id, forgedBody))), { error: 'report_forged' });
    assert.deepEqual(run(stolen + blockOf(nonce, forgedBody, mac)), { error: 'report_forged' });
    // Kept from the runner, the block is simply missing. Printed back twice, it is refused. Printed back once, it is the
    // real report, unchanged.
    assert.deepEqual(run('nothing'), { error: 'no_report' });
    assert.deepEqual(run(stolen + stolen), { error: 'report_forged' });
    assert.deepEqual(run(stolen), { files: [] });
  });

  it('finds no report in output without a block, and does not read one past the cap', () => {
    assert.deepEqual(run('only what tests printed'), { error: 'no_report' });
    assert.deepEqual(run(null), { error: 'output_too_large' });
  });

  it('does not read a block of a run that ended in any other way', () => {
    for (const exit_code of [2, 3, 7, 70, 137, 255, -1, null]) assert.deepEqual(run(block(nonce), exit_code), { error: 'no_report' }, String(exit_code));
    assert.deepEqual(suiteOutcome({ exit_code: 0, timed_out: true, stdout: block(nonce), nonce }), { error: 'timed_out' });
    assert.deepEqual(suiteOutcome({ exit_code: 0, timed_out: false, cause: 'disk_limit', stdout: block(nonce), nonce }), { error: 'disk_limit' });
    assert.deepEqual(run(blockOf(nonce, 'not base64!')), { error: 'report_unreadable' });
    assert.deepEqual(run(block(nonce, '{')), { error: 'report_unreadable' });
  });

  it('refuses a nonce that is not one, so no block is ever read against an empty or short one', () => {
    assert.throws(() => reportBlock(block(''), ''), ReportError);
    assert.throws(() => reportBlock(block('abc'), 'abc'), ReportError);
  });

  it('reads no file as the report, and gives the reporter read-only and the nonce in a directory of its own', () => {
    assert.ok(TESTS_COMMAND.every((w) => !w.includes('/workspace') && !w.includes('outputFile')), TESTS_COMMAND.join(' '));
    assert.ok(TESTS_COMMAND.some((w) => w === `--reporter=${REPORTER_MOUNT}/reporter.mjs`));
    // The runner forces the forks pool, so no test runs in the main process, whatever the node's configuration says.
    assert.deepEqual(TESTS_COMMAND.filter((w) => w.startsWith('--pool')), ['--pool=forks']);
    const spec = verifySpec({ image: 'h', instance: 'i', id: 'v', volume: dataVolume('v'), copyRel: 'c', depsRel: null, nonceRel: 'c-nonce', reporterRel: 'c-reporter', command: [...TESTS_COMMAND], memoryBytes: 1, pidsLimit: 64, nanoCpus: 1e9 });
    const mounts = (spec.HostConfig.Mounts ?? []).map((m) => [m.Target, m.ReadOnly, m.VolumeOptions?.Subpath]);
    assert.deepEqual(mounts, [['/workspace', false, 'c'], [NONCE_MOUNT, false, 'c-nonce'], [REPORTER_MOUNT, true, 'c-reporter']]);
    assert.ok(!(spec.Env ?? []).some((e) => /[0-9a-f]{64}/.test(e)), 'no nonce in the environment');
    assert.ok(!(spec.Cmd ?? []).some((e) => /[0-9a-f]{64}/.test(e)), 'no nonce in the command');
  });

  it('leaves the mounts of a plain verify as they were', () => {
    const spec = verifySpec({ image: 'h', instance: 'i', id: 'v', volume: dataVolume('v'), copyRel: 'c', depsRel: null, command: ['npm'], memoryBytes: 1, pidsLimit: 64, nanoCpus: 1e9 });
    assert.deepEqual((spec.HostConfig.Mounts ?? []).map((m) => [m.Target, m.ReadOnly]), [['/workspace', false]]);
  });

  it('mounts the copy and the script of a type check read-only, with no nonce and nothing else (D-108)', () => {
    const spec = verifySpec({ image: 'h', instance: 'i', id: 'v', volume: dataVolume('v'), copyRel: 'c', copyReadOnly: true, depsRel: 'deps/k/node_modules', typecheckRel: 'c-typecheck', command: ['node', `${TYPECHECK_SCRIPT_MOUNT}/typecheck.mjs`], memoryBytes: 1, pidsLimit: 64, nanoCpus: 1e9 });
    const mounts = (spec.HostConfig.Mounts ?? []).map((m) => [m.Target, m.ReadOnly, m.VolumeOptions?.Subpath]);
    assert.deepEqual(mounts, [['/workspace', true, 'c'], [TYPECHECK_SCRIPT_MOUNT, true, 'c-typecheck'], ['/workspace/node_modules', true, 'deps/k/node_modules']]);
    // The same hardening as any verify container: no network, every capability dropped.
    assert.equal(spec.HostConfig.NetworkMode, 'none');
    assert.deepEqual(spec.HostConfig.CapDrop, ['ALL']);
  });
});

describe('the type check of the head in the answer (D-108)', () => {
  const own = 'test/acceptance/ROA-7/';
  const fit = classify([], [file(own + 'a.test.mts', [['a', 'failed', 'AssertionError: x']])], 'ROA-7');
  const report = (listed: TypecheckReport['listed']): TypecheckReport => ({ project: 'tsconfig.typecheck.json', set_files: 1, errors: listed.length, own: listed.filter((e) => e.own).length, outside: 3, listed, problem: null, raised: 0, raised_listed: [] });

  it('keeps a set fit when no error is its own, and says what the check found', () => {
    const a = withTypeErrors(fit, report([{ file: own + 'a.steps.mts', line: 1, column: 1, code: 2307, message: 'Cannot find module', own: false }]));
    assert.deepEqual([a.fit, a.reasons, a.refused], [true, [], []]);
    assert.deepEqual(a.typecheck, { project: 'tsconfig.typecheck.json', set_files: 1, errors: 1, own: 0, raised: 0 });
  });

  it('refuses a set with an error of its own, and names it by file, line, column and code after the tests already named', () => {
    const a = withTypeErrors(fit, report([{ file: own + 'a.steps.mts', line: 84, column: 7, code: 2345, message: 'm', own: true }, { file: own + 'a.steps.mts', line: 1, column: 1, code: 2307, message: 'm', own: false }]));
    assert.deepEqual([a.fit, a.reasons], [false, ['type_errors']]);
    assert.deepEqual(a.refused, [{ file: own + 'a.steps.mts', name: '84:7 TS2345', kind: 'type_error' }]);
    assert.equal(a.typecheck?.own, 1);
    // Beside another reason, both are given and the list stays within its bound.
    const unfit = classify([], [file(own + 'a.test.mts', Array.from({ length: 25 }, (_, i) => [`s${String(i)}`, 'skipped'] as [string, string]))], 'ROA-7');
    const b = withTypeErrors(unfit, report([{ file: own + 'a.steps.mts', line: 2, column: 1, code: 2304, message: 'm', own: true }]));
    assert.deepEqual(b.reasons, ['none_fail', 'skipped', 'type_errors']);
    assert.equal(b.refused.length, 20);
  });
});

describe('errors the set raises outside it, in the answer (D-108)', () => {
  const own = 'test/acceptance/ROA-7/';
  const fit = classify([], [file(own + 'a.test.mts', [['a', 'failed', 'AssertionError: x']])], 'ROA-7');

  it('refuses a set that raises errors in other files, and names them after its own', () => {
    const report: TypecheckReport = {
      project: 'tsconfig.json',
      problem: null,
      set_files: 2,
      errors: 0,
      own: 0,
      outside: 214,
      raised: 214,
      listed: [],
      raised_listed: [{ file: 'test/other.mts', line: 1, column: 10, code: 2305, message: 'm' }],
    };
    const a = withTypeErrors(fit, report);
    assert.deepEqual([a.fit, a.reasons, a.refused], [false, ['type_errors'], [{ file: 'test/other.mts', name: '1:10 TS2305', kind: 'type_error' }]]);
    assert.deepEqual(a.typecheck, { project: 'tsconfig.json', set_files: 2, errors: 0, own: 0, raised: 214 });
  });
});

describe('the nonce directory is held to the disk cap of the verify container', () => {
  it('is watched with the copy when there is one, and a plain verify watches the copy alone', () => {
    assert.deepEqual(verifyDiskDirs('/d/c', '/d/c-nonce'), ['/d/c', '/d/c-nonce']);
    assert.deepEqual(verifyDiskDirs('/d/c'), ['/d/c']);
  });

  it('ends the run when a large write to the nonce directory passes the cap, though the copy is small', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'nonce-cap-'));
    try {
      const copy = path.join(dir, 'c');
      const nonceDir = path.join(dir, 'c-nonce');
      mkdirSync(copy);
      mkdirSync(nonceDir);
      writeFileSync(path.join(copy, 'a.txt'), 'x');
      writeFileSync(path.join(nonceDir, 'filler'), Buffer.alloc(64 * 1024));
      let ended = 0;
      const watch = watchDisk(verifyDiskDirs(copy, nonceDir), { capBytes: 32 * 1024, maxEntries: 1000, walkMs: 5000 }, () => (ended += 1), 1);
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
  // The reporter runs in a child process, as in Vitest's main process, and its standard output is what the runner reads.
  const runReporter = (dir: string, nonce: string | null, modulesJs: string): { status: number | null; stdout: string; nonceLeft: boolean } => {
    const nonceFile = path.join(dir, 'nonce');
    if (nonce !== null) writeFileSync(nonceFile, nonce + '\n');
    writeFileSync(path.join(dir, 'reporter.mjs'), testsReporter(nonceFile));
    const end = spawnSync(process.execPath, ['--input-type=module', '-e',
      `const R = (await import(${JSON.stringify(pathToFileURL(path.join(dir, 'reporter.mjs')).href)})).default; new R().onTestRunEnd(${modulesJs});`]);
    let nonceLeft = true;
    try { readFileSync(nonceFile); } catch { nonceLeft = false; }
    return { status: end.status, stdout: end.stdout.toString('utf8'), nonceLeft };
  };
  const modules = `[
    { moduleId: '/workspace/test/acceptance/ROA-7/a.feature', state: () => 'failed', errors: () => [], children: { allTests: () => [
      { fullName: 'F > S', name: 'S', result: () => ({ state: 'failed', errors: [Object.assign(new Error('Scenario finished with 1 errors:\\n\\nx (#3)\\nUndefined. No step'), { stack: '    at async /workspace/test/acceptance/ROA-7/a.feature:3:1' })] }) },
      { fullName: 'F > T', name: 'T', result: () => ({ state: 'passed', errors: [] }) }] } },
    { moduleId: '/workspace/test/acceptance/ROA-7/b.test.mts', state: () => 'failed', errors: () => [new Error("Cannot find module '../../../nodes/X/Y.ts'")], children: { allTests: () => [] } }]`;

  it('takes the nonce from its file before any test, and writes one block with it that the runner reads, message and all', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'reporter-'));
    try {
      const nonce = 'c'.repeat(64);
      const r = runReporter(dir, nonce, modules);
      assert.equal(r.status, 0);
      assert.equal(r.nonceLeft, false, 'the nonce file is gone once the reporter is loaded');
      assert.ok(!r.stdout.includes(nonce), 'the nonce is never printed');
      assert.ok(r.stdout.includes(blockId(nonce)));
      const out = suiteOutcome({ exit_code: 1, timed_out: false, stdout: r.stdout, nonce });
      assert.ok('files' in out, JSON.stringify(out));
      assert.equal(out.files[0]?.tests[0]?.messages[0]?.split('\n')[0], 'Error: Scenario finished with 1 errors:');
      const a = classify([], out.files, 'ROA-7');
      assert.deepEqual([a.kinds.undefined_step, a.kinds.passed, a.kinds.missing_module], [1, 1, 1]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ends the suite outside 0 and 1, and writes no block, when it has no nonce', () => {
    for (const nonce of [null, 'short', 'G'.repeat(64)]) {
      const dir = mkdtempSync(path.join(tmpdir(), 'reporter-'));
      try {
        const r = runReporter(dir, nonce, '[]');
        assert.equal(r.status, REPORTER_FAILED_EXIT, String(nonce));
        assert.ok(!TESTS_EXIT_CODES.includes(r.status));
        assert.ok(!r.stdout.includes(REPORT_MARK));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});

describe('the standard output is read whole or not at all', () => {
  const frame = (stream: number, text: string): Buffer => {
    const body = Buffer.from(text);
    const head = Buffer.alloc(8);
    head[0] = stream;
    head.writeUInt32BE(body.length, 4);
    return Buffer.concat([head, body]);
  };

  it('asks for stdout alone, and gives it demultiplexed', async () => {
    let asked = '';
    const docker = { request: (_m: string, p: string) => { asked = p; return Promise.resolve({ status: 200, body: Buffer.concat([frame(1, 'a'), frame(1, 'b')]) }); } };
    assert.equal(await containerStdout(docker, 'c1', 100), 'ab');
    assert.match(asked, /stdout=1&stderr=0/);
    assert.doesNotMatch(asked, /tail=/);
  });

  it('gives nothing when the stream was cut at the cap or holds more than the cap', async () => {
    const cut = { request: () => Promise.resolve({ status: 200, body: frame(1, 'x'.repeat(10)), cut: true }) };
    assert.equal(await containerStdout(cut, 'c1', 100), null);
    const long = { request: () => Promise.resolve({ status: 200, body: frame(1, 'x'.repeat(101)) }) };
    assert.equal(await containerStdout(long, 'c1', 100), null);
  });

  it('stops reading a body past its cap over HTTP', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200);
      const chunk = Buffer.alloc(64 * 1024, 120);
      let sent = 0;
      const more = (): void => {
        while (sent < 64 && res.write(chunk)) sent += 1;
        if (sent < 64) res.once('drain', () => { sent += 1; more(); });
        else res.end();
      };
      more();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const port = (server.address() as { port: number }).port;
      const res = await httpDocker(`http://127.0.0.1:${String(port)}`).request('GET', '/x', undefined, { maxBodyBytes: 100 * 1024 });
      assert.equal(res.cut, true);
      assert.ok(res.body.length <= 100 * 1024 + 64 * 1024, String(res.body.length));
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});

describe('changesOutsideTheSet', () => {
  it('lets through the set\'s own directory and nothing else', () => {
    assert.deepEqual(changesOutsideTheSet(['test/acceptance/ROA-7/a.feature', 'test/acceptance/ROA-7/x/a.steps.mts'], 'ROA-7'), []);
    assert.deepEqual(
      changesOutsideTheSet(['vitest.config.mts', 'test/support/step-scope.mts', 'test/acceptance/ROA-70/a.feature', 'test/acceptance/ROA-7', 'package.json', 'test/acceptance/ROA-7/a.feature'], 'ROA-7'),
      ['vitest.config.mts', 'test/support/step-scope.mts', 'test/acceptance/ROA-70/a.feature', 'test/acceptance/ROA-7', 'package.json'],
    );
  });

  it('refuses a path with an empty or dot segment, and a key that is not an issue key', () => {
    assert.deepEqual(changesOutsideTheSet(['test/acceptance/ROA-7/../../vitest.config.mts', 'test/acceptance/ROA-7//a'], 'ROA-7').length, 2);
    assert.throws(() => changesOutsideTheSet([], '../x'), ReportError);
  });

  it('answers a head that changes such a path as not fit, naming the paths', () => {
    const a = outsideTheSetAnswer(['vitest.config.mts']);
    assert.deepEqual([a.fit, a.reasons, a.refused], [false, ['outside_set'], [{ file: 'vitest.config.mts', name: '', kind: 'outside_set' }]]);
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
