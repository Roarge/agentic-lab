// The type check of a set of agreed tests (D-108).
//
// The node's own check runs the TypeScript compiler over the whole repository, and a writer cannot change the agreed
// tests, so a test file with a type error of its own fails every writer's check. Before the implementation exists, a
// test file legitimately fails the compiler where it imports a module or a name that is not written yet. This module
// tells the two apart. It runs the compiler in a verify container, through the repository's own `typescript` package and
// its own project file, and counts an error in a file of the set as the set's own unless the missing implementation can
// explain it:
//
//   - an error about a module, or a name a module exports, where that module lies under nodes/ or credentials/, or
//   - any other error at which the compiler resolves a name or a type to a declaration under nodes/ or credentials/, or
//     to a name it could not resolve at all.
//
// Every other error in a file of the set is the set's own: a type error against a library's types or the set's own,
// a syntax error, a name that is not declared anywhere, or a module outside those two directories that is not there.
// The compiler never runs the code it reads, so nothing in the set can write the report.

import type * as TS from 'typescript';

/** The directories that hold the implementation, as D-099 counts a missing module. */
export const IMPLEMENTATION_DIRS = ['nodes/', 'credentials/'] as const;

/** The project files the check reads, the first one the repository has. */
export const TYPECHECK_PROJECTS = ['tsconfig.typecheck.json', 'tsconfig.json'] as const;

/** The script's name in the directory the runner mounts read-only at TYPECHECK_SCRIPT_MOUNT. */
export const TYPECHECK_SCRIPT_FILE = 'typecheck.mjs';

/** The time a check of the head may take in tests-before, and one during a planning run, with the wait for a slot. */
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

/** What the script reports. A project of null means the repository has no project file or no compiler, and nothing was checked. */
export interface TypecheckReport {
  project: string | null;
  /** The files of the set that the project holds. */
  set_files: number;
  /** All errors in files of the set, and those that are the set's own. */
  errors: number;
  own: number;
  /** Errors outside the set. They are counted and judge nothing, since the default branch may have some. */
  outside: number;
  /** The first errors of the set, the set's own first. */
  listed: TypeErrorFound[];
}

