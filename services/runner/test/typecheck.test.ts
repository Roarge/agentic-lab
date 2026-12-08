// The type check of a set of agreed tests (D-108): which errors in the set's files the missing implementation can
// explain, the script the runner mounts into a verify container, and how its report is read.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import typescript from 'typescript';
import type * as TS from 'typescript';

import { readTypecheck, TYPECHECK_MARK, typecheckScript, typecheckSet, typeErrorLines, type TypecheckReport } from '../src/typecheck.js';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// The compiler of this repository, as a module like the one the script loads in a container.
const ts = typescript as unknown as typeof TS;
const TYPESCRIPT = path.dirname(createRequire(import.meta.url).resolve('typescript/package.json'));

function project(files: Record<string, string>): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'typecheck-')));
  dirs.push(root);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }
  return root;
}

/** The report of a repository where nothing was checked. */
const NOTHING: TypecheckReport = { project: null, problem: null, set_files: 0, errors: 0, own: 0, outside: 0, raised: 0, listed: [], raised_listed: [] };

const TSCONFIG = JSON.stringify({
  compilerOptions: { strict: true, noEmit: true, target: 'es2022', lib: ['es2022'], module: 'preserve', moduleResolution: 'bundler', allowImportingTsExtensions: true, types: [] },
  include: ['nodes/**/*', 'test/**/*'],
});

// A repository like the node's: an implementation under nodes/, a library of hooks whose function must return a promise,
// as QuickPickle's After does, and a set whose every line but the first is one case. The comment ends each case with
// "own" when the set is at fault and "implementation" when the missing implementation can explain the error.
const REPO: Record<string, string> = {
  'tsconfig.typecheck.json': TSCONFIG,
  'nodes/Thing/impl.ts': 'export class Thing {\n  run(): number {\n    return 1;\n  }\n}\nexport function make(a: number, opts?: { size: number }): number {\n  return a + (opts?.size ?? 0);\n}\n',
  'nodes/Thing/store.ts': [
    'export interface StoredResponse {\n  url: string;\n  fetchedAt: number;\n}',
    'export function httpDateToIso(text: string): string | null {\n  return text === \'\' ? null : text;\n}',
    'export function storedEntries(data: object): StoredResponse[] {\n  void data;\n  return [];\n}',
    "export const creditSource = { name: 'MET' };",
    'export function fieldNames(text: string): string[] {\n  return text.split(\',\');\n}',
    'export function normalisedUrl(url: string): string {\n  return url;\n}',
    'export function prepareDate(text: string): string {\n  return text;\n}',
    'export function nextAllowedTime(at: number): number {\n  return at;\n}',
    'export interface MetResponse {\n  statusCode: number;\n}',
    'export class EtagCache {\n  size = 0;\n}',
    'export default function standard(): number {\n  return 1;\n}',
    'export namespace Kinds {\n  export type Old = number;\n}',
    '',
  ].join('\n'),
  'node_modules/hooks/package.json': '{"name":"hooks","types":"index.d.ts"}\n',
  'node_modules/hooks/index.d.ts': [
    'export type HookFunction = (state: unknown) => Promise<void>;',
    'export declare function After(f: HookFunction): void;',
    'export declare function expectIt(v: unknown): { toBe(w: unknown): void };',
    'export interface Assertion<T> {\n  toBe(w: T): void;\n  toHaveLength(n: number): void;\n}',
    'export declare function expect<T>(v: T): Assertion<T>;',
    'export interface Mock<T extends (...a: never[]) => unknown> {\n  (...a: Parameters<T>): ReturnType<T>;\n  mockReturnValue(v: ReturnType<T>): void;\n  mock: { calls: Parameters<T>[] };\n}',
    'export declare function fn<T extends (...a: never[]) => unknown>(f: T): Mock<T>;',
    '',
  ].join('\n'),
  'test/acceptance/ROA-1/a.steps.mts': [
    "import { After, expect, expectIt, fn } from 'hooks';",
    "import { creditSource, fieldNames, normalisedUrl, prepareDate, storedEntries } from '../../../nodes/Thing/store.ts';",
    "import { trigger } from '../../../nodes/Thing/trigger.ts'; // implementation: a module not written yet",
    "import { Thing, make, makeMore } from '../../../nodes/Thing/impl.ts'; // implementation: a name not exported yet",
    "import { help } from '../../support/missing.mts'; // own: a module outside the implementation",
    "import { thing } from 'not-a-package'; // own: a package that is not there",
    'new Thing().poll(); // implementation: a member the class does not have yet',
    'make(1, { size: 2 }, 3); // implementation: an argument the function does not take yet',
    'make(1, { size: 2, unit: 3 }); // implementation: an option the function does not take yet',
    'undeclaredHelper(); // own: a name declared nowhere',
    'After((state: unknown) => { void state; }); // own: a hook that returns no promise',
    'expectIt(1).toBeFancy(); // own: a member a library does not have',
    "const count: number = 'three'; // own: the set's own types",
    "const [first] = storedEntries({}); const { etag } = first!; // implementation: a field not written yet, taken apart",
    "for (const { etag: tag } of storedEntries({})) void tag; // implementation: a field not written yet, taken apart in a loop",
    "const { brandNew } = creditSource; // implementation: a field an object of the implementation does not have yet",
    "fieldNames('a,b', ',', { trim: true }); // implementation: two arguments the function does not take yet",
    "const day: Date | undefined = prepareDate('2026-12-07'); // implementation: a return the change gives another type",
    "prepareDate('2026-12-07').getTime(); // implementation: a member of a return the change gives another type",
    "void creditSource['newKey']; // implementation: a key the object does not have yet",
    "expect(storedEntries({})).toHaveLenght(1); // own: a library's member misspelt, on a type made of the implementation's",
    "fn(normalisedUrl).mockReturnValu('x'); // own: a library's member misspelt, on a mock of the implementation",
    "const { toHaveLenght } = expect(storedEntries({})); // own: a library's member misspelt, taken apart",
    'void trigger; void makeMore; void help; void thing; void count; void etag; void brandNew; void day; void toHaveLenght;',
    '',
  ].join('\n'),
  'test/acceptance/ROA-2/other.mts': "const wrong: number = 'x';\nvoid wrong;\n",
};

