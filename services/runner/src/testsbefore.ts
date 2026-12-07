// Whether a set of agreed tests fails only for want of the implementation (GitHub issue 63, D-099).
//
// The runner runs the node's test suite twice in a verify container with a reporter of its own: once on the
// default branch alone and once on the workspace's head, which holds the set merged into the default branch. This
// module reads the two reports and says, test by test, how each test of the set ended, and which tests outside the
// set passed on the default branch and do not with the set. It reads the reports only, never the planner's words.
//
// A test of the set ends in one of these kinds:
//   passed            it passes already, which a test of a criterion that keeps behaviour may do
//   assertion         it fails on an assertion, which is how a missing implementation shows
//   missing_module    its file cannot load because a module under nodes/ or credentials/ does not exist yet
//   undefined_step    a step of a scenario has no definition
//   ambiguous_step    two definitions match a step with equal priority
//   load              its file cannot load for another reason, such as a step file that is refused
//   skipped           it ends as skipped, todo or pending
//   unclassified      it fails in a way none of the above names, such as a TypeError
// The set is refused when it has no test, when none of its tests fails, when every failure is unclassified, when any test
// of it is undefined_step, ambiguous_step, load or skipped, or when a test outside it breaks. An unclassified failure
// beside a failure of a known kind is recorded and does not refuse the set.
//
// Once both suites have run, the runner type checks the head as well (D-108, typecheck.ts), and a type error in a file
// of the set that the missing implementation cannot explain refuses the set with the reason type_errors.

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { setFaults, type TypecheckReport } from './typecheck.js';

export type TestKind = 'passed' | 'assertion' | 'missing_module' | 'undefined_step' | 'ambiguous_step' | 'load' | 'skipped' | 'unclassified';

export const REFUSING_KINDS: readonly TestKind[] = ['undefined_step', 'ambiguous_step', 'load', 'skipped'];

/** The most tests named in each list of the answer. The counts are always whole. */
export const MOST_NAMED = 20;

export interface NamedTest {
  file: string;
  name: string;
  kind: TestKind | 'outside_broken' | 'outside_set' | 'type_error';
}

/** What the answer keeps of the type check of the head (D-108): the project file, and the errors in files of the set. */
export interface TypecheckSummary {
  project: string | null;
  set_files: number;
  errors: number;
  /** The errors that the missing implementation cannot explain. Any of them refuses the set. */
  own: number;
  /** The errors outside the set that are there only with it. Any of them refuses the set too. */
  raised: number;
}

export interface TestsBeforeAnswer {
  /** True when the set is fit: it has a test, none of the refusing kinds and no test outside it broke. */
  fit: boolean;
  /** Why the set is not fit, each reason once: no_tests, none_fail, all_unclassified, a refusing kind, or outside_broken. */
  reasons: string[];
  tests: number;
  kinds: Record<TestKind, number>;
  outside_broken: number;
  /** The tests behind each refusal, then the unclassified ones, at most MOST_NAMED of each. */
  refused: NamedTest[];
  unclassified: NamedTest[];
  /** The type check of the head, when it was made. */
  typecheck?: TypecheckSummary;
}

/** One test as a report gives it, with its file relative to the repository. */
interface ReportTest {
  file: string;
  name: string;
  status: string;
  messages: string[];
}

/** One file as a report gives it. */
export interface ReportFile {
  file: string;
  /** True when the file collected no test and failed, which is how Vitest reports a file it could not load. */
  failedToLoad: boolean;
  message: string;
  tests: ReportTest[];
}

export class ReportError extends Error {}

/** The exit codes with which Vitest has written its report: 0 when every test passed and 1 when one failed. */
export const TESTS_EXIT_CODES: readonly (number | null)[] = [0, 1];

/** The exit code with which the runner's reporter ends the suite when it has no nonce or cannot write its report. */
export const REPORTER_FAILED_EXIT = 70;

/** The name of the runner's reporter in the directory mounted for it, and of the nonce in the directory for that. */
export const TESTS_REPORTER_FILE = 'reporter.mjs';
export const TESTS_NONCE_FILE = 'nonce';

