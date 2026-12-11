// The type check of a set of agreed tests (D-108).
//
// The node's own check runs the TypeScript compiler over the whole repository, and a writer cannot change the agreed
// tests, so a test file with a type error of its own fails every writer's check. Before the implementation exists, a
// test file legitimately fails the compiler where it imports a module or a name that is not written yet. This module
// tells the two apart. It runs the compiler in a verify container, through the repository's own `typescript` package and
// its own project file, twice. The first program is the repository as it is. In the second, every module under nodes/
// and credentials/, written or not, is a stand-in whose every export is `any`. An error in a file of the set is the set's
// own when both programs have it, at the same place and with the same code: it is wrong whatever the implementation turns
// out to be, as a type error against a library's types or the set's own, a name declared nowhere, a name declared and
// never read, a syntax error or a missing package. An error that depends on the shape of the implementation is gone in
// the second program and is left to the writer's own check.
//
// An error in another file that is there only with the set's files is the set's fault as well, found by a third program
// without them. A project file that cannot be read, an error of the configuration or an option, or a set the project
// does not wholly hold gives no verdict at all. The compiler never runs the code it reads, so nothing in the set can
// write the report.

import type * as TS from 'typescript';

/** The directories that hold the implementation, as D-099 counts a missing module. */
export const IMPLEMENTATION_DIRS = ['nodes/', 'credentials/'] as const;

/** The project files the check reads, the first one the repository has. */
export const TYPECHECK_PROJECTS = ['tsconfig.typecheck.json', 'tsconfig.json'] as const;

/** The script's name in the directory the runner mounts read-only at TYPECHECK_SCRIPT_MOUNT. */
export const TYPECHECK_SCRIPT_FILE = 'typecheck.mjs';

/**
 * The time a check of the head may take in tests-before, under the verify slot the check already holds (D-160), and one
 * during a planning run, with the wait for a slot.
 */
export const TYPECHECK_TIMEOUT_S = 90;
export const TYPECHECK_IN_RUN_S = 40;

/** What starts the line of the report in the container's standard output. */
export const TYPECHECK_MARK = '<<<RUNNER-TYPECHECK>>>';

/** The most errors of the set the script reports, and the longest message it keeps of one. */
export const TYPECHECK_MOST_ERRORS = 200;
export const TYPECHECK_MESSAGE_MAX = 500;
/** The most bytes of standard output the runner reads. */
export const TYPECHECK_STDOUT_MAX_BYTES = 1024 * 1024;

/** One error the compiler found in a file of the set. */
export interface TypeErrorFound {
  file: string;
  line: number;
  column: number;
  code: number;
  message: string;
  /** True when the missing implementation cannot explain it, so the set itself is at fault. */
  own: boolean;
}

/** An error outside the set that is there only because the set is, at a file of the repository. */
export interface RaisedError {
  file: string;
  line: number;
  column: number;
  code: number;
  message: string;
}

/** Why the script could not judge the set, so that the set never passes on its word. */
export const TYPECHECK_PROBLEMS = ['config_errors', 'set_not_in_project'] as const;
export type TypecheckProblem = (typeof TYPECHECK_PROBLEMS)[number];

/**
 * What the script reports. A project of null means the repository has no project file or no compiler, and nothing was
 * checked. A problem means the check could not be made, and the counts judge nothing.
 */
export interface TypecheckReport {
  project: string | null;
  problem: TypecheckProblem | null;
  /** The files of the set that the project holds. */
  set_files: number;
  /** All errors in files of the set, and those that are the set's own. */
  errors: number;
  own: number;
  /** Errors outside the set. They are counted and judge nothing, since the default branch may have some. */
  outside: number;
  /** Errors outside the set that the program without the set's files does not have, which the set is at fault for. */
  raised: number;
  /** The first errors of the set, the set's own first. */
  listed: TypeErrorFound[];
  /** The first of the errors the set raised outside it. */
  raised_listed: RaisedError[];
}

export type TypecheckOutcome = { kind: 'checked'; report: TypecheckReport } | { kind: 'unavailable'; error: string };