// The cases of the second review, in a file of their own: a return of the node that the change gives another type, used
// in an expression, which is explained, a name declared nowhere, which never is, and errors on the node's types.
const SET_B = [
    "import { After, expect, fn } from 'hooks';",
    "import { creditSource, httpDateToIso, normalisedUrl, storedEntries, type StoredResponse } from '../../../nodes/Thing/store.ts';",
    'function takesNumber(x: number): number {\n  return x;\n}',
    '// Each of these expects httpDateToIso to return a number once the change is made.',
    "const sum: number = (httpDateToIso('x') ?? 0) + 1; // implementation: a return used in an expression",
    "void Math.max(httpDateToIso('x') ?? 0, 1); // implementation: a return passed on to a library",
    "void takesNumber(httpDateToIso('x')!); // implementation: a return passed on to the set's own helper",
    "void takesNumber(httpDateToIso('x') ?? 0); // implementation: a return passed on with a default",
    "const a: { t: number } = { t: httpDateToIso('x') }; // implementation: a return in an object",
    "const c: number = true ? httpDateToIso('x') : 0; // implementation: a return in a condition",
    "const g: boolean = httpDateToIso('x') > 3; // implementation: a return compared",
    "const h: number = storedEntries({})[0]!.fetchedAt + normalisedUrl('/a'); // implementation: a return added to a field",
    "const l: number = httpDateToIso('x')?.valueOf() ?? 0; // implementation: a return read on",
    "undeclaredHelper(creditSource); // own: a name declared nowhere, beside a value of the node",
    "expect(isObject(storedEntries({}))).toBe(true); // own: a name declared nowhere, around a call of the node",
    "After((state: { e: StoredResponse }) => { void storedEntries([state.e]); }); // own: a hook that returns no promise, whatever it reads",
    '// What is wrong whatever the node becomes is the set\'s own, and what depends on the node\'s types is left to the writer\'s check.',
    'const m = new Map<string, StoredResponse>();',
    'm.set(1, storedEntries({})[0]!); // own: a wrong key for a map, whatever the node\'s type',
    "expect(storedEntries({})).toHaveLength('one'); // own: a wrong argument to a library, whatever the node's type",
    "const list: StoredResponse[] = []; list.push('x'); // implementation: a value the node's type may take",
    "void httpDateToIso('x')!.toUpperCas(); // implementation: a member the node's return may have",
    'void sum; void a; void c; void g; void h; void l; void fn;',
    '',
  ].join('\n');

