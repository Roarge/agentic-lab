// The merge of the default branch into a workspace's ref (D-063): the
// append-only rule, the conflict marks, git's account of a merge, and the
// merge itself on repositories built from objects alone.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { deflateSync } from 'node:zlib';

import { loadConfig } from '../src/config.js';
import { ATTRIBUTE_RESET, GitError, gitProgram } from '../src/git.js';
import type { LogValue } from '../src/log.js';
import {
  appendBoth,
  checkFailed,
  CONFLICT_REF,
  DEFAULT_MARKER_SIZE,
  DEFAULT_MERGE_READ_BYTES,
  lineCount,
  markerSizeFor,
  markLines,
  MAX_CHANGED_PATHS,
  MAX_CHANGES_OUTPUT,
  MAX_CONFLICTS,
  MAX_MARKER_SIZE,
  MERGE_MAX_FILE_BYTES,
  MERGE_REFUSALS,
  SETTLE_MAX_FILE_BYTES,
  mergeAttributes,
  mergeDefault,
  type MergeInput,
  type MergeOutcome,
  mergedTreeProblem,
  MergeRefused,
  parseMergeTree,
  pathRefusedInConflict,
  refusalOfType,
  settledMarkLines,
  settleFindings,
  shownLines,
  splitLines,
} from '../src/merge.js';
import { byteTree, commitOf, type Files, PLAIN_ENV, plumb, type Plumb } from './plumbing.js';

const roots: string[] = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function temp(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'runner-merge-'));
  roots.push(d);
  return d;
}

const MERGER = { name: 'Merge Fixture', email: 'merge@example.invalid' };
const B = (s: string): Buffer => Buffer.from(s);
const text = (b: Buffer | null): string | null => (b === null ? null : b.toString('utf8'));
/** A path of 2,806 bytes in directories of 200 characters, which a file system takes. */
const LONG = `${Array.from({ length: 14 }, () => 'n'.repeat(200)).join('/')}/f.txt`;

// ------------------------------------------------------------- lines and marks

describe('lines and conflict marks', () => {
  it('split a file into lines that keep their line feeds, the last one without when the file has none', () => {
    assert.deepEqual(splitLines(B('a\nb\r\n\nc')).map(String), ['a\n', 'b\r\n', '\n', 'c']);
    assert.deepEqual(splitLines(B('')), []);
    assert.deepEqual(splitLines(B('\n')).map(String), ['\n']);
  });

  it('choose marks one longer than the longest run of a mark character that starts a line, and at least seven', () => {
    assert.equal(markerSizeFor([B('plain\ntext\n')]), DEFAULT_MARKER_SIZE);
    assert.equal(markerSizeFor([B('Title\n======\n')]), DEFAULT_MARKER_SIZE);
    assert.equal(markerSizeFor([B('Title\n=======\n')]), 8);
    assert.equal(markerSizeFor([B('x\n'), B('<<<<<<<<<< not a mark\n')]), 11);
    assert.equal(markerSizeFor([B('|||||||||||||\n')]), 14);
    // Only a run of one character at the start of a line counts.
    assert.equal(markerSizeFor([B('a =========== b\n'), B(' >>>>>>>>>>>\n'), B('<=<=<=<=<=<=<=<=\n')]), DEFAULT_MARKER_SIZE);
  });

  it('choose the mark length from the lines of every version as an editor shows them as well as as git reads them', () => {
    // After a carriage return on its own, a zero-width space or a byte order mark.
    assert.equal(markerSizeFor([B('a\r<<<<<<<<<< x\n')]), 11);
    assert.equal(markerSizeFor([B('\u200B>>>>>>>>>\n')]), 10);
    assert.equal(markerSizeFor([B('x\n\uFEFF=======\n')]), 8);
  });

  it('read a line of a settled file that starts with marker_size or more as a mark, whatever the versions hold', () => {
    const marks = settledMarkLines;
    const version = B('<<<<<<<< held by a version\n=======\n');
    assert.deepEqual(marks(B('<<<<<<<< held by a version\n=======\n'), [version], 8), [1]);
    assert.deepEqual(marks(B('<<<<<<<< held by a version\n=======\n'), [version], 9), []);
  });

  it('read a line of a settled file as a mark from seven of one mark character on, as an editor shows it, unless a version held it', () => {
    const versions = [B('Title\r\n=======\r\n'), B('<<<<<<<< kept from the ref\n')];
    const file = B(
      [
        'Title\n',
        // In a version, which ends its lines with a carriage return and a line feed.
        '=======\n',
        '<<<<<<<< kept from the ref\n',
        '====== six\n',
        '>>>>>>> seven\n',
        // A carriage return on its own ends a line, so this is two.
        'a\r|||||||\n',
        // A byte order mark, a zero-width space, a word joiner and a soft hyphen show as nothing.
        '\uFEFF<<<<<<<\n',
        '\u200B\u2060\u00AD=======\n',
        // Not at the start of what is shown, and a letter that shows.
        'x<<<<<<<\n',
        '\u00E9>>>>>>>\n',
        // The same as a version's line but for a character that shows as nothing.
        '\u200B=======\n',
        '<<<<<<<',
      ].join(''),
    );
    assert.deepEqual(settledMarkLines(file, versions, 9), [5, 7, 8, 9, 12, 13]);
    assert.deepEqual(shownLines(B('a\rb\r\nc\nd')).map(String), ['a\r', 'b\r\n', 'c\n', 'd']);
  });

  it('remove every default-ignorable character from a line before counting its run, and end a line at the breaks of Unicode, a form feed and a vertical tab', () => {
    const versions = ['a\n', 'a\nref\n', 'a\nmain\n'].map(B);
    const cases: [string, number[]][] = [
      ['<<<<\u200b<<<< 1234\nx\n====\u200b====\ny\n>>>>\u200b>>>> 5678\n', [1, 3, 5]],
      ['<<<<\u00ad<<<< 1234\n', [1]],
      ['<\u2060<<<<<<< 1234\n', [1]],
      ['====\u034f====\n', [1]],
      ['\ufeff<<<<<<<< 1234\n', [1]],
      ['text\u2028<<<<<<<< 1234\n', [2]],
      ['text\u2029<<<<<<<< 1234\n', [2]],
      ['text\u0085<<<<<<<< 1234\n', [2]],
      ['\f<<<<<<<< 1234\n', [2]],
      ['x\v<<<<<<<< 1234\n', [2]],
      ['x\r<<<<<<<< 1234\n', [2]],
    ];
    for (const [t, lines] of cases) assert.deepEqual(settledMarkLines(B(t), versions, 8), lines, JSON.stringify(t));
    // A run of six with a hidden character inside is still six.
    assert.deepEqual(settledMarkLines(B('===\u200b===\n'), versions, 8), []);
    // A version's own line of that kind makes the marks longer than its run.
    assert.equal(markerSizeFor([B('==\u200b=====\n')]), 8);
    assert.equal(markerSizeFor([B('x\u2028========\n')]), 9);
    assert.equal(markerSizeFor([B('x\f=========\n')]), 10);
    assert.deepEqual(shownLines(B('a\u2028b\u2029c\u0085d\fe\vf\n')).map(String), ['a\u2028', 'b\u2029', 'c\u0085', 'd\f', 'e\v', 'f\n']);
  });

  it('read a line as a mark when it starts with at least the mark length of one mark character', () => {
    const file = B('a\n<<<<<<<< ours\n=======\n========\n||||||||\n>>>>>>>>> extra\n >>>>>>>>\n=-=-=-=-=-\n');
    assert.deepEqual(markLines(file, 8), [2, 4, 5, 6]);
    assert.deepEqual(markLines(file, 7), [2, 3, 4, 5, 6]);
    assert.deepEqual(markLines(B('no line feed at the end\n>>>>>>>>'), 8), [2]);
  });
});

// ------------------------------------------------------------- the rule

/** The rule's result found by trying every place, or null when no place holds both insertions. */
function bruteForce(base: string[], ref: string[], def: string[]): string[] | null {
  const results = new Set<string>();
  for (let k = 0; k <= base.length; k++) {
    const o = ref.slice(k, k + ref.length - base.length);
    const t = def.slice(k, k + def.length - base.length);
    const join = (ins: string[]): string => JSON.stringify([...base.slice(0, k), ...ins, ...base.slice(k)]);
    if (ref.length < base.length || def.length < base.length) return null;
    // Runs that share a line are left in conflict.
    if (join(o) === JSON.stringify(ref) && join(t) === JSON.stringify(def) && !o.some((x) => t.includes(x))) results.add(join([...t, ...o]));
  }
  // Every place that holds gives the same result.
  assert.ok(results.size <= 1, `${JSON.stringify({ base, ref, def })} gives ${String(results.size)} results`);
  const [only] = results;
  return only === undefined ? null : (JSON.parse(only) as string[]);
}

function sequences(alphabet: string[], length: number): string[][] {
  if (length === 0) return [[]];
  return sequences(alphabet, length - 1).flatMap((s) => alphabet.map((a) => [...s, a]));
}

const lines = (xs: string[]): Buffer => B(xs.map((x) => `${x}\n`).join(''));

describe('the append-only rule', () => {
  it('keeps both insertions at the same place, the default branch\'s lines first', () => {
    const base = B('# Changes\n\n## Unreleased\n- older\n\n## 1.0\n- first\n');
    const ref = B('# Changes\n\n## Unreleased\n- from the ref\n- older\n\n## 1.0\n- first\n');
    const def = B('# Changes\n\n## Unreleased\n- from the default branch\n- and another\n- older\n\n## 1.0\n- first\n');
    assert.equal(text(appendBoth(base, ref, def)), '# Changes\n\n## Unreleased\n- from the default branch\n- and another\n- from the ref\n- older\n\n## 1.0\n- first\n');
  });

  it('leaves the file in conflict when the two runs share a line that holds more than whitespace, with or without its line ending', () => {
    // Both sides inserted r, and the default branch d after it.
    assert.equal(appendBoth(B('a\n'), B('a\nr\n'), B('a\nr\nd\n')), null);
    // The same two lines in another order.
    assert.equal(appendBoth(B('a\n'), B('a\nx\ny\n'), B('a\ny\nx\n')), null);
    // A line that ends the file without a line feed, and one that ends with a carriage return.
    assert.equal(appendBoth(B('a\n'), B('a\nr'), B('a\nr\nd\n')), null);
    assert.equal(appendBoth(B('a\n'), B('a\nr\r\n'), B('a\nd\nr\n')), null);
    // A shared line beside a shared blank line.
    assert.equal(appendBoth(B('a\n'), B('a\n\nr\n'), B('a\n\nr\n')), null);
  });

  it('keeps both runs when the only lines they share are blank or hold only whitespace', () => {
    // Two sections, each with the blank line that sets it off.
    const base = B('# Changes\n\n## 1.0\n- first\n');
    const ref = B('# Changes\n\n## 1.2\n- from the ref\n\n## 1.0\n- first\n');
    const def = B('# Changes\n\n## 1.1\n- from the default branch\n\n## 1.0\n- first\n');
    assert.equal(text(appendBoth(base, ref, def)), '# Changes\n\n## 1.1\n- from the default branch\n\n## 1.2\n- from the ref\n\n## 1.0\n- first\n');
    // Lines of spaces, of a tab, with a carriage return, and of a no-break space.
    assert.equal(text(appendBoth(B('a\n'), B('a\n  \nr\n\t\n'), B('a\n\t\nd\n  \r\n'))), 'a\n\t\nd\n  \r\n  \nr\n\t\n');
    assert.equal(text(appendBoth(B('a\n'), B('a\n\u00A0\nr\n'), B('a\n\u00A0\nd\n'))), 'a\n\u00A0\nd\n\u00A0\nr\n');
  });

  it('keeps both when each side appends at the end, and when the base is empty', () => {
    assert.equal(text(appendBoth(B('a\n'), B('a\nr\n'), B('a\nd\n'))), 'a\nd\nr\n');
    assert.equal(text(appendBoth(B(''), B('r\n'), B('d\n'))), 'd\nr\n');
  });

  it('refuses whenever a side did more than insert one run of lines at one place', () => {
    const base = B('a\nb\nc\n');
    // A line changed, a line deleted, two runs on one side, and runs at different places.
    assert.equal(appendBoth(base, B('a\nB\nc\nr\n'), B('a\nb\nc\nd\n')), null);
    assert.equal(appendBoth(base, B('a\nc\nr\n'), B('a\nb\nc\nd\n')), null);
    assert.equal(appendBoth(base, B('r\na\nb\nc\nr\n'), B('a\nb\nc\nd\n')), null);
    assert.equal(appendBoth(base, B('a\nr\nb\nc\n'), B('a\nb\nd\nc\n')), null);
  });

  it('refuses a result that would join two lines, which only a last line without a line feed causes', () => {
    assert.equal(appendBoth(B('a\n'), B('a\nr\n'), B('a\nd')), null);
    // The ref's run last without a line feed is kept as it is.
    assert.equal(text(appendBoth(B('a\n'), B('a\nr'), B('a\nd\n'))), 'a\nd\nr');
  });

  it('agrees with a search of every place, on every small case, in both directions', () => {
    let held = 0;
    let refused = 0;
    for (let n = 0; n <= 3; n++) {
      for (const base of sequences(['a', 'b'], n)) {
        const sides: string[][] = [];
        for (let m = n; m <= n + (n < 3 ? 2 : 1); m++) sides.push(...sequences(['a', 'b', 'c'], m));
        // Sides shorter than the base are refused at once.
        if (n > 0) sides.push(base.slice(1));
        for (const ref of sides) {
          for (const def of sides) {
            const expected = bruteForce(base, ref, def);
            const got = appendBoth(lines(base), lines(ref), lines(def));
            assert.deepEqual(text(got), expected === null ? null : expected.map((x) => `${x}\n`).join(''), JSON.stringify({ base, ref, def }));
            if (expected === null) refused++;
            else held++;
          }
        }
      }
    }
    assert.ok(held > 1000 && refused > 1000, `${String(held)} held, ${String(refused)} refused`);
  });

  it('holds every line of both sides exactly once and in order, which a search finds again', () => {
    const base = ['x', 'y', 'x', 'y'];
    const ref = ['x', 'y', 'r1', 'r2', 'x', 'y'];
    const def = ['x', 'y', 'x', 'y', 'd1'];
    // The ref inserts after line 2, the default branch after line 4: not the same place.
    assert.equal(appendBoth(lines(base), lines(ref), lines(def)), null);
    const def2 = ['x', 'y', 'd1', 'x', 'y'];
    const got = text(appendBoth(lines(base), lines(ref), lines(def2)))?.split('\n').slice(0, -1);
    assert.deepEqual(got, ['x', 'y', 'd1', 'r1', 'r2', 'x', 'y']);
  });
});

