// Whether a set of agreed tests fails only for want of the implementation (GitHub issue 63, D-097).
//
// The runner runs the node's test suite twice in a verify container with Vitest's JSON reporter: once on the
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
// The set is refused when it has no test, when any test of it is undefined_step, ambiguous_step, load or skipped, or when
// a test outside it breaks. An unclassified failure is recorded and does not refuse the set.

export type TestKind = 'passed' | 'assertion' | 'missing_module' | 'undefined_step' | 'ambiguous_step' | 'load' | 'skipped' | 'unclassified';

export const REFUSING_KINDS: readonly TestKind[] = ['undefined_step', 'ambiguous_step', 'load', 'skipped'];

/** The most tests named in each list of the answer. The counts are always whole. */
export const MOST_NAMED = 20;

export interface NamedTest {
  file: string;
  name: string;
  kind: TestKind | 'outside_broken';
}

export interface TestsBeforeAnswer {
  /** True when the set is fit: it has a test, none of the refusing kinds and no test outside it broke. */
  fit: boolean;
  /** Why the set is not fit, each reason once: no_tests, a refusing kind, or outside_broken. */
  reasons: string[];
  tests: number;
  kinds: Record<TestKind, number>;
  outside_broken: number;
  /** The tests behind each refusal, then the unclassified ones, at most MOST_NAMED of each. */
  refused: NamedTest[];
  unclassified: NamedTest[];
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
  for (const k of REFUSING_KINDS) if (kinds[k] > 0) reasons.push(k);
  if (outsideBroken > 0) reasons.push('outside_broken');
  return { fit: reasons.length === 0, reasons, tests, kinds, outside_broken: outsideBroken, refused, unclassified };
}