// The cases of the third review: a changed return carried by a local, a field of the state or a helper of the set, and
// an object given a field the change adds where a return type around it asks for the node's type. Then every way a set
// may import from the implementation, each with a name the module does not have yet.
const SET_C = [
  "import { After, expect, fn } from 'hooks';",
  "import standard, { EtagCache, httpDateToIso, nextAllowedTime, prepareDate, storedEntries, type MetResponse, type StoredResponse, Kinds } from '../../../nodes/Thing/store.ts';",
  "import * as store from '../../../nodes/Thing/store.ts';",
  "import type { NewShape } from '../../../nodes/Thing/store.ts';",
  "import { later } from './helper.mts';",
  "import { fromStar, renamed } from './stars.mts';",
  "import { pollAlerts, Poller, fetchAlerts, makeFeed, type Fetcher } from '../../../nodes/Thing/feed.ts';",
  'interface State { next?: ReturnType<typeof nextAllowedTime>; entry?: StoredResponse }',
  'const state: State = {};',
  'const dateOf = (text: string) => prepareDate(text);',
  'class World {\n  isoOf(text: string) {\n    return httpDateToIso(text);\n  }\n}',
  'const next = nextAllowedTime(1);',
  'void next.at; // implementation: a member of a local that holds a changed return',
  'state.next = next;',
  'void state.next.at; // implementation: a member of a field typed by a changed return',
  "const d = prepareDate('x');",
  'void d.getTime(); // implementation: a member of a local that holds a changed return',
  "void dateOf('x').getTime(); // implementation: a member of the set's helper around the node",
  "void new World().isoOf('x')!.getTime(); // implementation: a member of a method around the node",
  "function makeEntry(): StoredResponse {\n  return { url: 'u', fetchedAt: 1, etag: 'x' }; // implementation: a field the change adds, under a return type\n}",
  "async function makeLater(): Promise<MetResponse> {\n  return { statusCode: 200, etag: 'e' }; // implementation: a field the change adds, under a promise\n}",
  "const f2 = fn(async (): Promise<MetResponse> => ({ statusCode: 200, etag: 'e' })); // implementation: a field under the return type of a callback",
  "const f3 = fn<() => MetResponse>((): MetResponse => ({ statusCode: 200, etag: 'e' })); // implementation: a field under a return type, inside a function type's argument",
  'const cache = new EtagCache(); void cache.read(); // implementation: a method the class does not have yet',
  'void standard().length; // implementation: a member of the default export\\\'s changed return',
  "void store.brandNew(1); // implementation: a name the module does not export yet, through its namespace",
  "const shape: StoredResponse<number> = { url: 'u', fetchedAt: 1 }; // implementation: a type the change makes generic",
  'const fresh: NewShape = 1;',
  "const kind: Kinds.New = 1; // implementation: a type the module's namespace does not have yet",
  "const dyn = await import('../../../nodes/Thing/store.ts'); void dyn.alsoNew(); // implementation: a name through a dynamic import",
  "const typed: import('../../../nodes/Thing/store.ts').NotYet = 1; // implementation: a type through an import type",
  'void later(); void fromStar(); void renamed(); // implementation: names re-exported by the set\\\'s own helper',
  "const alerts = await pollAlerts(); void alerts.filter((a) => a.level === 'red'); // implementation: a callback handed to a value of code not written yet",
  'new Poller().kept().forEach(({ id }) => { void id; }); // implementation: a pattern in a callback handed to such a value',
  'const fetcher: Fetcher = async (url) => url; // implementation: a function typed by a type not written yet',
  "const { createRequester } = await import('../../../nodes/Thing/feed.ts'); void createRequester({ fetch: async (url) => url }); // implementation: a callback inside an object handed to a dynamic import's value",
  'const mocked = fn<typeof pollAlerts>((x) => x); // implementation: a callback typed by a function not written yet',
  'const seen = []; // own: an array of no type, read in a function, whatever it holds',
  'for (const alert of await fetchAlerts()) seen.push(alert);',
  'void (() => seen); // own: the same array read in a function',
  'const kept = []; for (const alert of await fetchAlerts()) kept.push(alert); void kept.length;',
  'function untyped(x) { return x; } // own: a parameter of no type, beside no value of the node',
  "void JSON.parse('[]').map((a) => a); // own: a callback handed to a library's own `any`",
  'const ids = Array.from(await pollAlerts(), (x) => x.id); // implementation: an element `Array.from` makes `unknown` of a value not written yet',
  'const feed = makeFeed();',
  'const vals = Object.values(feed.byId).map((x) => x.id); // implementation: the same through `Object.values`',
  'const pairs = Object.entries(feed.record).map(([k, v]) => k + v.id); // implementation: the same through `Object.entries`',
  'const lengths = [...new Set(feed.ids)].map((x) => x.length); // implementation: the same through `new Set`',
  "const fromMap = new Map(feed.pairs).get('a')?.id; // own: a known gap of D-108, a member of `{}` from a `Map` of a value not written yet",
  "const u: unknown = JSON.parse('1'); void u.id; // own: a value of type `unknown` that no code of the node gives",
  'void Array.from(await pollAlerts())[0].id; // implementation: a member of an element `Array.from` makes `unknown`, read without a name',
  'void Object.values(feed.byId)[0].id; // implementation: the same through `Object.values`',
  'void [...new Set(feed.ids)][0].length; // implementation: the same through `new Set`',
  'void Object.entries(feed.byId)[0][1].id; // implementation: the same through `Object.entries`',
  'void Object.values(feed.byId).find(() => true)?.id; // own: a known gap of D-108, a member of `{}` after `?.` on such an element',
  'const spy = fn((x: unknown) => x); void spy.mock.calls[0][0].id; // own: a member of a value the set declares `unknown`, read without a name',
  'void feed.pages()[Symbol.asyncIterator]; void (null as unknown as Iterator<number> | AsyncIterator<number> | null);',
  'for (const row of feed.rows()) void row.cells.map((cell) => cell.value); // implementation: a callback inside a loop over a value not written yet, beside a use of `Symbol`',
  'const __RunnerValue = 1; void __RunnerValue;',
  'void untyped; void fetcher; void mocked; void ids; void vals; void pairs; void lengths; void fromMap;',
  "After((s: State) => { void s.entry; }); // own: a hook that returns no promise, whatever the node's types",
  "expect(state.entry).toBeFancy(); // own: a member a library does not have, on a value of the node",
  'void makeEntry; void makeLater; void f2; void f3; void shape; void fresh; void kind; void typed; void d;',
  '',
].join('\n');
const SET_C_SUPPORT: Record<string, string> = {
  'test/acceptance/ROA-1/helper.mts': "export { later } from '../../../nodes/Thing/later.ts';\n",
  'test/acceptance/ROA-1/stars.mts': "export * from '../../../nodes/Thing/stars.ts';\nexport { storedEntries as renamed } from '../../../nodes/Thing/store.ts';\n",
};

