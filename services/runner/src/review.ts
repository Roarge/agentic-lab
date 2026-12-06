// A run that reviews a change (issue 71). The reviewer is an agent that reads
// the change itself, so what it may read is what the runner puts in front of
// it, and that is the allow list D-040 kept in the request:
//
// - a copy of the repository at the reviewed commit, made from the clean
//   clone, with no remote and no refs but two branches, base and change, and
//   the tag of the agreed tests when there is one. Nothing another ref reaches
//   is left in it.
// - the material folder beside it, read-only, with the files the workflow
//   sends: the issue, its criteria and the agreed tests.
// - the skills of the default branch's head as the clean clone fetched it,
//   read-only, so that a skill the change adds or alters is read as part of
//   the change and never loaded.
//
// Before the agent starts, the material, the commits between base and change
// and every line the change adds are scanned for the identity terms and for
// unusual letters, and a hit ends the run with nothing sent. After the run its
// final message, the verdict, is scanned the same way, and the hits are kept
// apart for the workflow. The run commits nothing, and the copy is removed
// with what the agent may have written in it.

import { promises as fs } from 'node:fs';
import path from 'node:path';

import { cloneReachable, git, gitBuffer, gitStatus } from './git.js';
import { compileTerms, scanText, scanUnusualLetters } from './identity.js';
import { capFindings, inspectRange, type Finding } from './inspect.js';
import type { Policy, ReviewRequest } from './validate.js';

/** The two branches of a review's copy. The names say nothing of where the change came from. */
export const BASE_BRANCH = 'base';
export const CHANGE_BRANCH = 'change';

/** Where the container sees the material and the skills of the default branch. */
export const MATERIAL_MOUNT = '/material';
export const SKILLS_MOUNT = '/skills';

/** The rules of a hit that ends a review before it starts. */
export const REVIEW_SCAN_RULES = ['identity_term', 'unusual_letter'] as const;

/** Why a review cannot be made, as a code the run records. */
export type ReviewRefusal =
  | 'review_head_moved'
  | 'review_base_not_ancestor'
  | 'review_base_not_recorded'
  | 'review_tag_not_ancestor'
  | 'review_material_named'
  | 'review_file_unscanned';

export const REVIEW_REFUSALS: Readonly<Record<ReviewRefusal, string>> = {
  review_head_moved: 'the commit to review is not the head of the workspace',
  review_base_not_ancestor: 'the base of the review is not an ancestor of the commit reviewed',
  review_base_not_recorded: 'the base of the review is none of the commits the runner recorded for the workspace',
  review_tag_not_ancestor: 'the tag of the agreed tests is missing, annotated, or does not point at an ancestor of the commit reviewed',
  review_material_named: 'the material, the commits or the change name a term the reviewer must not read',
  review_file_unscanned: 'the change holds a file the scan cannot read: a large or binary file, a link, a submodule or a path that is not UTF-8',
};

/**
 * The rules of an inspection for a file whose content the scan did not read.
 * Such a file would reach the reviewer unscanned, so it ends the review.
 */
export const UNSCANNED_RULES = ['file_too_large', 'binary_file', 'symlink', 'submodule', 'path_not_utf8'] as const;

export class ReviewError extends Error {
  override name = 'ReviewError';
  constructor(
    readonly code: ReviewRefusal,
    readonly findings: Finding[] = [],
  ) {
    super(REVIEW_REFUSALS[code]);
  }
}

/** The most files of .claude/skills/ copied from the base, and the most bytes in all. The harness has tighter limits of its own. */
const MAX_SKILL_FILES = 1024;
const MAX_SKILL_BYTES = 8 * 1024 * 1024;
const SKILLS_PATH = '.claude/skills';

/**
 * Makes the review's copy at dest from the clean clone: the change checked
 * out on its branch, the base on another, the tag of the agreed tests, and no
 * other ref, remote or reflog. Objects no kept ref reaches are pruned, so the
 * copy holds the history of the change and nothing of other branches.
 */
