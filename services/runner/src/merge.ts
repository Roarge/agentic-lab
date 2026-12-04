// The merge of the repository's default branch into a workspace's ref, made
// when the workspace is made (D-063), and the checks on a run that settles
// what git could not merge.
//
// git merge-tree computes the merge from the objects alone. It runs in the
// clean clone with the runner's own settings on the command line, no system
// or global configuration, and an $GIT_DIR/info/attributes that sets back
// every attribute git acts on, so no .gitattributes, merge driver, filter,
// textconv, hook or setting from either side changes the result. The runner
// then reads git's account of each conflict, refuses the kinds it does not
// hand to a writer, applies the append-only rule where it is asked for and
// proven to hold, and makes the commit itself.

import { promises as fs } from 'node:fs';
import path from 'node:path';

import { compileGlobs } from './glob.js';
import { ATTRIBUTE_RESET, git, gitBuffer, GitError, type GitOptions, gitStatus, timeLeft } from './git.js';
import { byteKey, isUtf8Path, pathBytes, pathText, splitZ } from './gitpath.js';
import { CappedFindings, type Finding, isPackageManagerConfig, LOCKFILES, readBlobs } from './inspect.js';
import type { Logger } from './log.js';
import { pathLimitProblem, pathProblem } from './patch.js';

/** The length git gives a conflict mark unless the runner asks for more. */
export const DEFAULT_MARKER_SIZE = 7;
/** The longest mark the runner asks for. A file that would need a longer one is refused. */
export const MAX_MARKER_SIZE = 200;
/** The most paths that may be in conflict. */
export const MAX_CONFLICTS = 100;
/**
 * The most paths that both sides may have changed, each in its own way. git
 * reads every version of such a path to merge it, so they are counted before
 * git merges anything.
 */
export const MAX_SHARED_PATHS = 1000;
/**
 * The most paths one side may have changed since the merge base. The two
 * lists of what each side changed are held while the merge is checked, and
 * this bounds them. Counted from git's listing before it is split.
 */
export const MAX_CHANGED_PATHS = 12_000;
/**
 * git's rename limit for the merge, and the most paths a side that both adds
 * and deletes may add and delete together while the other side changed the
 * tree. Every path such a side adds or deletes is a candidate in git's search
 * for renames, which reads it. Within this cap the candidates of a side never
 * pass git's limit, which stands for that number squared, so git never gives
 * up the search.
 */
export const RENAME_LIMIT = 7000;
/**
 * The most that the versions git may read to merge may add up to, as the
 * sizes git records them, unless the caller sets another figure
 * (RUNNER_MERGE_READ_MB). git's memory while it merges grows with what it
 * reads, so the budget bounds it. See the README for the peak measured at it.
 */
export const DEFAULT_MERGE_READ_BYTES = 16 * 1024 * 1024;
/**
 * The largest file git may read to merge, whatever RUNNER_MAX_FILE_BYTES is:
 * git's memory grows with the lines of the largest file it merges, and adds
 * to what its search for renames takes. With git 2.43, one file in lines of
 * one byte that both sides changed took git to 145 MB at 512 KiB and to 285
 * MB at 1 MiB, and beside renamed files up to the budget of 16 MiB to 265
 * MB and 391 MB. See the README.
 */
export const MERGE_MAX_FILE_BYTES = 512 * 1024;

/**
 * The most the check of a settling run reads of one settled file, whatever
 * RUNNER_MAX_FILE_BYTES is: two versions of the largest the merge reads, in
 * full. A larger settled file is found too large, so the check's memory and
 * its longest stretch without a turn for the event loop are the same at any
 * file limit.
 */
export const SETTLE_MAX_FILE_BYTES = 2 * MERGE_MAX_FILE_BYTES;
/**
 * The most lines the runner reads in one merge, over the three versions of
 * every file git left in conflict, counted by lineCount, which counts each
 * line an editor may show and so never fewer than git reads. A file the rule settles
 * has fewer lines than its two sides together, so it adds no more than that.
 * Two files of the largest size the merge reads, MERGE_MAX_FILE_BYTES, in
 * lines of one byte fit, with their three versions.
 */
export const MAX_MERGE_LINES = 4 * 1024 * 1024;

/**
 * The most lines one check of a settling change reads: the same versions and
 * the files the writer wrote, which may hold as many lines as the versions.
 */
export const MAX_SETTLE_LINES = 2 * MAX_MERGE_LINES;
/** The time all the git commands of one merge may take, the wait for its turn included. */
export const MERGE_TIMEOUT_MS = 120_000;
/** The most git merge-tree may write about one merge. */
export const MAX_MERGE_OUTPUT = 16 * 1024 * 1024;
/**
 * The most git diff-tree may write about what one side changed since the
 * merge base. With MAX_CHANGED_PATHS it bounds the two lists the merge holds:
 * the runner keeps about five times the listing's bytes for them.
 */
export const MAX_CHANGES_OUTPUT = 2 * 1024 * 1024;
/**
 * The most one listing of named paths, or the comparison of git's merge tree
 * with the runner's, may write. Each lists the paths in conflict or what the
 * runner changed, a hundred paths at most, so they are short by construction.
 */
export const MAX_LISTING_OUTPUT = 1024 * 1024;
/**
 * Where the commit that holds the conflict marks is kept while the workspace
 * waits for a run to settle it. Outside refs/heads and refs/tags, so a copy
 * cloned from the clean clone does not get it unless it is fetched by name,
 * and nothing ever pushes it.
 */
export const CONFLICT_REF = 'refs/runner/conflict';
/** Keeps the runner's merge commit reachable in the clean clone, so that nothing prunes it before a run builds on it. */
export const MERGED_REF = 'refs/runner/merged';

/**
 * The runner's settings for the merge, given on the command line, where they
 * win over any file. git merge-tree detected renames with merge.renames set
 * to false in git 2.43, and no other version was tried, so the runner sets
 * detection on and fixes the rest: git's own similarity threshold, a
 * fixed limit, and a file that one side adds inside a directory the other
 * side renamed is a conflict, never moved. diff3 marks show the merge base
 * between the two sides.
 */
export const MERGE_SETTINGS = [
  'merge.conflictStyle=diff3',
  'merge.renames=true',
  'diff.renames=true',
  'merge.directoryRenames=conflict',
  `merge.renameLimit=${String(RENAME_LIMIT)}`,
  `diff.renameLimit=${String(RENAME_LIMIT)}`,
  'merge.renormalize=false',
  'core.attributesFile=/dev/null',
  'core.autocrlf=false',
];

/** The refusals of a merge, each with the code the caller acts on. Texts never repeat a path. */
export const MERGE_REFUSALS = {
  merge_no_default_branch: 'the repository names no default branch, or the clone does not hold it',
  merge_no_base: 'the ref and the default branch have no commit in common',
  merge_path_not_utf8: 'a path that the merge touches is not strict UTF-8, or holds U+FFFD',
  merge_several_bases: 'the ref and the default branch have more than one merge base',
  merge_submodule: 'a side changed a submodule, and the runner does not merge submodules',
  merge_binary: 'a file in conflict is binary',
  merge_not_content: 'a conflict is not about the content of one file: a file deleted on one side and changed on the other, a rename, a file against a directory, a change of type or of mode, or a symlink',
  merge_closed_path: 'a path that the request closes to every writer is in conflict',
  merge_dependency_file: 'package.json, a lockfile or a package manager setting is in conflict, and a writer could not settle it without a dependency change',
  merge_path_refused: 'a path in conflict is one the inspection refuses whatever the file holds, so no settlement of it could be published',
  merge_too_many_conflicts: `more than ${String(MAX_CONFLICTS)} paths are in conflict`,
  merge_too_many_shared_paths: `more than ${String(MAX_SHARED_PATHS)} paths were changed on both sides`,
  merge_too_many_changed_paths: `a side changed more than ${String(MAX_CHANGED_PATHS)} paths since the merge base`,
  merge_rename_limit: `a side that both added and deleted paths added and deleted more than ${String(RENAME_LIMIT)} of them, which git would all compare to find renames, while the other side changed the tree`,
  merge_file_too_large: `a version of a file that git would read to merge it, or that is in conflict, is larger than RUNNER_MAX_FILE_BYTES or than the ${String(MERGE_MAX_FILE_BYTES)} bytes a merge reads of one file`,
  merge_too_much_to_read: 'the versions of files that git would read to merge add up to more than RUNNER_MERGE_READ_MB',
  merge_too_many_lines: `the versions of the files in conflict hold more than ${String(MAX_MERGE_LINES)} lines in all, more than the runner reads in one merge`,
  merge_mark_like_content: `a file in conflict holds a line that starts with ${String(MAX_MARKER_SIZE)} or more of one of the characters git writes its conflict marks with`,
  merge_time_limit: `the merge, its wait for its turn and its git commands, took longer than ${String(MERGE_TIMEOUT_MS / 1000)} seconds in all`,
  merge_output_too_large: `git's account of the merge is larger than ${String(MAX_MERGE_OUTPUT)} bytes, its list of what a side changed larger than ${String(MAX_CHANGES_OUTPUT)}, or a listing of the paths in conflict larger than ${String(MAX_LISTING_OUTPUT)}`,
  merge_check_failed: "the runner's own check of the merged tree did not hold, so no commit was made",
  merge_git_failed: "a git command of the merge failed on the repository's content, such as a tree deeper than git reads",
} as const;
export type MergeRefusalCode = keyof typeof MERGE_REFUSALS;