// ------------------------------------------------------------- git's account

describe('git\'s account of a merge', () => {
  const T = 'a'.repeat(40);
  const O = 'b'.repeat(40);

  it('reads a clean merge, and a merge with conflicts and messages', () => {
    assert.deepEqual(parseMergeTree(0, B(`${T}\0`)), { code: 0, tree: T, stages: new Map(), messages: [] });
    const out = B(`${T}\x00100644 ${O} 1\tf.txt\x00100644 ${O} 2\tf.txt\x00100644 ${O} 3\tf.txt\x00\x001\x00f.txt\x00Auto-merging\x00Auto-merging f.txt\n\x001\x00f.txt\x00CONFLICT (contents)\x00CONFLICT (content): Merge conflict in f.txt\n\x00`);
    const parsed = parseMergeTree(1, out);
    assert.deepEqual([...parsed.stages.keys()], ['f.txt']);
    assert.deepEqual(parsed.stages.get('f.txt')?.map((e) => e.stage), [1, 2, 3]);
    assert.deepEqual(parsed.messages, [
      { type: 'Auto-merging', paths: ['f.txt'] },
      { type: 'CONFLICT (contents)', paths: ['f.txt'] },
    ]);
  });

  it('gives no messages when they cannot be read, and refuses output with no tree', () => {
    assert.equal(parseMergeTree(1, B(`${T}\x00100644 ${O} 2\tf\x00\x009\x00f\x00`)).messages, null);
    assert.equal(parseMergeTree(1, B(`${T}\x00100644 ${O} 2\tf\x00\x001\x00f\x00CONFLICT (contents)\x00text`)).messages, null);
    assert.throws(() => parseMergeTree(0, B('not a tree\0')));
    assert.throws(() => parseMergeTree(1, B(`${T}\x00garbage\x00\x00`)));
  });

  it('refuses every kind of conflict but one of content', () => {
    assert.equal(refusalOfType('Auto-merging'), undefined);
    assert.equal(refusalOfType('CONFLICT (contents)'), undefined);
    assert.equal(refusalOfType('CONFLICT (binary)'), 'merge_binary');
    assert.equal(refusalOfType('CONFLICT (submodule not initialized)'), 'merge_submodule');
    for (const t of ['CONFLICT (modify/delete)', 'CONFLICT (rename/rename)', 'CONFLICT (file/directory)', 'CONFLICT (distinct modes)', 'CONFLICT(directory rename collision)', 'CONFLICT (directory rename suggested)', 'CONFLICT (something new)']) {
      assert.equal(refusalOfType(t), 'merge_not_content', t);
    }
  });

  it('sets back every attribute and gives the marks the length the runner chose', () => {
    assert.equal(mergeAttributes(7), ATTRIBUTE_RESET.replace('!conflict-marker-size', 'conflict-marker-size=7'));
    assert.match(mergeAttributes(12), /^\* !text .* !merge conflict-marker-size=12 /);
  });
});

// ------------------------------------------------------------- the merge

interface Built {
  p: Plumb;
  base: string;
  ref: string;
  def: string;
}

/** A clone with a merge base, the ref's head and the default branch's head, checked out at the ref's head. */
/** A tree with one file under depth directories, written as loose objects without a git process for each level. */
function deepTree(p: Plumb, depth: number): string {
  const objects = path.resolve(p.dir, p.git(['rev-parse', '--git-path', 'objects']));
  const write = (type: string, body: Buffer): Buffer => {
    const raw = Buffer.concat([Buffer.from(`${type} ${String(body.length)}\0`), body]);
    const id = createHash('sha1').update(raw).digest();
    const hex = id.toString('hex');
    mkdirSync(path.join(objects, hex.slice(0, 2)), { recursive: true });
    writeFileSync(path.join(objects, hex.slice(0, 2), hex.slice(2)), deflateSync(raw));
    return id;
  };
  let id = write('tree', Buffer.concat([Buffer.from('100644 f\0'), write('blob', Buffer.from('deep\n'))]));
  for (let i = 0; i < depth; i++) id = write('tree', Buffer.concat([Buffer.from('40000 a\0'), id]));
  return id.toString('hex');
}

/** The tree of a commit with a directory d added that holds a tree depth directories deep. */
function withDeep(p: Plumb, commit: string, depth: number): string {
  return p.git(['mktree'], `${p.git(['ls-tree', `${commit}^{tree}`])}\n040000 tree ${deepTree(p, depth)}\td\n`);
}

/** Whether the git on this machine reads both trees to compare them, as the runner's diff-tree must. */
function gitReads(p: Plumb, from: string, to: string): boolean {
  return spawnSync('git', ['diff-tree', '-r', '-z', '--name-only', from, to, '--'], { cwd: p.dir, env: PLAIN_ENV, maxBuffer: 1 << 24 }).status === 0;
}

/**
 * How git fails on a tree it will not read: git 2.43 ends with status 128 and
 * a fatal line on one more than 2,048 directories deep, and git 2.39.5 is
 * ended by SIGSEGV on one of 50,000.
 */
const GIT_FAILURES = [
  { how: "echo 'fatal: exceeded maximum allowed tree depth' >&2\n  exit 128", ending: 'ended with status 128' },
  { how: 'ulimit -c 0\n  kill -SEGV $$', ending: 'was ended by SIGSEGV' },
] as const;

/** Runs work with the shell script body as git, which may pass a command on to git with exec git "$@". */
async function withGit<T>(body: string, work: () => Promise<T>): Promise<T> {
  const file = path.join(temp(), 'git');
  writeFileSync(file, `#!/bin/sh\n${body}`, { mode: 0o755 });
  gitProgram.file = file;
  try {
    return await work();
  } finally {
    gitProgram.file = 'git';
  }
}

/**
 * Runs work with a stand-in for git that passes every command to git but
 * diff-tree, which fails as how says, so that the failure is the same
 * whatever the version of git on the machine.
 */
function withFailingDiffTree<T>(how: string, work: () => Promise<T>): Promise<T> {
  return withFailing('diff-tree', how, work);
}

/** As withFailingDiffTree, for the git command named. */
function withFailing<T>(command: string, how: string, work: () => Promise<T>): Promise<T> {
  const args = 'skip=\ncmd=\nfor a in "$@"; do\n  if [ -n "$skip" ]; then skip=; continue; fi\n  case "$a" in\n    -c) skip=1 ;;\n    -*) ;;\n    *) cmd=$a; break ;;\n  esac\ndone\n';
  return withGit(`${args}if [ "$cmd" = ${command} ]; then\n  ${how}\nfi\nexec git "$@"\n`, work);
}

/** The path, once it is known to lie in a directory a test made under the system's temporary directory. */
function insideTemp(p: string): string {
  const rel = path.relative(tmpdir(), p);
  assert.ok(!rel.startsWith('..') && !path.isAbsolute(rel) && rel.includes(path.sep), `${p} lies outside the tests' temporary directories`);
  return p;
}

/** Merges b and asserts an error of the runner, not a refusal, with what git wrote logged once as merge_git_error. */
async function refusedAsClone(b: Built, name: string): Promise<void> {
  const { log, events } = keptLog();
  const err = await mergeDefault(input(b, { log })).then(
    (o) => o,
    (e: unknown) => e,
  );
  assert.ok(err instanceof GitError && !(err instanceof MergeRefused), `${name}: ${JSON.stringify(err)}`);
  assert.deepEqual(events.map((e) => e.event), ['merge_git_error'], name);
  assert.ok(String(events[0]?.fields['stderr']).trim() !== '', name);
}

/** A log that keeps what it is given. */
function keptLog(): { log: (event: string, fields?: Record<string, LogValue>) => void; events: { event: string; fields: Record<string, LogValue> }[] } {
  const events: { event: string; fields: Record<string, LogValue> }[] = [];
  return { log: (event, fields = {}) => events.push({ event, fields }), events };
}

/** Runs work with git, and gives each git command it ran as a line: the C library's tunables, then the arguments. */
async function recordingGit(work: () => Promise<unknown>): Promise<string[]> {
  const log = path.join(temp(), 'git.log');
  await withGit(`printf '%s\\n' "[$GLIBC_TUNABLES] $*" >> '${log}'\nexec git "$@"\n`, work);
  return readFileSync(log, 'utf8').split('\n').filter((l) => l !== '');
}

function build(baseFiles: Files, refFiles: Files, defFiles: Files): Built {
  const p = plumb(path.join(temp(), 'clone'));
  const base = p.commit(baseFiles, [], 'Base');
  const ref = p.commit(refFiles, [base], 'On the ref');
  const def = p.commit(defFiles, [base], 'On the default branch');
  p.git(['checkout', '-q', '--detach', ref]);
  return { p, base, ref, def };
}

function input(b: Built, over: Partial<MergeInput> = {}): MergeInput {
  return { repo: b.p.dir, ref: 'issue/x', defaultBranch: 'main', refSha: b.ref, defaultSha: b.def, author: MERGER, appendOnly: [], closed: [], maxFileBytes: 1024 * 1024, now: new Date(1_700_000_000_000), ...over };
}

async function refusedAs(b: Built, code: keyof typeof MERGE_REFUSALS, over: Partial<MergeInput> = {}): Promise<MergeRefused> {
  const err = await mergeDefault(input(b, over)).then(
    (o) => o,
    (e: unknown) => e,
  );
  assert.ok(err instanceof MergeRefused, `expected ${code}, got ${JSON.stringify(err)}`);
  assert.equal(err.code, code, err.message);
  assert.equal(err.message, MERGE_REFUSALS[code]);
  // A refusal leaves no ref of the runner's behind.
  assert.equal(b.p.git(['for-each-ref', 'refs/runner/']), '');
  return err;
}

/** git's own merge of the two heads, with none of the runner's settings: the tree and the paths in conflict. */
function gitsOwn(b: Built): { tree: string; conflicted: Set<string> } {
  let out: string;
  try {
    out = b.p.git(['merge-tree', '--write-tree', '-z', '--name-only', b.ref, b.def]);
  } catch (err) {
    out = String((err as { stdout?: string }).stdout ?? '');
  }
  const fields = out.split('\0');
  const conflicted = new Set<string>();
  for (let i = 1; i < fields.length && fields[i] !== ''; i++) conflicted.add(fields[i] ?? '');
  return { tree: fields[0] ?? '', conflicted };
}

/** Each path's mode and object in a tree. */
function entries(p: Plumb, treeish: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const e of p.git(['ls-tree', '-r', '-z', '--full-tree', treeish]).split('\0')) {
    const tab = e.indexOf('\t');
    if (tab !== -1) m.set(e.slice(tab + 1), e.slice(0, tab));
  }
  return m;
}

