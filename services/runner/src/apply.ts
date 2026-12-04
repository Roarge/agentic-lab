// Steps 5 and 6 of a run: the agent's patches are applied in the clean clone
// on a scratch branch, and the runner then makes one commit of its own from
// the tree they produced. Only that commit is ever pushed: its parent is the
// run's start commit, its author and committer are the pseudonym, its dates
// come from the runner's clock and its message is built from the subjects
// of the agent's commits. Nothing an agent committed on the way, a file
// added and removed again included, is reachable from it.

import { abortAm, dropUnreachable, git, GitError, resetAttributes } from './git.js';
import { type IdentityMatcher } from './identity.js';
import {
  type Finding,
  identityPathFindings,
  type Inspection,
  inspectRange,
  maskIdentityPaths,
  messageFindings,
  pathFindings,
  readCommits,
  subjectOf,
  treeFindings,
} from './inspect.js';
import { measureTrees } from './fsutil.js';
import type { Logger } from './log.js';
import { type SettleInput, settleFindings } from './merge.js';
import { declaredBinaryBytes, hasDeltaHunk, impliedBytes, MAX_BINARY_BYTES, mimeProblem, pathLimitProblem, patchPaths, renameOrCopy } from './patch.js';
import type { Policy } from './validate.js';

export const MAX_SUBJECTS = 20;
export const MAX_MESSAGE_CHARS = 2000;
const NO_SUBJECT = 'Changes';

/**
 * A subject shaped like a trailer, such as Co-authored-by:, Signed-off-by:,
 * Generated-with: or Reviewed-on:: a hyphenated word, optional spaces and a
 * colon. A subject is only ever text in the runner's message, but a reader
 * or a tool could still take such a line for a trailer, so it is left out.
 * The test runs on an NFKD copy without default-ignorable characters or
 * combining marks and with every dash as a hyphen, so that a zero-width character or a Unicode dash
 * cannot hide the shape. A subject such as fix: x or feat(tide): x has no
 * hyphenated word before its colon and stays.
 */
const TRAILER_SUBJECT = /^\s*[A-Za-z]+(-[A-Za-z]+)+\s*:/;

function trailerShaped(subject: string): boolean {
  return TRAILER_SUBJECT.test(subject.normalize('NFKD').replace(/[\p{Default_Ignorable_Code_Point}\p{M}]/gu, '').replace(/\p{Pd}/gu, '-'));
}

/** Removes control characters, the line breaks inside a subject included. */
function clean(subject: string): string {
  return subject.replace(/\p{Cc}/gu, ' ').replace(/ {2,}/g, ' ').trim();
}

/**
 * The message of the runner's commit: the subject of the agent's last
 * commit, a blank line, then the other subjects as a plain list, oldest
 * first. Subjects shaped like a trailer are dropped. At most MAX_SUBJECTS subjects, the most recent ones, and at most
 * MAX_MESSAGE_CHARS characters, cut at a whole line.
 */
export function composeMessage(subjects: readonly string[]): string {
  const kept = subjects
    .map(clean)
    .filter((s) => s !== '' && !trailerShaped(s))
    .slice(-MAX_SUBJECTS);
  const last = kept.at(-1) ?? NO_SUBJECT;
  const first = [...last].slice(0, MAX_MESSAGE_CHARS - 1).join('');
  let message = `${first}\n`;
  const rest = kept.slice(0, -1);
  if (rest.length === 0) return message;
  message += '\n';
  for (const subject of rest) {
    const line = `- ${subject}\n`;
    if ([...message].length + [...line].length > MAX_MESSAGE_CHARS) break;
    message += line;
  }
  return message.endsWith('\n\n') ? message.slice(0, -1) : message;
}

export interface ApplyInput {
  /** The clean clone. */
  repo: string;
  runId: string;
  /**
   * The commit the run's work copy was made at, where the patches apply. It
   * is the workspace head and the parent of the runner's commit, except in a
   * run that settles a merge, where it is the commit with the conflict marks.
   */
  startSha: string;
  /**
   * Where the inspection of the whole branch starts: the workspace base, or
   * for a workspace made with a merge, the merge commit or the commit that
   * settled it.
   */
  baseSha: string;
  /** Findings the inspection of the whole branch carries from before baseSha. */
  carried?: readonly Finding[];
  /** Commits before baseSha whose messages the inspection of the whole branch scans again with this run's terms: the merge commit, or the one that settled it. */
  rescan?: readonly string[];
  /** Where the clean clone goes back to after a refusal. startSha unless it says otherwise. */
  restoreSha?: string;
  /** Set for a run that settles a merge: the runner's commit then has these two parents, and the settle rules apply. */
  settle?: SettleInput;
  /** Where the check of a settling run logs what git wrote when a git command of it failed. */
  log?: Logger;
  mbox: Buffer;
  author: { name: string; email: string };
  policy: Policy;
  identity: IdentityMatcher;
  maxFileBytes: number;
  /** The runner's clock, for the commit dates. */
  now: Date;
  limits: ApplyLimits;
}