export class MergeRefused extends Error {
  override name = 'MergeRefused';
  constructor(
    readonly code: MergeRefusalCode,
    /** The paths concerned, at most MAX_CONFLICTS of them. */
    readonly paths: string[] = [],
    /** What failed, for merge_check_failed. Never a path. */
    detail?: string,
  ) {
    super(detail === undefined ? MERGE_REFUSALS[code] : `${MERGE_REFUSALS[code]}: ${detail}`);
  }
}

/** A failure of the runner's own check of a merge, which no content of the repository should cause, as a refusal with its own code. */
export function checkFailed(failure: { problem: string; path?: string }): MergeRefused {
  return new MergeRefused('merge_check_failed', failure.path === undefined ? [] : [failure.path], failure.problem);
}

// ------------------------------------------------------------- lines and marks

const MARK_BYTES = [0x3c, 0x7c, 0x3d, 0x3e]; // < | = >
const EMPTY = Buffer.alloc(0);

// The functions below that the merge and the settle check run read a file
// by the offsets of its lines and never make a view of each line, since a
// view of each of a million short lines took the runner's own memory past
// 600 MB. splitLines and shownLines, which do, are kept for the tests.

/**
 * The lines of a file as an editor may show them, eachShownLine's endings
 * counted and one more, which is never fewer than the lines git reads, since
 * every line feed ends one. A byte that ends U+0085, U+2028 or U+2029 counts
 * only after the bytes that start it, so a letter such as é, whose last byte
 * is the same, does not.
 */
export function lineCount(data: Buffer): number {
  let n = 1;
  for (let i = 0; i < data.length; i++) {
    const c = data[i] ?? 0;
    if (c > 0x0d && c < 0x85) continue;
    if (c === 0x0a || c === 0x0b || c === 0x0c) n++;
    else if (c === 0x0d) {
      if (data[i + 1] !== 0x0a) n++;
    } else if (c === 0x85) {
      if (data[i - 1] === 0xc2) n++;
    } else if (c === 0xa8 || c === 0xa9) {
      if (data[i - 1] === 0x80 && data[i - 2] === 0xe2) n++;
    }
  }
  return n;
}

/** Calls each with the start and the end of each line as git reads them, the line feed included. */
function eachLine(data: Buffer, each: (start: number, end: number) => void): void {
  let start = 0;
  while (start < data.length) {
    const nl = data.indexOf(0x0a, start);
    const end = nl === -1 ? data.length : nl + 1;
    each(start, end);
    start = end;
  }
}

/** The lines of a file, each with its line feed. The last one has none when the file does not end in one. */
export function splitLines(data: Buffer): Buffer[] {
  const lines: Buffer[] = [];
  eachLine(data, (start, end) => lines.push(data.subarray(start, end)));
  return lines;
}

const BLANK = /^\s*$/u;

/** True for bytes that hold something other than whitespace, as JavaScript's \s reads it, white space of Unicode included. */
function holdsText(data: Buffer, start: number, end: number): boolean {
  let ascii = true;
  for (let i = start; i < end; i++) {
    const c = data[i] ?? 0;
    if (c >= 0x80) ascii = false;
    else if (c !== 0x20 && (c < 0x09 || c > 0x0d)) return true;
  }
  return !ascii && !BLANK.test(LENIENT.decode(data.subarray(start, end)));
}

/** The end of a line without its line feed and a carriage return before it. */
function bodyEnd(data: Buffer, start: number, end: number): number {
  let e = end;
  if (e > start && data[e - 1] === 0x0a) e--;
  if (e > start && data[e - 1] === 0x0d) e--;
  return e;
}

/** How many times the byte at start repeats from there, before end, when it is one of < | = >. Otherwise 0. */
function leadingMarkRun(data: Buffer, start = 0, end = data.length): number {
  const first = data[start];
  if (start >= end || first === undefined || !MARK_BYTES.includes(first)) return 0;
  let n = 1;
  while (start + n < end && data[start + n] === first) n++;
  return n;
}

/**
 * The length of the marks for a merge whose files in conflict have these
 * versions: one more than the longest run of <, |, = or > that starts a line
 * in any of them, and at least git's 7. Lines are read both as git reads them
 * and as an editor shows them, as the check of a settled file reads them. A
 * line of any version then never starts with as many as a mark has, under
 * either reading, so a mark can always be told from the content of either
 * side, and no line a version holds can stand for one.
 */
export function markerSizeFor(versions: readonly Buffer[]): number {
  // One pass serves both readings. A line feed ends a line under both, so
  // every line as git reads it starts where a shown line starts, and its run
  // ends at a byte that is not a mark, at or before the end of the shown
  // line. The shown run, which only removes characters outside ASCII, is
  // never shorter.
  let longest = 0;
  for (const data of versions) {
    eachShownLine(data, (start, end) => (longest = Math.max(longest, shownMarkRun(data, start, shownBodyEnd(data, start, end)))));
  }
  return Math.max(DEFAULT_MARKER_SIZE, longest + 1);
}

/**
 * The one-based numbers of the lines that are conflict marks for a merge
 * made with marks of this length: a line that starts with that many or more
 * of one of <, |, = and >, whatever follows. git writes its marks as exactly
 * that many, then a space and a label or the end of the line. A writer's own
 * line in that form counts as a mark too, since no version of the file held
 * one.
 */
export function markLines(data: Buffer, size: number): number[] {
  const found: number[] = [];
  let n = 0;
  eachLine(data, (start, end) => {
    n++;
    if (leadingMarkRun(data, start, end) >= size) found.push(n);
  });
  return found;
}

/**
 * The shortest run of one of <, |, = and > at the start of a line that reads
 * as a conflict mark in a file a merge settled. git's marks are never shorter.
 */
export const SETTLED_MARK_RUN = 7;

/**
 * Calls each with the start and the end of each line as an editor may show
 * it: a line ends after a line feed, after a carriage return that no line
 * feed follows, after a form feed or a vertical tab, and after U+0085,
 * U+2028 or U+2029 written in UTF-8. Each line keeps its ending.
 */
function eachShownLine(data: Buffer, each: (start: number, end: number) => void): void {
  let start = 0;
  for (let i = 0; i < data.length; i++) {
    const end = breakAt(data, i);
    if (end === 0) continue;
    each(start, i + end);
    start = i + end;
    i += end - 1;
  }
  if (start < data.length) each(start, data.length);
}

/** A file's lines as eachShownLine reads them. */
export function shownLines(data: Buffer): Buffer[] {
  const lines: Buffer[] = [];
  eachShownLine(data, (start, end) => lines.push(data.subarray(start, end)));
  return lines;
}

/** The length of the line break that starts at i, as eachShownLine reads them, or 0. A carriage return before a line feed is not one: the line feed is. */
function breakAt(data: Buffer, i: number): number {
  const c = data[i];
  if (c === 0x0a || c === 0x0b || c === 0x0c) return 1;
  if (c === 0x0d) return data[i + 1] === 0x0a ? 0 : 1;
  if (c === 0xc2 && data[i + 1] === 0x85) return 2;
  if (c === 0xe2 && data[i + 1] === 0x80 && (data[i + 2] === 0xa8 || data[i + 2] === 0xa9)) return 3;
  return 0;
}

/** The end of a line of eachShownLine without its ending, a carriage return before a line feed included. */
function shownBodyEnd(data: Buffer, start: number, end: number): number {
  const n = end - start;
  if (n >= 3 && data[end - 3] === 0xe2 && data[end - 2] === 0x80 && (data[end - 1] === 0xa8 || data[end - 1] === 0xa9)) return end - 3;
  if (n >= 2 && data[end - 2] === 0xc2 && data[end - 1] === 0x85) return end - 2;
  const last = data[end - 1];
  if (n >= 1 && (last === 0x0b || last === 0x0c || last === 0x0d)) return end - 1;
  return bodyEnd(data, start, end);
}

const LENIENT = new TextDecoder('utf-8', { ignoreBOM: true });
const HIDDEN = /\p{Default_Ignorable_Code_Point}/gu;

