// Workspace and run records, kept in memory and written to the data volume
// on every change, so that GET answers after a restart. No record holds a
// prompt, a key or a token.

import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { AnswerCheckRecord } from './answers.js';
import { writeAtomic } from './fsutil.js';
import type { CommitInfo, FileChange, Finding } from './inspect.js';
import type { SkillSet } from './skills.js';
import type { RunStatus } from './state.js';
import { isActive } from './state.js';
import type { Policy } from './validate.js';

/**
 * The merge of the default branch made when the workspace was made (D-063).
 * The outcome stays as it was answered. The status moves from conflict to
 * settled when a run's commit settles the conflicts.
 */
export interface MergeRecord {
  outcome: 'up_to_date' | 'merged' | 'conflict';
  status: 'up_to_date' | 'merged' | 'conflict' | 'settled';
  default_branch: string;
  /** The default branch's head as the clone fetched it. The second parent of the merge commit. */
  default_sha: string;
  /** The ref's head, the workspace base and the first parent of the merge commit. */
  ref_sha: string;
  /** The runner's merge commit when merged, the run's commit that settled the conflicts when settled, otherwise null. */
  commit: string | null;
  /** The paths left in conflict after the append-only rule, which a run must settle. Empty unless the outcome is conflict. */
  conflicts: string[];
  /** The paths in conflict that the append-only rule settled. */
  appended: string[];
  /** The length of the conflict marks in this merge. */
  marker_size: number;
  /** While the status is conflict: the commit with the marks under refs/runner/conflict, which a run starts from and nothing pushes. Null otherwise. */
  conflict_sha: string | null;
  /** The run whose commit settled the conflicts. */
  settled_by: string | null;
  /**
   * termsDigest of the identity terms the settling run was given, null until
   * a run settles the merge. Its lines are scanned only with those terms, so
   * a later run with others is refused. Never sent in a response.
   */
  terms_digest?: string | null;
  /**
   * Findings that every later inspection of the branch carries: those of the
   * merge commit's message, or of the run that settled the conflicts. Later
   * inspections look at the branch since commit, so these stand in for what
   * came before it.
   */
  carried: Finding[];
}

export interface WorkspaceRecord {
  id: string;
  repo: string;
  ref: string;
  base_sha: string;
  default_branch: string | null;
  /** The commit the next run starts from: base_sha, the merge commit, or the last applied run's head. In the conflict state it stays base_sha. */
  head_sha: string;
  created_at: string;
  deps: { key: string | null; status: 'none' | 'ready' | 'failed'; error?: string };
  /** run_id is null for the inspection of the runner's merge commit. */
  last_inspection: { run_id: string | null; head_sha: string; findings: Finding[] } | null;
  /** Present when the workspace was made with a merge. */
  merge?: MergeRecord;
  /** Remote branches this workspace created with its first push, which it may force-push. */
  created_branches: string[];
  pushes: { branch: string; sha: string; at: string }[];
  tags: { tag: string; sha: string; at: string }[];
  active_run: string | null;
  runs: string[];
  /** The last run's identity terms, for the branch name check. Never sent in a response. */
  identity_terms: string[];
}