function parents(p: Plumb, commit: string): string[] {
  return p.git(['rev-list', '--parents', '-n', '1', commit]).split(' ').slice(1);
}

describe('the merge of the default branch', () => {
  it('is up to date when the default branch\'s head is in the ref already, and writes nothing', async () => {
    const p = plumb(path.join(temp(), 'clone'));
    const def = p.commit({ 'a.txt': 'a\n' }, [], 'Base');
    const ref = p.commit({ 'a.txt': 'a\nb\n' }, [def], 'Later');
    p.git(['checkout', '-q', '--detach', ref]);
    assert.deepEqual(await mergeDefault(input({ p, base: def, ref, def })), { outcome: 'up_to_date' });
    assert.equal(p.git(['for-each-ref', 'refs/runner/']), '');
  });

  it('merges cleanly into a commit with the ref\'s head and the default branch\'s head as parents, and git\'s own tree', async () => {
    const b = build({ 'a.txt': 'a\n', 'b.txt': 'b\n' }, { 'a.txt': 'a from the ref\n', 'b.txt': 'b\n' }, { 'a.txt': 'a\n', 'b.txt': 'b from main\n', 'c.txt': 'new\n' });
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'merged');
    if (out.outcome !== 'merged') return;
    assert.deepEqual(parents(b.p, out.commit), [b.ref, b.def]);
    assert.equal(b.p.git(['rev-parse', `${out.commit}^{tree}`]), gitsOwn(b).tree);
    assert.equal(out.git_tree, gitsOwn(b).tree);
    assert.deepEqual(out.appended, []);
    const raw = b.p.git(['cat-file', 'commit', out.commit]);
    assert.match(raw, /^author Merge Fixture <merge@example\.invalid> 1700000000 \+0000$/m);
    assert.match(raw, /^committer Merge Fixture <merge@example\.invalid> 1700000000 \+0000$/m);
    assert.match(raw, /\n\nMerge branch 'main' into issue\/x$/);
    // The merge commit is the caller's to keep: the merge itself leaves no ref.
    assert.equal(b.p.git(['for-each-ref', 'refs/runner/']), '');
  });

  it('settles a listed file by the rule, and leaves every other path as git merged it', async () => {
    const log = { base: '# Log\n\n## Unreleased\n- older\n', ref: '# Log\n\n## Unreleased\n- from the ref\n- older\n', def: '# Log\n\n## Unreleased\n- from main\n- older\n' };
    const b = build({ 'CHANGELOG.md': log.base, 'x.txt': '1\n' }, { 'CHANGELOG.md': log.ref, 'x.txt': '1\n2\n' }, { 'CHANGELOG.md': log.def, 'y.txt': 'y\n', 'x.txt': '1\n' });
    const out = await mergeDefault(input(b, { appendOnly: ['CHANGELOG.md'] }));
    assert.equal(out.outcome, 'merged');
    if (out.outcome !== 'merged') return;
    assert.deepEqual(out.appended, ['CHANGELOG.md']);
    assert.deepEqual(parents(b.p, out.commit), [b.ref, b.def]);
    assert.equal(b.p.show(out.commit, 'CHANGELOG.md').toString(), '# Log\n\n## Unreleased\n- from main\n- from the ref\n- older\n');
    const own = gitsOwn(b);
    assert.deepEqual([...own.conflicted], ['CHANGELOG.md']);
    const mine = entries(b.p, out.commit);
    for (const [p, e] of entries(b.p, own.tree)) if (p !== 'CHANGELOG.md') assert.equal(mine.get(p), e, p);
    assert.equal(mine.size, entries(b.p, own.tree).size);
  });

  it('makes the marks longer than any line a version holds after a carriage return on its own, so a writer cannot leave one of git\'s', async () => {
    const b = build({ 'f.txt': 'x\r=======\ny\n' }, { 'f.txt': 'x\r=======\ny ref\n' }, { 'f.txt': 'x\r=======\ny main\n' });
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome !== 'conflict') return;
    assert.equal(out.marker_size, 8);
    // The writer removes every mark but the one between the two sides.
    const marked = b.p.show(out.conflict_commit, 'f.txt').toString('latin1');
    const left = marked
      .split('\n')
      .filter((l) => !/^(<{7}|\|{7}|>{7})/.test(l))
      .join('\n');
    const from = b.p.git(['rev-parse', `${out.conflict_commit}^{tree}`]);
    const to = b.p.tree({ 'f.txt': Buffer.from(left, 'latin1') });
    const findings = await settleFindings(b.p.dir, from, to, { conflicts: ['f.txt'], markerSize: out.marker_size, parents: [b.ref, b.def] }, 1024 * 1024);
    assert.deepEqual(
      findings.map((f) => [f.rule, f.line]),
      [['merge_mark_left', left.split('\n').findIndex((l) => l.startsWith('=======')) + 2]],
    );
  });

  it('hands a writer a rename on one side against a different file added at the new name on the other, as git reports it: two files added at one path', async () => {
    const body = Array.from({ length: 20 }, (_, i) => `line ${String(i)}\n`).join('');
    const b = build({ 'q.txt': body }, { 'p.txt': body }, { 'q.txt': body, 'p.txt': 'other\ncontent\n' });
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome !== 'conflict') return;
    assert.deepEqual(out.conflicts, ['p.txt']);
    // No base version between the marks, and the old name is gone, as the ref renamed it.
    assert.equal(b.p.show(out.conflict_commit, 'p.txt').toString(), `<<<<<<< ${b.ref}\n${body}||||||| ${b.p.git(['rev-parse', '--short', b.base])}\n=======\nother\ncontent\n>>>>>>> ${b.def}\n`);
    assert.deepEqual([...entries(b.p, out.conflict_commit).keys()], ['p.txt']);
    // The same the other way round.
    const back = build({ 'q.txt': body }, { 'q.txt': body, 'p.txt': 'other\ncontent\n' }, { 'p.txt': body });
    const other = await mergeDefault(input(back));
    assert.equal(other.outcome, 'conflict');
    if (other.outcome === 'conflict') assert.deepEqual(other.conflicts, ['p.txt']);
  });

  it('leaves a file in conflict when it is not listed, though the rule would hold', async () => {
    const b = build({ 'NEWS.md': 'a\n' }, { 'NEWS.md': 'a\nr\n' }, { 'NEWS.md': 'a\nd\n' });
    const out = await mergeDefault(input(b, { appendOnly: ['CHANGELOG.md'] }));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome === 'conflict') assert.deepEqual([out.conflicts, out.appended], [['NEWS.md'], []]);
  });

  it('settles a listed change log where each side added a section with its blank line', async () => {
    const log = { base: '# Log\n\n## 1.0\n- first\n', ref: '# Log\n\n## Ref\n- from the ref\n\n## 1.0\n- first\n', def: '# Log\n\n## Main\n- from main\n\n## 1.0\n- first\n' };
    const b = build({ 'CHANGELOG.md': log.base }, { 'CHANGELOG.md': log.ref }, { 'CHANGELOG.md': log.def });
    const out = await mergeDefault(input(b, { appendOnly: ['CHANGELOG.md'] }));
    assert.equal(out.outcome, 'merged');
    if (out.outcome !== 'merged') return;
    assert.deepEqual(out.appended, ['CHANGELOG.md']);
    assert.equal(b.p.show(out.commit, 'CHANGELOG.md').toString(), '# Log\n\n## Main\n- from main\n\n## Ref\n- from the ref\n\n## 1.0\n- first\n');
  });

  it('leaves a listed file in conflict when the two sides inserted a line they share', async () => {
    const b = build({ 'CHANGELOG.md': 'a\n' }, { 'CHANGELOG.md': 'a\nr\n' }, { 'CHANGELOG.md': 'a\nr\nd\n' });
    const out = await mergeDefault(input(b, { appendOnly: ['CHANGELOG.md'] }));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome === 'conflict') assert.deepEqual([out.conflicts, out.appended], [['CHANGELOG.md'], []]);
  });

  it('leaves a listed file in conflict when a side did more than insert lines', async () => {
    const b = build({ 'CHANGELOG.md': 'a\nb\n' }, { 'CHANGELOG.md': 'a\nB\nr\n' }, { 'CHANGELOG.md': 'a\nb\nd\n' });
    const out = await mergeDefault(input(b, { appendOnly: ['CHANGELOG.md'] }));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome === 'conflict') assert.deepEqual([out.conflicts, out.appended], [['CHANGELOG.md'], []]);
  });

  it('leaves a listed file that both sides added in conflict, since without a base nothing proves an insertion', async () => {
    const b = build({ 'x.txt': 'x\n' }, { 'x.txt': 'x\n', 'CHANGELOG.md': 'r\n' }, { 'x.txt': 'x\n', 'CHANGELOG.md': 'd\n' });
    const out = await mergeDefault(input(b, { appendOnly: ['CHANGELOG.md'] }));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome === 'conflict') assert.deepEqual(out.conflicts, ['CHANGELOG.md']);
  });

  it('keeps the marks under a ref of its own in a commit with the same two parents, with git\'s result everywhere else', async () => {
    const b = build(
      { 'a.txt': 'one\ntwo\nthree\n', 'same.txt': 's\n', 'CHANGELOG.md': 'h\n' },
      { 'a.txt': 'one\nTWO from the ref\nthree\n', 'same.txt': 's\nref\n', 'CHANGELOG.md': 'h\nr\n' },
      { 'a.txt': 'one\nTWO from main\nthree\n', 'other.txt': 'o\n', 'CHANGELOG.md': 'h\nd\n', 'same.txt': 's\n' },
    );
    const out = await mergeDefault(input(b, { appendOnly: ['CHANGELOG.md'] }));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome !== 'conflict') return;
    assert.deepEqual(out.conflicts, ['a.txt']);
    assert.deepEqual(out.appended, ['CHANGELOG.md']);
    assert.equal(out.marker_size, 7);
    assert.equal(b.p.git(['rev-parse', CONFLICT_REF]), out.conflict_commit);
    assert.deepEqual(parents(b.p, out.conflict_commit), [b.ref, b.def]);
    assert.match(b.p.git(['cat-file', 'commit', out.conflict_commit]), /\n\nMerge branch 'main' into issue\/x\n\nConflicts:\n\ta\.txt$/);
    const marked = b.p.show(out.conflict_commit, 'a.txt').toString();
    assert.equal(marked, `one\n<<<<<<< ${b.ref}\nTWO from the ref\n||||||| ${b.base.slice(0, 7)}\ntwo\n=======\nTWO from main\n>>>>>>> ${b.def}\nthree\n`);
    assert.deepEqual(markLines(B(marked), out.marker_size), [2, 4, 6, 8]);
    // Everything but the file in conflict and the file the rule settled is git's own result.
    const own = gitsOwn(b);
    const mine = entries(b.p, out.conflict_commit);
    for (const [p, e] of entries(b.p, own.tree)) if (p !== 'a.txt' && p !== 'CHANGELOG.md') assert.equal(mine.get(p), e, p);
    assert.equal(b.p.show(out.conflict_commit, 'CHANGELOG.md').toString(), 'h\nd\nr\n');
    // The clean clone's HEAD is where it was.
    assert.equal(b.p.git(['rev-parse', 'HEAD']), b.ref);
  });

  it('makes the marks longer than any line in a version of a file in conflict that looks like one', async () => {
    const b = build({ 'README.md': 'Title\n=======\n\nold\n' }, { 'README.md': 'Title\n=======\n\nref\n' }, { 'README.md': 'Title\n=======\n\nmain\n' });
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome !== 'conflict') return;
    assert.equal(out.marker_size, 8);
    const marked = b.p.show(out.conflict_commit, 'README.md');
    // The heading's underline stays content, and the four marks are found.
    assert.deepEqual(markLines(marked, out.marker_size), [4, 6, 8, 10]);
    assert.equal(marked.toString().split('\n')[1], '=======');
  });

  it('chooses the marks over every file in conflict, those the rule settles included, so no line the rule copies is a mark', async () => {
    const head = 'Changelog\n=========\n\n';
    const log = (from: string): string => `${head}${from}- one\n`;
    // The rule settles the change log and nothing else is in conflict.
    const alone = build({ 'CHANGELOG.md': log('') }, { 'CHANGELOG.md': log('- from the ref\n') }, { 'CHANGELOG.md': log('- from main\n') });
    const merged = await mergeDefault(input(alone, { appendOnly: ['CHANGELOG.md'] }));
    assert.equal(merged.outcome, 'merged');
    if (merged.outcome !== 'merged') return;
    assert.deepEqual(merged.appended, ['CHANGELOG.md']);
    assert.equal(merged.marker_size, 10);
    assert.equal(alone.p.show(merged.commit, 'CHANGELOG.md').toString(), log('- from main\n- from the ref\n'));
    // Beside a file left in conflict whose versions hold no such line, the marks of that file are longer too.
    const two = build(
      { 'CHANGELOG.md': log(''), 'a.txt': 'a\n' },
      { 'CHANGELOG.md': log('- from the ref\n'), 'a.txt': 'ref\n' },
      { 'CHANGELOG.md': log('- from main\n'), 'a.txt': 'main\n' },
    );
    const out = await mergeDefault(input(two, { appendOnly: ['CHANGELOG.md'] }));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome !== 'conflict') return;
    assert.deepEqual([out.conflicts, out.appended, out.marker_size], [['a.txt'], ['CHANGELOG.md'], 10]);
    assert.deepEqual(markLines(two.p.show(out.conflict_commit, 'a.txt'), out.marker_size), [1, 3, 5, 7]);
    // A reStructuredText change log whose title lines are seven signs.
    const rst = (from: string): string => `=======\nChanges\n=======\n\n1.0\n---\n\n${from}- one\n`;
    const r = build({ 'CHANGES.rst': rst('') }, { 'CHANGES.rst': rst('- ref\n') }, { 'CHANGES.rst': rst('- main\n') });
    const settled = await mergeDefault(input(r, { appendOnly: ['CHANGES.rst'] }));
    assert.deepEqual(settled.outcome === 'merged' ? [settled.appended, settled.marker_size] : settled, [['CHANGES.rst'], 8]);
  });

  it('names a failure of its own check of the merged tree as a refusal, with the path and what failed', () => {
    const err = checkFailed({ problem: 'a settled path holds a mark', path: 'CHANGELOG.md' });
    assert.ok(err instanceof MergeRefused);
    assert.equal(err.code, 'merge_check_failed');
    assert.deepEqual(err.paths, ['CHANGELOG.md']);
    assert.equal(err.message, `${MERGE_REFUSALS.merge_check_failed}: a settled path holds a mark`);
    assert.deepEqual(checkFailed({ problem: 'git merge-tree found other conflicts with longer marks' }).paths, []);
  });

  it('refuses a file in conflict with a line as long as the longest mark', async () => {
    const long = '<'.repeat(MAX_MARKER_SIZE);
    const b = build({ 'f.txt': `${long}\na\n` }, { 'f.txt': `${long}\nr\n` }, { 'f.txt': `${long}\nd\n` });
    const err = await refusedAs(b, 'merge_mark_like_content');
    assert.deepEqual(err.paths, ['f.txt']);
    // One shorter is still marked.
    const ok = build({ 'f.txt': `${long.slice(1)}\na\n` }, { 'f.txt': `${long.slice(1)}\nr\n` }, { 'f.txt': `${long.slice(1)}\nd\n` });
    const out = await mergeDefault(input(ok));
    assert.equal(out.outcome === 'conflict' ? out.marker_size : 0, MAX_MARKER_SIZE);
  });

  it('refuses a binary file in conflict', async () => {
    const b = build({ 'f.bin': B('a\0b\n') }, { 'f.bin': B('a\0r\n') }, { 'f.bin': B('a\0d\n') });
    assert.deepEqual((await refusedAs(b, 'merge_binary')).paths, ['f.bin']);
  });

  it('refuses a file deleted on one side and changed on the other', async () => {
    const b = build({ 'f.txt': 'a\n', 'g.txt': 'g\n' }, { 'g.txt': 'g\n' }, { 'f.txt': 'a\nb\n', 'g.txt': 'g\n' });
    assert.deepEqual((await refusedAs(b, 'merge_not_content')).paths, ['f.txt']);
  });

  it('refuses a file renamed differently on each side', async () => {
    const body = Array.from({ length: 20 }, (_, i) => `line ${String(i)}\n`).join('');
    const b = build({ 'f.txt': body }, { 'g.txt': body }, { 'h.txt': body });
    await refusedAs(b, 'merge_not_content');
  });

  it('refuses a file on one side where the other has a directory', async () => {
    const b = build({ 'x.txt': 'x\n' }, { 'x.txt': 'x\n', d: 'a file\n' }, { 'x.txt': 'x\n', 'd/f.txt': 'in a directory\n' });
    await refusedAs(b, 'merge_not_content');
  });

  it('refuses a file that one side turned into a symlink, and a symlink both sides changed', async () => {
    const b = build({ l: 'a\n' }, { l: { data: 'target', mode: '120000' } }, { l: 'b\n' });
    await refusedAs(b, 'merge_not_content');
    const both = build({ l: { data: 'a', mode: '120000' } }, { l: { data: 'r', mode: '120000' } }, { l: { data: 'd', mode: '120000' } });
    assert.deepEqual((await refusedAs(both, 'merge_not_content')).paths, ['l']);
  });

  it('refuses a file both sides added with different modes', async () => {
    const b = build({ 'x.txt': 'x\n' }, { 'x.txt': 'x\n', 'f.sh': { data: 'r\n', mode: '100755' } }, { 'x.txt': 'x\n', 'f.sh': 'd\n' });
    await refusedAs(b, 'merge_not_content');
  });

  it('merges a change of mode on one side with a conflict of content, since the modes merge', async () => {
    const b = build({ 'f.sh': 'a\n' }, { 'f.sh': { data: 'r\n', mode: '100755' } }, { 'f.sh': 'd\n' });
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome === 'conflict') assert.match(entries(b.p, out.conflict_commit).get('f.sh') ?? '', /^100755 /);
  });

  it('refuses a submodule changed on either side, in conflict or not', async () => {
    const p = plumb(path.join(temp(), 'clone'));
    const sub1 = p.commit({ 'x.txt': '1\n' }, [], 'Sub one');
    const sub2 = p.commit({ 'x.txt': '2\n' }, [], 'Sub two');
    const base = p.commit({ 'a.txt': 'a\n', s: { gitlink: sub1 } }, [], 'Base');
    const ref = p.commit({ 'a.txt': 'a\nr\n', s: { gitlink: sub1 } }, [base], 'Ref');
    const def = p.commit({ 'a.txt': 'a\n', s: { gitlink: sub2 } }, [base], 'Main');
    p.git(['checkout', '-q', '--detach', ref]);
    assert.deepEqual((await refusedAs({ p, base, ref, def }, 'merge_submodule')).paths, ['s']);
  });

  it('refuses a path in conflict that the request closes, and names it', async () => {
    const b = build({ '.github/workflows/ci.yml': 'a\n', 'src/x.ts': 'x\n' }, { '.github/workflows/ci.yml': 'r\n', 'src/x.ts': 'r\n' }, { '.github/workflows/ci.yml': 'd\n', 'src/x.ts': 'd\n' });
    const err = await refusedAs(b, 'merge_closed_path', { closed: ['.github/**', 'policy/**'] });
    assert.deepEqual(err.paths, ['.github/workflows/ci.yml']);
    // A closed path that merges cleanly is not in conflict and is no refusal.
    const clean = build({ '.github/ci.yml': 'a\n', 'x.txt': 'x\n' }, { '.github/ci.yml': 'a\n', 'x.txt': 'r\n' }, { '.github/ci.yml': 'd\n', 'x.txt': 'x\n' });
    assert.equal((await mergeDefault(input(clean, { closed: ['.github/**'] }))).outcome, 'merged');
  });

  it('refuses a conflict in package.json or a lockfile at any depth, even where the rule would settle it, and merges one that git merges cleanly', async () => {
    const code = 'merge_dependency_file';
    const pkg = (desc: string, dep = '1.0.0'): string => `{\n  "name": "x",\n  "description": "${desc}",\n  "dependencies": {\n    "a": "${dep}"\n  }\n}\n`;
    assert.deepEqual((await refusedAs(build({ 'package.json': pkg('base') }, { 'package.json': pkg('ref') }, { 'package.json': pkg('main') }), code)).paths, ['package.json']);
    const deep = build({ 'pkgs/a/package-lock.json': 'a\n', 'b.txt': 'b\n' }, { 'pkgs/a/package-lock.json': 'r\n', 'b.txt': 'b\n' }, { 'pkgs/a/package-lock.json': 'd\n', 'b.txt': 'b\n' });
    assert.deepEqual((await refusedAs(deep, code)).paths, ['pkgs/a/package-lock.json']);
    // Both sides only inserted lines, and the request lists the file for the rule.
    const yarn = build({ 'yarn.lock': 'a\n' }, { 'yarn.lock': 'a\nr\n' }, { 'yarn.lock': 'a\nd\n' });
    assert.deepEqual((await refusedAs(yarn, code, { appendOnly: ['yarn.lock'] })).paths, ['yarn.lock']);
    // Changes far apart: git merges the manifest, and nothing is in conflict.
    const clean = build({ 'package.json': pkg('base') }, { 'package.json': pkg('ref') }, { 'package.json': pkg('base', '2.0.0') });
    assert.equal((await mergeDefault(input(clean))).outcome, 'merged');
  });

  it('refuses a conflict in a path the inspection refuses whatever it holds, and names it', async () => {
    const code = 'merge_path_refused';
    const deep = `${Array.from({ length: 65 }, (_, i) => `d${String(i)}`).join('/')}/f.txt`;
    const names = ['a\\b.txt', '.gitattributes', 'docs/.gitattributes', 'x/node_modules/y.txt', deep];
    const side = (v: string): Files => ({ 'ok.txt': 'ok\n', ...Object.fromEntries(names.map((n) => [n, `${v}\n`])) });
    const err = await refusedAs(build(side('a'), side('r'), side('d')), code);
    // A backslash is shown as \x5c, as everywhere a path is named.
    assert.deepEqual(err.paths, ['a\\x5cb.txt', '.gitattributes', 'docs/.gitattributes', 'x/node_modules/y.txt', deep].sort());
    // Each alone, so that no one of them is refused only for the company it keeps.
    for (const n of names) {
      const one = (v: string): Files => ({ 'ok.txt': 'ok\n', [n]: `${v}\n` });
      assert.equal((await refusedAs(build(one('a'), one('r'), one('d')), code)).paths.length, 1, n);
    }
    // 64 directories deep is still within the limit.
    const deepest = `${Array.from({ length: 64 }, (_, i) => `d${String(i)}`).join('/')}/f.txt`;
    const one = (v: string): Files => ({ [deepest]: `${v}\n` });
    assert.equal((await mergeDefault(input(build(one('a'), one('r'), one('d'))))).outcome, 'conflict');
    // Such a path that git merges cleanly is no refusal.
    const clean = build({ 'a\\b.txt': 'a\n', 'x.txt': 'x\n' }, { 'a\\b.txt': 'a\n', 'x.txt': 'r\n' }, { 'a\\b.txt': 'd\n', 'x.txt': 'x\n' });
    assert.equal((await mergeDefault(input(clean))).outcome, 'merged');
    // Paths git will not check out on this system, so that no test repository can hold them in a conflict, read the same way.
    for (const n of ['sub/git~1/f.txt', '.git/x', 'a/.GIT/b', 'a/../b', 'a//b', './a', `${'l'.repeat(4091)}/f.txt`]) assert.equal(pathRefusedInConflict(n), true, n.slice(0, 20));
    for (const n of ['a.txt', 'gitattributes', 'node_modules.txt', '.npmrc', `${'l'.repeat(4090)}/f.txt`, 'a.git/b']) assert.equal(pathRefusedInConflict(n), false, n.slice(0, 20));
  });

  it('refuses a conflict in a package manager setting as a dependency file', async () => {
    for (const n of ['.npmrc', 'sub/.yarnrc.yml', '.yarnrc', 'pnpm-workspace.yaml', 'tools/.pnpmfile.cjs']) {
      const one = (v: string): Files => ({ 'ok.txt': 'ok\n', [n]: `${v}\n` });
      assert.deepEqual((await refusedAs(build(one('a'), one('r'), one('d')), 'merge_dependency_file')).paths, [n]);
    }
  });

  it(`refuses more than ${String(MAX_CONFLICTS)} paths in conflict`, async () => {
    const names = Array.from({ length: MAX_CONFLICTS + 1 }, (_, i) => `f${String(i)}.txt`);
    const side = (v: string): Files => Object.fromEntries(names.map((n) => [n, `${v}\n`]));
    await refusedAs(build(side('a'), side('r'), side('d')), 'merge_too_many_conflicts');
    const fewer = names.slice(1);
    const side2 = (v: string): Files => Object.fromEntries(fewer.map((n) => [n, `${v}\n`]));
    const out = await mergeDefault(input(build(side2('a'), side2('r'), side2('d'))));
    assert.equal(out.outcome === 'conflict' ? out.conflicts.length : 0, MAX_CONFLICTS);
  });

  it('refuses a file in conflict with a version larger than the file limit', async () => {
    const big = 'x'.repeat(300);
    const b = build({ 'f.txt': `${big}\na\n` }, { 'f.txt': `${big}\nr\n` }, { 'f.txt': `${big}\nd\n` });
    assert.deepEqual((await refusedAs(b, 'merge_file_too_large', { maxFileBytes: 200 })).paths, ['f.txt']);
  });

  it('refuses a file changed on both sides with a version over the file limit before git merges it, even where it would merge cleanly', async () => {
    const big = 'x'.repeat(300);
    // The two sides change lines far apart, so git would merge the file without a conflict.
    const b = build({ 'f.txt': `a\n${big}\nz\n`, 'g.txt': 'g\n' }, { 'f.txt': `a ref\n${big}\nz\n`, 'g.txt': 'g\n' }, { 'f.txt': `a\n${big}\nz main\n`, 'g.txt': 'g\n' });
    assert.deepEqual((await refusedAs(b, 'merge_file_too_large', { maxFileBytes: 200 })).paths, ['f.txt']);
    // A large file only one side changed, or both changed the same way, is git's to take without reading it.
    const one = build({ 'f.txt': `${big}\n`, 'g.txt': 'g\n' }, { 'f.txt': `${big}\nref\n`, 'g.txt': 'g\n' }, { 'f.txt': `${big}\n`, 'g.txt': 'g main\n' });
    assert.equal((await mergeDefault(input(one, { maxFileBytes: 200 }))).outcome, 'merged');
    const same = build({ 'f.txt': `${big}\n`, 'g.txt': 'g\n' }, { 'f.txt': `${big}\nboth\n`, 'g.txt': 'g\n' }, { 'f.txt': `${big}\nboth\n`, 'g.txt': 'g main\n' });
    assert.equal((await mergeDefault(input(same, { maxFileBytes: 200 }))).outcome, 'merged');
  });

  it('refuses a large file one side renames and grows while the other changes it, which git pairs by rename detection and merges', async () => {
    const body = Array.from({ length: 19 }, (_, i) => `line ${String(i).padStart(2, '0')}\n`).join('');
    // The ref renames q.txt to p.txt and makes it larger than the limit at its end. The default branch changes q.txt at its start.
    const renamed = `${body}${'more text\n'.repeat(6)}`;
    const b = build({ 'q.txt': body }, { 'p.txt': renamed }, { 'q.txt': body.replace('line 00', 'line 00 main') });
    assert.ok(body.length <= 200 && renamed.length > 200);
    assert.deepEqual((await refusedAs(b, 'merge_file_too_large', { maxFileBytes: 200 })).paths, ['p.txt']);
    // With room for it, git pairs the two by rename detection and merges both changes into p.txt.
    const merged = await mergeDefault(input(b, { maxFileBytes: 1000 }));
    assert.equal(merged.outcome, 'merged');
    assert.equal(b.p.git(['cat-file', 'blob', `${merged.commit ?? ''}:p.txt`]), renamed.replace('line 00', 'line 00 main').trim());
  });

  it('merges a large file that one side changes in place, adds without deleting anything, or deletes without adding anything, while the other side changes another file', async () => {
    const big = `${'x'.repeat(300)}\n`;
    const changed = build({ 'a.txt': 'a\n', 'big.txt': big }, { 'a.txt': 'a\n', 'big.txt': `${big}ref\n` }, { 'a.txt': 'a main\n', 'big.txt': big });
    const added = build({ 'a.txt': 'a\n' }, { 'a.txt': 'a\n', 'big.txt': big }, { 'a.txt': 'a main\n' });
    const deleted = build({ 'a.txt': 'a\n', 'big.txt': big }, { 'a.txt': 'a ref\n', 'big.txt': big }, { 'a.txt': 'a\n' });
    // The default branch's large file changed in place, beside a change of the ref's own.
    const mainOnly = build({ 'a.txt': 'a\n', 'package-lock.json': big }, { 'a.txt': 'a ref\n', 'package-lock.json': big }, { 'a.txt': 'a\n', 'package-lock.json': `${big}main\n` });
    for (const b of [changed, added, deleted, mainOnly]) assert.equal((await mergeDefault(input(b, { maxFileBytes: 200 }))).outcome, 'merged');
  });

  it('refuses a large file on a side that both adds and deletes paths, which rename detection may read, and the other side\'s added files, which a directory rename may move', async () => {
    const big = `${'x'.repeat(300)}\n`;
    // The ref renames a small file and adds a large one, the default branch changes the small one.
    const renamedBeside = build({ 'q.txt': 'q\nq\nq\n', 'k.txt': 'k\n' }, { 'p.txt': 'q\nq\nq\n', 'big.txt': big, 'k.txt': 'k\n' }, { 'q.txt': 'q main\nq\nq\n', 'k.txt': 'k\n' });
    assert.deepEqual((await refusedAs(renamedBeside, 'merge_file_too_large', { maxFileBytes: 200 })).paths, ['big.txt']);
    // The ref deletes a large file and adds another, the default branch changes something else.
    const swapped = build({ 'big.txt': big, 'k.txt': 'k\n' }, { 'other.txt': `${big}more\n`, 'k.txt': 'k\n' }, { 'big.txt': big, 'k.txt': 'k main\n' });
    assert.deepEqual((await refusedAs(swapped, 'merge_file_too_large', { maxFileBytes: 200 })).paths, ['big.txt', 'other.txt']);
    // The ref renames dir to newdir and adds newdir/new.txt. The default branch adds a large dir/new.txt, which git
    // moves to newdir/new.txt by the directory rename and merges with the ref's file there.
    const moved = build({ 'dir/a.txt': 'a\n', 'k.txt': 'k\n' }, { 'newdir/a.txt': 'a\n', 'newdir/new.txt': 'small\n', 'k.txt': 'k\n' }, { 'dir/a.txt': 'a\n', 'dir/new.txt': big, 'k.txt': 'k\n' });
    assert.deepEqual((await refusedAs(moved, 'merge_file_too_large', { maxFileBytes: 200 })).paths, ['dir/new.txt']);
    // The default branch's commit has the base's tree, so there is nothing of its side to merge.
    const p = plumb(path.join(temp(), 'clone'));
    const base = p.commit({ 'a.txt': 'a\n', 'q.txt': 'q\n' }, [], 'Base');
    const ref = p.commit({ 'a.txt': 'a\n', 'big.txt': big }, [base], 'On the ref');
    const def = p.commit({ 'a.txt': 'a\n', 'q.txt': 'q\n' }, [base], 'On main, with the same tree');
    p.git(['checkout', '-q', '--detach', ref]);
    assert.equal((await mergeDefault(input({ p, base, ref, def }, { maxFileBytes: 200 }))).outcome, 'merged');
  });

  it('refuses a side that both adds and deletes more than 7000 paths together, which would all enter rename detection, and merges a side that only adds', async () => {
    const p = plumb(path.join(temp(), 'clone'));
    const one = p.blob('same\n');
    const a = p.blob('a\n');
    const gone = p.blob('gone\n');
    // The ref adds n paths, and deletes gone.txt when deletes is set. The default branch changes a.txt.
    const commits = (n: number, deletes: boolean): Built => {
      const added = p.git(['mktree'], `${Array.from({ length: n }, (_, i) => `100644 blob ${one}\tf${String(i).padStart(5, '0')}.txt`).join('\n')}\n`);
      const base = commitOf(p, p.git(['mktree'], `100644 blob ${a}\ta.txt\n100644 blob ${gone}\tgone.txt\n`), [], 'Base');
      const ref = commitOf(p, p.git(['mktree'], `100644 blob ${a}\ta.txt\n${deletes ? '' : `100644 blob ${gone}\tgone.txt\n`}040000 tree ${added}\tnew\n`), [base], 'On the ref');
      const def = commitOf(p, p.git(['mktree'], `100644 blob ${p.blob('a main\n')}\ta.txt\n100644 blob ${gone}\tgone.txt\n`), [base], 'On main');
      p.git(['checkout', '-q', '-f', '--detach', ref]);
      return { p, base, ref, def };
    };
    await refusedAs(commits(7000, true), 'merge_rename_limit');
    assert.equal((await mergeDefault(input(commits(6999, true)))).outcome, 'merged');
    // A side that adds without deleting gives git's search for renames nothing to start from.
    assert.equal((await mergeDefault(input(commits(7001, false)))).outcome, 'merged');
  });

  it('refuses a merge with merge_git_failed when git fails on what it reads, by its status or by a signal, whatever the version of git', async () => {
    for (const { how, ending } of GIT_FAILURES) {
      const b = build({ 'a.txt': 'a\n' }, { 'a.txt': 'ref\n' }, { 'a.txt': 'main\n' });
      const err = await withFailingDiffTree(how, () => mergeDefault(input(b))).then(
        (o) => o,
        (e: unknown) => e,
      );
      assert.ok(err instanceof MergeRefused, JSON.stringify(err));
      assert.equal(err.code, 'merge_git_failed');
      assert.equal(err.message, `${MERGE_REFUSALS.merge_git_failed}: git diff-tree ${ending}`);
      assert.equal(b.p.git(['for-each-ref', 'refs/runner/']), '');
    }
  });

  it('answers a fault of the clone itself, not of its content, as an error of the runner, and logs what git wrote', async () => {
    // Whatever words this git uses, the outcome is the same: an error of the runner, not a refusal, and what git wrote logged.
    const faults: { name: string; spoil: (b: Built) => void }[] = [
      {
        name: 'a lock a killed git left',
        spoil: (b) => {
          const refs = path.resolve(b.p.dir, b.p.git(['rev-parse', '--git-path', 'refs/runner']));
          mkdirSync(refs, { recursive: true });
          writeFileSync(path.join(refs, 'conflict.lock'), '');
        },
      },
      {
        name: 'an object damaged on disk',
        spoil: (b) => {
          const blob = b.p.git(['rev-parse', `${b.def}:f.txt`]);
          const file = insideTemp(path.resolve(b.p.dir, b.p.git(['rev-parse', '--git-path', `objects/${blob.slice(0, 2)}/${blob.slice(2)}`])));
          chmodSync(file, 0o644);
          truncateSync(file, 5);
        },
      },
    ];
    for (const fault of faults) {
      const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'ref\n' }, { 'f.txt': 'main\n' });
      fault.spoil(b);
      await refusedAsClone(b, fault.name);
    }
    // A full disk and a full quota, as git says them, by a stand-in for git.
    // Then object directories git may not open, as git 2.43 says it and as git 2.39 says it.
    const sha = 'b8c253457532a644ab2406adcfc187420cb31d45';
    for (const said of [
      "fatal: sha1 file '.git/objects/pack/tmp_pack_x' write error. Out of diskspace",
      'error: unable to write file: No space left on device',
      'fatal: unable to write new index file: Disk quota exceeded',
      `error: unable to open loose object ${sha}: Permission denied`,
      `fatal: Not a valid commit name ${sha}`,
    ]) {
      const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'ref\n' }, { 'f.txt': 'main\n' });
      const { log, events } = keptLog();
      const err = await withFailing('merge-tree', `echo "${said}" >&2\n  exit 128`, () => mergeDefault(input(b, { log }))).then(
        (o) => o,
        (e: unknown) => e,
      );
      assert.ok(err instanceof GitError, said);
      assert.deepEqual(events.map((e) => [e.event, e.fields['stderr']]), [['merge_git_error', said]]);
    }
    // What content causes is still refused, and logged too.
    const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'ref\n' }, { 'f.txt': 'main\n' });
    const { log, events } = keptLog();
    const err = await withFailingDiffTree(GIT_FAILURES[0].how, () => mergeDefault(input(b, { log }))).then(
      (o) => o,
      (e: unknown) => e,
    );
    assert.ok(err instanceof MergeRefused && err.code === 'merge_git_failed', JSON.stringify(err));
    assert.deepEqual(events.map((e) => [e.event, e.fields['stderr']]), [['merge_git_failed', 'fatal: exceeded maximum allowed tree depth']]);
  });


  // Under uid 0 a directory at mode 000 opens all the same, so the fault does not bite and the case is skipped, as the image's test stage runs it.
  it('answers object directories git may not open as a fault of the clone itself, as an error of the runner (skipped under uid 0)', { skip: process.getuid?.() === 0 }, async () => {
    const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'ref\n' }, { 'f.txt': 'main\n' });
    const objects = insideTemp(path.resolve(b.p.dir, b.p.git(['rev-parse', '--git-path', 'objects'])));
    const fanOut = readdirSync(objects).filter((n) => /^[0-9a-f]{2}$/.test(n));
    for (const d of fanOut) chmodSync(path.join(objects, d), 0o000);
    try {
      // git 2.43 writes Permission denied, git 2.39 that the commit is not a valid name: the outcome is the same.
      await refusedAsClone(b, 'object directories git may not open');
    } finally {
      // The modes back, so that the test's own clean-up can remove the clone.
      for (const d of fanOut) chmodSync(path.join(objects, d), 0o755);
    }
  });
  it('bounds what git holds beside what it reads in every git command of a merge and of the check of a settling run', async () => {
    const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'ref\n' }, { 'f.txt': 'main\n' });
    let out: MergeOutcome | undefined;
    const merging = await recordingGit(async () => {
      out = await mergeDefault(input(b));
    });
    assert.equal(out?.outcome, 'conflict');
    if (out?.outcome !== 'conflict') return;
    const conflict = out;
    const from = b.p.git(['rev-parse', `${conflict.conflict_commit}^{tree}`]);
    const to = b.p.git(['mktree'], `100644 blob ${b.p.git(['hash-object', '-w', '--stdin'], 'settled\n')}\tf.txt\n`);
    const settle = { conflicts: conflict.conflicts, markerSize: conflict.marker_size, parents: [b.ref, b.def] as const };
    const checking = await recordingGit(() => settleFindings(b.p.dir, from, to, settle, 1 << 20));
    // At most 1 MiB of delta bases and 8 MiB of mapped packs, and freed buffers of 128 KiB or more given back.
    for (const line of [...merging, ...checking]) {
      assert.ok(line.startsWith('[glibc.malloc.mmap_threshold=131072] '), line);
      for (const setting of ['core.deltaBaseCacheLimit=1m', 'core.packedGitLimit=8m', 'core.packedGitWindowSize=1m']) assert.ok(line.includes(`-c ${setting} `), `${setting}: ${line}`);
    }
    // The merge read the files in conflict, and the check the settled file, so both ran cat-file as well.
    assert.ok(merging.some((l) => l.includes(' merge-tree ')) && merging.some((l) => l.includes(' cat-file ')));
    assert.ok(checking.some((l) => l.includes(' diff-tree ')) && checking.some((l) => l.includes(' cat-file ')));
  });

  it('merges a tree 2,100 directories deep where this git reads it, and refuses it with merge_git_failed where it does not', async () => {
    // git 2.43 will not read such a tree and git 2.39.5 reads it. A higher
    // core.maxTreeDepth in the repository stands for a git that reads it, so
    // both answers are tried where git is 2.43.
    for (const maxTreeDepth of [null, '100000']) {
      const b = build({ 'a.txt': 'a\n' }, { 'a.txt': 'ref\n' }, { 'a.txt': 'main\n' });
      if (maxTreeDepth !== null) b.p.git(['config', 'core.maxTreeDepth', maxTreeDepth]);
      const def = commitOf(b.p, withDeep(b.p, b.def, 2100), [b.base], 'Deep');
      const got = await mergeDefault(input({ ...b, def })).then(
        (o) => o,
        (e: unknown) => e,
      );
      if (gitReads(b.p, b.base, def)) {
        assert.equal((got as MergeOutcome).outcome, 'conflict', got instanceof Error ? got.message : '');
      } else {
        assert.ok(got instanceof MergeRefused, got instanceof Error ? got.message : JSON.stringify(got));
        assert.equal(got.code, 'merge_git_failed');
        assert.match(got.message, /: git diff-tree (ended with status \d+|was ended by SIG[A-Z]+)$/);
      }
    }
  });

  it('counts the paths each side changed before it reads them, and refuses a side that changed more than the cap', async () => {
    const added: Files = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`new/${String(i)}.txt`, `${String(i)}\n`]));
    const b = build({ 'a.txt': 'a\n' }, { 'a.txt': 'a\n', ...added }, { 'a.txt': 'b\n' });
    await refusedAs(b, 'merge_too_many_changed_paths', { maxChangedPaths: 10 });
    assert.equal((await mergeDefault(input(b, { maxChangedPaths: 11 }))).outcome, 'merged');
    // The default branch's side counts the same way.
    const d = build({ 'a.txt': 'a\n' }, { 'a.txt': 'b\n' }, { 'a.txt': 'a\n', ...added });
    await refusedAs(d, 'merge_too_many_changed_paths', { maxChangedPaths: 10 });
    // At most 12,000 paths and 2 MiB of git's listing a side, which together bound the two lists the merge holds.
    assert.equal(MAX_CHANGED_PATHS, 12_000);
    assert.equal(MAX_CHANGES_OUTPUT, 2 * 1024 * 1024);
  });

  it('reads at most 16 MiB of versions unless RUNNER_MERGE_READ_MB says otherwise, and at most 512 KiB of one file', () => {
    const env = { RUNNER_BIND: '127.0.0.1', RUNNER_DATA_DIR: temp(), RUNNER_DATA_VOLUME: 'unused', RUNNER_OUT_NETWORK: 'unused', RUNNER_HARNESS_IMAGE: 'unused', RUNNER_EGRESS_IMAGE: 'unused', RUNNER_NPM_IMAGE: 'unused' };
    assert.equal(loadConfig(env).mergeReadBytes, 16 * 1024 * 1024);
    assert.equal(DEFAULT_MERGE_READ_BYTES, 16 * 1024 * 1024);
    assert.equal(loadConfig({ ...env, RUNNER_MERGE_READ_MB: '64' }).mergeReadBytes, 64 * 1024 * 1024);
    assert.equal(MERGE_MAX_FILE_BYTES, 512 * 1024);
  });

  it(`holds each file git would read to ${String(MERGE_MAX_FILE_BYTES)} bytes, whatever the file limit is set to`, async () => {
    // Lines of one byte, the most lines a file of its size can hold, which is what git's memory grows with.
    const file = (size: number, tag: string): string => `${tag}\n${'\n'.repeat(size - tag.length - 3)}z\n`;
    const raised = { maxFileBytes: 16 * MERGE_MAX_FILE_BYTES };
    const over = MERGE_MAX_FILE_BYTES + 1;
    // Changed on both sides, far apart, so that git would merge it cleanly.
    const shared = (size: number): Built => build({ 'f.txt': file(size, 'a'), 'x.txt': 'x\n' }, { 'f.txt': file(size, 'r'), 'x.txt': 'x\n' }, { 'f.txt': `${file(size, 'a').slice(0, -2)}d\n`, 'x.txt': 'x\n' });
    assert.deepEqual((await refusedAs(shared(over), 'merge_file_too_large', raised)).paths, ['f.txt']);
    // Moved and changed on one side, changed on the other.
    const moved = build({ 'd/f.txt': file(over, 'a'), 'x.txt': 'x\n' }, { 'e/f.txt': file(over, 'r'), 'x.txt': 'x\n' }, { 'd/f.txt': `${file(over, 'a').slice(0, -2)}d\n`, 'x.txt': 'x\n' });
    assert.ok((await refusedAs(moved, 'merge_file_too_large', raised)).paths.length > 0);
    // A file of exactly the cap is merged.
    assert.equal((await mergeDefault(input(shared(MERGE_MAX_FILE_BYTES), raised))).outcome, 'merged');
    // A lower file limit still wins.
    assert.deepEqual((await refusedAs(shared(MERGE_MAX_FILE_BYTES), 'merge_file_too_large', { maxFileBytes: 1000 })).paths, ['f.txt']);
  });

  it('finds every line of a large file that reads as a mark, many of them alike', () => {
    const n = 200_000;
    const file = Buffer.from('=======\n'.repeat(n));
    const found = settledMarkLines(file, [B('x\n')], 8);
    assert.equal(found.length, n);
    assert.equal(found[0], 1);
    assert.equal(found[n - 1], n);
    assert.deepEqual(settledMarkLines(file, [B('=======\n')], 8), []);
  });

  it('counts the lines of every version of every file in conflict before it reads any, and refuses more than it reads in one merge', async () => {
    // Three files in conflict, each version 10 lines, counted as 11 each: 99 in all.
    const ten = (tag: string): string => Array.from({ length: 10 }, (_, i) => `${tag}${String(i)}\n`).join('');
    const side = (tag: string): Files => ({ 'a.txt': ten(`a${tag}`), 'b.txt': ten(`b${tag}`), 'c.txt': ten(`c${tag}`) });
    const b = build(side('o'), side('r'), side('d'));
    const err = await refusedAs(b, 'merge_too_many_lines', { maxLines: 98 });
    assert.deepEqual(err.paths, ['a.txt', 'b.txt', 'c.txt']);
    assert.equal((await mergeDefault(input(b, { maxLines: 99 }))).outcome, 'conflict');
    // Each line ending an editor may show counts once, a line feed after a carriage return included, and so each line git reads.
    assert.equal(lineCount(B('')), 1);
    assert.equal(lineCount(B('a\r\nb\rc\fd\ve\u0085f\u2028g\u2029h\n')), 9);
    assert.equal(lineCount(B('a\r\nb\r\n')), 3);
    // Letters whose last byte in UTF-8 is that of an ending, and those bytes alone, are no line ending.
    assert.equal(lineCount(B('Åéè'.repeat(1000))), 1);
    assert.equal(lineCount(Buffer.from([0x61, 0x85, 0x62, 0xa8, 0x80, 0xa9])), 1);
  });

  it('refuses a merge whose versions git may read add up to more than the budget, counted before git merges anything', async () => {
    const body = 'body line\n'.repeat(9);
    // Two files that both sides changed, each its own way: git reads the base's, the ref's and the default branch's version of each.
    const sides = (ref: string, main: string): Files => ({ 'f.txt': `a${ref}\n${body}z${main}\n`, 'g.txt': `b${ref}\n${body}y${main}\n` });
    const shared = build(sides('', ''), sides(' ref', ''), sides('', ' main'));
    const sum = ['f.txt', 'g.txt'].reduce((n, f) => n + [sides('', ''), sides(' ref', ''), sides('', ' main')].reduce((m, v) => m + Buffer.byteLength(v[f] as string), 0), 0);
    const err = await refusedAs(shared, 'merge_too_much_to_read', { maxReadBytes: sum - 1 });
    assert.deepEqual(err.paths, []);
    assert.equal((await mergeDefault(input(shared, { maxReadBytes: sum }))).outcome, 'merged');
    // The ref renames q.txt to p.txt with a change, the default branch changes another file: git compares p.txt with q.txt.
    const q = `${body}q\n`;
    const pText = `${body}p\n`;
    const renamed = build({ 'q.txt': q, 'k.txt': 'k\n' }, { 'p.txt': pText, 'k.txt': 'k\n' }, { 'q.txt': q, 'k.txt': 'k main\n' });
    await refusedAs(renamed, 'merge_too_much_to_read', { maxReadBytes: q.length + pText.length - 1 });
    assert.equal((await mergeDefault(input(renamed, { maxReadBytes: q.length + pText.length }))).outcome, 'merged');
  });

  it('refuses more than 1000 paths changed on both sides before git merges them, though none would be in conflict', async () => {
    const p = plumb(path.join(temp(), 'clone'));
    const blobs = ['a\nb\nc\nd\ne\n', 'a ref\nb\nc\nd\ne\n', 'a\nb\nc\nd\ne main\n'].map((t) => p.blob(t));
    const treeOf = (oid: string, n: number): string => p.git(['mktree'], `${Array.from({ length: n }, (_, i) => `100644 blob ${oid}\tf${String(i).padStart(4, '0')}.txt`).join('\n')}\n`);
    const commits = (n: number): Built => {
      const base = commitOf(p, treeOf(blobs[0] ?? '', n), [], 'Base');
      const ref = commitOf(p, treeOf(blobs[1] ?? '', n), [base], 'On the ref');
      const def = commitOf(p, treeOf(blobs[2] ?? '', n), [base], 'On main');
      p.git(['checkout', '-q', '-f', '--detach', ref]);
      return { p, base, ref, def };
    };
    await refusedAs(commits(1001), 'merge_too_many_shared_paths');
    assert.equal((await mergeDefault(input(commits(1000)))).outcome, 'merged');
  });

  it('lists only the paths in conflict and compares its tree with git\'s by their differences, and refuses a listing longer than its cap', async () => {
    // Many files neither side changed, with long names: a listing of the whole tree would be far over the cap.
    const many: Files = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`${'d'.repeat(200)}/${String(i).padStart(4, '0')}${'f'.repeat(200)}.txt`, 'same\n']));
    const files = (a: string, log: string): Files => ({ ...many, 'a.txt': `${a}\n`, 'CHANGELOG.md': `# Log\n${log}- one\n` });
    const b = build(files('a', ''), files('ref', '- ref\n'), files('main', '- main\n'));
    const out = await mergeDefault(input(b, { appendOnly: ['CHANGELOG.md'], maxListing: 2048 }));
    assert.deepEqual(out.outcome === 'conflict' ? [out.conflicts, out.appended] : out, [['a.txt'], ['CHANGELOG.md']]);
    // A path in conflict whose name alone is longer than the cap.
    const c = build({ [LONG]: 'a\n' }, { [LONG]: 'ref\n' }, { [LONG]: 'main\n' });
    assert.deepEqual((await refusedAs(c, 'merge_output_too_large', { maxListing: 2048 })).paths, []);
    assert.equal((await mergeDefault(input(c))).outcome, 'conflict');
  });

  it('refuses histories with no commit in common', async () => {
    const p = plumb(path.join(temp(), 'clone'));
    const ref = p.commit({ 'a.txt': 'a\n' }, [], 'One root');
    const def = p.commit({ 'b.txt': 'b\n' }, [], 'Another root');
    p.git(['checkout', '-q', '--detach', ref]);
    await refusedAs({ p, base: '', ref, def }, 'merge_no_base');
  });

  it('refuses a criss-cross history with two merge bases', async () => {
    const p = plumb(path.join(temp(), 'clone'));
    const root = p.commit({ 'a.txt': 'a\n' }, [], 'Root');
    const x = p.commit({ 'a.txt': 'a\n', 'x.txt': 'x\n' }, [root], 'X');
    const y = p.commit({ 'a.txt': 'a\n', 'y.txt': 'y\n' }, [root], 'Y');
    const ref = p.commit({ 'a.txt': 'a\nr\n', 'x.txt': 'x\n', 'y.txt': 'y\n' }, [x, y], 'Ref');
    const def = p.commit({ 'a.txt': 'a\n', 'x.txt': 'x\n', 'y.txt': 'y\nd\n' }, [y, x], 'Main');
    p.git(['checkout', '-q', '--detach', ref]);
    await refusedAs({ p, base: '', ref, def }, 'merge_several_bases');
  });

  it('refuses a merge whose git commands run out of time or write too much', { timeout: 60_000 }, async () => {
    const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'r, which git cannot read\n' }, { 'f.txt': 'd\n' });
    await refusedAs(b, 'merge_output_too_large', { maxOutput: 50 });
    // The ref's version of the file becomes a named pipe, which git blocks on
    // when it opens it, so the merge runs out of time wherever it first reads it.
    const objects = path.resolve(b.p.dir, b.p.git(['rev-parse', '--git-path', 'objects']).trim());
    const oid = b.p.git(['rev-parse', `${b.ref}:f.txt`]).trim();
    const loose = path.join(objects, oid.slice(0, 2), oid.slice(2));
    rmSync(loose, { force: true });
    execFileSync('mkfifo', [loose]);
    const started = Date.now();
    await refusedAs(b, 'merge_time_limit', { timeoutMs: 2000 });
    assert.ok(Date.now() - started < 30_000);
  });

  it('has one time limit for all the git commands of a merge, not one for each', async () => {
    const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'r\n' }, { 'f.txt': 'd\n' });
    // A clock that moves a second each time it is read: each command finds a second less left.
    const ticking = (): (() => number) => {
      let t = 0;
      return () => (t += 1000);
    };
    await refusedAs(b, 'merge_time_limit', { timeoutMs: 5000, clock: ticking() });
    // With time enough for all of them together, the same merge is made.
    assert.equal((await mergeDefault(input(b, { timeoutMs: 600_000, clock: ticking() }))).outcome, 'conflict');
  });
});