/** The expectation each case's comment gives, by line. */
function expected(source: string): Map<number, boolean> {
  const out = new Map<number, boolean>();
  source.split('\n').forEach((line, i) => {
    if (/ \/\/ own:/.test(line)) out.set(i + 1, true);
    if (/ \/\/ implementation:/.test(line)) out.set(i + 1, false);
  });
  return out;
}

describe('which type errors in a set are its own (D-108)', () => {
  it('counts an error as the set\'s own unless the implementation still to be written can explain it', () => {
    const sets: Record<string, string> = { ...REPO, 'test/acceptance/ROA-1/b.steps.mts': SET_B, 'test/acceptance/ROA-1/c.steps.mts': SET_C, ...SET_C_SUPPORT };
    const root = project(sets);
    const report = typecheckSet(ts, root, 'ROA-1', 200, 500);
    const files = ['test/acceptance/ROA-1/a.steps.mts', 'test/acceptance/ROA-1/b.steps.mts', 'test/acceptance/ROA-1/c.steps.mts'];
    const want = new Map<string, boolean>(files.flatMap((f) => [...expected(sets[f] ?? '').entries()].map(([line, own]) => [`${f}:${String(line)}`, own] as const)));
    const got = new Map<string, boolean>();
    for (const e of report.listed) {
      const at = `${e.file}:${String(e.line)}`;
      // Every error on a line has the answer the line's comment gives.
      // A line without a case, such as an import of a name not written yet, and the helpers that only re-export from modules
      // not written yet, have no error of their own.
      assert.equal(want.get(at) ?? false, e.own, `${at} TS${String(e.code)} ${e.message}`);
      got.set(at, e.own);
    }
    // And every case has an error.
    assert.deepEqual([...want.keys()].filter((k) => !got.has(k)), []);
    assert.equal(report.project, 'tsconfig.typecheck.json');
    assert.equal(report.set_files, 5);
    assert.equal(report.own, report.listed.filter((e) => e.own).length);
    // The other set's error is outside and judges nothing here.
    assert.deepEqual([report.outside, report.raised], [1, 0]);
    // The set's own come first, each with a plain message on one line.
    assert.deepEqual(report.listed.map((e) => e.own), [...report.listed.map((e) => e.own)].sort((a, b) => Number(b) - Number(a)));
    for (const e of report.listed) assert.ok(!e.message.includes('\n') && (files.includes(e.file) || e.file.endsWith('helper.mts') || e.file.endsWith('stars.mts')));
  });

  it('counts a name declared and never read as the set\'s own, never as an error of the configuration', () => {
    const parsed = JSON.parse(TSCONFIG) as { compilerOptions: Record<string, unknown> };
    const root = project({
      ...REPO,
      'tsconfig.typecheck.json': JSON.stringify({ ...parsed, compilerOptions: { ...parsed.compilerOptions, noUnusedLocals: true, noUnusedParameters: true } }),
      'test/acceptance/ROA-1/a.steps.mts': "import { storedEntries } from '../../../nodes/Thing/store.ts';\nconst unusedLocal = storedEntries({});\n",
    });
    const report = typecheckSet(ts, root, 'ROA-1', 200, 500);
    assert.equal(report.problem, null);
    assert.deepEqual(report.listed.map((e) => [e.line, e.code, e.own]), [[2, 6133, true]]);
  });

  it('passes a set whose only errors are modules and names the implementation does not have yet, as at ROA-6 to ROA-10', () => {
    const root = project({
      ...REPO,
      'test/acceptance/ROA-1/a.steps.mts': "import { trigger } from '../../../nodes/Thing/trigger.ts';\nimport { makeMore } from '../../../nodes/Thing/impl.ts';\nvoid trigger; void makeMore;\n",
    });
    const report = typecheckSet(ts, root, 'ROA-1', 200, 500);
    assert.deepEqual([report.errors, report.own], [2, 0]);
  });

  it('flags the fault of ROA-33: a hook whose function returns nothing where the library asks for a promise', () => {
    const root = project({ ...REPO, 'test/acceptance/ROA-1/a.steps.mts': "import { After } from 'hooks';\nAfter((state: unknown) => {\n  void state;\n});\n" });
    const report = typecheckSet(ts, root, 'ROA-1', 200, 500);
    assert.deepEqual(report.listed.map((e) => [e.line, e.column, e.code, e.own]), [[2, 7, 2345, true]]);
  });

  it('reads tsconfig.json when there is no tsconfig.typecheck.json, and checks nothing without either', () => {
    const { 'tsconfig.typecheck.json': config, ...rest } = REPO;
    const root = project({ ...rest, 'tsconfig.json': config ?? '' });
    assert.equal(typecheckSet(ts, root, 'ROA-1', 200, 500).project, 'tsconfig.json');
    const bare = project(rest);
    assert.deepEqual(typecheckSet(ts, bare, 'ROA-1', 200, 500), NOTHING);
  });

  it('lists at most the number it is given, the set\'s own first, and cuts a long message', () => {
    const report = typecheckSet(ts, project(REPO), 'ROA-1', 2, 30);
    assert.equal(report.listed.length, 2);
    assert.ok(report.listed.every((e) => e.own && e.message.length <= 30 && e.message.endsWith('...')));
  });
});

