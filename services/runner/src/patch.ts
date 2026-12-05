// Reads the paths a patch names before anything applies it. Patches come out
// of a container that a hostile repository may control, and a commit message
// can carry a diff of its own, so every header line that names a path is
// read, wherever it stands, and each path is checked on its own.

import { isUtf8Path, pathText } from './gitpath.js';

export interface PatchPaths {
  /** Paths as the patch names them after the a/ or b/ prefix, deduplicated. */
  paths: string[];
  /** Paths that leave the repository, reach into .git, or are not strict UTF-8 or hold U+FFFD. */
  bad: { path: string; rule: 'path_outside_repository' | 'git_metadata_path' | 'path_not_utf8' }[];
}

const ESCAPES: Record<string, string> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '"': '"', '\\': '\\' };

/** Undoes git's C-style quoting of a path. */
export function unquote(text: string): string {
  if (!text.startsWith('"') || !text.endsWith('"') || text.length < 2) return text;
  return unquoteBytes(text).toString('utf8');
}

/** The bytes of a path git quoted in C style. */
function unquoteBytes(text: string): Buffer {
  const inner = text.slice(1, -1);
  const bytes: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i] ?? '';
    if (ch !== '\\') {
      bytes.push(...Buffer.from(ch, 'utf8'));
      continue;
    }
    const next = inner[i + 1] ?? '';
    if (/[0-7]/.test(next)) {
      const oct = /^[0-7]{1,3}/.exec(inner.slice(i + 1))?.[0] ?? '0';
      bytes.push(parseInt(oct, 8) & 0xff);
      i += oct.length;
    } else {
      bytes.push(...Buffer.from(ESCAPES[next] ?? next, 'utf8'));
      i += 1;
    }
  }
  return Buffer.from(bytes);
}

/**
 * A path as a patch names it: its text, whether its bytes are strict UTF-8
 * with no U+FFFD, and how it is shown. A quoted path keeps its bytes, and is
 * shown with pathText's escapes. An unquoted one was read from text already
 * decoded, so a byte that was not UTF-8 is a U+FFFD in it.
 */
interface Named {
  text: string;
  utf8: boolean;
  shown: string;
}

function named(token: string): Named {
  if (token.startsWith('"') && token.endsWith('"') && token.length >= 2) {
    const bytes = unquoteBytes(token);
    return { text: bytes.toString('utf8'), utf8: isUtf8Path(bytes), shown: pathText(bytes) };
  }
  return { text: token, utf8: !/[\uFFFD]|\p{Cs}/u.test(token), shown: token };
}

function stripPrefix(path: string): string {
  return path.startsWith('a/') || path.startsWith('b/') ? path.slice(2) : path;
}

/** Removes the tab and timestamp that may follow a path on --- and +++ lines. */
function headerPath(rest: string): Named {
  const trimmed = rest.startsWith('"') ? rest.slice(0, rest.indexOf('"', 1) + 1 || rest.length) : (rest.split('\t')[0] ?? rest);
  return named(trimmed.replace(/\r$/, ''));
}

function diffGitPaths(rest: string): Named[] {
  const line = rest.replace(/\r$/, '');
  if (line.startsWith('"')) {
    const end = line.indexOf('" ', 1);
    if (end === -1) return [named(line)];
    return [named(line.slice(0, end + 1)), named(line.slice(end + 2))];
  }
  // a/X b/X with the same X on both sides, which holds for every diff that
  // is not a rename. Otherwise take both halves at the last " b/".
  const half = (line.length - 1) / 2;
  if (Number.isInteger(half) && line.slice(2, half) === line.slice(half + 3)) return [named(line.slice(0, half)), named(line.slice(half + 1))];
  const split = line.lastIndexOf(' b/');
  if (split === -1) return [named(line)];
  return [named(line.slice(0, split)), named(line.slice(split + 1))];
}