export interface RunRecord {
  id: string;
  workspace_id: string;
  role: string;
  model: string;
  status: RunStatus;
  error: string | null;
  /**
   * Set when the ledger was asked again, after the run took its slot and
   * before its proxy was armed, and the run could not go on: the same code a
   * start would be refused with, such as reservation_closed or
   * ledger_unavailable. Nothing was armed and no writer started.
   */
  cause?: string;
  created_at: string;
  /** The ledger's ref the run was started under. A ref starts one run. Absent in records from before reservations were asked for. */
  reservation_ref?: string;
  /** The provider of the run's upstream host, which the reservation was for. */
  provider?: string;
  /** cost_usd is the amount the reservation held, rounded down to the micro-dollar. */
  caps: { cost_usd: number; requests: number; max_in_flight: number; wall_clock_s: number; max_turns: number };
  policy: Policy;
  git_author: { name: string; email: string };
  /** The commit the work copy was made at: the workspace head, or the commit with the conflict marks for a run that settles them. */
  start_sha: string;
  /** True for a run started on a workspace whose merge was in conflict. Its commit has two parents. */
  settles?: boolean;
  head_sha: string | null;
  branch: string | null;
  applied: boolean;
  /** True when the agent's patches applied and left the tree as it was, so no commit was made. */
  no_change?: boolean;
  /** How many commits the agent made. Only the runner's one commit is kept. */
  agent_commits?: number;
  timings: Record<string, string | number | null>;
  /** cause is disk_limit when the runner stopped the agent because its writable directories passed the disk cap. */
  exit: { code: number | null; timed_out: boolean; oom_killed: boolean; stopped: boolean; cause?: 'disk_limit' } | null;
  result: unknown;
  usage: unknown;
  cost_usd: string | null;
  export: unknown;
  commits: CommitInfo[];
  files: FileChange[];
  stats: { commits: number; files: number; added: number; deleted: number } | null;
  findings: Finding[];
  /**
   * Set for a run whose answer was checked during the run (D-074): one entry
   * for each answer the harness wrote, with whether the control service took
   * it and the rules that failed. No part of the answer is kept.
   */
  answer_checks?: AnswerCheckRecord[];
  /**
   * What .claude/skills/ held at start_sha, read from the clean clone before
   * the agent started (D-087): its git tree id and the skills in it. Null when
   * it could not be read. Absent in records from before skills were recorded.
   */
  skills?: SkillSet | null;
  /** identity_term and unusual_letter hits in the writer's final message. Listed apart: they do not block a push. */
  summary_findings: Finding[];
  /** For a review: identity_term and unusual_letter hits in the reviewer's final message, the verdict. */
  verdict_findings?: Finding[];
  /** For a review: what was reviewed, and the names of the material files. */
  review?: { base_sha: string; head_sha: string; tests_tag: string | null; material: string[]; changed_paths: number };
  /**
   * Set once the run's files are cleaned: true when the runner cut the
   * transcript, with the bytes it kept. The marker line in the transcript is
   * not proof of a cut, since an agent can write one.
   */
  transcript_truncated?: boolean;
  /** The bytes of the transcript kept, before the marker line. Null when there was no transcript. */
  transcript_kept_bytes?: number | null;
  /**
   * Set when the end of the run could not remove all it should: the paths,
   * relative to the data volume, that remain. The work copy is removed again
   * when the next run on the workspace starts and at a restart.
   */
  files_remain?: string[];
}

export class Store {
  readonly workspaces = new Map<string, WorkspaceRecord>();
  readonly runs = new Map<string, RunRecord>();
  readonly #dir: string;

  constructor(dataDir: string) {
    this.#dir = path.join(dataDir, 'state');
  }

  async load(): Promise<void> {
    await fs.mkdir(path.join(this.#dir, 'workspaces'), { recursive: true, mode: 0o700 });
    await fs.mkdir(path.join(this.#dir, 'runs'), { recursive: true, mode: 0o700 });
    for (const [kind, map] of [
      ['workspaces', this.workspaces],
      ['runs', this.runs],
    ] as const) {
      for (const name of await fs.readdir(path.join(this.#dir, kind))) {
        if (!name.endsWith('.json')) continue;
        const record = JSON.parse(await fs.readFile(path.join(this.#dir, kind, name), 'utf8')) as WorkspaceRecord & RunRecord;
        map.set(record.id, record);
      }
    }
  }

  async saveWorkspace(ws: WorkspaceRecord): Promise<void> {
    this.workspaces.set(ws.id, ws);
    await writeAtomic(path.join(this.#dir, 'workspaces', `${ws.id}.json`), JSON.stringify(ws, null, 2));
  }

  async deleteWorkspace(id: string): Promise<void> {
    this.workspaces.delete(id);
    await fs.rm(path.join(this.#dir, 'workspaces', `${id}.json`), { force: true });
  }

  async saveRun(run: RunRecord): Promise<void> {
    this.runs.set(run.id, run);
    await writeAtomic(path.join(this.#dir, 'runs', `${run.id}.json`), JSON.stringify(run, null, 2));
  }

  /** Runs that were in flight when the runner last stopped. */
  inFlight(): RunRecord[] {
    return [...this.runs.values()].filter((r) => isActive(r.status));
  }
}