/**
 * The run of one of <, |, = and > that the bytes from start to end begin
 * with as they are shown: every default-ignorable character is removed
 * first, wherever it stands, since an editor shows it as nothing. A byte
 * order mark is one.
 */
function shownMarkRun(data: Buffer, start: number, end: number): number {
  // Every default-ignorable character is outside ASCII, so a line that
  // starts with an ASCII byte other than a mark shows no mark.
  const first = data[start] ?? 0;
  if (start >= end || (first < 0x80 && !MARK_BYTES.includes(first))) return 0;
  let ascii = true;
  for (let i = start; i < end && ascii; i++) if ((data[i] ?? 0) >= 0x80) ascii = false;
  if (ascii) return leadingMarkRun(data, start, end);
  const shown = LENIENT.decode(data.subarray(start, end)).replace(HIDDEN, '');
  const c = shown[0];
  if (c === undefined || !'<|=>'.includes(c)) return 0;
  let n = 1;
  while (shown[n] === c) n++;
  return n;
}

/**
 * The one-based numbers of the lines of a settled file that read as conflict
 * marks: lines that start with markerSize or more of one of <, |, = and >, as
 * shownMarkRun reads them, whatever the versions hold, and lines that start
 * with SETTLED_MARK_RUN or more and are not a line of any of the versions
 * given. Lines are those of eachShownLine, compared without their endings.
 * Only the lines that could read as a mark are kept as text, the file's and
 * the versions' alike.
 */
export function settledMarkLines(data: Buffer, versions: readonly Buffer[], markerSize: number): number[] {
  const found: number[] = [];
  const doubtful = new Map<string, number[]>();
  let n = 0;
  eachShownLine(data, (start, end) => {
    n++;
    const body = shownBodyEnd(data, start, end);
    const run = shownMarkRun(data, start, body);
    if (run >= markerSize) found.push(n);
    else if (run >= SETTLED_MARK_RUN) {
      const key = data.toString('latin1', start, body);
      const lines = doubtful.get(key);
      if (lines === undefined) doubtful.set(key, [n]);
      else lines.push(n);
    }
  });
  if (doubtful.size > 0) {
    for (const v of versions) {
      eachShownLine(v, (start, end) => {
        const body = shownBodyEnd(v, start, end);
        if (shownMarkRun(v, start, body) >= SETTLED_MARK_RUN) doubtful.delete(v.toString('latin1', start, body));
      });
    }
  }
  for (const lines of doubtful.values()) for (const n of lines) found.push(n);
  return found.sort((a, b) => a - b);
}

/** The offset of the start of each line of a file as git reads it, and the file's length last. */
function lineStarts(data: Buffer): Uint32Array {
  let count = 0;
  eachLine(data, () => count++);
  const starts = new Uint32Array(count + 1);
  let i = 0;
  eachLine(data, (start) => (starts[i++] = start));
  starts[count] = data.length;
  return starts;
}

/**
 * The append-only rule, on the merge base's version of a file and the two
 * sides'. It holds when each side, relative to the base, did nothing but
 * insert one run of whole lines, and both runs can stand at the same place
 * in the base. The result is the base with the default branch's lines and
 * then the ref's at that place. Returns null when the precondition does not
 * hold, and the file stays in conflict.
 *
 * Where a run could stand at several places, because the lines around it
 * repeat, the places form a range, and any place in both sides' ranges gives
 * the same result. The result is refused too when it would join two lines,
 * which happens only when the default branch's run ends the file without a
 * line feed and the ref's run follows it, and when the two runs share a line
 * that holds more than whitespace, compared without its line feed and a
 * carriage return before it, since both sides may then have added the same
 * thing. Blank lines and lines of whitespace are kept from both sides. Moving a
 * run within its range only turns it round, so the lines it holds are the
 * same at every place. Lines are compared by their offsets in each file.
 */
export function appendBoth(base: Buffer, ref: Buffer, defaultSide: Buffer): Buffer | null {
  const b = lineStarts(base);
  const o = lineStarts(ref);
  const t = lineStarts(defaultSide);
  const nb = b.length - 1;
  const sameLine = (side: Buffer, s: Uint32Array, i: number, j: number): boolean => base.compare(side, s[i], s[i + 1], b[j], b[j + 1]) === 0;
  const places = (side: Buffer, s: Uint32Array): [number, number] | null => {
    const ns = s.length - 1;
    if (ns < nb) return null;
    let prefix = 0;
    while (prefix < nb && sameLine(side, s, prefix, prefix)) prefix++;
    let suffix = 0;
    while (suffix < nb && sameLine(side, s, ns - 1 - suffix, nb - 1 - suffix)) suffix++;
    if (prefix + suffix < nb) return null;
    return [nb - suffix, prefix];
  };
  const ro = places(ref, o);
  const rt = places(defaultSide, t);
  if (ro === null || rt === null) return null;
  const k = Math.max(ro[0], rt[0]);
  if (k > Math.min(ro[1], rt[1])) return null;
  // Each run as its range of lines in its own file.
  const runD = { data: defaultSide, s: t, from: k, to: k + (t.length - 1) - nb };
  const runR = { data: ref, s: o, from: k, to: k + (o.length - 1) - nb };
  // The lines of the shorter run that hold text are kept as text, and the longer run is compared with them.
  const [few, many] = runD.to - runD.from <= runR.to - runR.from ? [runD, runR] : [runR, runD];
  const seen = new Set<string>();
  for (let i = few.from; i < few.to; i++) {
    const [start = 0, end = 0] = [few.s[i], few.s[i + 1]];
    if (holdsText(few.data, start, end)) seen.add(few.data.toString('latin1', start, bodyEnd(few.data, start, end)));
  }
  if (seen.size > 0) {
    for (let i = many.from; i < many.to; i++) {
      const [start = 0, end = 0] = [many.s[i], many.s[i + 1]];
      if (holdsText(many.data, start, end) && seen.has(many.data.toString('latin1', start, bodyEnd(many.data, start, end)))) return null;
    }
  }
  const parts = [base.subarray(0, b[k]), defaultSide.subarray(t[runD.from], t[runD.to]), ref.subarray(o[runR.from], o[runR.to]), base.subarray(b[k])].filter((x) => x.length > 0);
  // Only the last line of a file can lack a line feed, so a join can happen only where one part meets the next.
  if (parts.slice(0, -1).some((x) => x[x.length - 1] !== 0x0a)) return null;
  return Buffer.concat(parts);
}

// ------------------------------------------------------------- git's account

export interface StageEntry {
  mode: string;
  oid: string;
  stage: 1 | 2 | 3;
}

export interface MergeTreeResult {
  /** 0 for a clean merge, 1 with conflicts. */
  code: number;
  tree: string;
  /** The stages of each path in conflict, as git ls-files -u would list them. */
  stages: Map<string, StageEntry[]>;
  /** Each message's type and the paths it names. Null when git wrote none or they could not be read. */
  messages: { type: string; paths: string[] }[] | null;
}

/**
 * Reads the -z output of git merge-tree --write-tree. Paths are read from
 * their bytes with pathText, so two paths never share a key. Exported for
 * tests.
 */
export function parseMergeTree(code: number, out: Buffer): MergeTreeResult {
  const fields = splitZ(out);
  const tree = (fields[0] ?? EMPTY).toString('latin1');
  if (!/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(tree)) throw new Error('git merge-tree gave no tree');
  const stages = new Map<string, StageEntry[]>();
  let i = 1;
  if (code === 1) {
    for (; i < fields.length && (fields[i]?.length ?? 0) !== 0; i++) {
      const field = fields[i] ?? EMPTY;
      const tab = field.indexOf(0x09);
      const m = tab < 1 || tab === field.length - 1 ? null : /^([0-7]{6}) ([0-9a-f]{40}|[0-9a-f]{64}) ([123])$/.exec(field.subarray(0, tab).toString('latin1'));
      if (m === null) throw new Error('git merge-tree gave a line of conflicted file info that could not be read');
      const [, mode = '', oid = '', stage = ''] = m;
      const p = pathText(field.subarray(tab + 1));
      stages.set(p, [...(stages.get(p) ?? []), { mode, oid, stage: Number(stage) as 1 | 2 | 3 }]);
    }
    i += 1;
  }
  let messages: MergeTreeResult['messages'] = [];
  // Each message: the number of paths, the paths, the type and the text, each ended by NUL.
  while (i < fields.length) {
    const count = Number((fields[i] ?? EMPTY).toString('latin1'));
    if (!Number.isSafeInteger(count) || count < 0 || i + count + 2 >= fields.length) {
      messages = null;
      break;
    }
    messages.push({ type: (fields[i + count + 1] ?? EMPTY).toString('utf8'), paths: fields.slice(i + 1, i + 1 + count).map(pathText) });
    i += count + 3;
  }
  if (messages !== null && out.length > 0 && out[out.length - 1] !== 0) messages = null;
  return { code, tree, stages, messages };
}