/** The number of errors the set is at fault for, in its own files and outside them. */
export function setFaults(report: TypecheckReport): number {
  return report.own + report.raised;
}

/** The most errors raised outside the set that the script lists. */
export const TYPECHECK_MOST_RAISED = 5;

/**
 * The check itself, run in the verify container with the repository's own compiler. It is written out into the script by
 * its source text, so it uses nothing but its parameters and what it declares inside. Exported for tests.
 */
export function typecheckSet(ts: typeof TS, root: string, key: string, most: number, messageMax: number): TypecheckReport {
  const implementation = ['nodes/', 'credentials/'];
  const own = 'test/acceptance/' + key + '/';
  const rel = (file: string): string | null => (file.startsWith(root + '/') ? file.slice(root.length + 1) : null);
  const isImplementation = (file: string): boolean => {
    const r = rel(file);
    return r !== null && implementation.some((d) => r.startsWith(d));
  };
  const inSet = (file: string): boolean => (rel(file) ?? '').startsWith(own);
  // A path made plain: no empty, . or .. segment. A path that climbs out of the root keeps its .. and is outside it.
  const plain = (p: string): string => {
    const out: string[] = [];
    for (const part of p.split('/')) {
      if (part === '' || part === '.') continue;
      if (part === '..' && out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else out.push(part);
    }
    return '/' + out.join('/');
  };
  const dirname = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf('/'))) || '/';
  const message = (d: TS.Diagnostic): string => {
    const text = ts.flattenDiagnosticMessageText(d.messageText, ' ').replace(/\s+/g, ' ').trim();
    return text.length > messageMax ? text.slice(0, messageMax - 3) + '...' : text;
  };

  const report: TypecheckReport = { project: null, problem: null, set_files: 0, errors: 0, own: 0, outside: 0, raised: 0, listed: [], raised_listed: [] };
  const project = ['tsconfig.typecheck.json', 'tsconfig.json'].map((n) => root + '/' + n).find((p) => ts.sys.fileExists(p));
  if (project === undefined) return report;
  report.project = rel(project);
  // A project file that cannot be read, or that names an option or a file that is not there, leaves nothing to judge by.
  let unrecoverable = false;
  const parsed = ts.getParsedCommandLineOfConfigFile(project, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => {
      unrecoverable = true;
    },
  });
  // A project file that is not whole JSON, as one cut short, has its fault among the parse's diagnostics, not the errors.
  if (parsed === undefined || unrecoverable || ts.getConfigFileParsingDiagnostics(parsed).some((d) => d.category === ts.DiagnosticCategory.Error)) return { ...report, problem: 'config_errors' };
  const options = { ...parsed.options, noEmit: true };
  const program = ts.createProgram({ rootNames: parsed.fileNames, options, ...(parsed.projectReferences === undefined ? {} : { projectReferences: parsed.projectReferences }) });

  // Every file of the set that the compiler would read has to be in the project, or the check says nothing of it.
  const onDisk = ts.sys.directoryExists(root + '/' + own) ? ts.sys.readDirectory(root + '/' + own, ['.ts', '.mts', '.cts', '.tsx']) : [];
  for (const sf of program.getSourceFiles()) if (inSet(sf.fileName)) report.set_files += 1;
  if (onDisk.some((f) => program.getSourceFile(f) === undefined)) return { ...report, problem: 'set_not_in_project' };

  // An error of the configuration, or one about an option (TS5000 to TS5999), is the repository's, and no set can mend it.
  // An error of TS6000 to TS6999 in a file, such as a name declared and never read, belongs to that file.
  const configError = (d: TS.Diagnostic): boolean => d.category === ts.DiagnosticCategory.Error && (d.file === undefined || (d.code >= 5000 && d.code < 6000));
  if ([...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()].some((d) => d.category === ts.DiagnosticCategory.Error)) return { ...report, problem: 'config_errors' };
  const diagnostics = ts.getPreEmitDiagnostics(program).filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (diagnostics.some(configError)) return { ...report, problem: 'config_errors' };

  // The set's own errors are those that remain when every module under nodes/ and credentials/ is a stand-in whose every
  // export is `any`, whether the module exists yet or not. What depends on the shape of the implementation is gone there,
  // and what is left is wrong whatever the implementation turns out to be. The stand-in exports each name the set's files
  // hold, as a value, as a type with up to five type arguments and, for a name the set qualifies, as a namespace of types,
  // and its default export is `any` too.
  const setFiles = program.getSourceFiles().filter((sf) => inSet(sf.fileName));
  const reserved = new Set(
    'break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with implements interface let package private protected public static yield await arguments eval undefined'.split(' '),
  );
  const typeKeywords = new Set('any unknown never string number boolean symbol bigint object void undefined null intrinsic'.split(' '));
  const names = new Set<string>();
  const qualified = new Map<string, Set<string>>();
  const collect = (n: TS.Node): void => {
    if (ts.isIdentifier(n)) names.add(n.text);
    if (ts.isQualifiedName(n) && ts.isIdentifier(n.left)) {
      const inner = qualified.get(n.left.text) ?? new Set<string>();
      inner.add(n.right.text);
      qualified.set(n.left.text, inner);
    }
    ts.forEachChild(n, collect);
  };
  for (const sf of setFiles) collect(sf);
  // The globals the stand-in's own declarations name are never exported, so that a set that uses one cannot hide it there.
  const standInGlobals = new Set(['Symbol', 'Iterator', 'AsyncIterator']);
  const usable = (n: string): boolean => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(n) && !reserved.has(n) && !standInGlobals.has(n) && !n.toLowerCase().startsWith('__runner');
  // The stand-in's text, with `any` for every export, or with a value of the type `__runnerValue` that may be called,
  // constructed, indexed, iterated and awaited and gives every callback handed to it parameters of its own type.
  const standInText = (value: string): string => {
    const generics = `<A0 = any, A1 = any, A2 = any, A3 = any, A4 = any>`;
    const lines = [
      'interface __runnerValue {',
      '  (...args: __runnerValue[]): __runnerValue;',
      '  new (...args: __runnerValue[]): __runnerValue;',
      '  [key: string]: __runnerValue;',
      '  [Symbol.iterator](): Iterator<__runnerValue>;',
      '  [Symbol.asyncIterator](): AsyncIterator<__runnerValue>;',
      '}',
      `declare const __runnerStandIn: ${value};`,
      `type __runnerStandIn = ${value};`,
      'export { __runnerStandIn as default };',
    ];
    for (const n of [...names].filter(usable).sort()) {
      lines.push(`export declare const ${n}: ${value};`);
      if (!typeKeywords.has(n)) lines.push(`export type ${n}${generics} = ${value};`);
      const inner = [...(qualified.get(n) ?? [])].filter((r) => usable(r) && !typeKeywords.has(r));
      if (inner.length > 0) lines.push(`export declare namespace ${n} {`, ...inner.map((r) => `  export type ${r}${generics} = ${value};`), '}');
    }
    return lines.join('\n') + '\n';
  };
  const standInFile = root + '/.runner-stand-in/implementation.d.ts';
  const host = ts.createCompilerHost(options, true);
  const cache = ts.createModuleResolutionCache(host.getCurrentDirectory(), (f) => host.getCanonicalFileName(f), options);
  const keyOf = (d: TS.Diagnostic): string => [d.file?.fileName ?? '', String(d.start ?? -1), String(d.code)].join(':');
  // The errors in the set's files of the program in which every module of the implementation is the stand-in.
  const withStandIn = (text: string, old?: TS.Program): { program: TS.Program; found: Set<string> } => {
    const standInHost: TS.CompilerHost = {
      ...host,
      fileExists: (f) => f === standInFile || host.fileExists(f),
      readFile: (f) => (f === standInFile ? text : host.readFile(f)),
      getSourceFile: (f, version, onError, fresh) => (f === standInFile ? ts.createSourceFile(f, text, version, true) : host.getSourceFile(f, version, onError, fresh)),
      resolveModuleNameLiterals: (literals, containingFile, redirected, opts, containing) =>
        literals.map((literal) => {
          const name = literal.text;
          const mode = ts.getModeForUsageLocation(containing, literal, opts);
          const found = ts.resolveModuleName(name, containingFile, opts, host, cache, redirected, mode);
          const relative = name.startsWith('./') || name.startsWith('../');
          const target = relative ? plain(dirname(containingFile) + '/' + name) : found.resolvedModule?.resolvedFileName;
          if (target === undefined || !isImplementation(target)) return found;
          return { resolvedModule: { resolvedFileName: standInFile, extension: ts.Extension.Dts, isExternalLibraryImport: false, resolvedUsingTsExtension: false } };
        }),
    };
    const built = ts.createProgram({
      rootNames: parsed.fileNames.filter((f) => !isImplementation(f)),
      options,
      host: standInHost,
      ...(old === undefined ? {} : { oldProgram: old }),
      ...(parsed.projectReferences === undefined ? {} : { projectReferences: parsed.projectReferences }),
    });
    const found = new Set<string>();
    for (const sf of built.getSourceFiles()) {
      if (!inSet(sf.fileName)) continue;
      for (const d of [...built.getSyntacticDiagnostics(sf), ...built.getSemanticDiagnostics(sf)]) if (d.category === ts.DiagnosticCategory.Error) found.add(keyOf(d));
    }
    return { program: built, found };
  };
  const first = withStandIn(standInText('any'));
  const remaining = first.found;
  // A call of `any` is untyped, so a callback handed to a value of code not written yet has parameters of no type in both
  // programs, and `Array.from`, `Object.values` and `new Set` make `unknown` of such a value. An error of implicit `any`,
  // or of a value of type `unknown` (TS18046 for a name, TS2571 for any other expression), is the set's own only when it
  // stays where every export of the stand-in is a
  // `__runnerValue` as well, which gives such callbacks their parameters and such helpers their elements. An array that
  // starts empty and is read inside a function stays the set's own there, whatever it holds.
  const consulted = new Set([2571, 7005, 7006, 7019, 7031, 7034, 18046]);
  if (diagnostics.some((d) => consulted.has(d.code) && d.file !== undefined && inSet(d.file.fileName) && remaining.has(keyOf(d)))) {
    const typed = withStandIn(standInText('__runnerValue'), first.program).found;
    for (const key of [...remaining]) if (consulted.has(Number(key.slice(key.lastIndexOf(':') + 1))) && !typed.has(key)) remaining.delete(key);
  }

  const mine: TypeErrorFound[] = [];
  const outsideErrors: TS.Diagnostic[] = [];
  for (const d of diagnostics) {
    if (d.file === undefined) continue;
    const file = rel(d.file.fileName);
    if (file === null || !file.startsWith(own)) {
      outsideErrors.push(d);
      continue;
    }
    report.errors += 1;
    // An error is the set's own when the program with the stand-in has it too, at the same place and with the same code.
    // One that only the stand-in gives, as for type arguments to a call of `any`, judges nothing.
    const isOwn = remaining.has(keyOf(d));
    if (isOwn) report.own += 1;
    const pos = d.file.getLineAndCharacterOfPosition(d.start ?? 0);
    mine.push({ file, line: pos.line + 1, column: pos.character + 1, code: d.code, message: message(d), own: isOwn });
  }
  report.outside = outsideErrors.length;
  report.listed = [...mine.filter((e) => e.own), ...mine.filter((e) => !e.own)].slice(0, most);

  // Errors outside the set that are there only with the set: a declaration of the set that clashes with the repository's,
  // or a library it declares again. The program without the set's files tells them apart, and is made only when needed.
  if (outsideErrors.length > 0) {
    const without = ts.createProgram({
      rootNames: parsed.fileNames.filter((f) => !inSet(f)),
      options,
      oldProgram: program,
      ...(parsed.projectReferences === undefined ? {} : { projectReferences: parsed.projectReferences }),
    });
    const idOf = (d: TS.Diagnostic): string => [d.file?.fileName ?? '', String(d.start ?? -1), String(d.code), ts.flattenDiagnosticMessageText(d.messageText, ' ')].join('\u0000');
    const before = new Map<string, number>();
    for (const d of ts.getPreEmitDiagnostics(without)) {
      if (d.category !== ts.DiagnosticCategory.Error || d.file === undefined || inSet(d.file.fileName)) continue;
      before.set(idOf(d), (before.get(idOf(d)) ?? 0) + 1);
    }
    for (const d of outsideErrors) {
      const id = idOf(d);
      const n = before.get(id) ?? 0;
      if (n > 0) {
        before.set(id, n - 1);
        continue;
      }
      report.raised += 1;
      const file = d.file === undefined ? null : rel(d.file.fileName);
      if (file !== null && d.file !== undefined && report.raised_listed.length < 5) {
        const pos = d.file.getLineAndCharacterOfPosition(d.start ?? 0);
        report.raised_listed.push({ file, line: pos.line + 1, column: pos.character + 1, code: d.code, message: message(d) });
      }
    }
  }
  return report;
}