export interface ApplyLimits {
  /** The most bytes the patches may write, by what they declare or imply, before git am runs. */
  applyBytes: number;
  /** The most the clean clone may hold once the patches are in, measured as the disk watch does. */
  cloneBytes: number;
  maxEntries: number;
  walkMs: number;
}

export type ApplyOutcome =
  /** Nothing was applied and the workspace head stays where it was. */
  | { kind: 'refused'; findings: Finding[] }
  /** The patches applied and left the tree as it was. No commit is made. */
  | { kind: 'no_change'; findings: Finding[]; agent_commits: number }
  | { kind: 'applied'; head: string; branch: string; agent_commits: number; own: Inspection; whole: Inspection; findings: Finding[]; whole_findings: Finding[] };

function refused(findings: Finding[], detail: string, paths: readonly string[], input: ApplyInput): ApplyOutcome {
  const all = [...findings, ...pathFindings(paths, input.policy), ...identityPathFindings(paths, input.identity), { rule: 'patch_not_applied', path: '', detail }];
  return { kind: 'refused', findings: maskIdentityPaths(all, null, input.identity) };
}

/** The findings in the messages of the given commits, with this run's terms. */
async function rescanMessages(repo: string, ids: readonly string[], options: Parameters<typeof messageFindings>[1]): Promise<Finding[]> {
  if (ids.length === 0) return [];
  const commits = await readCommits(repo, ids);
  return messageFindings(
    ids.map((sha) => ({ info: { sha, author_name: '', author_email: '', committer_name: '', committer_email: '', author_date: '', subject: '' }, message: commits.get(sha)?.message ?? '' })),
    options,
  );
}

