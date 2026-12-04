// Inspection of applied commits in the clean clone. Every rule reads git's
// object database through plumbing commands and never the working tree, so
// a symlink in a commit is reported and never followed. The runner reports
// findings and does not judge them, except that a branch with findings is
// not pushed. The commits inspected here are the runner's own: one per run,
// made from the tree the agent's patches produced.

import { compileGlobs } from './glob.js';
import { git, gitBuffer, gitFields, timeLeft } from './git.js';
import { isUtf8Path, pathText, splitZ } from './gitpath.js';
import { hasUnusualLetter, type IdentityMatcher, scanText, scanUnusualLetters } from './identity.js';
import { pathProblem } from './patch.js';
import type { Policy } from './validate.js';

export interface Finding {
  rule: string;
  /** A repository path, or commit:<sha> for a finding about a commit, or summary. */
  path: string;
  /** For a commit: message. For a file: path or content. */
  field?: string;
  /** One-based line in the new file or the message. */
  line?: number;
  /** For identity_term: the index of the term in the caller's list. Never the term. */
  term_index?: number;
  detail?: string;
  /** On the last finding of a kind that was cut short: how many more there were. */
  more?: number;
}

export interface CommitInfo {
  sha: string;
  author_name: string;
  author_email: string;
  committer_name: string;
  committer_email: string;
  author_date: string;
  subject: string;
}

export interface FileChange {
  path: string;
  status: string;
  old_mode: string;
  new_mode: string;
  added: number | null;
  deleted: number | null;
}

export interface Inspection {
  findings: Finding[];
  commits: CommitInfo[];
  files: FileChange[];
  stats: { commits: number; files: number; added: number; deleted: number };
}

export interface InspectOptions {
  policy: Policy;
  maxFileBytes: number;
  identity: IdentityMatcher;
}

export const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb']);
/** Package manager settings that change what an install fetches or runs. A change to one is a dependency_change. */
export function isPackageManagerConfig(name: string): boolean {
  return name === '.npmrc' || name.startsWith('.yarnrc') || name === 'pnpm-workspace.yaml' || name === '.pnpmfile.cjs';
}
/** At most this many findings of one kind are returned. */
export const MAX_FINDINGS_PER_RULE = 100;
export const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
  'optionalDependencies',
  'bundleDependencies',
  'bundledDependencies',
  'overrides',
  'resolutions',
  'workspaces',
  'packageManager',
] as const;