const ISSUE_KEY = /^[A-Z][A-Z0-9]{0,9}-[1-9][0-9]{0,8}$/;

/**
 * The script the runner mounts read-only into a verify container. It loads the compiler from the repository's own
 * dependencies, runs typecheckSet over /workspace and prints the report as one line after TYPECHECK_MARK. A repository
 * without the `typescript` package gives a report with no project, and any failure exits with a code other than 0.
 */
export function typecheckScript(key: string): string {
  if (!ISSUE_KEY.test(key)) throw new Error('not an issue key');
  return `import { createRequire } from 'node:module';
const require = createRequire('/workspace/package.json');
let ts = null;
try {
  ts = require('typescript');
} catch {
  ts = null;
}
const check = ${typecheckSet.toString()};
const report = ts === null
  ? { project: null, problem: null, set_files: 0, errors: 0, own: 0, outside: 0, raised: 0, listed: [], raised_listed: [] }
  : check(ts, '/workspace', ${JSON.stringify(key)}, ${String(TYPECHECK_MOST_ERRORS)}, ${String(TYPECHECK_MESSAGE_MAX)});
process.stdout.write('\\n${TYPECHECK_MARK}' + JSON.stringify(report) + '\\n');
`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const count = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1_000_000 ? (v as number) : null);
// Every control and format character goes, so a message is one plain line.
const PLAIN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const HAS_PLAIN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** A path of the repository in plain form: relative, with no empty, . or .. segment and no control character. */
const plainPath = (file: unknown): file is string =>
  typeof file === 'string' && file.length > 0 && file.length <= 400 && !file.split('/').some((p) => p === '' || p === '.' || p === '..') && !HAS_PLAIN.test(file);