describe('a type check that cannot judge the set gives no verdict (D-108)', () => {
  const SET = "import { make } from '../../../nodes/Thing/impl.ts';\nmake(1);\n";
  const base = { ...REPO, 'test/acceptance/ROA-1/a.steps.mts': SET };
  const config = (over: Record<string, unknown>, extra: Record<string, unknown> = {}): string => {
    const parsed = JSON.parse(TSCONFIG) as { compilerOptions: Record<string, unknown> };
    return JSON.stringify({ ...parsed, ...extra, compilerOptions: { ...parsed.compilerOptions, ...over } });
  };

  it('gives a problem for a project file that is not JSON, that names a file or an option that is not there, or a bad option', () => {
    const cases: Record<string, string> = {
      'not JSON': '{ "compilerOptions": ',
      'JSON cut short before its last brace': '{ "compilerOptions": { "strict": true, "noEmit": true, "module": "preserve", "moduleResolution": "bundler", "allowImportingTsExtensions": true, "types": [] }, "include": ["nodes/**/*", "test/**/*"] ',
      'a base that is not there': config({}, { extends: './missing.json' }),
      'an option that is not there': config({ noSuchOption: true }),
      'a value an option does not take': config({ module: 'bogus' }),
    };
    for (const [name, text] of Object.entries(cases)) {
      const report = typecheckSet(ts, project({ ...base, 'tsconfig.typecheck.json': text }), 'ROA-1', 200, 500);
      assert.equal(report.problem, 'config_errors', name + ': ' + JSON.stringify(report));
    }
  });

  it('gives a problem for an error that an option causes in every file, never one of the set\'s own', () => {
    // Without allowImportingTsExtensions, each import of a .ts file is TS5097, in the set and outside it alike.
    const report = typecheckSet(ts, project({ ...base, 'tsconfig.typecheck.json': config({ allowImportingTsExtensions: false }) }), 'ROA-1', 200, 500);
    assert.deepEqual([report.problem, report.own], ['config_errors', 0]);
  });

  it('gives a problem when the project does not hold every file of the set', () => {
    const none = typecheckSet(ts, project({ ...base, 'tsconfig.typecheck.json': config({}, { include: ['nodes/**/*'] }) }), 'ROA-1', 200, 500);
    assert.deepEqual([none.problem, none.set_files], ['set_not_in_project', 0]);
    const some = typecheckSet(ts, project({ ...base, 'tsconfig.typecheck.json': config({}, { include: ['nodes/**/*', 'test/**/*.mts'] }), 'test/acceptance/ROA-1/b.test.ts': 'export {};\n' }), 'ROA-1', 200, 500);
    assert.deepEqual([some.problem, some.set_files], ['set_not_in_project', 1]);
    // A set without a TypeScript file, only a feature, is held as it is.
    const { 'test/acceptance/ROA-1/a.steps.mts': _, ...noTs } = base;
    void _;
    const features = typecheckSet(ts, project({ ...noTs, 'test/acceptance/ROA-1/a.feature': 'Feature: x\n' }), 'ROA-1', 200, 500);
    assert.deepEqual([features.problem, features.set_files], [null, 0]);
  });
});