export type TypecheckOutcome = { kind: 'checked'; report: TypecheckReport } | { kind: 'unavailable'; error: string };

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

  const project = ['tsconfig.typecheck.json', 'tsconfig.json'].map((n) => root + '/' + n).find((p) => ts.sys.fileExists(p));
  const empty: TypecheckReport = { project: null, set_files: 0, errors: 0, own: 0, outside: 0, listed: [] };
  if (project === undefined) return empty;
  const parsed = ts.getParsedCommandLineOfConfigFile(project, {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: () => undefined,
  });
  if (parsed === undefined) throw new Error('the project file cannot be read');
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, noEmit: true }, ...(parsed.projectReferences === undefined ? {} : { projectReferences: parsed.projectReferences }) });
  const checker = program.getTypeChecker();

  // The errors about a module or a name it exports: a module that cannot be found, has no such export, or is no module.
  const moduleCodes = new Set([2307, 2792, 2305, 2724, 2614, 2613, 2459, 2460, 1192, 2306]);

  const nodeAt = (sf: TS.SourceFile, start: number, end: number): TS.Node => {
    let found: TS.Node = sf;
    const visit = (n: TS.Node): void => {
      if (n.getStart(sf) <= start && end <= n.getEnd()) {
        found = n;
        ts.forEachChild(n, visit);
      }
    };
    ts.forEachChild(sf, visit);
    return found;
  };

  const specifierOf = (n: TS.Node): string | null => {
    for (let cur: TS.Node | undefined = n; cur !== undefined; cur = cur.parent) {
      if (ts.isStringLiteralLike(cur)) {
        const p = cur.parent;
        if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isExternalModuleReference(p) || ts.isLiteralTypeNode(p) || ts.isCallExpression(p)) return cur.text;
      }
      if ((ts.isImportDeclaration(cur) || ts.isExportDeclaration(cur)) && cur.moduleSpecifier !== undefined && ts.isStringLiteralLike(cur.moduleSpecifier)) return cur.moduleSpecifier.text;
      if (ts.isImportTypeNode(cur) && ts.isLiteralTypeNode(cur.argument) && ts.isStringLiteralLike(cur.argument.literal)) return cur.argument.literal.text;
      if (ts.isSourceFile(cur) || ts.isBlock(cur)) return null;
    }
    return null;
  };

  // True when the missing implementation can explain an error at this node.
  const fromImplementation = (sf: TS.SourceFile, d: TS.Diagnostic): boolean => {
    const start = d.start ?? 0;
    const node = nodeAt(sf, start, start + (d.length ?? 0));
    if (moduleCodes.has(d.code)) {
      const spec = specifierOf(node);
      if (spec !== null) {
        if (!spec.startsWith('./') && !spec.startsWith('../')) return false;
        return isImplementation(plain(dirname(sf.fileName) + '/' + spec));
      }
    }
    let found = false;
    let visits = 0;
    const seen = new Set<TS.Type>();
    const declared = (decls: readonly TS.Declaration[] | undefined): void => {
      for (const decl of decls ?? []) if (isImplementation(decl.getSourceFile().fileName)) found = true;
    };
    const symbol = (s: TS.Symbol | undefined): void => {
      if (s === undefined) return;
      declared(s.declarations);
      if ((s.flags & ts.SymbolFlags.Alias) !== 0) {
        let target: TS.Symbol | undefined;
        try {
          target = checker.getAliasedSymbol(s);
        } catch {
          target = undefined;
        }
        // An import that resolves to nothing comes from a module that is not there, which counts when that module would
        // lie under nodes/ or credentials/.
        if (target === undefined || target.declarations === undefined || target.declarations.length === 0) {
          for (const decl of s.declarations ?? []) {
            const spec = specifierOf(decl);
            if (spec !== null && (spec.startsWith('./') || spec.startsWith('../')) && isImplementation(plain(dirname(decl.getSourceFile().fileName) + '/' + spec))) found = true;
          }
        } else declared(target.declarations);
      }
    };
    const type = (t: TS.Type | undefined, depth: number): void => {
      if (t === undefined || seen.has(t) || depth > 3 || ++visits > 400) return;
      seen.add(t);
      declared(t.symbol?.declarations);
      declared(t.aliasSymbol?.declarations);
      for (const a of t.aliasTypeArguments ?? []) type(a, depth + 1);
      if (t.isUnionOrIntersection()) for (const part of t.types) type(part, depth + 1);
      if ((t.flags & ts.TypeFlags.Object) !== 0 && ((t as TS.ObjectType).objectFlags & ts.ObjectFlags.Reference) !== 0) {
        try {
          for (const a of checker.getTypeArguments(t as TS.TypeReference)) type(a, depth + 1);
        } catch {
          // A reference whose arguments cannot be read adds nothing.
        }
      }
    };
    const at = (n: TS.Node): void => {
      try {
        symbol(checker.getSymbolAtLocation(n));
      } catch {
        // No symbol here.
      }
      try {
        type(checker.getTypeAtLocation(n), 0);
      } catch {
        // No type here.
      }
      if (ts.isExpression(n)) {
        try {
          type(checker.getContextualType(n), 0);
        } catch {
          // No contextual type here.
        }
      }
    };
    at(node);
    // Up to the nearest call that the node is part of, never out of a function's body or past a statement.
    for (let cur: TS.Node = node; cur.parent !== undefined; cur = cur.parent) {
      const p: TS.Node = cur.parent;
      if (ts.isBlock(p) || ts.isSourceFile(p) || ts.isModuleBlock(p) || ts.isCaseClause(p) || ts.isDefaultClause(p)) break;
      if (ts.isFunctionLike(p) && cur !== node && (p as { body?: TS.Node }).body === cur) break;
      if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression !== cur) at(p.expression);
      if (ts.isQualifiedName(p) && p.right === cur) at(p.left);
      if ((ts.isVariableDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isParameter(p) || ts.isPropertySignature(p)) && p.type !== undefined) {
        try {
          type(checker.getTypeFromTypeNode(p.type), 0);
        } catch {
          // No type here.
        }
        // A declared type may name the implementation and still resolve to a plain type, as Parameters<typeof f> does.
        const names = (n: TS.Node): void => {
          if (ts.isIdentifier(n)) {
            try {
              symbol(checker.getSymbolAtLocation(n));
            } catch {
              // No symbol here.
            }
          }
          ts.forEachChild(n, names);
        };
        names(p.type);
      }
      if (ts.isExpression(p) && !ts.isCallExpression(p) && !ts.isNewExpression(p)) {
        try {
          type(checker.getContextualType(p), 0);
        } catch {
          // No contextual type here.
        }
      }
      if (ts.isCallExpression(p) || ts.isNewExpression(p) || ts.isDecorator(p) || ts.isTaggedTemplateExpression(p)) {
        const callee = ts.isDecorator(p) ? p.expression : ts.isTaggedTemplateExpression(p) ? p.tag : p.expression;
        at(callee);
        if (ts.isPropertyAccessExpression(callee)) at(callee.expression);
        if (!ts.isDecorator(p)) {
          try {
            declared(checker.getResolvedSignature(p)?.declaration === undefined ? undefined : [checker.getResolvedSignature(p)?.declaration as TS.Declaration]);
          } catch {
            // No signature here.
          }
        }
        if (ts.isCallExpression(p) || ts.isNewExpression(p)) for (const a of p.arguments ?? []) at(a);
        break;
      }
    }
    return found;
  };

  const report: TypecheckReport = { project: rel(project), set_files: 0, errors: 0, own: 0, outside: 0, listed: [] };
  for (const sf of program.getSourceFiles()) if ((rel(sf.fileName) ?? '').startsWith(own)) report.set_files += 1;
  const mine: TypeErrorFound[] = [];
  for (const d of ts.getPreEmitDiagnostics(program)) {
    if (d.category !== ts.DiagnosticCategory.Error || d.file === undefined) continue;
    const file = rel(d.file.fileName);
    if (file === null || !file.startsWith(own)) {
      report.outside += 1;
      continue;
    }
    report.errors += 1;
    const isOwn = !fromImplementation(d.file, d);
    if (isOwn) report.own += 1;
    const pos = d.file.getLineAndCharacterOfPosition(d.start ?? 0);
    const text = ts.flattenDiagnosticMessageText(d.messageText, ' ').replace(/\s+/g, ' ').trim();
    mine.push({ file, line: pos.line + 1, column: pos.character + 1, code: d.code, message: text.length > messageMax ? text.slice(0, messageMax - 3) + '...' : text, own: isOwn });
  }
  report.listed = [...mine.filter((e) => e.own), ...mine.filter((e) => !e.own)].slice(0, most);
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
  ? { project: null, set_files: 0, errors: 0, own: 0, outside: 0, listed: [] }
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