/** The refusal a message type of git's stands for, or undefined for a plain content conflict and the informational ones. */
export function refusalOfType(type: string): MergeRefusalCode | undefined {
  if (!type.startsWith('CONFLICT')) return undefined;
  if (type === 'CONFLICT (contents)') return undefined;
  if (type === 'CONFLICT (binary)') return 'merge_binary';
  if (type.startsWith('CONFLICT (submodule')) return 'merge_submodule';
  return 'merge_not_content';
}

// ------------------------------------------------------------- the merge

export interface MergeInput {
  /** The clean clone, checked out at refSha. */
  repo: string;
  /** The ref as the request named it, and the default branch's name, for the commit messages. */
  ref: string;
  defaultBranch: string;
  refSha: string;
  defaultSha: string;
  author: { name: string; email: string };
  appendOnly: readonly string[];
  closed: readonly string[];
  maxFileBytes: number;
  /** The most the versions git may read to merge may add up to. DEFAULT_MERGE_READ_BYTES when not given. */
  maxReadBytes?: number;
  /** The runner's clock, for the commit dates. */
  now: Date;
  /**
   * For tests: the time all the merge's git commands together may take, the
   * clock that time is read from, the most git merge-tree and each side's diff
   * may write, and the most a listing of named paths may write.
   */
  timeoutMs?: number;
  clock?: () => number;
  maxOutput?: number;
  maxListing?: number;
  /** For tests: the most lines the merge reads, MAX_MERGE_LINES unless given. */
  maxLines?: number;
  /** For tests: the most paths a side may have changed, MAX_CHANGED_PATHS unless given. */
  maxChangedPaths?: number;
  /** Where what git wrote is logged when a git command of the merge failed. */
  log?: Logger;
}

export type MergeOutcome =
  | { outcome: 'up_to_date' }
  | {
      outcome: 'merged';
      /** The runner's merge commit, with the ref's head and the default branch's head as parents. */
      commit: string;
      /** The tree git merge-tree wrote. The commit's tree differs from it only at the paths the rule settled. */
      git_tree: string;
      appended: string[];
      marker_size: number;
    }
  | {
      outcome: 'conflict';
      /** The commit with the marks, kept under CONFLICT_REF. */
      conflict_commit: string;
      git_tree: string;
      conflicts: string[];
      appended: string[];
      marker_size: number;
    };

const REGULAR = new Set(['100644', '100755']);

function withoutControls(text: string): string {
  return text.replace(/\p{Cc}/gu, ' ').slice(0, 300);
}

/** The message of the runner's merge commit, and of the commit with the marks. */
export function mergeMessage(defaultBranch: string, ref: string, conflicts: readonly string[] = []): string {
  const head = `Merge branch '${withoutControls(defaultBranch)}' into ${withoutControls(ref)}\n`;
  if (conflicts.length === 0) return head;
  return `${head}\nConflicts:\n${conflicts.map((p) => `\t${withoutControls(p)}\n`).join('')}`;
}

/** The attributes the runner writes for a merge: the reset of ATTRIBUTE_RESET, with the mark length it chose. */
export function mergeAttributes(markerSize: number): string {
  return ATTRIBUTE_RESET.replace('!conflict-marker-size', `conflict-marker-size=${String(markerSize)}`);
}

/** The mode diff-tree gives the side of a change where the path is absent: the old side of an addition, the new side of a deletion. */
const ABSENT_MODE = '000000';

interface Change {
  bytes: Buffer;
  path: string;
  oldMode: string;
  newMode: string;
  oldOid: string;
  newOid: string;
}

interface TreeEntry {
  bytes: Buffer;
  mode: string;
  type: string;
  oid: string;
}

/** How many paths, and how many bytes of them, one listing names. Linux takes up to 128 KiB in one argument and 2 MiB in all. */
const LISTING_BATCH_PATHS = 100;
const LISTING_BATCH_BYTES = 64 * 1024;

/**
 * The entries of a tree or commit at the given paths and nowhere else, keyed
 * by the bytes of each path, as git ls-tree lists them without recursing: a
 * directory at one of the paths is listed as the tree it is. The paths go to
 * git literally (run must set GIT_LITERAL_PATHSPECS), a batch at a time, one
 * batch after the other, so no listing ever holds the whole tree.
 */
async function listEntries(treeish: string, paths: readonly string[], run: (args: string[]) => Promise<Buffer>): Promise<Map<string, TreeEntry>> {
  const wanted = new Set(paths.map((p) => byteKey(pathBytes(p))));
  const found = new Map<string, TreeEntry>();
  let batch: string[] = [];
  let bytes = 0;
  const flush = async (): Promise<void> => {
    if (batch.length === 0) return;
    const out = await run(['ls-tree', '-z', '--full-tree', treeish, '--', ...batch]);
    batch = [];
    bytes = 0;
    for (const entry of splitZ(out)) {
      const tab = entry.indexOf(0x09);
      if (tab === -1) continue;
      const name = entry.subarray(tab + 1);
      if (!wanted.has(byteKey(name))) continue;
      const [mode = '', type = '', oid = ''] = entry.subarray(0, tab).toString('latin1').split(' ');
      found.set(byteKey(name), { bytes: name, mode, type, oid });
    }
  };
  for (const p of new Set(paths)) {
    const arg = pathBytes(p).toString('utf8');
    const size = Buffer.byteLength(arg);
    if (batch.length >= LISTING_BATCH_PATHS || (batch.length > 0 && bytes + size > LISTING_BATCH_BYTES)) await flush();
    batch.push(arg);
    bytes += size;
  }
  await flush();
  return found;
}

/** A file the rule settled: the content the runner wrote, and the base's, the ref's and the default branch's versions. */
export interface SettledFile {
  data: Buffer;
  versions: readonly Buffer[];
}

/**
 * The second check on a tree the runner commits for a merge, which relies on
 * no check made before it. Read by the bytes of each path, the tree may
 * differ from git's own merge tree at the settled paths only, which git diff-tree
 * lists without listing either tree whole. At each settled path, git's tree
 * and this one must both hold a regular file of the same mode, this one with
 * the content given and with no line that reads as a mark, as
 * settledMarkLines finds them. Returns what does not hold and the path, or
 * undefined.
 */
export async function mergedTreeProblem(
  repo: string,
  gitTree: string,
  tree: string,
  settled: ReadonlyMap<string, SettledFile>,
  markerSize: number,
  options: { timeoutMs?: number; deadline?: number; clock?: () => number; maxListing?: number } = {},
): Promise<{ problem: string; path: string } | undefined> {
  // With a deadline, each command has what is left of it. Otherwise each has timeoutMs.
  const limits = (): { timeoutMs?: number } =>
    options.deadline !== undefined ? { timeoutMs: timeLeft(options.deadline, options.clock) } : options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs };
  const out = await gitBuffer(['diff-tree', '-r', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--raw', gitTree, tree, '--'], {
    cwd: repo,
    bounded: true,
    env: { GIT_NO_REPLACE_OBJECTS: '1' },
    maxBuffer: options.maxListing ?? MAX_LISTING_OUTPUT,
    ...limits(),
  });
  const settledKeys = new Map([...settled].map(([p, f]) => [byteKey(pathBytes(p)), f]));
  const fields = splitZ(out);
  const differs = new Map<string, Change>();
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode = '', newMode = '', oldOid = '', newOid = ''] = (fields[i] ?? EMPTY).toString('latin1').replace(/^:/, '').split(' ');
    const bytes = fields[i + 1] ?? EMPTY;
    if (!settledKeys.has(byteKey(bytes))) return { problem: "a path that was not settled differs from git's merge", path: pathText(bytes) };
    differs.set(byteKey(bytes), { bytes, path: pathText(bytes), oldMode, newMode, oldOid, newOid });
  }
  const blobs = await readBlobs(
    repo,
    [...differs.values()].map((d) => d.newOid),
    Number.MAX_SAFE_INTEGER,
    { bounded: true, ...(options.deadline !== undefined ? { deadline: options.deadline, ...(options.clock === undefined ? {} : { clock: options.clock }) } : limits()) },
  );
  for (const [key, file] of settledKeys) {
    // A turn for the event loop between files, and the time limit checked.
    await new Promise<void>((resolve) => setImmediate(resolve));
    limits();
    const d = differs.get(key);
    const shown = pathText(Buffer.from(key, 'latin1'));
    // git's tree holds marks at every path in conflict, so a settled path the same in both does not hold what the rule wrote.
    if (d === undefined) return { problem: 'a settled path does not hold what the runner wrote', path: shown };
    if (!REGULAR.has(d.oldMode) || !REGULAR.has(d.newMode) || d.oldMode !== d.newMode) return { problem: "a settled path is not a file in conflict in git's merge", path: shown };
    const data = blobs.get(d.newOid)?.data ?? null;
    if (data === null || !data.equals(file.data)) return { problem: 'a settled path does not hold what the runner wrote', path: shown };
    if (settledMarkLines(data, file.versions, markerSize).length > 0) return { problem: 'a settled path holds a mark', path: shown };
  }
  return undefined;
}