const plainMessage = (message: string): string => {
  const text = message.replace(PLAIN, ' ').replace(/\s+/g, ' ').trim();
  return text.length > TYPECHECK_MESSAGE_MAX ? text.slice(0, TYPECHECK_MESSAGE_MAX - 3) + '...' : text;
};

/**
 * The report in a run's standard output, read strictly: exactly one line after the mark, the exit code 0, and every
 * field in its form. A file of an error must lie in the set's own directory, with a plain path. A report that names a
 * problem gives no verdict: the check could not be made.
 */
export function readTypecheck(exitCode: number | null, timedOut: boolean, stdout: string | null, key: string): TypecheckOutcome {
  if (timedOut) return { kind: 'unavailable', error: 'timed_out' };
  if (stdout === null) return { kind: 'unavailable', error: 'output_too_large' };
  if (exitCode !== 0) return { kind: 'unavailable', error: 'failed' };
  const lines = stdout.split('\n').filter((l) => l.startsWith(TYPECHECK_MARK));
  if (lines.length !== 1) return { kind: 'unavailable', error: 'no_report' };
  let json: unknown;
  try {
    json = JSON.parse((lines[0] ?? '').slice(TYPECHECK_MARK.length));
  } catch {
    return { kind: 'unavailable', error: 'report_unreadable' };
  }
  const odd: TypecheckOutcome = { kind: 'unavailable', error: 'report_unreadable' };
  if (!isRecord(json) || !Array.isArray(json['listed']) || !Array.isArray(json['raised_listed'])) return odd;
  if (json['project'] !== null && !(TYPECHECK_PROJECTS as readonly unknown[]).includes(json['project'])) return odd;
  if (json['problem'] !== null && !(TYPECHECK_PROBLEMS as readonly unknown[]).includes(json['problem'])) return odd;
  if (json['problem'] !== null) return { kind: 'unavailable', error: json['problem'] as TypecheckProblem };
  const project = json['project'] as string | null;
  const setFiles = count(json['set_files']);
  const errors = count(json['errors']);
  const own = count(json['own']);
  const outside = count(json['outside']);
  const raised = count(json['raised']);
  if (setFiles === null || errors === null || own === null || outside === null || raised === null || own > errors || raised > outside) return odd;
  const dir = `test/acceptance/${key}/`;
  const listed: TypeErrorFound[] = [];
  for (const e of (json['listed'] as unknown[]).slice(0, TYPECHECK_MOST_ERRORS)) {
    if (!isRecord(e)) return odd;
    const { file, line, column, code, message } = e;
    if (!plainPath(file) || !file.startsWith(dir)) return odd;
    const l = count(line);
    const c = count(column);
    const k = count(code);
    if (l === null || c === null || k === null || typeof message !== 'string' || typeof e['own'] !== 'boolean') return odd;
    listed.push({ file, line: l, column: c, code: k, message: plainMessage(message), own: e['own'] });
  }
  if (listed.filter((e) => e.own).length > own) return odd;
  const raisedListed: RaisedError[] = [];
  for (const e of (json['raised_listed'] as unknown[]).slice(0, TYPECHECK_MOST_RAISED)) {
    if (!isRecord(e)) return odd;
    const { file, line, column, code, message } = e;
    if (!plainPath(file) || file.startsWith(dir)) return odd;
    const l = count(line);
    const c = count(column);
    const k = count(code);
    if (l === null || c === null || k === null || typeof message !== 'string') return odd;
    raisedListed.push({ file, line: l, column: c, code: k, message: plainMessage(message) });
  }
  if (raisedListed.length > raised) return odd;
  return { kind: 'checked', report: { project, problem: null, set_files: setFiles, errors, own, outside, raised, listed, raised_listed: raisedListed } };
}