describe('errors the set raises outside its own files (D-108)', () => {
  const OUTSIDE = "import { After } from 'hooks';\nAfter(async () => {});\n";

  it('counts an error elsewhere that is there only with the set, such as a library the set declares again', () => {
    const report = typecheckSet(ts, project({
      ...REPO,
      'test/other.mts': OUTSIDE,
      'test/acceptance/ROA-1/a.steps.mts': "import { make } from '../../../nodes/Thing/impl.ts';\nmake(1);\n",
      'test/acceptance/ROA-1/hooks.d.ts': "declare module 'hooks' {\n  export const unrelated: number;\n}\n",
    }), 'ROA-1', 200, 500);
    assert.deepEqual([report.own, report.raised, report.outside], [0, 1, 2], JSON.stringify(report));
    assert.deepEqual(report.raised_listed.map((e) => [e.file, e.line, e.code]), [['test/other.mts', 1, 2305]]);
  });

  it('raises nothing for errors elsewhere that are there without the set too', () => {
    const report = typecheckSet(ts, project({ ...REPO, 'test/other.mts': OUTSIDE, 'test/acceptance/ROA-1/a.steps.mts': "import { make } from '../../../nodes/Thing/impl.ts';\nmake(1);\n" }), 'ROA-1', 200, 500);
    assert.deepEqual([report.raised, report.outside, report.raised_listed], [0, 1, []]);
  });
});