// Each pattern is named, and a finding gives the name and never the match.
export const CREDENTIAL_PATTERNS: readonly { name: string; re: RegExp }[] = [
  { name: 'private_key', re: /-----BEGIN [A-Z ]{0,20}PRIVATE KEY( BLOCK)?-----/ },
  { name: 'aws_access_key', re: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'github_token', re: /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/ },
  { name: 'anthropic_key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'openai_style_key', re: /\bsk-(proj-)?[A-Za-z0-9_-]{32,}/ },
  { name: 'fireworks_key', re: /\bfw_[A-Za-z0-9]{20,}\b/ },
  { name: 'slack_token', re: /\bxox[abposr]-[A-Za-z0-9-]{10,}/ },
  { name: 'google_api_key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'linear_key', re: /\blin_(api|oauth)_[A-Za-z0-9]{32,}\b/ },
  { name: 'npm_token', re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { name: 'assigned_secret', re: /\b(api[_-]?key|secret|access[_-]?token|auth[_-]?token|password|passwd)\b["']?\s*[:=]\s*["'][^"'\s]{16,}["']/i },
];

const ZERO_SHA = /^0+$/;

/** A commit object as git stores it, read field by field. Nothing is split on a character a name may hold. */
export interface ParsedCommit {
  tree: string;
  parents: string[];
  author_name: string;
  author_email: string;
  author_date: string;
  committer_name: string;
  committer_email: string;
  message: string;
}

function isoDate(epoch: string, zone: string): string {
  const seconds = Number(epoch);
  const m = /^([+-])([0-9]{2})([0-9]{2})$/.exec(zone);
  if (!Number.isSafeInteger(seconds) || m === null) return '';
  const offset = (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
  const local = new Date((seconds + offset * 60) * 1000);
  if (Number.isNaN(local.getTime())) return '';
  return `${local.toISOString().slice(0, 19)}${m[1] ?? '+'}${m[2] ?? '00'}:${m[3] ?? '00'}`;
}

function person(value: string): { name: string; email: string; date: string } {
  const m = /^(.*) <([^>]*)> (-?[0-9]+) ([+-][0-9]{4})$/.exec(value);
  if (m === null) return { name: value, email: '', date: '' };
  return { name: m[1] ?? '', email: m[2] ?? '', date: isoDate(m[3] ?? '', m[4] ?? '') };
}

export function parseCommit(raw: Buffer): ParsedCommit {
  const text = raw.toString('utf8');
  const split = text.indexOf('\n\n');
  const head = split === -1 ? text : text.slice(0, split);
  const commit: ParsedCommit = { tree: '', parents: [], author_name: '', author_email: '', author_date: '', committer_name: '', committer_email: '', message: split === -1 ? '' : text.slice(split + 2) };
  for (const line of head.split('\n')) {
    // Continuation lines of a multi-line header such as gpgsig start with a space.
    if (line.startsWith(' ')) continue;
    const space = line.indexOf(' ');
    const key = space === -1 ? line : line.slice(0, space);
    const value = space === -1 ? '' : line.slice(space + 1);
    if (key === 'tree') commit.tree = value;
    else if (key === 'parent') commit.parents.push(value);
    else if (key === 'author') {
      const p = person(value);
      [commit.author_name, commit.author_email, commit.author_date] = [p.name, p.email, p.date];
    } else if (key === 'committer') {
      const p = person(value);
      [commit.committer_name, commit.committer_email] = [p.name, p.email];
    }
  }
  return commit;
}

/** The subject of a commit message: its first line, as git am records it. */
export function subjectOf(message: string): string {
  return (message.split('\n').find((l) => l.trim() !== '') ?? '').trim();
}

/** Commit objects by id, read with one cat-file process. */
export async function readCommits(repo: string, ids: readonly string[]): Promise<Map<string, ParsedCommit>> {
  const result = new Map<string, ParsedCommit>();
  if (ids.length === 0) return result;
  const out = await gitBuffer(['cat-file', '--batch'], { cwd: repo, input: `${ids.join('\n')}\n`, maxBuffer: 256 * 1024 * 1024 });
  let offset = 0;
  while (offset < out.length) {
    const nl = out.indexOf(0x0a, offset);
    if (nl === -1) break;
    const [id = '', type = '', size = '0'] = out.subarray(offset, nl).toString('utf8').split(' ');
    if (type === 'missing') {
      offset = nl + 1;
      continue;
    }
    const n = Number(size);
    if (type === 'commit') result.set(id, parseCommit(out.subarray(nl + 1, nl + 1 + n)));
    offset = nl + 1 + n + 1;
  }
  return result;
}

/** The commits in start..head, oldest first. */
export async function commitsBetween(repo: string, start: string, head: string): Promise<{ info: CommitInfo; message: string }[]> {
  const ids = (await git(['rev-list', '--reverse', '--topo-order', `${start}..${head}`, '--'], { cwd: repo })).split('\n').filter((l) => l !== '');
  const commits = await readCommits(repo, ids);
  return ids.map((sha) => {
    const c = commits.get(sha);
    const message = c?.message ?? '';
    return {
      info: {
        sha,
        author_name: c?.author_name ?? '',
        author_email: c?.author_email ?? '',
        committer_name: c?.committer_name ?? '',
        committer_email: c?.committer_email ?? '',
        author_date: c?.author_date ?? '',
        subject: subjectOf(message).slice(0, 200),
      },
      message,
    };
  });
}

/**
 * The changes between two commits. Each path is read from its bytes with
 * pathText, so two paths never share a key, and notUtf8 lists the changed
 * paths that are not strict UTF-8 or hold U+FFFD.
 */
async function rawChanges(repo: string, start: string, head: string): Promise<{ changes: FileChange[]; ids: Map<string, { before: string; after: string }>; notUtf8: string[] }> {
  const raw = splitZ(await gitBuffer(['diff-tree', '-r', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--raw', '--full-index', start, head, '--'], { cwd: repo }));
  const changes: FileChange[] = [];
  const ids = new Map<string, { before: string; after: string }>();
  const notUtf8: string[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const meta = (raw[i] ?? Buffer.alloc(0)).toString('latin1');
    const bytes = raw[i + 1] ?? Buffer.alloc(0);
    const path = pathText(bytes);
    const [oldMode = '', newMode = '', before = '', after = '', status = ''] = meta.replace(/^:/, '').split(' ');
    changes.push({ path, status, old_mode: oldMode, new_mode: newMode, added: null, deleted: null });
    ids.set(path, { before, after });
    if (!isUtf8Path(bytes)) notUtf8.push(path);
  }
  const numstat = splitZ(await gitBuffer(['diff-tree', '-r', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--numstat', start, head, '--'], { cwd: repo }));
  const counts = new Map<string, [number | null, number | null]>();
  for (const entry of numstat) {
    // added, a tab, deleted, a tab, and the path's bytes.
    const first = entry.indexOf(0x09);
    const second = first === -1 ? -1 : entry.indexOf(0x09, first + 1);
    if (second === -1) continue;
    const a = entry.subarray(0, first).toString('latin1');
    const d = entry.subarray(first + 1, second).toString('latin1');
    counts.set(pathText(entry.subarray(second + 1)), [a === '-' ? null : Number(a), d === '-' ? null : Number(d)]);
  }
  for (const change of changes) {
    const c = counts.get(change.path);
    if (c !== undefined) [change.added, change.deleted] = c;
  }
  return { changes, ids, notUtf8 };
}

/**
 * Reads blobs by id in one git process. Blobs larger than maxBytes are listed
 * with their size and no data. With timeoutMs, each of the two git commands
 * may take that long, and with deadline, a time in milliseconds since the
 * epoch as clock reads it, both together must end before it: each has what
 * is left when it starts. A command that takes longer fails with a GitError
 * whose reason is timeout. bounded runs both as the merge runs git.
 */
export async function readBlobs(
  repo: string,
  ids: string[],
  maxBytes: number,
  options: { timeoutMs?: number; deadline?: number; clock?: () => number; bounded?: boolean } = {},
): Promise<Map<string, { size: number; data: Buffer | null }>> {
  const result = new Map<string, { size: number; data: Buffer | null }>();
  const unique = [...new Set(ids.filter((id) => !ZERO_SHA.test(id)))];
  if (unique.length === 0) return result;
  const deadline = options.deadline;
  const bounded = options.bounded === true ? { bounded: true } : {};
  const limit = (): { timeoutMs?: number } => (deadline !== undefined ? { timeoutMs: Math.min(timeLeft(deadline, options.clock), options.timeoutMs ?? Infinity) } : options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs });
  const sizes = (await git(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], { cwd: repo, input: `${unique.join('\n')}\n`, ...bounded, ...limit() }))
    .split('\n')
    .filter((l) => l !== '');
  const wanted: string[] = [];
  for (const line of sizes) {
    const [id = '', type = '', size = '0'] = line.split(' ');
    if (type !== 'blob') continue;
    const n = Number(size);
    result.set(id, { size: n, data: null });
    if (n <= maxBytes) wanted.push(id);
  }
  if (wanted.length === 0) return result;
  const out = await gitBuffer(['cat-file', '--batch'], { cwd: repo, input: `${wanted.join('\n')}\n`, maxBuffer: 1024 * 1024 * 1024, ...bounded, ...limit() });
  let offset = 0;
  while (offset < out.length) {
    const nl = out.indexOf(0x0a, offset);
    if (nl === -1) break;
    const [id = '', , size = '0'] = out.subarray(offset, nl).toString('utf8').split(' ');
    const n = Number(size);
    const data = out.subarray(nl + 1, nl + 1 + n);
    const entry = result.get(id);
    if (entry !== undefined) entry.data = data;
    offset = nl + 1 + n + 1;
  }
  return result;
}

function isBinary(data: Buffer): boolean {
  return data.subarray(0, 8000).includes(0);
}

/** Lines in after that are not in before, counted as a multiset, with their one-based line numbers in after. */
export function addedLines(before: string, after: string): { line: number; text: string }[] {
  const left = new Map<string, number>();
  for (const line of before.split('\n')) left.set(line, (left.get(line) ?? 0) + 1);
  const added: { line: number; text: string }[] = [];
  after.split('\n').forEach((text, i) => {
    const n = left.get(text) ?? 0;
    if (n > 0) left.set(text, n - 1);
    else added.push({ line: i + 1, text });
  });
  return added;
}

/** identity_term and unusual_letter findings for paths a change adds. */
export function identityPathFindings(paths: readonly string[], identity: IdentityMatcher): Finding[] {
  const findings: Finding[] = [];
  for (const path of paths) {
    for (const term of identity.lineHits(path)) findings.push({ rule: 'identity_term', path, field: 'path', term_index: term });
    if (hasUnusualLetter(path)) findings.push({ rule: 'unusual_letter', path, field: 'path' });
  }
  return findings;
}

/**
 * A path that holds an identity term, or a letter outside the allow list, is
 * itself the matched text, so no finding may carry it. Such a finding names
 * the file by its place in the run's list of changed paths, as path:<n>
 * counted from 0, or as path:withheld when there is no such list because
 * nothing was applied.
 */
export function maskIdentityPaths(findings: readonly Finding[], paths: readonly string[] | null, identity: IdentityMatcher): Finding[] {
  return findings.map((f) => {
    if (f.path === '' || f.path.startsWith('commit:')) return f;
    if (identity.lineHits(f.path).length === 0 && !hasUnusualLetter(f.path)) return f;
    const index = paths === null ? -1 : paths.indexOf(f.path);
    return { ...f, path: index === -1 ? 'path:withheld' : `path:${String(index)}` };
  });
}

/** At most MAX_FINDINGS_PER_RULE findings of each rule, in order. The last kept one carries how many more there were. */
export function capFindings(findings: readonly Finding[], limit = MAX_FINDINGS_PER_RULE): Finding[] {
  const counts = new Map<string, number>();
  for (const f of findings) counts.set(f.rule, (counts.get(f.rule) ?? 0) + 1);
  const seen = new Map<string, number>();
  const kept: Finding[] = [];
  for (const f of findings) {
    const n = (seen.get(f.rule) ?? 0) + 1;
    seen.set(f.rule, n);
    if (n > limit) continue;
    const total = counts.get(f.rule) ?? 0;
    kept.push(n === limit && total > limit ? { ...f, more: total - limit } : f);
  }
  return kept;
}

/**
 * Rules on every entry of a tree, the tree the runner would commit. It is
 * the authority on paths: the scan of the patch text before git am is only
 * an early refusal. An entry named node_modules, at any depth and of any
 * type, is refused because it would sit where the dependency cache is
 * mounted. A path that is not strict UTF-8 or holds U+FFFD is refused where
 * the tree adds or changes it against from, or anywhere when from is not
 * given, so a path of that kind that was there before and is left alone
 * stops nothing. git's listings are read as they arrive, so the whole tree
 * is never held in memory, and the findings are capped as capFindings caps
 * them.
 */
export async function treeFindings(repo: string, tree: string, from?: string): Promise<Finding[]> {
  const findings = new CappedFindings();
  await gitFields(['ls-tree', '-r', '-t', '-z', '--full-tree', tree], { cwd: repo }, (entry) => {
    const tab = entry.indexOf(0x09);
    const bytes = tab === -1 ? Buffer.alloc(0) : entry.subarray(tab + 1);
    const path = pathText(bytes);
    // The shape of the path, its slashes, dots and backslashes, is judged on the bytes as they are.
    const problem = pathProblem(bytes.toString('utf8'));
    if (problem !== undefined) findings.add({ rule: problem, path: path.replace(/[\p{Cc}]/gu, '?').slice(0, 300) });
    if (basename(path) === 'node_modules') findings.add({ rule: 'node_modules_entry', path: path.slice(0, 300) });
    if (from === undefined && !isUtf8Path(bytes)) findings.add({ rule: 'path_not_utf8', path: path.slice(0, 300) });
  });
  if (from !== undefined) {
    await gitFields(['diff-tree', '-r', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--name-only', from, tree, '--'], { cwd: repo }, (bytes) => {
      if (!isUtf8Path(bytes)) findings.add({ rule: 'path_not_utf8', path: pathText(bytes).slice(0, 300) });
    });
  }
  return findings.list();
}

/** Findings kept as they come, MAX_FINDINGS_PER_RULE of each rule, with what capFindings would give for the whole list. */
export class CappedFindings {
  readonly #kept: Finding[] = [];
  readonly #counts = new Map<string, number>();
  readonly #last = new Map<string, number>();

  add(f: Finding): void {
    const n = (this.#counts.get(f.rule) ?? 0) + 1;
    this.#counts.set(f.rule, n);
    if (n > MAX_FINDINGS_PER_RULE) return;
    this.#last.set(f.rule, this.#kept.length);
    this.#kept.push(f);
  }

  list(): Finding[] {
    return this.#kept.map((f, i) => {
      const more = (this.#counts.get(f.rule) ?? 0) - MAX_FINDINGS_PER_RULE;
      return more > 0 && this.#last.get(f.rule) === i ? { ...f, more } : f;
    });
  }
}

function dependencyFieldsChanged(before: string | null, after: string | null): string[] | 'unreadable' {
  const parse = (text: string | null): Record<string, unknown> | null | 'bad' => {
    if (text === null) return null;
    try {
      const v = JSON.parse(text) as unknown;
      return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : 'bad';
    } catch {
      return 'bad';
    }
  };
  const a = parse(before);
  const b = parse(after);
  if (a === 'bad' || b === 'bad') return 'unreadable';
  return DEPENDENCY_FIELDS.filter((f) => JSON.stringify(a?.[f] ?? null) !== JSON.stringify(b?.[f] ?? null));
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

/** The rules that need only a list of paths. Used before applying as well as after. */
export function pathFindings(paths: readonly string[], policy: Policy): Finding[] {
  const allowed = compileGlobs(policy.allowed_paths);
  const forbidden = compileGlobs(policy.forbidden_paths);
  const findings: Finding[] = [];
  for (const path of paths) {
    if (forbidden(path)) findings.push({ rule: 'path_forbidden', path });
    else if (!allowed(path)) findings.push({ rule: 'path_not_allowed', path });
    if (LOCKFILES.has(basename(path))) findings.push({ rule: 'lockfile_change', path });
    if (isPackageManagerConfig(basename(path))) findings.push({ rule: 'dependency_change', path, detail: 'package manager configuration' });
    // The runner resets every attribute git acts on, so this is a report for a person, not a defence.
    if (basename(path) === '.gitattributes') findings.push({ rule: 'gitattributes', path });
  }
  if (paths.length > policy.max_files) findings.push({ rule: 'too_many_files', path: '', detail: `${String(paths.length)} files, limit ${String(policy.max_files)}` });
  return findings;
}

export function messageFindings(commits: { info: CommitInfo; message: string }[], options: InspectOptions): Finding[] {
  const findings: Finding[] = [];
  for (const { info, message } of commits) {
    const where = `commit:${info.sha}`;
    for (const hit of scanText(options.identity, message)) {
      findings.push({ rule: 'identity_term', path: where, field: 'message', line: hit.line, term_index: hit.term_index });
    }
    for (const line of scanUnusualLetters(message)) findings.push({ rule: 'unusual_letter', path: where, field: 'message', line });
  }
  return findings;
}

export async function inspectRange(repo: string, start: string, head: string, options: InspectOptions): Promise<Inspection> {
  const commits = await commitsBetween(repo, start, head);
  const { changes: files, ids: idsByPath, notUtf8 } = await rawChanges(repo, start, head);
  const findings: Finding[] = [
    ...notUtf8.map((path) => ({ rule: 'path_not_utf8', path })),
    ...pathFindings(files.map((f) => f.path), options.policy),
    ...identityPathFindings(
      files.filter((f) => f.status === 'A').map((f) => f.path),
      options.identity,
    ),
    ...messageFindings(commits, options),
  ];

  let added = 0;
  let deleted = 0;
  for (const f of files) {
    added += f.added ?? 0;
    deleted += f.deleted ?? 0;
  }
  if (added + deleted > options.policy.max_changed_lines) {
    findings.push({ rule: 'too_many_changed_lines', path: '', detail: `${String(added + deleted)} lines, limit ${String(options.policy.max_changed_lines)}` });
  }

  const blobs = await readBlobs(
    repo,
    [...idsByPath.values()].flatMap((v) => [v.before, v.after]),
    options.maxFileBytes,
  );

  for (const f of files) {
    const ids = idsByPath.get(f.path);
    const after = ids === undefined ? undefined : blobs.get(ids.after);
    const before = ids === undefined ? undefined : blobs.get(ids.before);
    const deletedFile = f.status === 'D';

    if (f.new_mode === '120000') findings.push({ rule: 'symlink', path: f.path });
    if (f.new_mode === '160000' || f.old_mode === '160000') findings.push({ rule: 'submodule', path: f.path });
    if (!deletedFile && f.old_mode !== '000000' && f.old_mode !== f.new_mode) {
      findings.push({ rule: 'file_mode', path: f.path, detail: `${f.old_mode} to ${f.new_mode}` });
    } else if (f.status === 'A' && f.new_mode === '100755') {
      findings.push({ rule: 'file_mode', path: f.path, detail: 'new executable file' });
    }
    if (deletedFile || after === undefined || f.new_mode === '120000' || f.new_mode === '160000') continue;

    if (after.size > options.maxFileBytes) {
      findings.push({ rule: 'file_too_large', path: f.path, detail: `${String(after.size)} bytes` });
      continue;
    }
    const data = after.data;
    if (data === null) continue;
    if (f.added === null || isBinary(data)) {
      findings.push({ rule: 'binary_file', path: f.path });
      continue;
    }
    const afterText = data.toString('utf8');
    const beforeText = before?.data?.toString('utf8') ?? '';
    const lines = addedLines(beforeText, afterText);
    const hits = new Set<string>();
    for (const { line, text } of lines) {
      for (const { name, re } of CREDENTIAL_PATTERNS) if (re.test(text)) hits.add(name);
      for (const term of options.identity.lineHits(text)) findings.push({ rule: 'identity_term', path: f.path, field: 'content', line, term_index: term });
      if (hasUnusualLetter(text)) findings.push({ rule: 'unusual_letter', path: f.path, field: 'content', line });
    }
    for (const name of hits) findings.push({ rule: 'credential_pattern', path: f.path, detail: name });

    if (basename(f.path) === 'package.json') {
      const changed = dependencyFieldsChanged(f.status === 'A' ? null : beforeText, afterText);
      if (changed === 'unreadable') findings.push({ rule: 'dependency_change', path: f.path, detail: 'not valid JSON' });
      else if (changed.length > 0) findings.push({ rule: 'dependency_change', path: f.path, detail: changed.join(', ') });
    }
  }
  // A deleted package.json takes its dependency fields with it.
  for (const f of files) {
    if (f.status === 'D' && basename(f.path) === 'package.json') findings.push({ rule: 'dependency_change', path: f.path, detail: 'deleted' });
  }

  return {
    findings: maskIdentityPaths(
      findings,
      files.map((f) => f.path),
      options.identity,
    ),
    commits: commits.map((c) => c.info),
    files,
    stats: { commits: commits.length, files: files.length, added, deleted },
  };
}