export async function makeReviewCopy(clean: string, dest: string, review: ReviewRequest): Promise<void> {
  await cloneReachable(clean, dest);
  const cwd = dest;
  const isAncestor = async (a: string, b: string): Promise<boolean> => (await gitStatus(['merge-base', '--is-ancestor', a, b], { cwd }, [0, 1])).code === 0;
  if (!(await isAncestor(review.base_sha, review.head_sha))) throw new ReviewError('review_base_not_ancestor');
  // The tag is kept only when it points at an ancestor of the change, so that all it reaches is history of the change:
  // what the base does not reach is then between base and change, which the scan reads. And only as a light tag, since
  // an annotated tag would bring a message no scan reads.
  if (review.tests_tag !== undefined) {
    const ref = `refs/tags/${review.tests_tag}`;
    const kind = (await gitStatus(['cat-file', '-t', ref], { cwd }, [0, 128])).stdout.toString('utf8').trim();
    if (kind !== 'commit') throw new ReviewError('review_tag_not_ancestor');
    const target = (await git(['rev-parse', '--verify', '-q', `${ref}^{commit}`], { cwd })).trim();
    if (!(await isAncestor(target, review.head_sha))) throw new ReviewError('review_tag_not_ancestor');
  }
  await git(['checkout', '-q', '-f', '-B', CHANGE_BRANCH, review.head_sha], { cwd });
  await git(['branch', '-q', '-f', BASE_BRANCH, review.base_sha], { cwd });
  const keep = new Set([`refs/heads/${CHANGE_BRANCH}`, `refs/heads/${BASE_BRANCH}`]);
  if (review.tests_tag !== undefined) keep.add(`refs/tags/${review.tests_tag}`);
  await git(['remote', 'remove', 'origin'], { cwd });
  const refs = (await git(['for-each-ref', '--format=%(refname)'], { cwd })).split('\n').filter((r) => r !== '');
  for (const ref of refs) if (!keep.has(ref)) await git(['update-ref', '-d', ref], { cwd });
  await git(['reflog', 'expire', '--expire=now', '--expire-unreachable=now', '--all'], { cwd });
  await git(['gc', '-q', '--prune=now'], { cwd });
}

/**
 * The commits the runner itself recorded for a workspace that a review may
 * start from: where the workspace began, where the inspection of its branch
 * starts, the default branch's head that a merge took in, and where the
 * change leaves the default branch's head as the clean clone holds it. A
 * base from the request has to be one of them, so the caller cannot narrow
 * the range the scan reads to hide a commit of the change.
 */
export async function recordedBases(clean: string, head: string, recorded: { base_sha: string; inspect_from: string; merged_default: string | null; default_branch: string | null }): Promise<string[]> {
  const out = new Set([recorded.base_sha, recorded.inspect_from]);
  if (recorded.merged_default !== null) out.add(recorded.merged_default);
  const tip = await defaultHead(clean, recorded.default_branch);
  if (tip !== null) {
    const fork = await gitStatus(['merge-base', tip, head], { cwd: clean }, [0, 1]);
    const sha = fork.stdout.toString('utf8').trim();
    if (fork.code === 0 && sha !== '') out.add(sha);
  }
  out.delete(head);
  return [...out];
}

/** The default branch's head as the clean clone fetched it, or null. */
export async function defaultHead(clean: string, branch: string | null): Promise<string | null> {
  if (branch === null) return null;
  const r = await gitStatus(['rev-parse', '--verify', '-q', '--end-of-options', `refs/remotes/origin/${branch}^{commit}`], { cwd: clean }, [0, 1]);
  const sha = r.stdout.toString('utf8').trim();
  return r.code === 0 && sha !== '' ? sha : null;
}

/** The refs a review's copy holds, for the record and the tests. */
export async function refsOf(repo: string): Promise<string[]> {
  return (await git(['for-each-ref', '--format=%(refname)'], { cwd: repo })).split('\n').filter((r) => r !== '');
}

/** Writes the material files read-only into dir, which is made for them. */
export async function writeMaterial(dir: string, material: Readonly<Record<string, string>>): Promise<void> {
  await fs.mkdir(dir, { recursive: true, mode: 0o755 });
  for (const [name, text] of Object.entries(material)) {
    // The names were checked against MATERIAL_NAME, which holds no separator.
    await fs.writeFile(path.join(dir, name), text, { mode: 0o444, flag: 'wx' });
  }
  await fs.chmod(dir, 0o555);
}