describe('the script the runner mounts into a verify container', () => {
  /** The script, run here with the repository at root in place of /workspace. */
  function run(root: string, key: string): { code: number | null; stdout: string } {
    const file = path.join(root, '..', `${path.basename(root)}-typecheck.mjs`);
    writeFileSync(file, typecheckScript(key).replaceAll("'/workspace", `'${root}`));
    dirs.push(file);
    const r = spawnSync(process.execPath, [file], { cwd: root, encoding: 'utf8' });
    return { code: r.status, stdout: r.stdout };
  }

  it('runs on its own with the repository\'s compiler and prints the report as one line after the mark', () => {
    const root = project(REPO);
    symlinkSync(TYPESCRIPT, path.join(root, 'node_modules', 'typescript'));
    const r = run(root, 'ROA-1');
    assert.equal(r.code, 0, r.stdout);
    const read = readTypecheck(r.code, false, r.stdout, 'ROA-1');
    assert.equal(read.kind, 'checked', JSON.stringify(read));
    assert.deepEqual(read.kind === 'checked' ? read.report : null, typecheckSet(ts, root, 'ROA-1', 200, 500));
  });

  it('reports no project for a repository without the typescript package', () => {
    const r = run(project(REPO), 'ROA-1');
    assert.deepEqual(readTypecheck(r.code, false, r.stdout, 'ROA-1'), { kind: 'checked', report: NOTHING });
  });

  it('gives no verdict on a problem of the project, which the runner reads as a check that could not be made', () => {
    const root = project({ ...REPO, 'tsconfig.typecheck.json': '{ "compilerOptions": ' });
    symlinkSync(TYPESCRIPT, path.join(root, 'node_modules', 'typescript'));
    const r = run(root, 'ROA-1');
    assert.deepEqual(readTypecheck(r.code, false, r.stdout, 'ROA-1'), { kind: 'unavailable', error: 'config_errors' });
  });

  it('is made only for an issue key', () => {
    assert.throws(() => typecheckScript("ROA-1'); process.exit(0); ('"), /not an issue key/);
    assert.match(typecheckScript('ROA-1'), /"ROA-1"/);
  });
});

describe('the report as the runner reads it', () => {
  const report = (over: Partial<TypecheckReport> = {}): TypecheckReport => ({
    project: 'tsconfig.typecheck.json',
    problem: null,
    raised: 0,
    raised_listed: [],
    set_files: 1,
    errors: 1,
    own: 1,
    outside: 0,
    listed: [{ file: 'test/acceptance/ROA-1/a.mts', line: 2, column: 7, code: 2345, message: 'Type void is not assignable.', own: true }],
    ...over,
  });
  const out = (r: unknown): string => `some line\n${TYPECHECK_MARK}${JSON.stringify(r)}\n`;

  it('takes one line after the mark, from a script that exited with 0', () => {
    assert.deepEqual(readTypecheck(0, false, out(report()), 'ROA-1'), { kind: 'checked', report: report() });
  });

  it('gives no report for a time-out, a cut output, another exit code, no line or two', () => {
    assert.deepEqual(readTypecheck(0, true, out(report()), 'ROA-1'), { kind: 'unavailable', error: 'timed_out' });
    assert.deepEqual(readTypecheck(0, false, null, 'ROA-1'), { kind: 'unavailable', error: 'output_too_large' });
    assert.deepEqual(readTypecheck(1, false, out(report()), 'ROA-1'), { kind: 'unavailable', error: 'failed' });
    assert.deepEqual(readTypecheck(0, false, 'nothing\n', 'ROA-1'), { kind: 'unavailable', error: 'no_report' });
    assert.deepEqual(readTypecheck(0, false, out(report()) + out(report()), 'ROA-1'), { kind: 'unavailable', error: 'no_report' });
    assert.deepEqual(readTypecheck(0, false, `${TYPECHECK_MARK}{not json\n`, 'ROA-1'), { kind: 'unavailable', error: 'report_unreadable' });
  });

  it('refuses an error outside the set\'s own directory, a path that is not plain, and counts that do not add up', () => {
    const bad: unknown[] = [
      report({ listed: [{ ...report().listed[0]!, file: 'test/acceptance/ROA-2/a.mts' }] }),
      report({ listed: [{ ...report().listed[0]!, file: 'test/acceptance/ROA-1/../ROA-2/a.mts' }] }),
      report({ listed: [{ ...report().listed[0]!, file: 'test/acceptance/ROA-1/a\u0007.mts' }] }),
      report({ own: 0 }),
      report({ own: 2, errors: 1 }),
      report({ project: '../x' }),
      { ...report(), set_files: -1 },
      { ...report(), listed: [{ ...report().listed[0]!, own: 'yes' }] },
      { ...report(), problem: 'something_else' },
      report({ raised: 2, outside: 1 }),
      report({ outside: 1, raised: 0, raised_listed: [{ file: 'test/other.mts', line: 1, column: 1, code: 2305, message: 'm' }] }),
      report({ outside: 1, raised: 1, raised_listed: [{ file: 'test/acceptance/ROA-1/a.mts', line: 1, column: 1, code: 2305, message: 'm' }] }),
      report({ outside: 1, raised: 1, raised_listed: [{ file: '/etc/x', line: 1, column: 1, code: 2305, message: 'm' }] }),
      { ...report(), raised_listed: undefined },
    ];
    for (const r of bad) assert.deepEqual(readTypecheck(0, false, out(r), 'ROA-1'), { kind: 'unavailable', error: 'report_unreadable' }, JSON.stringify(r));
  });

  it('gives the problem the script named as the reason the check could not be made, and counts nothing', () => {
    assert.deepEqual(readTypecheck(0, false, out(report({ problem: 'config_errors' })), 'ROA-1'), { kind: 'unavailable', error: 'config_errors' });
    assert.deepEqual(readTypecheck(0, false, out(report({ problem: 'set_not_in_project' })), 'ROA-1'), { kind: 'unavailable', error: 'set_not_in_project' });
  });

  it('takes errors raised outside the set, at a plain path outside it', () => {
    const r = report({ outside: 2, raised: 1, raised_listed: [{ file: 'test/other.mts', line: 1, column: 10, code: 2305, message: 'm' }] });
    assert.deepEqual(readTypecheck(0, false, out(r), 'ROA-1'), { kind: 'checked', report: r });
  });

  it('makes a message one plain line', () => {
    const r = readTypecheck(0, false, out(report({ listed: [{ ...report().listed[0]!, message: 'a\nb\u{202E}c\u{2028}d' }] })), 'ROA-1');
    assert.equal(r.kind === 'checked' ? r.report.listed[0]?.message : null, 'a b c d');
  });
});

