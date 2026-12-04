// Workspace and run records, kept in memory and written to the data volume
// on every change, so that GET answers after a restart. No record holds a
// prompt, a key or a token.

import { promises as fs } from 'node:fs';
import path from 'node:path';

import { writeAtomic } from './fsutil.js';
import type { CommitInfo, FileChange, Finding } from './inspect.js';
import type { RunStatus } from './state.js';
import { isActive } from './state.js';
import type { Policy } from './validate.js';

export interface WorkspaceRecord {
  id: string;
  repo: string;
  ref: string;
  base_sha: string;
  default_branch: string | null;
  /** The commit the next run starts from: base_sha, or the last applied run's head. */
  head_sha: string;
  created_at: string;
  deps: { key: string | null; status: 'none' | 'ready' | 'failed'; error?: string };
  last_inspection: { run_id: string; head_sha: string; findings: Finding[] } | null;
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
  start_sha: string;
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
  /** identity_term and unusual_letter hits in the writer's final message. Listed apart: they do not block a push. */
  summary_findings: Finding[];
  /**
   * Set once the run's files are cleaned: true when the runner cut the
   * transcript, with the bytes it kept. The marker line in the transcript is
   * not proof of a cut, since an agent can write one.
   */
  transcript_truncated?: boolean;
  /** The bytes of the transcript kept, before the marker line. Null when there was no transcript. */
  transcript_kept_bytes?: number | null;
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