// ------------------------------------------------------------- nothing from the repository steers the merge

describe('a merge that no file of either side steers', () => {
  const STEERS: Files[] = [
    { '.gitattributes': '* merge=union\n' },
    { '.gitattributes': '*.txt binary\n' },
    { '.gitattributes': '* -merge\n' },
    { '.gitattributes': '* conflict-marker-size=3\n' },
    { '.gitattributes': '* merge=ours\n' },
    { '.gitattributes': '* text eol=crlf filter=lfs diff=lfs\n' },
    { '.gitattributes': '* merge=custom\n', '.gitconfig': '[merge "custom"]\n\tdriver = true\n[merge]\n\tconflictStyle = merge\n\trenames = false\n' },
    { 'sub/.gitattributes': '* merge=union\n' },
  ];

  /** The outcome with the commit ids in the marks put back to names, so outcomes of different commits compare. */
  function normalised(b: Built, out: MergeOutcome): unknown {
    if (out.outcome !== 'conflict') return out;
    const body = (f: string): string =>
      b.p
        .show(out.conflict_commit, f)
        .toString()
        .replaceAll(b.ref, 'REF')
        .replaceAll(b.def, 'DEFAULT')
        .replaceAll(b.base.slice(0, 7), 'BASE');
    return { conflicts: out.conflicts, appended: out.appended, marker_size: out.marker_size, files: out.conflicts.map(body) };
  }

  it('gives the same outcome and the same marks whatever attributes or settings either side or the base holds', async () => {
    const base = { 'f.txt': 'one\ntwo\n', 'sub/g.txt': 'a\n' };
    const ref = { 'f.txt': 'one\nref\n', 'sub/g.txt': 'r\n' };
    const def = { 'f.txt': 'one\nmain\n', 'sub/g.txt': 'd\n' };
    const plain = build(base, ref, def);
    const expected = normalised(plain, await mergeDefault(input(plain)));
    assert.deepEqual((expected as { conflicts: string[] }).conflicts, ['f.txt', 'sub/g.txt']);
    for (const steer of STEERS) {
      for (const where of ['ref', 'default', 'base', 'all'] as const) {
        const with_ = (files: Files, side: 'ref' | 'default' | 'base'): Files => (where === side || where === 'all' ? { ...files, ...steer } : files);
        const b = build(with_(base, 'base'), with_(ref, 'ref'), with_(def, 'default'));
        const out = await mergeDefault(input(b));
        assert.deepEqual(normalised(b, out), expected, `${JSON.stringify(steer)} on ${where}`);
      }
    }
  });

  it('puts the attribute reset back after the merge, the length of the marks with it', async () => {
    const b = build({ 'f.txt': 'Title\n=======\na\n' }, { 'f.txt': 'Title\n=======\nr\n' }, { 'f.txt': 'Title\n=======\nd\n' });
    await mergeDefault(input(b));
    const { readFileSync } = await import('node:fs');
    assert.equal(readFileSync(path.join(b.p.dir, '.git', 'info', 'attributes'), 'utf8'), ATTRIBUTE_RESET);
  });

  it('handles a rename by the runner\'s fixed setting, whatever the repository says, and refuses a file added in a directory the other side renamed', async () => {
    const body = Array.from({ length: 20 }, (_, i) => `line ${String(i)}\n`).join('');
    // The ref renames a file and the default branch changes it: rename detection carries the change over.
    const renamed = build({ 'old.txt': body }, { 'new.txt': body, '.gitconfig': '[merge]\n\trenames = false\n' }, { 'old.txt': `${body}more\n` });
    const out = await mergeDefault(input(renamed));
    assert.equal(out.outcome, 'merged');
    if (out.outcome === 'merged') {
      assert.equal(renamed.p.show(out.commit, 'new.txt').toString(), `${body}more\n`);
      assert.equal(entries(renamed.p, out.commit).has('old.txt'), false);
    }
    const dir = build({ 'a/x.txt': body, 'k.txt': 'k\n' }, { 'b/x.txt': body, 'k.txt': 'k\n' }, { 'a/x.txt': body, 'a/added.txt': 'new\n', 'k.txt': 'k\n' });
    await refusedAs(dir, 'merge_not_content');
  });
});