class Merger {
  readonly #o: MergeInput;
  readonly #clock: () => number;
  /** One time limit for the whole merge: each git command has what is left of it. */
  readonly #deadline: number;
  readonly #listing: number;
  readonly #settings: string[];

  constructor(o: MergeInput) {
    this.#o = o;
    this.#clock = o.clock ?? Date.now;
    this.#deadline = this.#clock() + (o.timeoutMs ?? MERGE_TIMEOUT_MS);
    this.#listing = o.maxListing ?? MAX_LISTING_OUTPUT;
    this.#settings = MERGE_SETTINGS.flatMap((s) => ['-c', s]);
  }

  /** Gives the event loop a turn between files, so that other requests are answered, and ends the merge when its time is up. */
  async #pause(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
    this.#left();
  }

  /** The time left for the next git command, or merge_time_limit when none is. */
  #left(): number {
    try {
      return timeLeft(this.#deadline, this.#clock);
    } catch (err) {
      throw limitRefusal(err) ?? err;
    }
  }

  #env(extra: Record<string, string> = {}): Record<string, string> {
    return { GIT_NO_REPLACE_OBJECTS: '1', GIT_LITERAL_PATHSPECS: '1', ...extra };
  }

  async #git(args: string[], input?: string | Buffer, env: Record<string, string> = {}): Promise<string> {
    return (await this.#gitBuffer(args, input, env)).toString('utf8');
  }

  async #gitBuffer(args: string[], input?: string | Buffer, env: Record<string, string> = {}, maxBuffer?: number): Promise<Buffer> {
    try {
      return await gitBuffer([...this.#settings, ...args], { cwd: this.#o.repo, env: this.#env(env), bounded: true, timeoutMs: this.#left(), ...(input === undefined ? {} : { input }), ...(maxBuffer === undefined ? {} : { maxBuffer }) });
    } catch (err) {
      throw limitRefusal(err) ?? err;
    }
  }

  async #isAncestor(a: string, b: string): Promise<boolean> {
    try {
      await this.#git(['merge-base', '--is-ancestor', a, b]);
      return true;
    } catch (err) {
      if (err instanceof GitError && err.code === 1) return false;
      throw err;
    }
  }

  async #bases(): Promise<string[]> {
    try {
      return (await this.#git(['merge-base', '--all', this.#o.refSha, this.#o.defaultSha])).split('\n').filter((l) => l !== '');
    } catch (err) {
      // merge-base exits with 1 and says nothing when the two have no commit in common.
      if (err instanceof GitError && err.code === 1) return [];
      throw err;
    }
  }

  /** Each path that differs between the base and a head, with its bytes, its text, and its modes and objects before and after. */
  async #changes(base: string, head: string): Promise<Change[]> {
    const out = await this.#gitBuffer(['diff-tree', '-r', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--raw', base, head, '--'], undefined, {}, this.#o.maxOutput ?? MAX_CHANGES_OUTPUT);
    // Two fields to a path, each ended by a NUL, counted before any is split.
    let ends = 0;
    for (let i = out.indexOf(0); i !== -1; i = out.indexOf(0, i + 1)) ends++;
    if (ends / 2 > (this.#o.maxChangedPaths ?? MAX_CHANGED_PATHS)) throw new MergeRefused('merge_too_many_changed_paths');
    const fields = splitZ(out);
    const changes: Change[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [oldMode = '', newMode = '', oldOid = '', newOid = ''] = (fields[i] ?? EMPTY).toString('latin1').replace(/^:/, '').split(' ');
      const bytes = fields[i + 1] ?? EMPTY;
      changes.push({ bytes, path: pathText(bytes), oldMode, newMode, oldOid, newOid });
    }
    return changes;
  }

  async #mergeTree(markerSize: number): Promise<MergeTreeResult> {
    const attributes = path.join(this.#o.repo, '.git', 'info', 'attributes');
    await fs.mkdir(path.dirname(attributes), { recursive: true });
    await fs.writeFile(attributes, mergeAttributes(markerSize), { mode: 0o644 });
    try {
      const res = await gitStatus(
        // git writes its messages after the conflicts whenever there are conflicts, and none for a clean merge.
        [...this.#settings, 'merge-tree', '--write-tree', '-z', this.#o.refSha, this.#o.defaultSha],
        { cwd: this.#o.repo, env: this.#env(), bounded: true, timeoutMs: this.#left(), maxBuffer: this.#o.maxOutput ?? MAX_MERGE_OUTPUT },
        [0, 1],
      );
      try {
        return parseMergeTree(res.code, res.stdout);
      } catch {
        throw checkFailed({ problem: 'git merge-tree wrote an account of the merge that could not be read' });
      }
    } catch (err) {
      throw limitRefusal(err) ?? err;
    } finally {
      await fs.writeFile(attributes, ATTRIBUTE_RESET, { mode: 0o644 });
    }
  }

  /** The size of each blob, as git records it, read without the blob. Ids that are not blobs, or all zeros, are left out. */
  async #sizes(oids: readonly string[]): Promise<Map<string, number>> {
    const unique = [...new Set(oids.filter((id) => /^[0-9a-f]+$/.test(id) && !/^0+$/.test(id)))];
    const sizes = new Map<string, number>();
    if (unique.length === 0) return sizes;
    const out = await this.#git(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], `${unique.join('\n')}\n`);
    for (const line of out.split('\n')) {
      const [id = '', type = '', size = ''] = line.split(' ');
      if (type === 'blob') sizes.set(id, Number(size));
    }
    return sizes;
  }

  /** Each path's entry in a commit's tree, as mode and oid, for the paths asked about, listed by name and never the whole tree. */
  async #entries(treeish: string, paths: ReadonlySet<string>): Promise<Map<string, { mode: string; oid: string }>> {
    const listed = await listEntries(treeish, [...paths], (args) => this.#gitBuffer(args, undefined, {}, this.#listing));
    return new Map([...listed.values()].map((e) => [pathText(e.bytes), { mode: e.mode, oid: e.oid }]));
  }

  async #commit(tree: string, message: string): Promise<string> {
    const date = `@${String(Math.floor(this.#o.now.getTime() / 1000))} +0000`;
    const who = this.#o.author;
    return (
      await this.#git(['commit-tree', tree, '-p', this.#o.refSha, '-p', this.#o.defaultSha, '-F', '-'], message, {
        GIT_AUTHOR_NAME: who.name,
        GIT_AUTHOR_EMAIL: who.email,
        GIT_COMMITTER_NAME: who.name,
        GIT_COMMITTER_EMAIL: who.email,
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_DATE: date,
      })
    ).trim();
  }

  /** The tree with each of the given paths' blobs replaced, keeping each entry's mode. */
  async #replace(tree: string, blobs: ReadonlyMap<string, Buffer>): Promise<string> {
    if (blobs.size === 0) return tree;
    const modes = await this.#entries(tree, new Set(blobs.keys()));
    const index = path.join(this.#o.repo, '.git', `runner-merge-${String(process.pid)}.index`);
    try {
      await this.#git(['read-tree', tree], undefined, { GIT_INDEX_FILE: index });
      const lines: Buffer[] = [];
      for (const [p, data] of blobs) {
        const oid = (await this.#git(['hash-object', '-w', '--no-filters', '--stdin'], data)).trim();
        const mode = modes.get(p)?.mode;
        if (mode === undefined || !REGULAR.has(mode)) throw checkFailed({ problem: 'a path the rule settled is not a file in the merged tree', path: p });
        lines.push(Buffer.from(`${mode} ${oid}\t`), pathBytes(p), Buffer.from([0]));
      }
      await this.#git(['update-index', '-z', '--index-info'], Buffer.concat(lines), { GIT_INDEX_FILE: index });
      return (await this.#git(['write-tree'], undefined, { GIT_INDEX_FILE: index })).trim();
    } finally {
      await fs.rm(index, { force: true });
    }
  }

  /** The merge, in its turn: the wait for it counts against the merge's one time limit. */
  run(): Promise<MergeOutcome> {
    return inTurn(this.#deadline, this.#clock, () => this.#merge()).catch((err: unknown) => {
      const limit = limitRefusal(err);
      if (limit !== undefined) throw limit;
      const failed = gitFailure(err, this.#o.log, 'merge');
      throw failed === undefined ? err : new MergeRefused('merge_git_failed', [], failed);
    });
  }

  async #merge(): Promise<MergeOutcome> {
    const o = this.#o;
    if (await this.#isAncestor(o.defaultSha, o.refSha)) return { outcome: 'up_to_date' };
    const bases = await this.#bases();
    if (bases.length === 0) throw new MergeRefused('merge_no_base');
    if (bases.length > 1) throw new MergeRefused('merge_several_bases');
    const base = bases[0] ?? '';
    // git's memory follows the largest file it merges, so the merge has a cap of its own on each.
    const fileCap = Math.min(o.maxFileBytes, MERGE_MAX_FILE_BYTES);
    // One listing at a time, so that two long ones are never held at once.
    const toRef = await this.#changes(base, o.refSha);
    const toDefault = await this.#changes(base, o.defaultSha);
    const touched = [...toRef, ...toDefault];
    // A path the merge touches is read as text only when its bytes are UTF-8,
    // so that no two paths can be taken for one, in conflict or not.
    const notUtf8 = [...new Set(touched.filter((c) => !isUtf8Path(c.bytes)).map((c) => c.path))].sort();
    if (notUtf8.length > 0) throw new MergeRefused('merge_path_not_utf8', notUtf8.slice(0, MAX_CONFLICTS));
    const submodules = [...new Set(touched.filter((c) => c.oldMode === '160000' || c.newMode === '160000').map((c) => c.path))];
    if (submodules.length > 0) throw new MergeRefused('merge_submodule', submodules.slice(0, MAX_CONFLICTS));

    // Before git merges anything, the versions git may read are measured from
    // the size git records, without reading a blob. git reads a file to merge
    // it where both sides changed it, each in its own way, and to look for
    // renames on a side that both adds and deletes paths: every path that
    // side added or deleted is a candidate, and a pair it finds is merged
    // with the other side's version of the old path. A directory rename found
    // on that side also moves the files the other side added in the old
    // directory, and one that lands on a file the renaming side added is
    // merged with it. A file one side changed in place, added without
    // deleting anything or deleted without adding anything, or that both
    // changed alike, git takes as it is without reading it. When a side left
    // the tree as it was, there is nothing to merge. Each version is measured
    // against the smaller of the file limit and MERGE_MAX_FILE_BYTES, and all
    // of them together against the budget, since git's memory grows with the
    // largest file it merges and with all it reads.
    if (toRef.length > 0 && toDefault.length > 0) {
      const fromDefault = new Map(toDefault.map((c) => [byteKey(c.bytes), c]));
      const fromRef = new Map(toRef.map((c) => [byteKey(c.bytes), c]));
      const shared = toRef.flatMap((r) => {
        const d = fromDefault.get(byteKey(r.bytes));
        return d !== undefined && (d.newMode !== r.newMode || d.newOid !== r.newOid) ? [{ path: r.path, oids: [r.oldOid, r.newOid, d.newOid] }] : [];
      });
      if (shared.length > MAX_SHARED_PATHS) throw new MergeRefused('merge_too_many_shared_paths');
      const added = (changes: readonly Change[]): Change[] => changes.filter((c) => c.oldMode === ABSENT_MODE);
      const deleted = (changes: readonly Change[]): Change[] => changes.filter((c) => c.newMode === ABSENT_MODE);
      // Only a side that both adds and deletes gives git's search for renames anything to compare.
      const candidates = (side: readonly Change[]): number => (added(side).length > 0 && deleted(side).length > 0 ? added(side).length + deleted(side).length : 0);
      if (candidates(toRef) > RENAME_LIMIT || candidates(toDefault) > RENAME_LIMIT) throw new MergeRefused('merge_rename_limit');
      const renaming = (side: readonly Change[], other: readonly Change[], otherByPath: ReadonlyMap<string, Change>): { path: string; oids: string[] }[] => {
        if (candidates(side) === 0) return [];
        return [
          ...added(side).map((c) => ({ path: c.path, oids: [c.newOid] })),
          ...deleted(side).map((c) => ({ path: c.path, oids: [c.oldOid, otherByPath.get(byteKey(c.bytes))?.newOid ?? ''] })),
          ...added(other).map((c) => ({ path: c.path, oids: [c.newOid] })),
        ];
      };
      const measured = [...shared, ...renaming(toRef, toDefault, fromDefault), ...renaming(toDefault, toRef, fromRef)];
      const sizes = await this.#sizes(measured.flatMap((m) => m.oids));
      const tooLarge = measured.filter((m) => m.oids.some((oid) => (sizes.get(oid) ?? 0) > fileCap)).map((m) => m.path);
      if (tooLarge.length > 0) throw new MergeRefused('merge_file_too_large', [...new Set(tooLarge)].sort().slice(0, MAX_CONFLICTS));
      // Each version at each path once, though a path may be measured for more than one reason.
      const read = new Map(measured.flatMap((m) => m.oids.map((oid) => [`${m.path}\0${oid}`, sizes.get(oid) ?? 0] as const)));
      let total = 0;
      for (const size of read.values()) total += size;
      if (total > (o.maxReadBytes ?? DEFAULT_MERGE_READ_BYTES)) throw new MergeRefused('merge_too_much_to_read');
    }

    const first = await this.#mergeTree(DEFAULT_MARKER_SIZE);
    if (first.code === 0) {
      const commit = await this.#commit(first.tree, mergeMessage(o.defaultBranch, o.ref));
      return { outcome: 'merged', commit, git_tree: first.tree, appended: [], marker_size: DEFAULT_MARKER_SIZE };
    }

    const paths = [...first.stages.keys()].sort();
    if (paths.length > MAX_CONFLICTS) throw new MergeRefused('merge_too_many_conflicts');
    const closed = compileGlobs(o.closed);
    const closedHit = paths.filter((p) => closed(p));
    if (closedHit.length > 0) throw new MergeRefused('merge_closed_path', closedHit);
    // A settling change is inspected against the version with the marks, so
    // any change to a manifest or lockfile in conflict is a dependency change,
    // and the rule is not used on them either.
    const dependency = paths.filter(isDependencyFile);
    if (dependency.length > 0) throw new MergeRefused('merge_dependency_file', dependency);
    // A path the inspection refuses by its name alone could never be settled, so it is never handed to a writer.
    const refusedPaths = paths.filter(pathRefusedInConflict);
    if (refusedPaths.length > 0) throw new MergeRefused('merge_path_refused', refusedPaths);

    // Every message of git's that names a conflict other than one of content is a refusal of its own kind.
    if (first.messages === null) throw new MergeRefused('merge_not_content', paths);
    for (const m of first.messages) {
      const code = refusalOfType(m.type);
      if (code !== undefined) throw new MergeRefused(code, m.paths.slice(0, MAX_CONFLICTS));
    }
    if (paths.length === 0) throw new MergeRefused('merge_not_content');

    // Each path must be a plain content conflict: the base's, the ref's and
    // the default branch's file at that same path, all regular files whose
    // modes merge without a conflict of their own. Anything git moved aside,
    // renamed or could not place has another shape.
    const wanted = new Set(paths);
    const atBase = await this.#entries(base, wanted);
    const atRef = await this.#entries(o.refSha, wanted);
    const atDefault = await this.#entries(o.defaultSha, wanted);
    const notContent: string[] = [];
    const versions = new Map<string, { base: StageEntry | undefined; ref: StageEntry; def: StageEntry }>();
    for (const p of paths) {
      const list = first.stages.get(p) ?? [];
      const by = (n: 1 | 2 | 3): StageEntry | undefined => list.find((e) => e.stage === n);
      const [s1, s2, s3] = [by(1), by(2), by(3)];
      const same = (e: StageEntry | undefined, t: { mode: string; oid: string } | undefined): boolean => (e === undefined ? t === undefined : t !== undefined && t.mode === e.mode && t.oid === e.oid);
      const modesMerge = s2 !== undefined && s3 !== undefined && (s2.mode === s3.mode || (s1 !== undefined && (s1.mode === s2.mode || s1.mode === s3.mode)));
      const regular = list.every((e) => REGULAR.has(e.mode));
      if (list.some((e) => e.mode === '160000')) throw new MergeRefused('merge_submodule', [p]);
      if (s2 === undefined || s3 === undefined || list.length !== (s1 === undefined ? 2 : 3) || !regular || !modesMerge || !same(s1, atBase.get(p)) || !same(s2, atRef.get(p)) || !same(s3, atDefault.get(p))) {
        notContent.push(p);
        continue;
      }
      versions.set(p, { base: s1, ref: s2, def: s3 });
    }
    if (notContent.length > 0) throw new MergeRefused('merge_not_content', notContent);

    const oids = [...versions.values()].flatMap((v) => [v.base?.oid, v.ref.oid, v.def.oid]).filter((x): x is string => x !== undefined);
    // Both of its commands share what is left of the merge's one time limit.
    const blobs = await readBlobs(o.repo, oids, fileCap, { deadline: this.#deadline, clock: this.#clock, bounded: true }).catch((err: unknown) => {
      throw limitRefusal(err) ?? err;
    });
    const tooLarge = paths.filter((p) => {
      const v = versions.get(p);
      return v === undefined || [v.base, v.ref, v.def].some((e) => e !== undefined && (blobs.get(e.oid)?.data ?? null) === null);
    });
    if (tooLarge.length > 0) throw new MergeRefused('merge_file_too_large', tooLarge);
    const text = (e: StageEntry | undefined): Buffer => (e === undefined ? EMPTY : (blobs.get(e.oid)?.data ?? EMPTY));
    // git's own test for a binary file: a NUL in the first 8,000 bytes.
    const binary = paths.filter((p) => {
      const v = versions.get(p);
      return v !== undefined && [v.base, v.ref, v.def].some((e) => e !== undefined && text(e).subarray(0, 8000).includes(0));
    });
    if (binary.length > 0) throw new MergeRefused('merge_binary', binary);

    const versionsOf = (p: string): Buffer[] => [text(versions.get(p)?.base), text(versions.get(p)?.ref), text(versions.get(p)?.def)];
    // Every line the runner reads below is counted first, from the bytes,
    // so that its own memory and the time it holds the event loop are
    // bounded whatever the files hold. Each file is read in one go, and the
    // event loop has a turn between files.
    let lines = 0;
    for (const p of paths) {
      for (const v of versionsOf(p)) lines += lineCount(v);
      await this.#pause();
    }
    if (lines > (o.maxLines ?? MAX_MERGE_LINES)) throw new MergeRefused('merge_too_many_lines', paths.slice(0, MAX_CONFLICTS));

    // The rule, only on the paths the request names, and only with a base version.
    const appendOnly = new Set(o.appendOnly);
    const appended = new Map<string, Buffer>();
    for (const p of paths) {
      const v = versions.get(p);
      if (v === undefined || v.base === undefined || !appendOnly.has(p)) continue;
      const result = appendBoth(text(v.base), text(v.ref), text(v.def));
      if (result !== null) appended.set(p, result);
      await this.#pause();
    }
    const conflicts = paths.filter((p) => !appended.has(p));

    // Marks long enough that no line of any version of any file git left in
    // conflict looks like one, the files the rule settled included, so that
    // no line the rule copied from a version can read as a mark either.
    const sizes = new Map<string, number>();
    for (const p of paths) {
      sizes.set(p, markerSizeFor(versionsOf(p)));
      await this.#pause();
    }
    const markerSize = Math.max(DEFAULT_MARKER_SIZE, ...sizes.values());
    if (markerSize > MAX_MARKER_SIZE) throw new MergeRefused('merge_mark_like_content', paths.filter((p) => (sizes.get(p) ?? 0) > MAX_MARKER_SIZE));
    let merged = first;
    if (markerSize !== DEFAULT_MARKER_SIZE) {
      merged = await this.#mergeTree(markerSize);
      if (!sameStages(first.stages, merged.stages)) throw checkFailed({ problem: 'git merge-tree found other conflicts with longer marks' });
    }

    const tree = await this.#replace(merged.tree, appended);
    // The second check, by the bytes of each path: only the paths the rule
    // settled may differ from git's own result, each with the rule's content
    // and no mark, and a merge commit leaves no path in conflict.
    const settledFiles = new Map([...appended].map(([p, data]) => [p, { data, versions: versionsOf(p) }]));
    const problem = await mergedTreeProblem(o.repo, merged.tree, tree, settledFiles, markerSize, { deadline: this.#deadline, clock: this.#clock, maxListing: this.#listing }).catch((err: unknown) => {
      throw limitRefusal(err) ?? err;
    });
    // No content of the repository should fail the check. Should it fail, the
    // caller gets a refusal with its own code, never a fault of the runner.
    if (problem !== undefined) throw checkFailed(problem);
    if (conflicts.length === 0 && [...merged.stages.keys()].some((p) => !appended.has(p))) throw checkFailed({ problem: 'a merge commit would leave a path in conflict' });
    const settled = [...appended.keys()].sort();
    if (conflicts.length === 0) {
      const commit = await this.#commit(tree, mergeMessage(o.defaultBranch, o.ref));
      return { outcome: 'merged', commit, git_tree: merged.tree, appended: settled, marker_size: markerSize };
    }
    const conflictCommit = await this.#commit(tree, mergeMessage(o.defaultBranch, o.ref, conflicts));
    await this.#git(['update-ref', CONFLICT_REF, conflictCommit]);
    return { outcome: 'conflict', conflict_commit: conflictCommit, git_tree: merged.tree, conflicts, appended: settled, marker_size: markerSize };
  }
}

/**
 * package.json, a file the inspection treats as a lockfile, or a package
 * manager setting, whose change the inspection reports as a dependency
 * change, at any depth.
 */
function isDependencyFile(p: string): boolean {
  const name = p.slice(p.lastIndexOf('/') + 1);
  return name === 'package.json' || LOCKFILES.has(name) || isPackageManagerConfig(name);
}

/**
 * Whether a change to this path, as the merge shows it, is refused by the
 * inspection whatever the file holds: a path that the inspection shows other
 * than as its own bytes (a backslash, shown as \x5c, and any byte that is
 * not UTF-8), a path the tree rules refuse (outside the repository, a part
 * that git or a file system reads as .git, a part named node_modules), one
 * the patch limits refuse (more than MAX_PATCH_PATH_DEPTH directories deep or
 * longer than MAX_PATCH_PATH_BYTES), or a .gitattributes file. A path the
 * run's policy forbids depends on the run, and the request's closed list
 * stands for it at merge time.
 */
export function pathRefusedInConflict(p: string): boolean {
  const name = p.slice(p.lastIndexOf('/') + 1);
  return p.includes('\\') || pathProblem(p) !== undefined || p.split('/').includes('node_modules') || pathLimitProblem([p]) !== undefined || name === '.gitattributes';
}

function sameStages(a: ReadonlyMap<string, StageEntry[]>, b: ReadonlyMap<string, StageEntry[]>): boolean {
  const key = (m: ReadonlyMap<string, StageEntry[]>): string =>
    JSON.stringify(
      [...m.entries()]
        .map(([p, list]) => [p, list.map((e) => `${e.mode} ${e.oid} ${String(e.stage)}`).sort()])
        .sort(([x], [y]) => String(x).localeCompare(String(y))),
    );
  return key(a) === key(b);
}

/** The refusal for a git command that ran out of time or wrote too much, if it did. */
// ------------------------------------------------------------- one at a time

/** The end of the last merge or check that has asked for a turn. */
let lastTurn: Promise<void> = Promise.resolve();

/**
 * Runs work once every merge and check of a settling change asked for
 * before it has ended, so that the runner runs one at a time and git's
 * memory for one, which the budget and the cap on each file bound, is all
 * git takes for them. A request that waits spends its own time limit, and
 * when the limit passes before its turn comes it fails as a git command
 * would that ran out of time, and leaves its turn to the next.
 */
async function inTurn<T>(deadline: number, clock: () => number, work: () => Promise<T>): Promise<T> {
  const before = lastTurn;
  let done = (): void => undefined;
  lastTurn = new Promise<void>((resolve) => (done = resolve));
  let timer: NodeJS.Timeout | undefined;
  try {
    const left = timeLeft(deadline, clock);
    await Promise.race([
      before,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new GitError('the time limit passed while the request waited for its turn', null, 'timeout'));
        }, left);
      }),
    ]);
    clearTimeout(timer);
    return await work();
  } finally {
    clearTimeout(timer);
    void before.then(done);
  }
}