/**
 * The report in a run's standard output, read strictly: exactly one line after the mark, the exit code 0, and every
 * field in its form. A file of an error must lie in the set's own directory, with a plain path.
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
  if (!isRecord(json) || !Array.isArray(json['listed'])) return odd;
  if (json['project'] !== null && !(TYPECHECK_PROJECTS as readonly unknown[]).includes(json['project'])) return odd;
  const project = json['project'] as string | null;
  const setFiles = count(json['set_files']);
  const errors = count(json['errors']);
  const own = count(json['own']);
  const outside = count(json['outside']);
  if (setFiles === null || errors === null || own === null || outside === null || own > errors) return odd;
  const dir = `test/acceptance/${key}/`;
  const listed: TypeErrorFound[] = [];
  for (const e of (json['listed'] as unknown[]).slice(0, TYPECHECK_MOST_ERRORS)) {
    if (!isRecord(e)) return odd;
    const { file, line, column, code, message } = e;
    if (typeof file !== 'string' || !file.startsWith(dir) || file.length > 400 || file.split('/').some((p) => p === '' || p === '.' || p === '..') || HAS_PLAIN.test(file)) return odd;
    const l = count(line);
    const c = count(column);
    const k = count(code);
    if (l === null || c === null || k === null || typeof message !== 'string' || typeof e['own'] !== 'boolean') return odd;
    const text = message.replace(PLAIN, ' ').replace(/\s+/g, ' ').trim();
    listed.push({ file, line: l, column: c, code: k, message: text.length > TYPECHECK_MESSAGE_MAX ? text.slice(0, TYPECHECK_MESSAGE_MAX - 3) + '...' : text, own: e['own'] });
  }
  if (listed.filter((e) => e.own).length > own) return odd;
  return { kind: 'checked', report: { project, set_files: setFiles, errors, own, outside, listed } };
}

/** The most errors of the set's own named to the planner, and in the answer of tests-before. */
export const TYPE_ERRORS_SHOWN = 20;

/**
 * The lines that tell the planner what the type check found in its files, for the message that asks again. Only the
 * set's own errors, in its own files, with the compiler's message, which quotes the planner's own code.
 */
export function typeErrorLines(report: TypecheckReport): string[] {
  const mine = report.listed.filter((e) => e.own);
  if (mine.length === 0) return [];
  const project = report.project === null ? 'the project' : `\`${report.project}\``;
  const lines = [`- The type check of ${project} found ${String(report.own)} ${report.own === 1 ? 'error' : 'errors'} in your test files that code still to be written under \`nodes/\` or \`credentials/\` cannot explain. Mend them in the test files and commit:`];
  for (const e of mine.slice(0, TYPE_ERRORS_SHOWN)) lines.push(`  - \`${e.file}\` line ${String(e.line)}, column ${String(e.column)}: TS${String(e.code)} ${e.message}`);
  if (report.own > TYPE_ERRORS_SHOWN) lines.push(`  - And ${String(report.own - TYPE_ERRORS_SHOWN)} more.`);
  return lines;
}
