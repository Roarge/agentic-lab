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

/**
 * The longest path a change can hold. The runner applies no patch that names
 * a path of more than 4,096 bytes (MAX_PATCH_PATH_BYTES in
 * services/runner/src/patch.ts), and checks out no file whose path Linux
 * refuses as longer than that. A string of at most 4,096 bytes has at most
 * 4,096 UTF-16 code units, which is what length counts here.
 */
export const MAX_CHANGE_PATH = 4096;

/**
 * Why a path could not be one of a change's files, or undefined. The runner
 * lets into a change any path of strict UTF-8 that is not empty, does not
 * start with a slash, holds no backslash and no NUL, and has no empty, . or
 * .. part (pathProblem in services/runner/src/patch.ts). A review has to be
 * able to name each of them, so this takes all of those, spaces, letters
 * outside ASCII and control characters included, and refuses what the runner
 * refuses. Whether a path is a file of the change is decided by exact
 * membership, never by its form.
 */
export function changePathProblem(path: string): string | undefined {
  if (path === '' || path.length > MAX_CHANGE_PATH) return `must be 1 to ${String(MAX_CHANGE_PATH)} characters`;
  if (path.startsWith('/')) return 'must be relative';
  if (path.includes('\\')) return 'holds a backslash';
  if (path.includes('\u0000')) return 'holds a NUL character';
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