/** Why a path, as git apply would see it, is not acceptable, if it is not. */
export function pathProblem(path: string): 'path_outside_repository' | 'git_metadata_path' | undefined {
  if (path === '' || path.startsWith('/') || path.includes('\\') || path.includes('\u0000')) return 'path_outside_repository';
  const segments = path.split('/');
  if (segments.some((s) => s === '..' || s === '.' || s === '')) return 'path_outside_repository';
  // .git, and the spellings that some file systems read as .git.
  if (segments.some((s) => /^\.git[. ]*$/i.test(s) || /^git~\d+$/i.test(s))) return 'git_metadata_path';
  return undefined;
}

export function patchPaths(text: string): PatchPaths {
  // Keyed by what is shown as well, so two paths that decode alike both stay.
  const raw = new Map<string, Named>();
  const add = (n: Named): void => {
    raw.set(`${n.text}\0${n.shown}`, n);
  };
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      for (const p of diffGitPaths(line.slice('diff --git '.length))) add(p);
    } else if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const p = headerPath(line.slice(4));
      if (p.text !== '/dev/null') add(p);
    } else {
      const m = /^(rename|copy) (from|to) (.*)$/.exec(line);
      if (m?.[3] !== undefined) {
        const p = headerPath(m[3]);
        add({ text: `b/${p.text}`, utf8: p.utf8, shown: `b/${p.shown}` });
      }
    }
  }
  const paths = new Set<string>();
  const bad: PatchPaths['bad'] = [];
  const seenBad = new Set<string>();
  for (const { text: full, utf8, shown: fullShown } of raw.values()) {
    // A line that only looks like a header, such as "--- " in a message
    // body, lands here too. It is checked the same way.
    if (full.trim() === '' || full === '-' || /^-+$/.test(full)) continue;
    const stripped = stripPrefix(full);
    // git apply strips one leading component, so both forms are checked.
    const problem = pathProblem(stripped) ?? (full.startsWith('a/') || full.startsWith('b/') ? undefined : pathProblem(full)) ?? (utf8 ? undefined : 'path_not_utf8');
    const shown = stripPrefix(fullShown).replace(/[\p{Cc}]/gu, '?').slice(0, 300);
    if (problem !== undefined) {
      if (!seenBad.has(shown)) bad.push({ path: shown, rule: problem });
      seenBad.add(shown);
    } else {
      paths.add(stripped);
    }
  }
  return { paths: [...paths], bad };
}

/**
 * Why git am could read the mailbox differently from patchPaths, if it
 * could. git mailinfo decodes the body when it finds base64 or
 * quoted-printable anywhere in a Content-Transfer-Encoding value, and splits
 * the body at a boundary= attribute whatever the Content-Type is, and
 * patchPaths reads the text as it stands. So every Content-Transfer-Encoding
 * must be exactly 7bit or 8bit, and a Content-Type that is multipart or
 * message, or that holds boundary= anywhere, is refused. Every occurrence is
 * checked, wherever it stands, with its continuation lines joined on.
 */
export function mimeProblem(text: string): 'mime_encoding' | 'mime_multipart' | undefined {
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
  for (let i = 0; i < lines.length; i++) {
    const m = /^(content-transfer-encoding|content-type)[ \t]*:(.*)$/i.exec(lines[i] ?? '');
    if (m === null) continue;
    let value = m[2] ?? '';
    // A header may continue on lines that start with white space.
    for (let j = i + 1; j < lines.length && /^[ \t]/.test(lines[j] ?? ''); j++) value += ` ${(lines[j] ?? '').trim()}`;
    value = value.trim().toLowerCase();
    if ((m[1] ?? '').toLowerCase() === 'content-type') {
      if (value.startsWith('multipart') || value.startsWith('message') || /boundary\s*=/.test(value)) return 'mime_multipart';
    } else if (value !== '7bit' && value !== '8bit') {
      return 'mime_encoding';
    }
  }
  return undefined;
}

export const MAX_BINARY_BYTES = 32 * 1024 * 1024;

/**
 * The lines git apply could read as part of a binary hunk: from a line that
 * starts GIT binary patch up to the next diff --git line or the next mail
 * separator. git reads a hunk only on the line after GIT binary patch and on
 * the line after the first hunk's blank line, so this span holds every place
 * it could find one, and a line in a commit message outside it never counts.
 */
