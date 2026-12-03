// Steps 5 and 6 of a run: the agent's patches are applied in the clean clone
// on a scratch branch, and the runner then makes one commit of its own from
// the tree they produced. Only that commit is ever pushed: its parent is the
// run's start commit, its author and committer are the pseudonym, its dates
// come from the runner's clock and its message is built from the subjects
// of the agent's commits. Nothing an agent committed on the way, a file
// added and removed again included, is reachable from it.

import { git, GitError } from './git.js';
import { type IdentityMatcher } from './identity.js';
import {
  type Finding,
  identityPathFindings,
  type Inspection,
  inspectRange,
  maskIdentityPaths,
  pathFindings,
  readCommits,
  subjectOf,
  treeFindings,
} from './inspect.js';
import { declaredBinaryBytes, MAX_BINARY_BYTES, mimeProblem, patchPaths } from './patch.js';
import type { Policy } from './validate.js';

export const MAX_SUBJECTS = 20;
export const MAX_MESSAGE_CHARS = 2000;
const NO_SUBJECT = 'Changes';

/** Removes control characters, the line breaks inside a subject included. */
function clean(subject: string): string {
  return subject.replace(/\p{Cc}/gu, ' ').replace(/ {2,}/g, ' ').trim();
}

/**
 * The message of the runner's commit: the subject of the agent's last
 * commit, a blank line, then the other subjects as a plain list, oldest
 * first. At most MAX_SUBJECTS subjects, the most recent ones, and at most
 * MAX_MESSAGE_CHARS characters, cut at a whole line.
 */
export function composeMessage(subjects: readonly string[]): string {
  const kept = subjects.map(clean).filter((s) => s !== '').slice(-MAX_SUBJECTS);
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
  /** The workspace head when the run started, and the parent of the runner's commit. */
  startSha: string;
  /** The workspace base, for the inspection of the whole branch. */
  baseSha: string;
  mbox: Buffer;
  author: { name: string; email: string };
  policy: Policy;
  identity: IdentityMatcher;
  maxFileBytes: number;
  /** The runner's clock, for the commit dates. */
  now: Date;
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

/** Back to the start commit, with the scratch branch gone. */
async function restore(repo: string, startSha: string, scratch: string): Promise<void> {
  await git(['am', '--abort'], { cwd: repo }).catch(() => undefined);
  await git(['checkout', '-q', '-f', '--detach', startSha], { cwd: repo }).catch(() => undefined);
  await git(['branch', '-q', '-D', scratch], { cwd: repo }).catch(() => undefined);
}

export async function applyPatches(input: ApplyInput): Promise<ApplyOutcome> {
  const { repo, startSha } = input;
  const text = input.mbox.toString('utf8');

  // Early refusals, on the text before git am reads it.
  const mime = mimeProblem(text);
  if (mime !== undefined) return refused([{ rule: mime, path: '' }], 'a patch is MIME-encoded or multipart', [], input);
  const binary = declaredBinaryBytes(text);
  if (binary > MAX_BINARY_BYTES) {
    return refused([{ rule: 'binary_too_large', path: '', detail: `binary hunks declare more than ${String(MAX_BINARY_BYTES)} bytes` }], 'binary hunks are larger than the limit', [], input);
  }
  const scanned = patchPaths(text);
  if (scanned.bad.length > 0) {
    return refused(
      scanned.bad.map((b) => ({ rule: b.rule, path: b.path })),
      'a patch names a path outside the working tree',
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
  await git(['am', '--abort'], { cwd: repo }).catch(() => undefined);
  await git(['checkout', '-q', '-f', '-B', scratch, startSha], { cwd: repo });
  try {
    await git(['am', '-q', '--no-3way', '--whitespace=nowarn', '--no-gpg-sign'], { cwd: repo, env: identityEnv, input: input.mbox });
  } catch (err) {
    await restore(repo, startSha, scratch);
    return refused([], err instanceof GitError ? 'git am refused the patches' : 'apply failed', scanned.paths, input);
  }

  try {
    const agentHead = (await git(['rev-parse', '--verify', 'HEAD^{commit}'], { cwd: repo })).trim();
    const tree = (await git(['rev-parse', '--verify', `${agentHead}^{tree}`], { cwd: repo })).trim();
    const startTree = (await git(['rev-parse', '--verify', `${startSha}^{tree}`], { cwd: repo })).trim();
    const ids = (await git(['rev-list', '--reverse', '--topo-order', `${startSha}..${agentHead}`, '--'], { cwd: repo })).split('\n').filter((l) => l !== '');

    // The tree is the authority on paths, and it is checked before the
    // workspace head moves, so a refused tree never becomes the head.
    const problems = await treeFindings(repo, tree);
    if (problems.length > 0) {
      await restore(repo, startSha, scratch);
      return refused(problems, 'the resulting tree holds a path the runner refuses', [], input);
    }
    if (tree === startTree) {
      await restore(repo, startSha, scratch);
      return { kind: 'no_change', findings: [], agent_commits: ids.length };
    }

    const commits = await readCommits(repo, ids);
    const subjects = ids.map((id) => subjectOf(commits.get(id)?.message ?? ''));
    const message = composeMessage(subjects);
    const date = `@${String(Math.floor(input.now.getTime() / 1000))} +0000`;
    const head = (
      await git(['commit-tree', tree, '-p', startSha, '-F', '-'], {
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
    const own = await inspectRange(repo, startSha, head, options);
    // The push gate looks at the whole branch since the workspace base,
    // so that a clean run cannot carry an earlier run's findings out.
    const whole = startSha === input.baseSha ? own : await inspectRange(repo, input.baseSha, head, options);
    return {
      kind: 'applied',
      head,
      branch,
      agent_commits: ids.length,
      own,
      whole,
      findings: own.findings,
      whole_findings: whole.findings,
    };
  } catch (err) {
    await restore(repo, startSha, scratch);
    throw err;
  }
}