/** Each finding once, in the order first seen. */
function distinct(findings: readonly Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    const key = JSON.stringify([f.rule, f.path, f.field, f.line, f.term_index, f.detail]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Back to the start commit, with the scratch branch gone. */
async function restore(repo: string, startSha: string, scratch: string): Promise<void> {
  await abortAm(repo);
  await git(['checkout', '-q', '-f', '--detach', startSha], { cwd: repo }).catch(() => undefined);
  await git(['branch', '-q', '-D', scratch], { cwd: repo }).catch(() => undefined);
}

/**
 * Applies the agent's patches and makes the runner's commit. Whatever the
 * outcome, the reflogs of the clean clone are emptied and the objects no ref
 * reaches are removed afterwards, the agent's own commits among them.
 */
export async function applyPatches(input: ApplyInput): Promise<ApplyOutcome> {
  try {
    return await applyInClone(input);
  } finally {
    // Clones are made through the transport as well, so a failure here
    // leaves the objects on disk but still out of every copy.
    await dropUnreachable(input.repo).catch(() => undefined);
  }
}

async function applyInClone(input: ApplyInput): Promise<ApplyOutcome> {
  const { repo, startSha } = input;
  const back = input.restoreSha ?? startSha;
  const text = input.mbox.toString('utf8');

  // Early refusals, on the text before git am reads it.
  const mime = mimeProblem(text);
  if (mime !== undefined) return refused([{ rule: mime, path: '' }], 'a patch is MIME-encoded or multipart', [], input);
  if (hasDeltaHunk(text)) {
    return refused([{ rule: 'binary_delta', path: '', detail: 'a binary hunk is a delta, whose result size is not declared' }], 'a binary hunk is a delta', [], input);
  }
  if (renameOrCopy(text)) {
    return refused(
      [{ rule: 'rename_or_copy', path: '', detail: 'a diff header copies or renames a file, which writes more than the patch holds' }],
      'a patch copies or renames a file',
      [],
      input,
    );
  }
  const binary = declaredBinaryBytes(text);
  if (binary > MAX_BINARY_BYTES) {
    return refused([{ rule: 'binary_too_large', path: '', detail: `binary hunks declare more than ${String(MAX_BINARY_BYTES)} bytes` }], 'binary hunks are larger than the limit', [], input);
  }
  const implied = impliedBytes(text);
  if (implied > input.limits.applyBytes) {
    return refused(
      [{ rule: 'apply_too_large', path: '', detail: `the patches add more than ${String(input.limits.applyBytes)} bytes` }],
      'the patches would write more than the limit',
      [],
      input,
    );
  }
  const scanned = patchPaths(text);
  const limit = pathLimitProblem(scanned.paths);
  if (limit !== undefined) {
    // The paths are not listed: there may be very many, and long.
    return refused([{ rule: 'patch_path_limit', path: '', detail: limit }], 'the patches name too many paths, or too deep or long a path', [], input);
  }
  if (scanned.bad.length > 0) {
    return refused(
      scanned.bad.map((b) => ({ rule: b.rule, path: b.path })),
      'a patch names a path outside the working tree, or one that is not UTF-8',
      scanned.paths,
      input,
    );
  }

  const scratch = `scratch/${input.runId}`;
  const identityEnv = {
    GIT_COMMITTER_NAME: input.author.name,
    GIT_COMMITTER_EMAIL: input.author.email,
    GIT_AUTHOR_NAME: input.author.name,
    GIT_AUTHOR_EMAIL: input.author.email,
  };
  // Written on every apply, so that a clean clone made before the file existed has it too.
  await resetAttributes(repo);
  await abortAm(repo);
  await git(['checkout', '-q', '-f', '-B', scratch, startSha], { cwd: repo });
  try {
    await git(['am', '-q', '--no-3way', '--whitespace=nowarn', '--no-gpg-sign'], { cwd: repo, env: identityEnv, input: input.mbox });
  } catch (err) {
    await restore(repo, back, scratch);
    return refused([], err instanceof GitError ? 'git am refused the patches' : 'apply failed', scanned.paths, input);
  }

  try {
    const agentHead = (await git(['rev-parse', '--verify', 'HEAD^{commit}'], { cwd: repo })).trim();
    const tree = (await git(['rev-parse', '--verify', `${agentHead}^{tree}`], { cwd: repo })).trim();
    const startTree = (await git(['rev-parse', '--verify', `${startSha}^{tree}`], { cwd: repo })).trim();
    const ids = (await git(['rev-list', '--reverse', '--topo-order', `${startSha}..${agentHead}`, '--'], { cwd: repo })).split('\n').filter((l) => l !== '');

    // The tree is the authority on paths, and it is checked before the
    // workspace head moves, so a refused tree never becomes the head.
    const problems = await treeFindings(repo, tree, startTree);
    if (problems.length > 0) {
      await restore(repo, back, scratch);
      return refused(problems, 'the resulting tree holds a path the runner refuses', [], input);
    }
    // What the apply wrote, the objects and the checked-out files, measured
    // against the workspace cap. Over it, the apply is undone.
    const size = await measureTrees([repo], {
      maxBytes: input.limits.cloneBytes,
      maxEntries: input.limits.maxEntries,
      deadline: Date.now() + input.limits.walkMs,
    });
    if (size.over !== null) {
      await restore(repo, back, scratch);
      return refused([{ rule: 'workspace_too_large', path: '', detail: `the clean clone is over the cap once the patches are in (${size.over})` }], 'the clean clone would pass the disk cap', [], input);
    }
    // A run that settles a merge may change the paths in conflict and no
    // other, and may leave no mark in them. Either refuses the whole change
    // before any commit is made, and the workspace stays in conflict. A run
    // that changed nothing left every mark, and is refused the same way.
    if (input.settle !== undefined) {
      const unsettled = await settleFindings(repo, startTree, tree, input.settle, input.maxFileBytes, input.log === undefined ? {} : { log: input.log });
      if (unsettled.length > 0) {
        await restore(repo, back, scratch);
        return refused(unsettled, 'the change settles the merge only in part, or changes a path that was not in conflict', [], input);
      }
    }
    if (tree === startTree) {
      await restore(repo, back, scratch);
      return { kind: 'no_change', findings: [], agent_commits: ids.length };
    }

    const commits = await readCommits(repo, ids);
    const subjects = ids.map((id) => subjectOf(commits.get(id)?.message ?? ''));
    const message = composeMessage(subjects);
    const date = `@${String(Math.floor(input.now.getTime() / 1000))} +0000`;
    // The commit the writer started from holds the marks, so a settling commit takes the merge's two parents instead.
    const parents = input.settle === undefined ? [startSha] : [...input.settle.parents];
    const head = (
      await git(['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-F', '-'], {
        cwd: repo,
        env: { ...identityEnv, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
        input: message,
      })
    ).trim();
    const branch = `run/${input.runId}`;
    await git(['checkout', '-q', '-f', '--detach', head], { cwd: repo });
    await git(['branch', '-q', '-D', scratch], { cwd: repo });
    await git(['branch', '-q', '-f', branch, head], { cwd: repo });

    const options = { policy: input.policy, maxFileBytes: input.maxFileBytes, identity: input.identity };
    // Against the commit the writer started from: for a settling run, the
    // one with the marks, so what came from either side of the merge is not
    // counted as the writer's.
    const own = await inspectRange(repo, startSha, head, options);
    // The push gate looks at the whole branch since the workspace base, or
    // since the merge, with what was found before that carried, so that a
    // clean run cannot carry an earlier run's findings out.
    const whole = startSha === input.baseSha ? own : await inspectRange(repo, input.baseSha, head, options);
    const again = await rescanMessages(repo, input.rescan ?? [], options);
    return {
      kind: 'applied',
      head,
      branch,
      agent_commits: ids.length,
      own,
      whole,
      findings: own.findings,
      whole_findings: distinct([...(input.carried ?? []), ...again, ...whole.findings]),
    };
  } catch (err) {
    await restore(repo, back, scratch);
    throw err;
  }
}