/**
 * What git writes when the clone itself fails it, and not what the clone
 * holds: a lock a killed git left, a file or a directory git may not open or
 * write, an object damaged on disk, and a full disk or quota. Objects a fetch
 * delivered were checked whole as they came, so one that cannot be read was
 * damaged afterwards. git gives the system's own words for an errno, such as
 * Permission denied, and its own for the rest.
 */
const CLONE_FAULT =
  /\.lock': File exists|cannot lock ref|Permission denied|insufficient permission|Operation not permitted|Read-only file system|No space left on device|Disk quota exceeded|Out of diskspace|File too large|Input\/output error|is corrupt|too long, exceeds|unable to unpack|inflate:|unable to read [0-9a-f]{40}|bad packed object|cannot be accessed|Not a valid (object|commit) name|bad object/;

/**
 * Sorts a git command of the merge or of the check of a settling run that
 * ran and failed. One that failed on what the repository holds, such as git
 * 2.43 on a tree more than 2,048 directories deep, gives what failed, which
 * names the command and how it ended and never a path, for merge_git_failed.
 * One the clone itself failed, by CLONE_FAULT, one that could not be started,
 * and one killed with SIGKILL, as the kernel does when memory runs out, give
 * undefined and stay errors of the runner, and so does anything that is not
 * a failed git command. What git wrote is logged for both kinds. A failure
 * that matches neither is taken as the content's.
 */