/** What every marker of a report block starts with. Any text in the output that starts the same way is read as a marker. */
export const REPORT_MARK = '<<<RUNNER-TESTS-REPORT-';

/** A nonce: 64 lower-case hexadecimal digits, 256 random bits, made by the runner for one run of the suite. */
const NONCE = /^[0-9a-f]{64}$/;

/** How one run of the suite ended, as the verify container gave it, with its standard output up to the cap. */
export interface SuiteRun {
  exit_code: number | null;
  timed_out: boolean;
  cause?: 'disk_limit';
  /** The container's standard output, or null when it passed the cap and was not read to its end. */
  stdout: string | null;
  nonce: string;
}

/** What the markers of a run's block carry in place of the nonce, which is never printed: SHA-256 of the nonce, in hex. */
export function blockId(nonce: string): string {
  return createHash('sha256').update(nonce, 'utf8').digest('hex');
}

/** The MAC the end marker carries: HMAC-SHA256 of the block's base64 body, keyed with the nonce, in hex. */
export function blockMac(nonce: string, body: string): string {
  return createHmac('sha256', nonce).update(body, 'utf8').digest('hex');
}

/**
 * The one report block in a run's standard output, or why there is none to read (D-100). The nonce itself never appears
 * in the output. Every marker must carry the run's block id, SHA-256 of the nonce, and there must be exactly one begin and
 * one end, in that order, and the end must carry the HMAC of the body keyed with the nonce. A marker with another id, a
 * second block, a block that does not close or a MAC that does not match is refused. Code in the container that reads the
 * real block learns the id and a MAC of that body alone, so it can keep the block from the runner but cannot make one.
 */
export function reportBlock(stdout: string, nonce: string): { report: string } | { error: string } {
  if (!NONCE.test(nonce)) throw new ReportError('not a nonce');
  const id = blockId(nonce);
  const marks: { kind: string; at: number; end: number; mac: string }[] = [];
  for (let at = stdout.indexOf(REPORT_MARK); at !== -1; at = stdout.indexOf(REPORT_MARK, at + 1)) {
    const m = /^(?:(BEGIN) ([0-9a-f]{64})|(END) ([0-9a-f]{64}) ([0-9a-f]{64}))>>>/.exec(stdout.slice(at + REPORT_MARK.length, at + REPORT_MARK.length + 150));
    if (m === null || (m[2] ?? m[4]) !== id) return { error: 'report_forged' };
    marks.push({ kind: m[1] ?? m[3] ?? '', at, end: at + REPORT_MARK.length + m[0].length, mac: m[5] ?? '' });
  }
  if (marks.length === 0) return { error: 'no_report' };
  if (marks.length !== 2 || marks[0]?.kind !== 'BEGIN' || marks[1]?.kind !== 'END') return { error: 'report_forged' };
  const body = stdout.slice(marks[0].end, marks[1].at).trim();
  const want = Buffer.from(blockMac(nonce, body), 'hex');
  const got = Buffer.from(marks[1].mac, 'hex');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { error: 'report_forged' };
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(body) || body.length % 4 !== 0) return { error: 'report_unreadable' };
  return { report: Buffer.from(body, 'base64').toString('utf8') };
}

/**
 * The files of one run's report, or why there are none. A report counts only when Vitest ended as it does after writing
 * one, and only as the one block in standard output that carries the run's nonce.
 */
export function suiteOutcome(r: SuiteRun): { files: ReportFile[] } | { error: string } {
  if (r.timed_out) return { error: 'timed_out' };
  if (r.cause === 'disk_limit') return { error: 'disk_limit' };
  if (r.stdout === null) return { error: 'output_too_large' };
  const block = reportBlock(r.stdout, r.nonce);
  if ('error' in block) return block;
  if (!TESTS_EXIT_CODES.includes(r.exit_code)) return { error: 'no_report' };
  try {
    return { files: readReport(block.report) };
  } catch (err) {
    if (!(err instanceof ReportError)) throw err;
    return { error: 'report_unreadable' };
  }
}

