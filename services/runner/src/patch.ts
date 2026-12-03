// Reads the paths a patch names before anything applies it. Patches come out
// of a container that a hostile repository may control, and a commit message
// can carry a diff of its own, so every header line that names a path is
// read, wherever it stands, and each path is checked on its own.

export interface PatchPaths {
  /** Paths as the patch names them after the a/ or b/ prefix, deduplicated. */
  paths: string[];
  /** Paths that leave the repository or reach into .git. */
  bad: { path: string; rule: 'path_outside_repository' | 'git_metadata_path' }[];
}

const ESCAPES: Record<string, string> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '"': '"', '\\': '\\' };

/** Undoes git's C-style quoting of a path. */
export function unquote(text: string): string {
  if (!text.startsWith('"') || !text.endsWith('"') || text.length < 2) return text;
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
  return Buffer.from(bytes).toString('utf8');
}

function stripPrefix(path: string): string {
  return path.startsWith('a/') || path.startsWith('b/') ? path.slice(2) : path;
}

/** Removes the tab and timestamp that may follow a path on --- and +++ lines. */
function headerPath(rest: string): string {
  const trimmed = rest.startsWith('"') ? rest.slice(0, rest.indexOf('"', 1) + 1 || rest.length) : (rest.split('\t')[0] ?? rest);
  return unquote(trimmed.replace(/\r$/, ''));
}

function diffGitPaths(rest: string): string[] {
  const line = rest.replace(/\r$/, '');
  if (line.startsWith('"')) {
    const end = line.indexOf('" ', 1);
    if (end === -1) return [unquote(line)];
    return [unquote(line.slice(0, end + 1)), unquote(line.slice(end + 2))];
  }
  // a/X b/X with the same X on both sides, which holds for every diff that
  // is not a rename. Otherwise take both halves at the last " b/".
  const half = (line.length - 1) / 2;
  if (Number.isInteger(half) && line.slice(2, half) === line.slice(half + 3)) return [line.slice(0, half), line.slice(half + 1)];
  const split = line.lastIndexOf(' b/');
  if (split === -1) return [line];
  return [line.slice(0, split), line.slice(split + 1)];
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
  const raw = new Set<string>();
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      for (const p of diffGitPaths(line.slice('diff --git '.length))) raw.add(p);
    } else if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const p = headerPath(line.slice(4));
      if (p !== '/dev/null') raw.add(p);
    } else {
      const m = /^(rename|copy) (from|to) (.*)$/.exec(line);
      if (m?.[3] !== undefined) raw.add(`b/${headerPath(m[3])}`);
    }
  }
  const paths = new Set<string>();
  const bad: PatchPaths['bad'] = [];
  const seenBad = new Set<string>();
  for (const full of raw) {
    // A line that only looks like a header, such as "--- " in a message
    // body, lands here too. It is checked the same way.
    if (full.trim() === '' || full === '-' || /^-+$/.test(full)) continue;
    const stripped = stripPrefix(full);
    // git apply strips one leading component, so both forms are checked.
    const problem = pathProblem(stripped) ?? (full.startsWith('a/') || full.startsWith('b/') ? undefined : pathProblem(full));
    const shown = stripped.replace(/[\p{Cc}]/gu, '?').slice(0, 300);
    if (problem !== undefined) {
      if (!seenBad.has(shown)) bad.push({ path: shown, rule: problem });
      seenBad.add(shown);
    } else {
      paths.add(stripped);
    }
  }
  return { paths: [...paths], bad };
}