function binaryLines(text: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('GIT binary patch')) inside = true;
    else if (line.startsWith('diff --git ') || line.startsWith('From ')) inside = false;
    else if (inside) out.push(line);
  }
  return out;
}

/**
 * True when a line inside a binary section starts as git apply's delta hunk
 * does. A delta hunk declares the size of the delta, not of the file it
 * builds, and a small delta can build a very large file, so such a hunk is
 * refused outright. A change to a binary file that already exists comes as a
 * delta, so in practice such a change is refused and a new binary file,
 * which comes as a literal hunk, is accepted.
 */
export function hasDeltaHunk(text: string): boolean {
  return binaryLines(text).some((l) => l.startsWith('delta '));
}

/**
 * The sum of the sizes that literal binary hunks declare, read before git am
 * inflates them. git reads the number with strtoul, which skips leading
 * blanks, takes a sign and ignores what follows the digits, so it is read
 * the same way here. A number that is negative, missing or too large counts
 * as infinite.
 */
export function declaredBinaryBytes(text: string): number {
  let total = 0;
  for (const line of binaryLines(text)) {
    if (!line.startsWith('literal ')) continue;
    const number = /^[ \t\n\v\f\r]*\+?([0-9]+)/.exec(line.slice('literal '.length));
    const n = number === null ? Number.NaN : Number(number[1]);
    total += Number.isSafeInteger(n) ? n : Number.POSITIVE_INFINITY;
  }
  return total;
}

/**
 * An upper bound on the bytes an apply writes into the work tree: every line
 * that starts with a plus sign, wherever it stands, counted with its line
 * break, and the literal binary hunks. Context lines only keep what a file
 * already holds, and copies, renames and delta hunks, which could write more
 * than the patch holds, are refused before this is used.
 */
export function impliedBytes(text: string): number {
  let total = declaredBinaryBytes(text);
  for (const line of text.split('\n')) {
    if (line.startsWith('+')) total += Buffer.byteLength(line);
  }
  return total;
}

/** The extended header lines with which git apply copies or renames a file. */
const RENAME_OR_COPY = /^(rename from|rename to|rename old|rename new|copy from|copy to) /;

/**
 * True when a git diff header asks for a copy or a rename. A copy writes a
 * whole file from a few header lines, so a patch of a few kilobytes can fill
 * the disk, and a rename can do the same from a file the agent added. git
 * reads these lines only in the header that a diff --git line opens, so a
 * line counts from a diff --git line to the next mail separator.
 */
export function renameOrCopy(text: string): boolean {
  let inDiff = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) inDiff = true;
    else if (line.startsWith('From ')) inDiff = false;
    else if (inDiff && RENAME_OR_COPY.test(line)) return true;
  }
  return false;
}

/** The most paths one export may name. */
export const MAX_PATCH_PATHS = 1000;
/** The deepest a named path may be, in directories, and its longest, in bytes: the disk walk's own limits. */
export const MAX_PATCH_PATH_DEPTH = 64;
export const MAX_PATCH_PATH_BYTES = 4096;

/**
 * Why the paths a patch names could make more directories than the runner
 * walks, or undefined. Each path can create one directory per component, so
 * a patch of about 1 MB that names 2,000 empty files 60 levels deep makes
 * 120,000 directories. With at most MAX_PATCH_PATHS paths of at most
 * MAX_PATCH_PATH_DEPTH directories, one patch makes at most 64,000.
 */
export function pathLimitProblem(paths: readonly string[]): string | undefined {
  if (paths.length > MAX_PATCH_PATHS) return `the patches name ${String(paths.length)} paths, more than ${String(MAX_PATCH_PATHS)}`;
  for (const p of paths) {
    if (Buffer.byteLength(p) > MAX_PATCH_PATH_BYTES) return `a path is longer than ${String(MAX_PATCH_PATH_BYTES)} bytes`;
    if (p.split('/').length - 1 > MAX_PATCH_PATH_DEPTH) return `a path is more than ${String(MAX_PATCH_PATH_DEPTH)} directories deep`;
  }
  return undefined;
}