/**
 * Writes the regular files of .claude/skills/ at commit, as git holds them,
 * under dest/.claude/skills/. Links and submodules are left out, and the
 * copy stops at the limits. Returns the files written.
 */
export async function writeSkillsAt(repo: string, commit: string, dest: string): Promise<number> {
  const listing = await git(['ls-tree', '-r', '-z', '--full-tree', commit, '--', SKILLS_PATH], { cwd: repo });
  let files = 0;
  let bytes = 0;
  await fs.mkdir(path.join(dest, SKILLS_PATH), { recursive: true, mode: 0o755 });
  for (const entry of listing.split('\0')) {
    const m = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t(.+)$/s.exec(entry);
    if (m === null) continue;
    const [, mode, type, id, file] = m as unknown as [string, string, string, string, string];
    if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) continue;
    const rel = file.split('/');
    // git never writes . or .. as a segment, and nothing outside .claude/skills/ is listed. Checked all the same.
    if (!file.startsWith(`${SKILLS_PATH}/`) || rel.some((s) => s === '' || s === '.' || s === '..')) continue;
    if (files >= MAX_SKILL_FILES) break;
    const data = await gitBuffer(['cat-file', 'blob', id], { cwd: repo });
    if (bytes + data.length > MAX_SKILL_BYTES) break;
    const target = path.join(dest, ...rel);
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o755 });
    await fs.writeFile(target, data, { mode: 0o444, flag: 'wx' });
    files += 1;
    bytes += data.length;
  }
  return files;
}

export interface ReviewScan {
  /** The hits that end the review before it starts. Empty when it may start. */
  findings: Finding[];
  /** The files of the change the scan could not read, which end the review as well. */
  unscanned: Finding[];
  /** Every path the change adds, alters or removes, as the verdict check reads them. */
  changed_paths: string[];
  stats: { commits: number; files: number; added: number; deleted: number };
}

/**
 * Scans what the reviewer will read that the change or the workflow wrote:
 * the material files, the commits between base and change with their authors
 * and messages, and every line the change adds. Only identity terms and
 * unusual letters count here. The other findings of an inspection were the
 * writer's checks, which the change has passed.
 */
export async function scanReview(copy: string, review: ReviewRequest, terms: readonly string[], policy: Policy, maxFileBytes: number): Promise<ReviewScan> {
  const identity = compileTerms(terms);
  const inspection = await inspectRange(copy, review.base_sha, review.head_sha, { policy, maxFileBytes, identity });
  const findings: Finding[] = inspection.findings.filter((f) => (REVIEW_SCAN_RULES as readonly string[]).includes(f.rule));
  const unscanned = inspection.findings.filter((f) => (UNSCANNED_RULES as readonly string[]).includes(f.rule));
  for (const c of inspection.commits) {
    for (const [field, text] of [
      ['author', `${c.author_name}\n${c.author_email}`],
      ['committer', `${c.committer_name}\n${c.committer_email}`],
    ] as const) {
      for (const hit of scanText(identity, text)) findings.push({ rule: 'identity_term', path: `commit:${c.sha}`, field, line: hit.line, term_index: hit.term_index });
      for (const line of scanUnusualLetters(text)) findings.push({ rule: 'unusual_letter', path: `commit:${c.sha}`, field, line });
    }
  }
  for (const [name, text] of Object.entries(review.material)) {
    for (const hit of scanText(identity, text)) findings.push({ rule: 'identity_term', path: `material:${name}`, line: hit.line, term_index: hit.term_index });
    for (const line of scanUnusualLetters(text)) findings.push({ rule: 'unusual_letter', path: `material:${name}`, line });
  }
  return { findings: capFindings(findings), unscanned: capFindings(unscanned), changed_paths: inspection.files.map((f) => f.path), stats: inspection.stats };
}

/** The hits in a reviewer's final message, kept apart as a writer's summary hits are. */
export function verdictFindings(terms: readonly string[], message: string | null): Finding[] {
  if (message === null) return [];
  const identity = compileTerms(terms);
  return capFindings([
    ...scanText(identity, message).map((h) => ({ rule: 'identity_term', path: 'final_message', line: h.line, term_index: h.term_index })),
    ...scanUnusualLetters(message).map((line) => ({ rule: 'unusual_letter', path: 'final_message', line })),
  ]);
}
