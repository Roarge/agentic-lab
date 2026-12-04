// Path globs for the change policy. Paths are relative to the repository
// root, with forward slashes. The syntax is small on purpose:
//
//   *    any run of characters within one path segment
//   ?    one character within a segment
//   **   any number of whole segments, zero included, when it stands alone
//        between slashes or at either end
//
// Everything else is literal. A pattern never starts with a slash and never
// holds an empty, "." or ".." segment.

const GLOB_CHARS = /^[A-Za-z0-9._\-/*?@+~ ]+$/;

export function globProblem(pattern: string): string | undefined {
  if (pattern.length === 0 || pattern.length > 300) return 'must be 1 to 300 characters';
  if (!GLOB_CHARS.test(pattern)) return 'holds a character that is not allowed';
  if (pattern.startsWith('/')) return 'must be relative to the repository root';
  const segments = pattern.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return 'holds an empty, "." or ".." segment';
  if (segments.some((s) => s.includes('**') && s !== '**')) return 'uses ** inside a segment';
  return undefined;
}

function escape(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&');
}

function segmentToRegExp(segment: string): string {
  let out = '';
  for (const ch of segment) {
    if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else out += escape(ch);
  }
  return out;
}

export function globToRegExp(pattern: string): RegExp {
  const problem = globProblem(pattern);
  if (problem !== undefined) throw new Error(`glob ${problem}`);
  const segments = pattern.split('/');
  let source = '';
  segments.forEach((segment, i) => {
    const last = i === segments.length - 1;
    if (segment === '**') {
      // In the middle or at the start: zero or more whole segments. At the
      // end: one or more, so that "src/**" matches what is under src but
      // not a file named src.
      source += last ? '[^/]+(?:/[^/]+)*' : '(?:[^/]+/)*';
    } else {
      source += segmentToRegExp(segment);
      if (!last) source += '/';
    }
  });
  return new RegExp(`^${source}$`, 's');
}

export function compileGlobs(patterns: readonly string[]): (path: string) => boolean {
  const compiled = patterns.map(globToRegExp);
  return (path) => compiled.some((re) => re.test(path));
}