function gitFailure(err: unknown, log: Logger | undefined, during: 'merge' | 'check'): string | undefined {
  if (!(err instanceof GitError) || err.reason !== undefined) return undefined;
  const command = `git ${/^git (\S+) failed/.exec(err.message)?.[1] ?? ''}`;
  const ending = err.code !== null ? `ended with status ${String(err.code)}` : err.signal !== undefined ? `was ended by ${err.signal}` : 'could not be run';
  const content = !CLONE_FAULT.test(err.stderr) && (err.code !== null || (err.signal !== undefined && err.signal !== 'SIGKILL'));
  log?.(content ? 'merge_git_failed' : 'merge_git_error', { during, command, ending, stderr: err.stderr });
  return content ? `${command} ${ending}` : undefined;
}

function limitRefusal(err: unknown): MergeRefused | undefined {
  if (!(err instanceof GitError)) return undefined;
  if (err.reason === 'timeout') return new MergeRefused('merge_time_limit');
  if (err.reason === 'output') return new MergeRefused('merge_output_too_large');
  return undefined;
}

/**
 * Merges the default branch's head into the ref's head in the clean clone.
 * Nothing moves the clean clone's HEAD or its index. A refusal throws
 * MergeRefused and leaves no ref behind. Objects the merge wrote and no ref
 * reaches are left for the caller's dropUnreachable.
 */
