// Path globs for the diff rules, matched without regular expressions.
//
//   **   any number of whole path segments, none included
//   *    any run of characters inside one segment
//   ?    one character inside one segment
//
// Everything else matches itself. A glob is matched against the whole path.
// "dir/**" also matches a file named "dir", which errs on the side of
// matching. Matching follows case unless the glob was compiled to ignore it.

export interface Glob {
  readonly segments: readonly (string | null)[]; // null stands for **
  readonly ignoreCase: boolean;
}

/** Why a glob is not accepted, or undefined. */
export function globProblem(pattern: string): string | undefined {
  if (pattern === '' || pattern.length > 200) return 'must be 1 to 200 characters';
  if (pattern.startsWith('/') || pattern.endsWith('/')) return 'must not start or end with a slash';
  for (const ch of pattern) {
    if (!/^[A-Za-z0-9._*?/@+-]$/.test(ch)) return 'holds a character that is not accepted';
  }
  for (const segment of pattern.split('/')) {
    if (segment === '') return 'has an empty segment';
    if (segment === '.' || segment === '..') return 'has a . or .. segment';
    if (segment.includes('**') && segment !== '**') return 'uses ** inside a segment';
  }
  return undefined;
}

export function compileGlob(pattern: string, ignoreCase = false): Glob {
  const problem = globProblem(pattern);
  if (problem !== undefined) throw new Error(`glob ${problem}`);
  const p = ignoreCase ? pattern.toLowerCase() : pattern;
  return { segments: p.split('/').map((s) => (s === '**' ? null : s)), ignoreCase };
}

/** * and ? inside one segment. Linear in practice, at most quadratic in the segment length. */
function segmentMatches(pattern: string, text: string): boolean {
  let p = 0;
  let t = 0;
  let star = -1;
  let mark = 0;
  while (t < text.length) {
    const pc = pattern.charAt(p);
    if (p < pattern.length && (pc === '?' || pc === text.charAt(t))) {
      p++;
      t++;
    } else if (p < pattern.length && pc === '*') {
      star = p++;
      mark = t;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else {
      return false;
    }
  }
  while (pattern.charAt(p) === '*') p++;
  return p === pattern.length;
}

/** Whole-path match. Dynamic programming over segments, so ** never backtracks exponentially. */
export function globMatches(compiled: Glob, path: string): boolean {
  const glob = compiled.segments;
  const parts = (compiled.ignoreCase ? path.toLowerCase() : path).split('/');
  const g = glob.length;
  const n = parts.length;
  // ok[i][j]: glob[i..] matches parts[j..]
  const ok: boolean[][] = Array.from({ length: g + 1 }, () => new Array<boolean>(n + 1).fill(false));
  (ok[g] as boolean[])[n] = true;
  for (let i = g - 1; i >= 0; i--) {
    const row = ok[i] as boolean[];
    const next = ok[i + 1] as boolean[];
    const seg = glob[i];
    for (let j = n; j >= 0; j--) {
      if (seg === null) {
        row[j] = (next[j] ?? false) || (j < n && (row[j + 1] ?? false));
      } else {
        row[j] = j < n && (next[j + 1] ?? false) && segmentMatches(seg ?? '', parts[j] ?? '');
      }
    }
  }
  return (ok[0] as boolean[])[0] ?? false;
}

export function anyGlobMatches(globs: readonly Glob[], path: string): boolean {
  return globs.some((g) => globMatches(g, path));
}