/** The most errors of the set's own named to the planner, and in the answer of tests-before. */
export const TYPE_ERRORS_SHOWN = 20;

/**
 * The lines that tell the planner what the type check found in its files, for the message that asks again. Only the
 * set's own errors, in its own files, with the compiler's message, which quotes the planner's own code.
 */
export function typeErrorLines(report: TypecheckReport): string[] {
  const mine = report.listed.filter((e) => e.own);
  const lines: string[] = [];
  const project = report.project === null ? 'the project' : `\`${report.project}\``;
  if (mine.length > 0) {
    lines.push(`- The type check of ${project} found ${String(report.own)} ${report.own === 1 ? 'error' : 'errors'} in your test files that code still to be written under \`nodes/\` or \`credentials/\` cannot explain. Mend them in the test files and commit:`);
    for (const e of mine.slice(0, TYPE_ERRORS_SHOWN)) lines.push(`  - \`${e.file}\` line ${String(e.line)}, column ${String(e.column)}: TS${String(e.code)} ${e.message}`);
    if (report.own > TYPE_ERRORS_SHOWN) lines.push(`  - And ${String(report.own - TYPE_ERRORS_SHOWN)} more.`);
  }
  if (report.raised > 0) {
    lines.push(`- With your test files, the type check of ${project} finds ${String(report.raised)} ${report.raised === 1 ? 'error' : 'errors'} in other files of the repository that it does not find without them. Change your test files so that they declare nothing the rest of the repository clashes with, and commit:`);
    for (const e of report.raised_listed) lines.push(`  - \`${e.file}\` line ${String(e.line)}, column ${String(e.column)}: TS${String(e.code)} ${e.message}`);
    if (report.raised > report.raised_listed.length) lines.push(`  - And ${String(report.raised - report.raised_listed.length)} more.`);
  }
  return lines;
}