// ------------------------------------------------------------- paths that are not UTF-8

describe('paths that are not strict UTF-8', () => {
  const FF = Buffer.from([0xff, 0x2e, 0x6d, 0x64]); // \xff.md
  const FE = Buffer.from([0xfe, 0x2e, 0x6d, 0x64]); // \xfe.md
  const X80 = Buffer.from([0x80, 0x2e, 0x6d, 0x64]); // \x80.md
  const REPLACEMENT = Buffer.from('�.md'); // valid UTF-8 that holds U+FFFD

  /** A clone whose three commits have top-level files with names given as bytes. */
  function buildBytes(base: [Buffer | string, string][], ref: [Buffer | string, string][], def: [Buffer | string, string][]): Built {
    const p = plumb(path.join(temp(), 'clone'));
    const b = commitOf(p, byteTree(p, base), [], 'Base');
    const r = commitOf(p, byteTree(p, ref), [b], 'On the ref');
    const d = commitOf(p, byteTree(p, def), [b], 'On the default branch');
    p.git(['checkout', '-q', '--detach', r]);
    return { p, base: b, ref: r, def: d };
  }

  it('refuses a merge that touches a path that is not strict UTF-8 or holds U+FFFD, in conflict or not, and names it escaped', async () => {
    const NOT_UTF8 = 'merge_path_not_utf8';
    // In conflict, and named in append_only by the text a lossy decoder gives it.
    const conflict = buildBytes([[FF, 'a\n']], [[FF, 'a\nref\n']], [[FF, 'a\nmain\n']]);
    assert.deepEqual((await refusedAs(conflict, NOT_UTF8, { appendOnly: [FF.toString('utf8')] })).paths, ['\\xff.md']);
    // Changed on the default branch only, so git would merge it cleanly.
    const clean = buildBytes([[FE, 'x\n'], ['a.txt', 'a\n']], [[FE, 'x\n'], ['a.txt', 'a ref\n']], [[FE, 'x main\n'], ['a.txt', 'a\n']]);
    assert.deepEqual((await refusedAs(clean, NOT_UTF8)).paths, ['\\xfe.md']);
    // Added by the ref with a name that is valid UTF-8 and holds U+FFFD, and deleted by the default branch.
    const added = buildBytes([[X80, 'x\n'], ['a.txt', 'a\n']], [[X80, 'x\n'], [REPLACEMENT, 'r\n'], ['a.txt', 'a ref\n']], [['a.txt', 'a main\n']]);
    assert.deepEqual((await refusedAs(added, NOT_UTF8)).paths.sort(), ['\\x80.md', '\\xef\\xbf\\xbd.md']);
  });

  it('merges as before when such a path is in the base and neither side touches it', async () => {
    const b = buildBytes([[FF, 'x\n'], ['a.txt', 'a\n'], ['b.txt', 'b\n']], [[FF, 'x\n'], ['a.txt', 'a ref\n'], ['b.txt', 'b\n']], [[FF, 'x\n'], ['a.txt', 'a\n'], ['b.txt', 'b main\n']]);
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'merged');
  });

  it('checks a merged tree against git\'s by the bytes of each path, so a settled path that is not git\'s path in conflict is refused', async () => {
    const p = plumb(path.join(temp(), 'clone'));
    const marked = 'a\n<<<<<<< r\nref\n=======\nmain\n>>>>>>> d\n';
    const settled = 'a\nmain\nref\n';
    const versions = ['a\n', 'a\nref\n', 'a\nmain\n'].map(B);
    const gits = byteTree(p, [[FF, marked], ['README.md', 'r\n']]);
    // The rule's result written at the bytes of a lossy decoding of the path, beside git's file with its marks.
    const lossy = byteTree(p, [[FF, marked], [REPLACEMENT, settled], ['README.md', 'r\n']]);
    assert.deepEqual(await mergedTreeProblem(p.dir, gits, lossy, new Map([['\uFFFD.md', { data: B(settled), versions }]]), 7), { problem: "a settled path is not a file in conflict in git's merge", path: '\\xef\\xbf\\xbd.md' });
    // A path outside the settled ones that differs from git's merge.
    const other = byteTree(p, [[FF, marked], ['README.md', 'changed\n']]);
    assert.deepEqual(await mergedTreeProblem(p.dir, gits, other, new Map(), 7), { problem: "a path that was not settled differs from git's merge", path: 'README.md' });
    // The settled file with what the runner did not write, or with a mark in it.
    const named = byteTree(p, [['f.md', marked], ['README.md', 'r\n']]);
    const wrong = byteTree(p, [['f.md', 'a\nmain\n'], ['README.md', 'r\n']]);
    assert.deepEqual(await mergedTreeProblem(p.dir, named, wrong, new Map([['f.md', { data: B(settled), versions }]]), 7), { problem: 'a settled path does not hold what the runner wrote', path: 'f.md' });
    const withMark = 'a\n<<<<<<< r\nref\n';
    const kept = byteTree(p, [['f.md', withMark], ['README.md', 'r\n']]);
    assert.deepEqual(await mergedTreeProblem(p.dir, named, kept, new Map([['f.md', { data: B(withMark), versions }]]), 7), { problem: 'a settled path holds a mark', path: 'f.md' });
    const right = byteTree(p, [['f.md', settled], ['README.md', 'r\n']]);
    assert.equal(await mergedTreeProblem(p.dir, named, right, new Map([['f.md', { data: B(settled), versions }]]), 7), undefined);
  });

  it('counts the lines of the settled files and their versions before it reads any, and refuses a change with more than it reads in one check', async () => {
    const ten = (tag: string): string => Array.from({ length: 10 }, (_, i) => `${tag}${String(i)}\n`).join('');
    const b = build({ 'a.txt': ten('o') }, { 'a.txt': ten('r') }, { 'a.txt': ten('d') });
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome !== 'conflict') return;
    const settled = b.p.commit({ 'a.txt': ten('s') }, [b.ref, b.def], 'Settled');
    const from = b.p.git(['rev-parse', `${out.conflict_commit}^{tree}`]).trim();
    const to = b.p.git(['rev-parse', `${settled}^{tree}`]).trim();
    const settle = { conflicts: out.conflicts, markerSize: out.marker_size, parents: [b.ref, b.def] as const };
    // The settled file and three versions, 11 each.
    assert.deepEqual(await settleFindings(b.p.dir, from, to, settle, 1 << 20, { maxLines: 44 }), []);
    const f = await settleFindings(b.p.dir, from, to, settle, 1 << 20, { maxLines: 43 });
    assert.deepEqual(f.map((x) => [x.rule, x.path]), [['merge_too_many_lines', '']]);
    // A file of marks gives as many findings as the runner keeps of a rule, the last with the count of the rest.
    const marked = b.p.commit({ 'a.txt': '=======\n'.repeat(150) }, [b.ref, b.def], 'Marked');
    const marks = await settleFindings(b.p.dir, from, b.p.git(['rev-parse', `${marked}^{tree}`]).trim(), settle, 1 << 20);
    assert.equal(marks.length, 100);
    assert.deepEqual([marks[99]?.rule, marks[99]?.line, marks[99]?.more], ['merge_mark_left', 100, 50]);
  });

  it('checks a settling change with a cap on each listing, and gives a finding for a listing longer than the cap', async () => {
    const b = build({ [LONG]: 'a\n', 'b.txt': 'b\n' }, { [LONG]: 'ref\n', 'b.txt': 'b\n' }, { [LONG]: 'main\n', 'b.txt': 'b\n' });
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome !== 'conflict') return;
    const from = b.p.git(['rev-parse', `${out.conflict_commit}^{tree}`]);
    const to = b.p.tree({ [LONG]: 'ref and main\n', 'b.txt': 'b\n' });
    const settle = { conflicts: out.conflicts, markerSize: out.marker_size, parents: [b.ref, b.def] as const };
    assert.deepEqual(await settleFindings(b.p.dir, from, to, settle, 1 << 20), []);
    assert.deepEqual(
      (await settleFindings(b.p.dir, from, to, settle, 1 << 20, { maxListing: 2048 })).map((f) => f.rule),
      ['merge_output_too_large'],
    );
  });

  it('checks a settling change under a time limit, and gives a finding when git runs past it', { timeout: 60_000 }, async () => {
    const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'ref\n' }, { 'f.txt': 'main\n' });
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome !== 'conflict') return;
    const from = b.p.git(['rev-parse', `${out.conflict_commit}^{tree}`]);
    // A tree whose loose object is a named pipe: git blocks opening it, so the limit is reached whatever the load on the machine.
    const objects = path.resolve(b.p.dir, b.p.git(['rev-parse', '--git-path', 'objects']));
    mkdirSync(path.join(objects, 'ab'), { recursive: true });
    execFileSync('mkfifo', [path.join(objects, 'ab', 'c'.repeat(38))]);
    const started = Date.now();
    const settle = { conflicts: out.conflicts, markerSize: out.marker_size, parents: [b.ref, b.def] as const };
    const findings = await settleFindings(b.p.dir, from, `ab${'c'.repeat(38)}`, settle, 1 << 20, { timeoutMs: 300 });
    assert.deepEqual(findings.map((f) => f.rule), ['merge_time_limit']);
    assert.ok(Date.now() - started < 30_000);
  });

  it('gives the check of a settling change a finding of merge_git_failed when git fails on what it reads, by its status or by a signal, whatever the version of git', async () => {
    const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'ref\n' }, { 'f.txt': 'main\n' });
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome !== 'conflict') return;
    const from = b.p.git(['rev-parse', `${out.conflict_commit}^{tree}`]);
    const settle = { conflicts: out.conflicts, markerSize: out.marker_size, parents: [b.ref, b.def] as const };
    const to = b.p.git(['mktree'], `100644 blob ${b.p.git(['hash-object', '-w', '--stdin'], 'settled\n')}\tf.txt\n`);
    for (const { how, ending } of GIT_FAILURES) {
      const findings = await withFailingDiffTree(how, () => settleFindings(b.p.dir, from, to, settle, 1 << 20));
      assert.deepEqual(
        findings.map((f) => [f.rule, f.detail]),
        [['merge_git_failed', `the check of the settled files could not be made: git diff-tree ${ending}`]],
      );
    }
  });

  it('answers a fault of the clone itself in the check of a settling change as an error of the runner, and logs what git wrote', async () => {
    const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'ref\n' }, { 'f.txt': 'main\n' });
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome !== 'conflict') return;
    const from = b.p.git(['rev-parse', `${out.conflict_commit}^{tree}`]);
    const settle = { conflicts: out.conflicts, markerSize: out.marker_size, parents: [b.ref, b.def] as const };
    const to = b.p.git(['mktree'], `100644 blob ${b.p.git(['hash-object', '-w', '--stdin'], 'settled\n')}\tf.txt\n`);
    const full = keptLog();
    const err = await withFailingDiffTree("echo 'fatal: unable to write new index file: No space left on device' >&2\n  exit 128", () =>
      settleFindings(b.p.dir, from, to, settle, 1 << 20, { log: full.log }),
    ).then(
      (o) => o,
      (e: unknown) => e,
    );
    assert.ok(err instanceof GitError, JSON.stringify(err));
    assert.deepEqual(full.events.map((e) => e.event), ['merge_git_error']);
    // What content causes is a finding, and logged too.
    const deep = keptLog();
    const findings = await withFailingDiffTree(GIT_FAILURES[0].how, () => settleFindings(b.p.dir, from, to, settle, 1 << 20, { log: deep.log }));
    assert.deepEqual(findings.map((f) => f.rule), ['merge_git_failed']);
    assert.deepEqual(deep.events.map((e) => [e.event, e.fields['stderr']]), [['merge_git_failed', 'fatal: exceeded maximum allowed tree depth']]);
  });

  it('reads at most 1 MiB of a settled file, whatever the file limit is set to, and finds a larger one too large', async () => {
    const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'ref\n' }, { 'f.txt': 'main\n' });
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome !== 'conflict') return;
    const from = b.p.git(['rev-parse', `${out.conflict_commit}^{tree}`]);
    const settle = { conflicts: out.conflicts, markerSize: out.marker_size, parents: [b.ref, b.def] as const };
    const settled = (size: number): string => b.p.git(['mktree'], `100644 blob ${b.p.git(['hash-object', '-w', '--stdin'], 'x\n'.repeat(size / 2))}\tf.txt\n`);
    // Two versions of the largest size the merge reads, in full, fit.
    assert.equal(SETTLE_MAX_FILE_BYTES, 2 * MERGE_MAX_FILE_BYTES);
    assert.deepEqual(await settleFindings(b.p.dir, from, settled(SETTLE_MAX_FILE_BYTES), settle, 16 << 20), []);
    const findings = await settleFindings(b.p.dir, from, settled(SETTLE_MAX_FILE_BYTES + 2), settle, 16 << 20);
    assert.deepEqual(findings, [{ rule: 'file_too_large', path: 'f.txt', detail: `larger than ${String(SETTLE_MAX_FILE_BYTES)} bytes, the most the check reads of a settled file, so it cannot be read for marks` }]);
    // A lower file limit still holds.
    assert.equal((await settleFindings(b.p.dir, from, settled(4096), settle, 1024))[0]?.detail, 'larger than RUNNER_MAX_FILE_BYTES, so it cannot be read for marks');
  });

  it('checks a settling change that adds a tree 2,100 directories deep where this git reads it, and gives merge_git_failed where it does not', async () => {
    // As for the merge, a higher core.maxTreeDepth stands for a git that reads the tree.
    for (const maxTreeDepth of [null, '100000']) {
      const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'ref\n' }, { 'f.txt': 'main\n' });
      if (maxTreeDepth !== null) b.p.git(['config', 'core.maxTreeDepth', maxTreeDepth]);
      const out = await mergeDefault(input(b));
      assert.equal(out.outcome, 'conflict');
      if (out.outcome !== 'conflict') return;
      const from = b.p.git(['rev-parse', `${out.conflict_commit}^{tree}`]);
      const settle = { conflicts: out.conflicts, markerSize: out.marker_size, parents: [b.ref, b.def] as const };
      // f.txt settled, and the deep tree added beside it, which is outside the conflicts.
      const settled = b.p.git(['mktree'], `100644 blob ${b.p.git(['hash-object', '-w', '--stdin'], 'settled\n')}\tf.txt\n`);
      const to = withDeep(b.p, settled, 2100);
      const rules = (await settleFindings(b.p.dir, from, to, settle, 1 << 20)).map((f) => f.rule);
      assert.deepEqual(rules, gitReads(b.p, from, to) ? ['merge_path_not_in_conflict'] : ['merge_git_failed'], String(maxTreeDepth));
    }
  });

  it('runs one merge or check at a time, and a request that waits for its turn spends its own time limit', { timeout: 60_000 }, async () => {
    const b = build({ 'f.txt': 'a\n' }, { 'f.txt': 'ref\n' }, { 'f.txt': 'main\n' });
    const out = await mergeDefault(input(b));
    assert.equal(out.outcome, 'conflict');
    if (out.outcome !== 'conflict') return;
    const from = b.p.git(['rev-parse', `${out.conflict_commit}^{tree}`]);
    // A check that blocks git on a named pipe holds its turn until its limit of two seconds passes.
    const objects = path.resolve(b.p.dir, b.p.git(['rev-parse', '--git-path', 'objects']));
    mkdirSync(path.join(objects, 'ab'), { recursive: true });
    execFileSync('mkfifo', [path.join(objects, 'ab', 'c'.repeat(38))]);
    const settle = { conflicts: out.conflicts, markerSize: out.marker_size, parents: [b.ref, b.def] as const };
    let checkEnded = 0;
    const blocked = settleFindings(b.p.dir, from, `ab${'c'.repeat(38)}`, settle, 1 << 20, { timeoutMs: 2000 }).then((f) => {
      checkEnded = Date.now();
      return f;
    });
    // A merge of another repository asked for meanwhile with 300 ms runs out of time waiting.
    const other = build({ 'g.txt': 'a\n' }, { 'g.txt': 'ref\n' }, { 'g.txt': 'main\n' });
    await refusedAs(other, 'merge_time_limit', { timeoutMs: 300 });
    assert.equal(checkEnded, 0);
    // One with time enough runs once the check has ended.
    assert.equal((await mergeDefault(input(other))).outcome, 'conflict');
    assert.ok(checkEnded > 0, 'the merge ran before the check had ended');
    assert.deepEqual((await blocked).map((f) => f.rule), ['merge_time_limit']);
  });

  it('reads a settling change by the bytes of its paths, so a path whose name decodes like the one in conflict stays outside it', async () => {
    const p = plumb(path.join(temp(), 'clone'));
    const marked = '<<<<<<< r\nline from the ref\n=======\nline from main\n>>>>>>> d\n';
    const x = byteTree(p, [[X80, marked], [FE, 'untouched\n']]);
    const base = commitOf(p, byteTree(p, [[X80, 'line\n'], [FE, 'untouched\n']]), [], 'Base');
    const ref = commitOf(p, byteTree(p, [[X80, 'line from the ref\n'], [FE, 'untouched\n']]), [base], 'On the ref');
    const def = commitOf(p, byteTree(p, [[X80, 'line from main\n'], [FE, 'untouched\n']]), [base], 'On main');
    // The writer leaves the file in conflict as it is, rewrites a file that was not in conflict and adds one,
    // and all three names decode to the same text with U+FFFD in place of the byte.
    const w = byteTree(p, [[X80, marked], [FE, 'rewritten\n'], [FF, 'added\n']]);
    const findings = await settleFindings(p.dir, x, w, { conflicts: [X80.toString('utf8')], markerSize: 7, parents: [ref, def] }, 1024 * 1024);
    assert.deepEqual(
      findings.map((f) => [f.rule, f.path]),
      [
        ['merge_path_not_in_conflict', '\\xfe.md'],
        ['merge_path_not_in_conflict', '\\xff.md'],
        ['merge_conflict_not_a_file', '�.md'],
      ],
    );
  });
});