/**
 * The source of the reporter that the runner mounts read-only into a verify container (D-100). When Vitest makes it, before
 * any test file is loaded, it reads the run's nonce from `nonceFile` and removes the file, so no test finds it there. At
 * the end of the run it writes, for each file, the state and the errors of the file and of each of its tests, as the name
 * and message of each error and then its stack, in the shape readReport reads, to its own standard output as one block
 * in base64 between two markers that carry SHA-256 of the nonce, the end one with the HMAC of the body keyed with the nonce.
 * The nonce itself is never written. Without a nonce, or when the block cannot be written, it ends the
 * suite with REPORTER_FAILED_EXIT. It imports nothing, so it runs without the node's dependencies.
 */
export function testsReporter(nonceFile: string): string {
  return `import { createHash, createHmac } from 'node:crypto';
import { readFileSync, unlinkSync, writeSync } from 'node:fs';
const text = (e) => {
  const name = typeof e?.name === 'string' ? e.name : '';
  const message = String(e?.message ?? '');
  return [name !== '' && !message.startsWith(name) ? name + ': ' + message : message, String(e?.stack ?? '')].join('\\n');
};
let nonce = null;
try {
  const read = readFileSync(${JSON.stringify(nonceFile)}, 'utf8').trim();
  unlinkSync(${JSON.stringify(nonceFile)});
  if (/^[0-9a-f]{64}$/.test(read)) nonce = read;
} catch {
  nonce = null;
}
const writeAll = (data) => {
  const buf = Buffer.from(data, 'utf8');
  let off = 0;
  let tries = 0;
  while (off < buf.length) {
    try {
      off += writeSync(1, buf, off, buf.length - off);
      tries = 0;
    } catch (e) {
      if (e?.code !== 'EAGAIN' || ++tries > 100000) throw e;
    }
  }
};
export default class {
  onTestRunEnd(modules) {
    try {
      if (nonce === null) throw new Error('no nonce');
      const testResults = [];
      for (const m of modules) {
        const tests = [...m.children.allTests()].map((t) => {
          const r = t.result();
          return { fullName: t.fullName, title: t.name, status: r.state, failureMessages: (r.errors ?? []).map(text) };
        });
        testResults.push({ name: m.moduleId, status: m.state() === 'failed' ? 'failed' : 'passed', message: m.errors().map(text).join('\\n'), assertionResults: tests });
      }
      const body = Buffer.from(JSON.stringify({ testResults }), 'utf8').toString('base64');
      const id = createHash('sha256').update(nonce, 'utf8').digest('hex');
      const mac = createHmac('sha256', nonce).update(body, 'utf8').digest('hex');
      writeAll('\\n${REPORT_MARK}BEGIN ' + id + '>>>\\n' + body + '\\n${REPORT_MARK}END ' + id + ' ' + mac + '>>>\\n');
    } catch {
      process.exit(${String(REPORTER_FAILED_EXIT)});
    }
  }
}
`;
}

const ROOT = '/workspace/';

function text(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

/** The files and tests of one Vitest JSON report. A report of another shape is refused. */
export function readReport(raw: string): ReportFile[] {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new ReportError('the report is not JSON');
  }
  if (json === null || typeof json !== 'object' || !Array.isArray((json as { testResults?: unknown }).testResults)) {
    throw new ReportError('the report has no testResults');
  }
  const files: ReportFile[] = [];
  for (const r of (json as { testResults: unknown[] }).testResults) {
    if (r === null || typeof r !== 'object') throw new ReportError('a test result is not an object');
    const o = r as Record<string, unknown>;
    const name = text(o['name']);
    if (name === '') throw new ReportError('a test result has no file name');
    const file = name.startsWith(ROOT) ? name.slice(ROOT.length) : name;
    const list = Array.isArray(o['assertionResults']) ? (o['assertionResults'] as unknown[]) : [];
    const tests: ReportTest[] = list.map((a) => {
      const t = a !== null && typeof a === 'object' ? (a as Record<string, unknown>) : {};
      const messages = Array.isArray(t['failureMessages']) ? (t['failureMessages'] as unknown[]).map(text) : [];
      return { file, name: text(t['fullName']) || text(t['title']), status: text(t['status']), messages };
    });
    files.push({ file, failedToLoad: tests.length === 0 && text(o['status']) === 'failed', message: text(o['message']), tests });
  }
  return files;
}

