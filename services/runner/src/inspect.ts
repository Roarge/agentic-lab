// Inspection of applied commits in the clean clone. Every rule reads git's
// object database through plumbing commands and never the working tree, so
// a symlink in a commit is reported and never followed. The runner reports
// findings and does not judge them, except that a branch with findings is
// not pushed.

import { compileGlobs } from './glob.js';
import { git, gitBuffer } from './git.js';
import { type IdentityMatcher, scanText } from './identity.js';
import type { Policy } from './validate.js';

export interface Finding {
  rule: string;
  /** A repository path, or commit:<sha> for a finding about a commit, or summary. */
  path: string;
  /** For a commit: message, author_name, author_email, committer_name or committer_email. For a file: path or content. */
  field?: string;
  /** One-based line in the new file or the message. */
  line?: number;
  /** For identity_term: the index of the term in the caller's list. Never the term. */
  term_index?: number;
  detail?: string;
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
  author: { name: string; email: string };
  maxFileBytes: number;
  identity: IdentityMatcher;
}

export const LOCKFILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb']);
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

function splitZ(buffer: Buffer): string[] {
  const parts = buffer.toString('utf8').split('\0');
  if (parts.at(-1) === '') parts.pop();
  return parts;
}

export async function commitsBetween(repo: string, start: string, head: string): Promise<{ info: CommitInfo; message: string }[]> {
  const out = await gitBuffer(['log', '--reverse', '-z', '--format=%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%aI%x1f%s%x1f%B', `${start}..${head}`, '--'], { cwd: repo });
  return splitZ(out).map((record) => {
    const [sha = '', an = '', ae = '', cn = '', ce = '', date = '', subject = '', ...rest] = record.split('\x1f');
    return {
      info: { sha, author_name: an, author_email: ae, committer_name: cn, committer_email: ce, author_date: date, subject: subject.slice(0, 200) },
      message: rest.join('\x1f'),
    };
  });
}

async function rawChanges(repo: string, start: string, head: string): Promise<{ changes: FileChange[]; ids: Map<string, { before: string; after: string }> }> {
  const raw = splitZ(await gitBuffer(['diff-tree', '-r', '-z', '--no-renames', '--raw', '--full-index', start, head, '--'], { cwd: repo }));
  const changes: FileChange[] = [];
  const ids = new Map<string, { before: string; after: string }>();
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const meta = raw[i] ?? '';
    const path = raw[i + 1] ?? '';
    const [oldMode = '', newMode = '', before = '', after = '', status = ''] = meta.replace(/^:/, '').split(' ');
    changes.push({ path, status, old_mode: oldMode, new_mode: newMode, added: null, deleted: null });
    ids.set(path, { before, after });
  }
  const numstat = splitZ(await gitBuffer(['diff-tree', '-r', '-z', '--no-renames', '--numstat', start, head, '--'], { cwd: repo }));
  const counts = new Map<string, [number | null, number | null]>();
  for (const entry of numstat) {
    const [a = '', d = '', ...rest] = entry.split('\t');
    counts.set(rest.join('\t'), [a === '-' ? null : Number(a), d === '-' ? null : Number(d)]);
  }
  for (const change of changes) {
    const c = counts.get(change.path);
    if (c !== undefined) [change.added, change.deleted] = c;
  }
  return { changes, ids };
}

/** Reads blobs by id in one git process. Blobs larger than maxBytes are skipped. */
async function readBlobs(repo: string, ids: string[], maxBytes: number): Promise<Map<string, { size: number; data: Buffer | null }>> {
  const result = new Map<string, { size: number; data: Buffer | null }>();
  const unique = [...new Set(ids.filter((id) => !ZERO_SHA.test(id)))];
  if (unique.length === 0) return result;
  const sizes = (await git(['cat-file', '--batch-check=%(objectname) %(objecttype) %(objectsize)'], { cwd: repo, input: `${unique.join('\n')}\n` }))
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
  const out = await gitBuffer(['cat-file', '--batch'], { cwd: repo, input: `${wanted.join('\n')}\n`, maxBuffer: 1024 * 1024 * 1024 });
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

/** identity_term findings for paths a change adds. */
export function identityPathFindings(paths: readonly string[], identity: IdentityMatcher): Finding[] {
  const findings: Finding[] = [];
  for (const path of paths) {
    for (const term of identity.lineHits(path)) findings.push({ rule: 'identity_term', path, field: 'path', term_index: term });
  }
  return findings;
}

/**
 * A path that holds an identity term is itself the matched text, so no
 * finding may carry it. Such a finding names the file by its place in the
 * run's list of changed paths, as path:<n> counted from 0, or as
 * path:withheld when there is no such list because nothing was applied.
 */
export function maskIdentityPaths(findings: readonly Finding[], paths: readonly string[] | null, identity: IdentityMatcher): Finding[] {
  return findings.map((f) => {
    if (f.path === '' || f.path.startsWith('commit:') || identity.lineHits(f.path).length === 0) return f;
    const index = paths === null ? -1 : paths.indexOf(f.path);
    return { ...f, path: index === -1 ? 'path:withheld' : `path:${String(index)}` };
  });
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
  }
  if (paths.length > policy.max_files) findings.push({ rule: 'too_many_files', path: '', detail: `${String(paths.length)} files, limit ${String(policy.max_files)}` });
  return findings;
}

export function messageFindings(commits: { info: CommitInfo; message: string }[], options: InspectOptions): Finding[] {
  const findings: Finding[] = [];
  for (const { info, message } of commits) {
    const where = `commit:${info.sha}`;
    if (info.author_name !== options.author.name || info.author_email !== options.author.email) {
      findings.push({ rule: 'author_mismatch', path: where });
    }
    if (info.committer_name !== options.author.name || info.committer_email !== options.author.email) {
      findings.push({ rule: 'committer_mismatch', path: where });
    }
    for (const hit of scanText(options.identity, message)) {
      findings.push({ rule: 'identity_term', path: where, field: 'message', line: hit.line, term_index: hit.term_index });
    }
    const people: [string, string][] = [
      ['author_name', info.author_name],
      ['author_email', info.author_email],
      ['committer_name', info.committer_name],
      ['committer_email', info.committer_email],
    ];
    for (const [field, value] of people) {
      for (const term of options.identity.lineHits(value)) findings.push({ rule: 'identity_term', path: where, field, term_index: term });
    }
  }
  return findings;
}

export async function inspectRange(repo: string, start: string, head: string, options: InspectOptions): Promise<Inspection> {
  const commits = await commitsBetween(repo, start, head);
  const { changes: files, ids: idsByPath } = await rawChanges(repo, start, head);
  const findings: Finding[] = [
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