export function mergeDefault(input: MergeInput): Promise<MergeOutcome> {
  return new Merger(input).run();
}

// ------------------------------------------------------------- a run that settles

export interface SettleInput {
  /** The paths in conflict when the workspace was made, after the rule. */
  conflicts: readonly string[];
  markerSize: number;
  /** The ref's head and the default branch's head, the parents of the runner's commit. */
  parents: readonly [string, string];
}

/**
 * The rules of a run that settles a merge, on the tree the writer's patches
 * produced, against the tree with the marks it started from. A writer may
 * change the paths in conflict and no other (merge_path_not_in_conflict).
 * Each path in conflict must still be a regular file (merge_conflict_not_a_file)
 * and may hold no line that reads as a mark (merge_mark_left, with its line),
 * as settledMarkLines finds them, against the file's versions in the merge
 * base and on the two sides.
 *
 * git lists only what the writer changed and the paths in conflict, by name,
 * one listing at a time, and the files are read one path at a time, so no
 * tree is ever held whole. The whole check has one time limit, timeoutMs, 120
 * seconds unless given, and each listing a cap on its length, maxListing.
 * Past either the change is refused with a finding of its own,
 * merge_time_limit or merge_output_too_large, as nothing could be checked,
 * and so is a change on which a git command fails on what it read, with
 * merge_git_failed. A fault of the clone itself is thrown, as gitFailure sorts
 * them, and what git wrote is logged to log for either.
 * The lines of each path's files are counted before they are read for marks,
 * and past maxLines in all, MAX_SETTLE_LINES unless given, the change is
 * refused with merge_too_many_lines alone. The event loop has a turn between
 * paths, and at most MAX_FINDINGS_PER_RULE findings of each rule are kept.
 */
export async function settleFindings(
  repo: string,
  fromTree: string,
  toTree: string,
  settle: SettleInput,
  readLimit: number,
  options: { timeoutMs?: number; maxListing?: number; maxLines?: number; log?: Logger } = {},
): Promise<Finding[]> {
  const timeoutMs = options.timeoutMs ?? MERGE_TIMEOUT_MS;
  const deadline = Date.now() + timeoutMs;
  try {
    // In its turn with the merges, as for a merge.
    return await inTurn(deadline, Date.now, () => settleCheck(repo, fromTree, toTree, settle, readLimit, deadline, options.maxListing ?? MAX_LISTING_OUTPUT, options.maxLines ?? MAX_SETTLE_LINES));
  } catch (err) {
    if (err instanceof GitError && err.reason === 'timeout') return [{ rule: 'merge_time_limit', path: '', detail: `the check of the settled files took longer than ${String(timeoutMs / 1000)} seconds` }];
    if (err instanceof GitError && err.reason === 'output') return [{ rule: 'merge_output_too_large', path: '', detail: 'a listing git wrote for the check of the settled files is longer than the runner reads' }];
    const failed = gitFailure(err, options.log, 'check');
    if (failed !== undefined) return [{ rule: 'merge_git_failed', path: '', detail: `the check of the settled files could not be made: ${failed}` }];
    throw err;
  }
}

async function settleCheck(repo: string, fromTree: string, toTree: string, settle: SettleInput, readLimit: number, deadline: number, maxListing: number, maxLines: number): Promise<Finding[]> {
  const opts = (): GitOptions => ({ cwd: repo, env: { GIT_NO_REPLACE_OBJECTS: '1', GIT_LITERAL_PATHSPECS: '1' }, bounded: true, maxBuffer: maxListing, timeoutMs: timeLeft(deadline) });
  const run = (args: string[]): Promise<Buffer> => gitBuffer(args, opts());
  // Paths are compared by their bytes, never by a decoding of them.
  const conflicts = new Set(settle.conflicts.map((p) => byteKey(pathBytes(p))));
  const changed = splitZ(await run(['diff-tree', '-r', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--name-only', fromTree, toTree, '--']));
  // As many findings of each rule as the runner keeps, so that a file of marks is never held as one finding a line.
  const findings = new CappedFindings();
  for (const b of changed) if (!conflicts.has(byteKey(b))) findings.add({ rule: 'merge_path_not_in_conflict', path: pathText(b) });
  const entries = await listEntries(toTree, settle.conflicts, run);
  // The merge base had to be one commit for the merge to be made. Should it
  // be anything else now, only the two sides' versions count.
  let bases: string[];
  try {
    bases = (await run(['merge-base', '--all', settle.parents[0], settle.parents[1]])).toString('latin1').split('\n').filter((l) => l !== '');
  } catch (err) {
    if (err instanceof GitError && err.reason !== undefined) throw err;
    bases = [];
  }
  const sides: Map<string, TreeEntry>[] = [];
  for (const c of [...(bases.length === 1 ? bases : []), ...settle.parents]) sides.push(await listEntries(c, settle.conflicts, run));
  // As in the merge, every line is counted from the bytes before any is
  // read, over all the files, and the event loop has a turn between files.
  let lines = 0;
  for (const p of settle.conflicts) {
    const key = byteKey(pathBytes(p));
    const e = entries.get(key);
    if (e === undefined || e.type !== 'blob' || !REGULAR.has(e.mode)) {
      findings.add({ rule: 'merge_conflict_not_a_file', path: p });
      continue;
    }
    const versionIds = sides.flatMap((side) => {
      const v = side.get(key);
      return v !== undefined && v.type === 'blob' ? [v.oid] : [];
    });
    const blobs = await readBlobs(repo, [e.oid, ...versionIds], Math.min(readLimit, SETTLE_MAX_FILE_BYTES), { deadline, bounded: true });
    const data = blobs.get(e.oid)?.data ?? null;
    if (data === null) {
      const detail = readLimit <= SETTLE_MAX_FILE_BYTES ? 'larger than RUNNER_MAX_FILE_BYTES' : `larger than ${String(SETTLE_MAX_FILE_BYTES)} bytes, the most the check reads of a settled file`;
      findings.add({ rule: 'file_too_large', path: p, detail: `${detail}, so it cannot be read for marks` });
      continue;
    }
    const versions = versionIds.flatMap((oid) => blobs.get(oid)?.data ?? []);
    lines += lineCount(data) + versions.reduce((n, v) => n + lineCount(v), 0);
    if (lines > maxLines) return [{ rule: 'merge_too_many_lines', path: '', detail: `the files in conflict and their versions hold more than ${String(maxLines)} lines, more than the runner reads in one check` }];
    for (const line of settledMarkLines(data, versions, settle.markerSize)) findings.add({ rule: 'merge_mark_left', path: p, line });
    await new Promise<void>((resolve) => setImmediate(resolve));
    timeLeft(deadline);
  }
  return findings.list();
}

/** The tree of a commit. */
export async function treeOf(repo: string, commit: string): Promise<string> {
  return (await git(['rev-parse', '--verify', `${commit}^{tree}`], { cwd: repo })).trim();
}