describe('what the planner is told of its type errors', () => {
  const e = (n: number, own: boolean) => ({ file: 'test/acceptance/ROA-1/a.mts', line: n, column: 1, code: 2345, message: `Error ${String(n)}.`, own });

  it('names only the set\'s own errors, with the project file, and nothing when there are none', () => {
    const lines = typeErrorLines({ ...NOTHING, project: 'tsconfig.typecheck.json', set_files: 1, errors: 2, own: 1, listed: [e(3, true), e(4, false)] });
    assert.deepEqual(lines, [
      '- The type check of `tsconfig.typecheck.json` found 1 error in your test files that code still to be written under `nodes/` or `credentials/` cannot explain. Mend them in the test files and commit:',
      '  - `test/acceptance/ROA-1/a.mts` line 3, column 1: TS2345 Error 3.',
    ]);
    assert.deepEqual(typeErrorLines({ ...NOTHING, project: 'tsconfig.json', set_files: 1, errors: 1, own: 0, listed: [e(4, false)] }), []);
  });

  it('names at most 20 and says how many more there are', () => {
    const listed = Array.from({ length: 30 }, (_, i) => e(i + 1, true));
    const lines = typeErrorLines({ ...NOTHING, project: 'tsconfig.json', set_files: 1, errors: 30, own: 30, listed });
    assert.equal(lines.length, 22);
    assert.equal(lines.at(-1), '  - And 10 more.');
  });

  it('names the errors the set raised in other files, and how many more there are', () => {
    const raised = { file: 'test/other.mts', line: 1, column: 10, code: 2305, message: "Module 'hooks' has no exported member 'After'." };
    assert.deepEqual(typeErrorLines({ ...NOTHING, project: 'tsconfig.json', set_files: 1, outside: 7, raised: 7, raised_listed: [raised] }), [
      '- With your test files, the type check of `tsconfig.json` finds 7 errors in other files of the repository that it does not find without them. Change your test files so that they declare nothing the rest of the repository clashes with, and commit:',
      "  - `test/other.mts` line 1, column 10: TS2305 Module 'hooks' has no exported member 'After'.",
      '  - And 6 more.',
    ]);
  });
});