// A module that cannot be found, as Vite and Node word it, with the path it names.
const MISSING = /(?:Cannot find module|Failed to load url|Failed to resolve import|Does the file exist)[^\n]*?['"]?((?:\.{1,2}\/)*[^'"\s]+)/;

function missingModuleOfTheNode(message: string): boolean {
  const m = MISSING.exec(message);
  if (!m) return false;
  const target = (m[1] ?? '').replace(/^(?:\.{1,2}\/)+/, '');
  return /^(?:nodes|credentials)\//.test(target) || /\/(?:nodes|credentials)\//.test(m[1] ?? '');
}

/** The kind of one failure message. */
export function failureKind(message: string): TestKind {
  if (/(^|\n)Undefined\. /.test(message)) return 'undefined_step';
  if (/(^|\n)Ambiguous step: /.test(message)) return 'ambiguous_step';
  if (missingModuleOfTheNode(message)) return 'missing_module';
  const first = message.trimStart().split('\n', 1)[0] ?? '';
  if (/^AssertionError\b/.test(first)) {
    // A scenario's failure wraps the errors of its steps. One that is not an assertion is not one here either.
    if (/^AssertionError: Scenario finished with \d+ errors?:/.test(first) && /(^|\n)\s*(?:TypeError|ReferenceError|SyntaxError|RangeError)\b/.test(message)) return 'unclassified';
    return 'assertion';
  }
  return 'unclassified';
}

function testKind(t: ReportTest): TestKind {
  if (t.status === 'passed') return 'passed';
  if (t.status === 'failed') return failureKind(t.messages.join('\n'));
  return 'skipped';
}

const key = (t: { file: string; name: string }): string => t.file + '\u0000' + t.name;

const ISSUE_KEY = /^[A-Z][A-Z0-9]{0,9}-[1-9][0-9]{0,8}$/;

/**
 * The paths a head changes beside the set of `issueKey`, from the list of paths that differ between the default branch and
 * the head (D-100). Only files under the set's own directory may differ. The node's Vitest configuration loads files of
 * that directory only as the setup and test files of its projects, which run in Vitest's child processes after the reporter
 * has taken the nonce. Any other path, such as the configuration, a global setup file or a file of test/support/, could
 * run in Vitest's main process before the reporter, so a head that changes one is refused before its suite runs.
 */
export function changesOutsideTheSet(paths: readonly string[], issueKey: string): string[] {
  if (!ISSUE_KEY.test(issueKey)) throw new ReportError('not an issue key');
  const own = `test/acceptance/${issueKey}/`;
  return paths.filter((p) => !p.startsWith(own) || p.split('/').some((part) => part === '..' || part === '.' || part === ''));
}

/** The answer for a head that changes paths beside the set: not fit, with the first of those paths named. */
export function outsideTheSetAnswer(outside: readonly string[]): TestsBeforeAnswer {
  return {
    fit: false,
    reasons: ['outside_set'],
    tests: 0,
    kinds: { passed: 0, assertion: 0, missing_module: 0, undefined_step: 0, ambiguous_step: 0, load: 0, skipped: 0, unclassified: 0 },
    outside_broken: 0,
    refused: outside.slice(0, MOST_NAMED).map((file) => ({ file, name: '', kind: 'outside_set' as const })),
    unclassified: [],
  };
}

/** The answer for the set of `issueKey`, from the report of the default branch and that of the head. */
export function classify(base: ReportFile[], head: ReportFile[], issueKey: string): TestsBeforeAnswer {
  if (!/^[A-Z][A-Z0-9]{0,9}-[1-9][0-9]{0,8}$/.test(issueKey)) throw new ReportError('not an issue key');
  const own = `test/acceptance/${issueKey}/`;
  const kinds: Record<TestKind, number> = { passed: 0, assertion: 0, missing_module: 0, undefined_step: 0, ambiguous_step: 0, load: 0, skipped: 0, unclassified: 0 };
  const refused: NamedTest[] = [];
  const unclassified: NamedTest[] = [];
  const note = (list: NamedTest[], t: NamedTest): void => {
    if (list.length < MOST_NAMED) list.push(t);
  };
  let tests = 0;
  for (const f of head) {
    if (!f.file.startsWith(own)) continue;
    if (f.failedToLoad) {
      const found = failureKind(f.message);
      const kind: TestKind = found === 'missing_module' || found === 'undefined_step' || found === 'ambiguous_step' ? found : 'load';
      tests += 1;
      kinds[kind] += 1;
      if (REFUSING_KINDS.includes(kind)) note(refused, { file: f.file, name: '', kind });
      continue;
    }
    for (const t of f.tests) {
      const kind = testKind(t);
      tests += 1;
      kinds[kind] += 1;
      if (REFUSING_KINDS.includes(kind)) note(refused, { file: t.file, name: t.name, kind });
      if (kind === 'unclassified') note(unclassified, { file: t.file, name: t.name, kind });
    }
  }
  // Tests outside the set: one that passed on the default branch and does not with the set has been broken by it. A file
  // that loaded on the default branch and does not load with the set breaks every test it had.
  const after = new Map<string, ReportTest>();
  const loads = new Map<string, boolean>();
  for (const f of head) {
    loads.set(f.file, !f.failedToLoad);
    for (const t of f.tests) after.set(key(t), t);
  }
  let outsideBroken = 0;
  for (const f of base) {
    if (f.file.startsWith(own)) continue;
    for (const t of f.tests) {
      if (t.status !== 'passed') continue;
      const now = after.get(key(t));
      if (now !== undefined && now.status === 'passed') continue;
      // A test that is gone because its file was removed is not one the set broke, unless the file is there and fails to load.
      if (now === undefined && loads.get(f.file) !== false) continue;
      outsideBroken += 1;
      note(refused, { file: t.file, name: t.name, kind: 'outside_broken' });
    }
  }
  const reasons: string[] = [];
  if (tests === 0) reasons.push('no_tests');
  // Tests for a change fail before it. A set of which no test fails asks for nothing, and one whose every failure is of no
  // known kind, such as a TypeError in a step, fails for some other reason than the change that is missing.
  const failed = kinds.assertion + kinds.missing_module + kinds.unclassified;
  if (tests > 0 && failed === 0) reasons.push('none_fail');
  if (kinds.unclassified > 0 && kinds.unclassified === failed) reasons.push('all_unclassified');
  for (const k of REFUSING_KINDS) if (kinds[k] > 0) reasons.push(k);
  if (outsideBroken > 0) reasons.push('outside_broken');
  return { fit: reasons.length === 0, reasons, tests, kinds, outside_broken: outsideBroken, refused, unclassified };
}

/**
 * The answer with the type check of the head added (D-108). An error in a file of the set that the missing implementation
 * cannot explain refuses the set with the reason type_errors, and so does an error in another file that is there only with
 * the set. The first of them are named among the refused, as the file and `line:column TS<code>`, after the tests already
 * named and up to MOST_NAMED in all.
 */
export function withTypeErrors(answer: TestsBeforeAnswer, report: TypecheckReport): TestsBeforeAnswer {
  const typecheck: TypecheckSummary = { project: report.project, set_files: report.set_files, errors: report.errors, own: report.own, raised: report.raised };
  if (setFaults(report) === 0) return { ...answer, typecheck };
  const refused = [...answer.refused];
  for (const e of [...report.listed.filter((x) => x.own), ...report.raised_listed]) {
    if (refused.length >= MOST_NAMED) break;
    refused.push({ file: e.file, name: `${String(e.line)}:${String(e.column)} TS${String(e.code)}`, kind: 'type_error' });
  }
  return { ...answer, fit: false, reasons: [...answer.reasons, 'type_errors'], refused, typecheck };
}
