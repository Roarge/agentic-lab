// Paths relative to the root of the node's repository.

export const MAX_PATH = 400;

/** Why a path is not a plain relative path, or undefined. */
export function pathProblem(path: string): string | undefined {
  if (path === '' || path.length > MAX_PATH) return `must be 1 to ${String(MAX_PATH)} characters`;
  if (path.startsWith('/')) return 'must be relative';
  for (const ch of path) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return 'holds a control character';
    if (ch === '\\') return 'holds a backslash';
  }
  for (const segment of path.split('/')) {
    if (segment === '') return 'has an empty segment';
    if (segment === '.' || segment === '..') return 'has a . or .. segment';
  }
  return undefined;
}

/** An issue key as the node repository's guard reads it, such as ROA-12. */
export function isIssueKey(key: string): boolean {
  return key.length <= 20 && /^[A-Z][A-Z0-9]*-[0-9]+$/.test(key);
}
