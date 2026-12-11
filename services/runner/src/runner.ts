// The runner's work: workspaces, agent runs, export, apply, inspection,
// verification, push and tag. Git runs here only in the clean clone and in
// directories the runner has just created. Everything an agent wrote is read
// as data, with size limits and without following links.

import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import {
  containerOutput,
  containerStdout,
  createContainer,
  createNetwork,
  runNetworkIsolated,
  type Docker,
  inspectContainer,
  inspectNetwork,
  listContainers,
  listNetworks,
  removeContainer,
  removeNetwork,
  startContainer,
  stopContainer,
  waitContainer,
} from './docker.js';
import { type AnswerChecker, httpAnswerChecker, watchAnswers } from './answers.js';
import { type ApplyOutcome, applyPatches } from './apply.js';
import { keepRunOutput, readRunResult } from './result.js';
import type { Config } from './config.js';
import { type DiskLimits, watchDisk } from './disk.js';
import { listUntrustedFiles, measureTrees, monotonicNow, readUntrusted, removeTreeUnder, type TreeOver, UnsafeFileError, writeAtomic } from './fsutil.js';
import { abortAm, cloneReachable, dropUnreachable, git, gitBuffer, isAuthRefusal, resetAttributes, SHA } from './git.js';
import { pathText, splitZ } from './gitpath.js';
import { compileTerms, hasUnusualLetter, scanText, scanUnusualLetters, termsDigest } from './identity.js';
import { capFindings, commitsBetween, type Finding, readCommits } from './inspect.js';
import { CONFLICT_REF, DEFAULT_MARKER_SIZE, MERGE_REFUSALS, mergeDefault, MERGED_REF, type MergeOutcome, MergeRefused } from './merge.js';
import type { Logger } from './log.js';
import { armPrices, type ArmPrices, type ModelTable } from './models.js';
import { pickStaticAddress } from './net.js';
import {
  agentSpec,
  dataVolume,
  depsSpec,
  EXPORT_TOO_LARGE,
  EXPORT_TOO_MANY,
  exportSpec,
  LABEL_RUNNER,
  NODE_MODULES_CACHE_DIRS,
  PROXY_ADMIN_PORT,
  proxySpec,
  NONCE_MOUNT,
  REPORTER_MOUNT,
  streamClientSpec,
  TYPECHECK_SCRIPT_MOUNT,
  verifySpec,
  type Volume,
} from './sandbox.js';
import type { Secret } from './secret.js';
import { isActive, isFinal, move, type RunStatus, Slots } from './state.js';
import { skillSetAt } from './skills.js';
import { defaultHead, makeReviewCopy, MATERIAL_MOUNT, recordedBases, REVIEW_REFUSALS, ReviewError, scanReview, SKILLS_MOUNT, verdictFindings, writeMaterial, writeSkillsAt } from './review.js';
import type { MergeRecord, RunRecord, Store, WorkspaceRecord } from './store.js';
import { httpReservations, type ReservationAnswer, type Reservations } from './reservation.js';
import { MODEL_ID, type PreparedChangeRequest, REVIEWER_ROLE, type MergeRequest, type ModelListRequest, type StreamRecordingRequest, type PushRequest, type RunRequest, type TagRequest, type TestsBeforeRequest, type VerifyRequest, type WorkspaceRequest } from './validate.js';
import { changesOutsideTheSet, classify, outsideTheSetAnswer, suiteOutcome, TESTS_NONCE_FILE, TESTS_REPORTER_FILE, testsReporter, withTypeErrors, type ReportFile, type TestsBeforeAnswer } from './testsbefore.js';
import { readTypecheck, TYPECHECK_IN_RUN_S, TYPECHECK_SCRIPT_FILE, TYPECHECK_STDOUT_MAX_BYTES, TYPECHECK_TIMEOUT_S, typecheckScript, type TypecheckOutcome } from './typecheck.js';

/** The agent's writable directories passed the disk cap, and the run ends here. */
class DiskLimitError extends Error {
  override name = 'DiskLimitError';
  constructor() {
    super('disk_limit: the writable directories passed the disk cap');
  }
}

/**
 * The answer when the git remote refused the token. n8n fetches a new
 * installation token and sends the same request again on a 401, so every
 * route that answers it leaves things as they were before the request.
 */
export const AUTH_REFUSED = 'the git remote refused the token';

/** A remote git failure as the caller sees it: 401 for a refused token, 502 for anything else. */
function remoteFailure(err: unknown, what: string): RunnerError {
  return isAuthRefusal(err) ? new RunnerError(401, AUTH_REFUSED) : new RunnerError(502, `${what}: ${short(err)}`);
}

/** An error with an HTTP status, for refusals the caller should see, and a code where a caller acts on which refusal it is. */
export class RunnerError extends Error {
  override name = 'RunnerError';
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    /** The repository paths a refusal concerns, as for a merge that cannot be made. */
    readonly paths?: string[],
  ) {
    super(message);
  }
}

/** The refusal of a verification, push or tag while a merge waits for a run to settle its conflicts. */
export const MERGE_UNSETTLED = 'the merge has conflicts that no run has settled yet';

/** What POST /workspaces answers about a merge. */
export interface MergeAnswer {
  outcome: MergeRecord['outcome'];
  default_branch: string;
  default_sha: string;
  /** The workspace head after the merge: the merge commit when merged, otherwise the ref's head. */
  head_sha: string;
  conflicts: string[];
  appended: string[];
  marker_size: number;
}

/**
 * The refusals of a run start that concern its reservation, with the code
 * each is answered with. None of them starts anything or spends anything.
 * The texts never repeat the ref.
 */
export const RESERVATION_REFUSALS = {
  reservation_used: 'the reservation has already started a run',
  reservation_unknown: 'the ledger holds nothing under reservation_ref',
  reservation_closed: 'the reservation is settled or released, so nothing is held under it',
  reservation_other_provider: 'the reservation is for another provider than the one the run spends at',
  reservation_not_for_a_run: 'the reservation was not made with the kind run, so it may hold spending that is not the run\'s',
  reservation_too_small: 'the reservation holds less than the smallest cost cap, USD 0.000001',
  reservation_too_large: 'the reservation holds more than the egress proxy takes as a cost cap, USD 1000000',
  ledger_unavailable: 'the ledger could not confirm the reservation, so no run is started',
} as const;
export type ReservationRefusal = keyof typeof RESERVATION_REFUSALS;

/** The answer of GET /reservations/{ref}: the run started under a ledger ref, with what its proxy metered, or none. */
export interface ReservationRun {
  ref: string;
  /** True while a start under the ref is being checked, before its run is recorded. */
  starting: boolean;
  run: {
    id: string;
    status: RunStatus;
    /** done or failed, after which nothing moves the run again and its usage is read. */
    finished: boolean;
    cost_usd: string | null;
    requests_forwarded: number | null;
    /** The sum of the proxy's four counts of requests it may not have metered, or null when any is missing. */
    requests_unmetered: number | null;
  } | null;
}

/** A run request whose model the runner's table of models does not have at the request's upstream host. The model is not repeated. */
export const MODEL_NOT_IN_TABLE = 'the model is not in the runner\'s table of models at the run\'s upstream host';

function refusal(code: ReservationRefusal): RunnerError {
  return new RunnerError(code === 'ledger_unavailable' ? 503 : 409, RESERVATION_REFUSALS[code], code);
}

/** The egress proxy takes a cost cap in whole micro-dollars, from above 0 to USD 1,000,000. */
const MAX_CAP_MICRO = 1_000_000n * 1_000_000n;

/**
 * The cost cap for a reservation of so many nano-dollars: the amount held,
 * rounded down to the micro-dollar the egress proxy counts in, so that the
 * cap is never above what is held. Exported for tests.
 */
export function capOf(nano: bigint): number {
  const micro = nano / 1000n;
  if (micro < 1n) throw refusal('reservation_too_small');
  if (micro > MAX_CAP_MICRO) throw refusal('reservation_too_large');
  // Six decimals at most, and at most 13 digits in all, which a double holds exactly enough for String to give them back.
  return Number(`${(micro / 1_000_000n).toString()}.${(micro % 1_000_000n).toString().padStart(6, '0')}`);
}

/**
 * The cost cap that an answer of the ledger allows a run at the provider,
 * or the refusal. The same checks, in the same order, at the start and at
 * the second read.
 */
function capUnder(held: ReservationAnswer, provider: string): number {
  if (held.kind === 'unavailable') throw refusal('ledger_unavailable');
  if (held.kind === 'unknown') throw refusal('reservation_unknown');
  if (held.provider !== provider) throw refusal('reservation_other_provider');
  if (held.kind === 'closed') throw refusal('reservation_closed');
  // The run is capped at all the reservation holds, so it must hold the run's spend and nothing else.
  if (!held.forRun) throw refusal('reservation_not_for_a_run');
  return capOf(held.nano);
}

/**
 * The usage of a run that the ledger stopped at the second read. The proxy
 * was never armed, so it forwarded nothing, and no writer was started. The
 * counts are the runner's own, in the form the proxy's /usage gives them.
 */
const NOTHING_SENT = {
  state: 'unarmed',
  totals: { cost_usd: '0' },
  requests: { forwarded: 0, in_flight: 0, upstream_failures: 0, unmetered_success_responses: 0, incomplete_streams: 0 },
} as const;

const MAX_PATCHES = 500;
/** The role a run that records a prepared change has (D-157). No agent has it. */
export const PREPARED_ROLE = 'prepared';
export const MAX_PATCH_BYTES = 64 * 1024 * 1024;
export const MAX_TRANSCRIPT_BYTES = 128 * 1024 * 1024;

/**
 * What the export's end means for the run: null when it went well, the
 * findings of a refusal when the script stopped at one of its limits or the
 * disk watch stopped it, and 'error' for any other failure. A refusal
 * applies nothing, and the workspace head stays where it was.
 */
export function exportRefusal(code: number, diskReason: TreeOver | null): Finding[] | null | 'error' {
  const notApplied = { rule: 'patch_not_applied', path: '', detail: 'the export was refused' };
  if (diskReason !== null) return [{ rule: 'export_too_large', path: '', detail: `the export directory passed the disk cap (${diskReason})` }, notApplied];
  if (code === EXPORT_TOO_LARGE) return [{ rule: 'export_too_large', path: '', detail: `the patches reached ${String(MAX_PATCH_BYTES)} bytes` }, notApplied];
  if (code === EXPORT_TOO_MANY) return [{ rule: 'too_many_commits', path: '', detail: `more than ${String(MAX_PATCHES)} commits` }, notApplied];
  return code === 0 ? null : 'error';
}
const WORK_BRANCH = 'work';

function now(): string {
  return new Date().toISOString();
}

function newId(prefix: 'w' | 'r' | 'v' | 's' | 'm'): string {
  return `${prefix}${randomBytes(8).toString('hex')}`;
}

/** The form of a workspace id that newId gives. */
const WORKSPACE_ID = /^w[0-9a-f]{16}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function short(err: unknown): string {
  const text = err instanceof Error ? err.message : String(err);
  return text.slice(0, 500);
}

interface ActiveRun {
  cancel: AbortController;
  /** Settles when the run's own code has finished, the workspace freed included. */
  done: Promise<void>;
}

// Short enough that scripts/stop-all.sh, which waits eight seconds, sees the answer.
/**
 * The writer's hand-over summary: final_message of the harness's
 * result.json, which the harness cuts to 20,000 bytes. Null when the agent
 * wrote no text or the file could not be read.
 */
export function summaryOf(result: unknown): string | null {
  if (typeof result !== 'object' || result === null) return null;
  const text = (result as Record<string, unknown>)['final_message'];
  return typeof text === 'string' ? text : null;
}

/**
 * A fresh checkout gives package-lock.json the time of the checkout, which
 * is later than the dependency cache. A check script that reinstalls when
 * the lockfile is newer than node_modules/.package-lock.json would then try
 * npm ci with no network and a read-only node_modules. When the copy's
 * lockfile is the very one the cache was built from (the same SHA-256), its
 * time is set to just before the cache's. A different or missing lockfile is
 * left alone, so a check that compares them still sees the difference.
 */
export async function alignLockfileTime(copy: string, depsDir: string, key: string): Promise<boolean> {
  const lockPath = path.join(copy, 'package-lock.json');
  const lock = await readUntrusted(lockPath, 64 * 1024 * 1024).catch(() => null);
  if (lock === null || createHash('sha256').update(lock).digest('hex') !== key) return false;
  const installed = await fs.lstat(path.join(depsDir, 'node_modules', '.package-lock.json')).catch(() => null);
  if (installed === null || !installed.isFile()) return false;
  const when = new Date(installed.mtimeMs - 1000);
  await fs.lutimes(lockPath, when, when);
  return true;
}

const STOP_WAIT_MS = 6_000;

/**
 * The suite as the runner runs it to judge a set of agreed tests (D-099, D-100). The reporter is the runner's own, mounted
 * read-only, because Vitest's JSON reporter keeps only the stack of an error and QuickPickle's stack of a scenario has no
 * message, so an undefined step could not be told from any other failure. It writes the report to its standard output
 * between two markers that carry a nonce of the run, which it reads from a file the runner wrote and removes before any
 * test file loads. No file of the container is read as the report.
 */
// The pool is the runner's choice and not the node's: with forks, tests run in child processes and never in the process
// that holds the nonce (D-100).
export const TESTS_COMMAND = ['npx', '--no-install', 'vitest', 'run', '--pool=forks', `--reporter=${REPORTER_MOUNT}/${TESTS_REPORTER_FILE}`] as const;
/** The most bytes of standard output the runner reads for a report. The node's suite of 6 December 2026 writes about 250 KB. */
const TESTS_STDOUT_MAX_BYTES = 32 * 1024 * 1024;

/** The directories a verify container can write, which its disk watch measures together under one cap (D-099, D-100). */
export function verifyDiskDirs(copy: string, nonceDir?: string): string[] {
  return nonceDir === undefined ? [copy] : [copy, nonceDir];
}

/** Where the runner reads Yama's ptrace_scope. Only tests change it, to stand in a kernel with another setting. */
export const yamaPtraceScope = { file: '/proc/sys/kernel/yama/ptrace_scope' };

export type TestsBeforeResult = { base_sha: string; head_sha: string; duration_ms: number } & ({ error: string } | TestsBeforeAnswer);

export interface VerifyResult {
  exit_code: number | null;
  timed_out: boolean;
  /** disk_limit when the copy passed the disk cap and the container was stopped. */
  cause?: 'disk_limit';
  duration_ms: number;
  head_sha: string;
  output: string;
  output_truncated: boolean;
}

export interface AppliedRecord {
  run: RunRecord;
  ws: WorkspaceRecord;
  outcome: Extract<ApplyOutcome, { kind: 'applied' }>;
  /** Findings from before the apply, such as the export's. */
  findings: Finding[];
  saveRun: (run: RunRecord) => Promise<void>;
  saveWorkspace: (ws: WorkspaceRecord) => Promise<void>;
  /** Puts the clean clone back at the run's start commit. */
  undo: () => Promise<void>;
  /** stop-all's signal, checked under the lock before the head moves. */
  signal: AbortSignal;
  /** termsDigest of the run's identity terms, recorded when the run settles a merge. */
  termsDigest: string;
}

/**
 * Records an applied outcome. The run is saved first. If that fails, or
 * stop-all has been called, the run fails with the head where it was: the
 * run record forgets the commit, the clean clone goes back to the start
 * commit, and the workspace head and its inspection are left alone. Only once
 * the run is saved, and with no stop asked for, does the head move. The
 * caller holds the workspace lock.
 */
export async function recordApplied(a: AppliedRecord): Promise<void> {
  const { run, ws, outcome } = a;
  run.findings = capFindings([...a.findings, ...outcome.findings]);
  run.commits = outcome.own.commits;
  run.files = outcome.own.files;
  run.stats = outcome.own.stats;
  run.agent_commits = outcome.agent_commits;
  run.head_sha = outcome.head;
  run.branch = outcome.branch;
  run.applied = true;
  try {
    if (a.signal.aborted) throw new Error('stopped');
    await a.saveRun(run);
    if (a.signal.aborted) throw new Error('stopped');
  } catch (err) {
    run.commits = [];
    run.files = [];
    run.head_sha = null;
    run.branch = null;
    run.applied = false;
    await a.undo().catch(() => undefined);
    throw err;
  }
  ws.head_sha = outcome.head;
  ws.last_inspection = { run_id: run.id, head_sha: outcome.head, findings: capFindings([...a.findings, ...outcome.whole_findings]) };
  // A run on a merge in conflict that applied has settled it. Recorded in the
  // same save as the head, so that no saved state has the settling commit as
  // the head and the merge still in conflict.
  if (run.settles === true && ws.merge?.status === 'conflict') {
    ws.merge.status = 'settled';
    ws.merge.commit = outcome.head;
    ws.merge.conflict_sha = null;
    ws.merge.settled_by = run.id;
    ws.merge.terms_digest = a.termsDigest;
    // The export's findings as well, such as a merge commit it left out, since a later run's export cannot see them again.
    ws.merge.carried = capFindings([...a.findings, ...outcome.whole_findings]);
  }
  await a.saveWorkspace(ws);
}

export const IDENTITY_TERMS_CHANGED = 'the run\'s identity terms differ from those the run that settled the merge was given, and the settled files were scanned only with those';

/**
 * A review is of the workspace's head and of nothing else: a commit the
 * workspace has moved past, or a merge still in conflict, is refused before
 * the ledger is asked, and again once the run has its slot.
 */
function reviewHeadInForce(ws: WorkspaceRecord, req: RunRequest): void {
  if (req.review === undefined) return;
  if (startOf(ws) !== req.review.head_sha || ws.merge?.status === 'conflict') {
    throw new RunnerError(409, `the review cannot start: ${REVIEW_REFUSALS.review_head_moved}`, 'review_head_moved');
  }
}

/**
 * Refuses a run on a workspace whose merge a run settled with other identity
 * terms. The settled files were scanned with the settling run's terms, and
 * later inspections look at the branch from the settling commit, so every
 * later run, and the push after it, keeps those terms.
 */
function termsInForce(ws: WorkspaceRecord, req: RunRequest): void {
  const settledWith = ws.merge?.terms_digest ?? null;
  if (settledWith !== null && termsDigest(req.identity_terms) !== settledWith) throw new RunnerError(409, IDENTITY_TERMS_CHANGED, 'identity_terms_changed');
}

/** The commit a run's work copy is made at: the commit with the marks while a merge is in conflict, otherwise the workspace head. */
export function startOf(ws: WorkspaceRecord): string {
  return ws.merge?.status === 'conflict' && ws.merge.conflict_sha !== null ? ws.merge.conflict_sha : ws.head_sha;
}

/**
 * Where the inspection of the whole branch starts: the runner's merge commit
 * or the run's commit that settled the merge, so that what came from the
 * default branch is never counted as a writer's, and otherwise the workspace
 * base.
 */
export function inspectFrom(ws: WorkspaceRecord): string {
  const m = ws.merge;
  return m !== undefined && (m.status === 'merged' || m.status === 'settled') && m.commit !== null ? m.commit : ws.base_sha;
}

/** The answer about a merge, from the workspace record. */
export function mergeAnswer(ws: WorkspaceRecord, m: MergeRecord): MergeAnswer {
  return {
    outcome: m.outcome,
    default_branch: m.default_branch,
    default_sha: m.default_sha,
    head_sha: ws.head_sha,
    conflicts: [...m.conflicts],
    appended: [...m.appended],
    marker_size: m.marker_size,
  };
}

/**
 * The harness's task.json for a run. A run without answer_check gets the
 * fields it got before D-074, in the same order, so its file is the same.
 */
export function harnessTask(req: RunRequest): {
  model: string;
  system_prompt: string;
  prompt: string;
  max_turns: number;
  git_author: RunRequest['git_author'];
  effort: RunRequest['effort'];
  max_output_tokens: number;
  disable_experimental_betas: boolean;
  answer_tries?: number;
  tools?: string[];
  skills_root?: string;
} {
  return {
    model: req.model,
    system_prompt: req.system_prompt,
    prompt: req.prompt,
    max_turns: req.caps.max_turns,
    git_author: req.git_author,
    effort: req.effort,
    max_output_tokens: req.max_output_tokens,
    disable_experimental_betas: req.disable_experimental_betas,
    // A planning run's answer is checked during the run, and the session asked again with what was found (D-074).
    ...(req.answer_check === undefined ? {} : { answer_tries: req.answer_check.tries }),
    // A reviewer reads and does not change: the tools that read and the Skill tool, with the skills of the default branch.
    ...(req.role === REVIEWER_ROLE ? { tools: [...REVIEWER_TOOLS], skills_root: SKILLS_MOUNT } : {}),
  };
}

/** The tools a reviewer has. The harness refuses every other tool. */
export const REVIEWER_TOOLS = ['Read', 'Glob', 'Grep', 'Skill'] as const;

/** A review made ready for its run: where its copy, material and skills are, and the paths the change touches. */
interface PreparedReview {
  copyRel: string;
  materialRel: string;
  skillsRel: string;
  changedPaths: string[];
}

export class Runner {
  readonly #config: Config;
  readonly #docker: Docker;
  readonly #store: Store;
  readonly #log: Logger;
  readonly #volume: Volume;
  readonly #slots: Slots;
  readonly #verifySlots: Slots;
  readonly #depsSlots: Slots;
  readonly #active = new Map<string, ActiveRun>();
  readonly #locks = new Map<string, Promise<unknown>>();
  readonly #reservedAddresses = new Set<string>();
  readonly #depsBuilds = new Map<string, Promise<void>>();
  readonly #reservations: Reservations;
  readonly #answerChecker: AnswerChecker;
  /** The loop's table of models, baked into the image and checked against the host map before the runner starts. */
  readonly #models: ModelTable;
  /** Refs whose run start is being decided, so that two requests with one ref cannot both pass the check before either is recorded. */
  readonly #startingRefs = new Set<string>();
  /** Refs a recording of a stream has used since the runner started, and whether one is under way (D-140). */
  readonly #recordingRefs = new Set<string>();
  #recording = false;

  constructor(
    config: Config,
    docker: Docker,
    store: Store,
    log: Logger,
    models: ModelTable,
    reservations: Reservations = httpReservations(config.controlUrl),
    answerChecker: AnswerChecker = httpAnswerChecker(config.controlUrl),
  ) {
    this.#config = config;
    this.#models = models;
    this.#docker = docker;
    this.#store = store;
    this.#log = log;
    this.#reservations = reservations;
    this.#answerChecker = answerChecker;
    this.#volume = dataVolume(config.dataVolume);
    this.#slots = new Slots(config.maxConcurrentRuns);
    this.#verifySlots = new Slots(config.maxConcurrentVerify);
    this.#depsSlots = new Slots(config.maxConcurrentDeps);
  }

  // ------------------------------------------------------------ paths

  #rel(wsId: string, ...parts: string[]): string {
    return path.posix.join('ws', wsId, ...parts);
  }

  #abs(rel: string): string {
    return path.join(this.#config.dataDir, rel);
  }

  #repoUrl(repo: string): string {
    return `${this.#config.gitBaseUrl}/${repo}.git`;
  }

  #auth(token: Secret): { token: Secret; urlBase: string } {
    return { token, urlBase: this.#config.gitBaseUrl };
  }

  /** Runs fn with no other locked operation on the same workspace at the same time. */
  async #withLock<T>(wsId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(wsId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(fn);
    this.#locks.set(wsId, next);
    try {
      return await next;
    } finally {
      if (this.#locks.get(wsId) === next) this.#locks.delete(wsId);
    }
  }

  #diskLimits(): DiskLimits {
    return { capBytes: this.#config.diskCapBytes, maxEntries: this.#config.diskMaxEntries, walkMs: this.#config.diskWalkMs };
  }

  // ------------------------------------------------------------ start-up

  /**
   * Marks runs that were in flight at the last stop as failed and removes
   * what they left behind: their task and export directories, their output
   * beyond what a finished run keeps, every work copy and verify copy, and in
   * each clean clone a half-done git am, the scratch branches and the
   * crashed runs' branches. The clean clone is then put back at the
   * workspace head and what no ref reaches is removed from it.
   */
  async recover(): Promise<void> {
    await fs.mkdir(this.#abs('ws'), { recursive: true });
    await fs.mkdir(this.#abs('deps'), { recursive: true });
    // Containers first, so that nothing still writes to the files removed below.
    const removed = await this.#removeAllResources();
    if (removed.containers + removed.networks > 0) this.#log('leftovers_removed', removed);
    const crashed = new Map<string, string[]>();
    for (const run of this.#store.inFlight()) {
      run.status = 'failed';
      run.error = 'the runner restarted while the run was in flight';
      run.timings['finished_at'] = now();
      await this.#store.saveRun(run);
      this.#log('run_failed', { run_id: run.id, workspace_id: run.workspace_id, reason: 'runner_restarted' });
      await this.#cleanRunFiles(run).catch(() => undefined);
      crashed.set(run.workspace_id, [...(crashed.get(run.workspace_id) ?? []), run.id]);
    }
    // A workspace whose making was cut short before its record was saved leaves its directory, clean clone and all.
    for (const name of await fs.readdir(this.#abs('ws'))) {
      if (WORKSPACE_ID.test(name) && !this.#store.workspaces.has(name)) {
        await this.#remove(this.#abs(this.#rel(name)));
        this.#log('workspace_files_removed', { workspace_id: name, reason: 'no_record' });
      }
    }
    for (const ws of this.#store.workspaces.values()) {
      if (ws.active_run !== null) {
        ws.active_run = null;
        await this.#store.saveWorkspace(ws);
      }
      await this.#remove(this.#abs(this.#rel(ws.id, 'verify')));
      await this.#remove(this.#abs(this.#rel(ws.id, 'work')));
      await this.#repairBase(ws, crashed.get(ws.id) ?? []).catch(() => {
        this.#log('recover_failed', { workspace_id: ws.id });
      });
    }
  }

  async #repairBase(ws: WorkspaceRecord, crashedRuns: readonly string[]): Promise<void> {
    const repo = this.#abs(this.#rel(ws.id, 'base'));
    await fs.access(repo);
    await resetAttributes(repo);
    await abortAm(repo);
    // A merge cut short leaves the index file it wrote the merged tree with,
    // and a git command killed in its middle leaves its lock files, which make
    // every later command fail. Nothing runs git in the clean clone now.
    const gitDir = path.join(repo, '.git');
    for (const name of await fs.readdir(gitDir)) {
      if (/^runner-merge-\d+\.index$/.test(name) || name.endsWith('.lock')) await fs.rm(path.join(gitDir, name), { force: true });
    }
    for (const name of await fs.readdir(path.join(gitDir, 'refs'), { recursive: true })) {
      if (name.endsWith('.lock')) await fs.rm(path.join(gitDir, 'refs', name), { force: true });
    }
    await git(['checkout', '-q', '-f', '--detach', ws.head_sha], { cwd: repo });
    // Under refs/runner only what the record accounts for stays, where it says: the commit
    // with the marks while the merge waits for a run to settle it, and the runner's merge commit.
    const kept = new Map<string, string>();
    if (ws.merge?.status === 'conflict' && ws.merge.conflict_sha !== null) kept.set(CONFLICT_REF, ws.merge.conflict_sha);
    if (ws.merge?.status === 'merged' && ws.merge.commit !== null) kept.set(MERGED_REF, ws.merge.commit);
    const runnerRefs = (await git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/runner/'], { cwd: repo })).split('\n').filter((l) => l !== '');
    for (const line of runnerRefs) {
      const [ref = '', sha = ''] = line.split(' ');
      const want = kept.get(ref);
      if (want === undefined) await git(['update-ref', '-d', ref], { cwd: repo });
      else if (want !== sha) await git(['update-ref', ref, want], { cwd: repo });
    }
    const scratch = (await git(['for-each-ref', '--format=%(refname)', 'refs/heads/scratch/'], { cwd: repo })).split('\n').filter((l) => l !== '');
    const branches = [...scratch, ...crashedRuns.map((id) => `refs/heads/run/${id}`)];
    for (const ref of branches) {
      const sha = await git(['rev-parse', '--verify', '-q', ref], { cwd: repo }).catch(() => '');
      // A run whose commit became the head was applied, and its branch stays.
      if (sha.trim() !== '' && sha.trim() !== ws.head_sha) await git(['update-ref', '-d', ref], { cwd: repo });
    }
    await dropUnreachable(repo);
  }

  /** True for a name this runner may have given, the only names the socket proxy lets it address. */
  #ours(name: string): boolean {
    return name.startsWith(`${this.#config.namePrefix}-`);
  }

  async #removeAllResources(): Promise<{ containers: number; networks: number }> {
    const label = `${LABEL_RUNNER}=${this.#config.instance}`;
    const containers = (await listContainers(this.#docker, [label])).map((c) => (c.Names[0] ?? '').replace(/^\//, '')).filter((n) => this.#ours(n));
    await Promise.all(containers.map((name) => removeContainer(this.#docker, name).catch(() => undefined)));
    const networks = (await listNetworks(this.#docker, [label])).map((n) => n.Name).filter((n) => this.#ours(n));
    await Promise.all(networks.map((name) => removeNetwork(this.#docker, name).catch(() => undefined)));
    return { containers: containers.length, networks: networks.length };
  }

  // ------------------------------------------------------------ workspaces

  workspace(id: string): WorkspaceRecord {
    const ws = this.#store.workspaces.get(id);
    if (ws === undefined) throw new RunnerError(404, 'no such workspace');
    return ws;
  }

  async createWorkspace(req: WorkspaceRequest, token: Secret): Promise<{ workspace_id: string; base_sha: string; deps: WorkspaceRecord['deps']; merge?: MergeAnswer }> {
    const id = newId('w');
    const started = Date.now();
    const dir = this.#abs(this.#rel(id));
    await fs.mkdir(path.join(dir, 'runs'), { recursive: true, mode: 0o755 });
    try {
      const base = path.join(dir, 'base');
      try {
        await git(['clone', '-q', '--no-checkout', '--origin', 'origin', '--', this.#repoUrl(req.repo), base], {
          cwd: dir,
          auth: this.#auth(token),
          timeoutMs: 600_000,
        });
      } catch (err) {
        throw remoteFailure(err, 'clone failed');
      }
      const sha = await this.#resolveRef(base, req.ref);
      if (sha === undefined) throw new RunnerError(404, 'the ref was not found in the repository');
      await resetAttributes(base);
      await git(['checkout', '-q', '-f', '--detach', sha], { cwd: base });
      let defaultBranch: string | null = null;
      try {
        defaultBranch = (await git(['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], { cwd: base })).trim().replace(/^origin\//, '');
      } catch {
        defaultBranch = null;
      }
      const ws: WorkspaceRecord = {
        id,
        repo: req.repo,
        ref: req.ref,
        base_sha: sha,
        default_branch: defaultBranch,
        head_sha: sha,
        created_at: now(),
        deps: { key: null, status: 'none' },
        last_inspection: null,
        created_branches: [],
        pushes: [],
        tags: [],
        active_run: null,
        runs: [],
        identity_terms: [],
      };
      if (req.merge !== undefined) await this.#mergeDefault(base, ws, req.merge);
      ws.deps = await this.#prepareDeps(ws);
      await this.#recreateWork(ws);
      await this.#store.saveWorkspace(ws);
      this.#log('workspace_created', {
        workspace_id: id,
        base_sha: sha,
        deps: ws.deps.status,
        ...(ws.merge === undefined ? {} : { merge: ws.merge.outcome, conflicts: ws.merge.conflicts.length, appended: ws.merge.appended.length }),
        duration_ms: Date.now() - started,
      });
      return { workspace_id: id, base_sha: sha, deps: ws.deps, ...(ws.merge === undefined ? {} : { merge: mergeAnswer(ws, ws.merge) }) };
    } catch (err) {
      await this.#remove(dir);
      this.#log('workspace_failed', {
        duration_ms: Date.now() - started,
        error: err instanceof RunnerError ? err.message : 'internal',
        ...(err instanceof RunnerError && err.code !== undefined ? { code: err.code } : {}),
        ...(err instanceof RunnerError && err.status === 401 ? { auth_refused: true } : {}),
      });
      throw err;
    }
  }

  /**
   * Merges the default branch's head into the ref's head in the clean clone
   * and records the outcome on the workspace. A refusal throws a RunnerError
   * with the refusal's code and paths, and createWorkspace then removes the
   * whole workspace, so nothing half-merged is left. Up to date leaves the
   * workspace as it would be without a merge. Merged moves the head to the
   * runner's merge commit, which is inspected here, since no run made it.
   * Conflict leaves the head at the ref's head and keeps the commit with the
   * marks under CONFLICT_REF, for the run that settles it.
   */
  async #mergeDefault(base: string, ws: WorkspaceRecord, m: MergeRequest): Promise<void> {
    const refused = (code: 'merge_no_default_branch'): RunnerError => new RunnerError(409, `the merge cannot be made: ${MERGE_REFUSALS[code]}`, code, []);
    if (ws.default_branch === null) throw refused('merge_no_default_branch');
    let defaultSha: string;
    try {
      defaultSha = (await git(['rev-parse', '--verify', '-q', '--end-of-options', `refs/remotes/origin/${ws.default_branch}^{commit}`], { cwd: base })).trim();
    } catch {
      throw refused('merge_no_default_branch');
    }
    if (!SHA.test(defaultSha)) throw refused('merge_no_default_branch');
    let outcome: MergeOutcome;
    try {
      outcome = await mergeDefault({
        repo: base,
        ref: ws.ref,
        defaultBranch: ws.default_branch,
        refSha: ws.base_sha,
        defaultSha,
        author: m.author,
        appendOnly: m.append_only,
        closed: m.closed,
        maxFileBytes: this.#config.maxFileBytes,
        maxReadBytes: this.#config.mergeReadBytes,
        now: new Date(),
        log: this.#log,
      });
    } catch (err) {
      if (err instanceof MergeRefused) throw new RunnerError(409, `the merge cannot be made: ${err.message}`, err.code, err.paths);
      throw err;
    }
    const record: MergeRecord = {
      outcome: outcome.outcome,
      status: outcome.outcome,
      default_branch: ws.default_branch,
      default_sha: defaultSha,
      ref_sha: ws.base_sha,
      commit: null,
      conflicts: [],
      appended: [],
      marker_size: DEFAULT_MARKER_SIZE,
      conflict_sha: null,
      settled_by: null,
      terms_digest: null,
      carried: [],
    };
    if (outcome.outcome === 'merged') {
      record.commit = outcome.commit;
      record.appended = outcome.appended;
      record.marker_size = outcome.marker_size;
      // The merge commit stays reachable from a ref of its own, and the clean clone's HEAD, which copies follow, is put at it.
      await git(['update-ref', MERGED_REF, outcome.commit], { cwd: base });
      await git(['checkout', '-q', '-f', '--detach', outcome.commit], { cwd: base });
      ws.head_sha = outcome.commit;
      // No run made this commit, so it is inspected here. Its tree holds only
      // what the two sides held, and its message only the two names.
      const message = (await readCommits(base, [outcome.commit])).get(outcome.commit)?.message ?? '';
      record.carried = scanUnusualLetters(message).map((line) => ({ rule: 'unusual_letter', path: `commit:${outcome.commit}`, field: 'message', line }));
      ws.last_inspection = { run_id: null, head_sha: outcome.commit, findings: capFindings(record.carried) };
    } else if (outcome.outcome === 'conflict') {
      record.conflicts = outcome.conflicts;
      record.appended = outcome.appended;
      record.marker_size = outcome.marker_size;
      record.conflict_sha = outcome.conflict_commit;
    }
    ws.merge = record;
    // What the merge wrote and no ref reaches: the trees of a first try with shorter marks, and blobs the rule replaced.
    await dropUnreachable(base);
  }

  async #resolveRef(repo: string, ref: string): Promise<string | undefined> {
    const candidates = SHA.test(ref) ? [ref] : [`refs/remotes/origin/${ref}`, `refs/tags/${ref}`];
    if (/^[0-9a-f]{7,39}$/.test(ref)) candidates.push(ref);
    for (const candidate of candidates) {
      try {
        const out = (await git(['rev-parse', '--verify', '-q', '--end-of-options', `${candidate}^{commit}`], { cwd: repo })).trim();
        if (SHA.test(out)) return out;
      } catch {
        // try the next form
      }
    }
    return undefined;
  }

  /**
   * Builds the dependency cache for the lockfile of the commit the first run
   * starts from, once per lockfile: the workspace base, the runner's merge
   * commit, or while a merge is in conflict the commit with the marks, whose
   * manifest and lockfile are never in conflict.
   */
  async #prepareDeps(ws: WorkspaceRecord): Promise<WorkspaceRecord['deps']> {
    const base = this.#abs(this.#rel(ws.id, 'base'));
    const from = startOf(ws);
    let lock: string;
    let manifest: string;
    try {
      lock = await git(['cat-file', 'blob', `${from}:package-lock.json`], { cwd: base });
      manifest = await git(['cat-file', 'blob', `${from}:package.json`], { cwd: base });
    } catch {
      return { key: null, status: 'none' };
    }
    const key = createHash('sha256').update(lock).digest('hex');
    const dir = this.#abs(path.posix.join('deps', key));
    try {
      await fs.access(path.join(dir, 'ready.json'));
      return { key, status: 'ready' };
    } catch {
      // not built yet
    }
    let build = this.#depsBuilds.get(key);
    if (build === undefined) {
      const slot = `deps-${key}`;
      build = this.#depsSlots
        .acquire(slot)
        .then(() => this.#buildDeps(key, manifest, lock).finally(() => this.#depsSlots.release()))
        .finally(() => this.#depsBuilds.delete(key));
      this.#depsBuilds.set(key, build);
    }
    try {
      await build;
      return { key, status: 'ready' };
    } catch (err) {
      return { key, status: 'failed', error: short(err) };
    }
  }

  async #buildDeps(key: string, manifest: string, lock: string): Promise<void> {
    const rel = path.posix.join('deps', key);
    const dir = this.#abs(rel);
    await this.#remove(dir);
    await fs.mkdir(dir, { recursive: true, mode: 0o755 });
    // Only the manifest and the lockfile. No .npmrc, so no registry or
    // credential setting from the repository reaches npm.
    await fs.writeFile(path.join(dir, 'package.json'), manifest);
    await fs.writeFile(path.join(dir, 'package-lock.json'), lock);
    const id = `deps-${key.slice(0, 16)}`;
    const name = `${this.#config.namePrefix}-${id}-${randomBytes(3).toString('hex')}`;
    const started = Date.now();
    const container = await createContainer(
      this.#docker,
      name,
      depsSpec({ image: this.#config.npmImage, instance: this.#config.instance, id, volume: this.#volume, depsRel: rel, network: this.#config.outNetwork, nanoCpus: this.#config.cpus.deps }),
    );
    try {
      await startContainer(this.#docker, container);
      const code = await waitContainer(this.#docker, container, AbortSignal.timeout(this.#config.depsTimeoutMs));
      if (code !== 0) throw new Error(`npm ci exited with ${String(code)}`);
      const nm = await fs.lstat(path.join(dir, 'node_modules')).catch(() => null);
      if (nm === null) await fs.mkdir(path.join(dir, 'node_modules'));
      else if (!nm.isDirectory()) throw new Error('node_modules is not a directory');
      for (const cacheDir of NODE_MODULES_CACHE_DIRS) {
        const p = path.join(dir, 'node_modules', cacheDir);
        const st = await fs.lstat(p).catch(() => null);
        if (st === null) await fs.mkdir(p, { mode: 0o755 });
        else if (!st.isDirectory()) throw new Error(`node_modules/${cacheDir} is not a directory`);
      }
      await writeAtomic(path.join(dir, 'ready.json'), JSON.stringify({ key, at: now() }));
      this.#log('deps_ready', { key, duration_ms: Date.now() - started });
    } catch (err) {
      this.#log('deps_failed', { key, duration_ms: Date.now() - started });
      throw err;
    } finally {
      await removeContainer(this.#docker, container).catch(() => undefined);
    }
  }

  /**
   * Replaces the work copy with a fresh clone of the clean clone at the
   * workspace head, or while a merge is in conflict, at the commit with the
   * marks, fetched by its name since a clone does not copy it. The old copy,
   * which an agent may have written, is removed without running anything in
   * it.
   */
  async #recreateWork(ws: WorkspaceRecord): Promise<void> {
    const dir = this.#abs(this.#rel(ws.id));
    const work = path.join(dir, 'work');
    const start = startOf(ws);
    await this.#remove(work);
    await cloneReachable(path.join(dir, 'base'), work);
    if (start !== ws.head_sha) {
      await git(['-c', 'protocol.file.allow=always', 'fetch', '-q', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', 'origin', `+${CONFLICT_REF}:${CONFLICT_REF}`], { cwd: work });
    }
    await git(['checkout', '-q', '-f', '-B', WORK_BRANCH, start], { cwd: work });
    if (start !== ws.head_sha) await git(['update-ref', '-d', CONFLICT_REF], { cwd: work });
    await git(['remote', 'remove', 'origin'], { cwd: work });
    if (ws.deps.status === 'ready' && ws.deps.key !== null) {
      const nm = await fs.lstat(path.join(work, 'node_modules')).catch(() => null);
      if (nm === null) await fs.mkdir(path.join(work, 'node_modules'));
      else if (!nm.isDirectory() || nm.isSymbolicLink()) throw new RunnerError(409, 'node_modules in the repository is not a directory, so the dependency cache cannot be mounted');
      // As for verification: the agent runs the same checks, which compare the lockfile's time with the cache's.
      await alignLockfileTime(work, this.#abs(path.posix.join('deps', ws.deps.key)), ws.deps.key);
    }
  }

  async deleteWorkspace(id: string): Promise<void> {
    this.workspace(id);
    // The same lock as startRun, so that a run cannot start on a workspace
    // that is being removed, and the check is made again once it is held.
    await this.#withLock(id, async () => {
      const ws = this.workspace(id);
      if (ws.active_run !== null) throw new RunnerError(409, 'a run is in progress on this workspace');
      await this.#remove(this.#abs(this.#rel(id)));
      await this.#store.deleteWorkspace(id);
    });
    this.#log('workspace_deleted', { workspace_id: id });
  }

  async diff(id: string, base: string | undefined, forReview: boolean): Promise<Record<string, unknown>> {
    const ws = this.workspace(id);
    const from = base ?? ws.base_sha;
    if (!SHA.test(from)) throw new RunnerError(400, 'base must be a full commit id');
    return this.#withLock(id, async () => {
      const repo = this.#abs(this.#rel(id, 'base'));
      try {
        await git(['cat-file', '-e', `${from}^{commit}`], { cwd: repo });
      } catch {
        throw new RunnerError(404, 'base is not a commit in this workspace');
      }
      await resetAttributes(repo);
      const opts = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--binary'];
      const diff = await git(['diff', ...opts, from, ws.head_sha, '--'], { cwd: repo, maxBuffer: 256 * 1024 * 1024 });
      // Each path is read from its bytes, so two paths that are not UTF-8 are never listed as one.
      const names = splitZ(await gitBuffer(['diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', from, ws.head_sha, '--'], { cwd: repo }));
      const files: { status: string; path: string }[] = [];
      for (let i = 0; i + 1 < names.length; i += 2) files.push({ status: (names[i] ?? Buffer.alloc(0)).toString('latin1'), path: pathText(names[i + 1] ?? Buffer.alloc(0)) });
      if (forReview) {
        // Exactly what a reviewer may see: no ids, no model, no cost, no run.
        const commits = (await commitsBetween(repo, from, ws.head_sha)).map((c) => ({
          message: c.message,
          author_name: c.info.author_name,
          date: c.info.author_date,
        }));
        return { base: from, head: ws.head_sha, diff, files, commits };
      }
      return { base: from, head: ws.head_sha, files, diff };
    });
  }

  // ------------------------------------------------------------ verify

  async verify(id: string, req: VerifyRequest): Promise<VerifyResult> {
    const ws = this.workspace(id);
    if (ws.active_run !== null) throw new RunnerError(409, 'a run is in progress on this workspace');
    // The head is still the ref's, without the default branch, so a verification would answer for the wrong tree.
    if (ws.merge?.status === 'conflict') throw new RunnerError(409, MERGE_UNSETTLED, 'merge_unsettled');
    const vid = newId('v');
    await this.#verifySlots.acquire(vid);
    try {
      return await this.#verify(ws, vid, req);
    } finally {
      this.#verifySlots.release();
    }
  }

  /**
   * Whether the agreed tests of an issue fail on the workspace's head only for want of the implementation (D-099). The
   * suite runs on the default branch alone and on the head, each in a verify container of its own with the runner's
   * reporter, and testsbefore.ts compares the two reports. Nothing is cached between calls. The command is the runner's
   * own, so the caller names only the issue and the time allowed.
   */
  async testsBefore(id: string, req: TestsBeforeRequest): Promise<TestsBeforeResult> {
    const ws = this.workspace(id);
    if (ws.active_run !== null) throw new RunnerError(409, 'a run is in progress on this workspace');
    if (ws.merge?.status === 'conflict') throw new RunnerError(409, MERGE_UNSETTLED, 'merge_unsettled');
    const base = ws.merge !== undefined ? ws.merge.default_sha : ws.base_sha;
    const head = ws.head_sha;
    if (base === head) throw new RunnerError(409, 'the workspace has no commit beyond the default branch', 'nothing_to_check');
    // A test that could attach to Vitest's main process could read the nonce from its memory. Yama's ptrace_scope of 1 or
    // more forbids that between processes of one user, so the check runs only on a kernel that sets it (D-100).
    const scope = await fs.readFile(yamaPtraceScope.file, 'utf8').then((t) => t.trim()).catch(() => null);
    if (scope === null || !/^[1-3]$/.test(scope)) {
      this.#log('tests_before_done', { workspace_id: id, error: 'ptrace_unrestricted' });
      throw new RunnerError(503, `the kernel lets a process read the memory of another of its user (kernel.yama.ptrace_scope is ${scope === null ? 'missing' : JSON.stringify(scope)}), so a test could read the nonce`, 'ptrace_unrestricted');
    }
    const started = Date.now();
    // Each run of the suite and the type check run under the one verify slot the check holds (D-160).
    const suite = async (commit: string): Promise<{ files: ReportFile[] } | { error: string }> => {
      const vid = newId('v');
      // A nonce for this run of the suite alone. A block of output counts as the report only with it (D-100).
      const nonce = randomBytes(32).toString('hex');
      const r = await this.#verify(ws, vid, { command: [...TESTS_COMMAND], timeout_s: req.timeout_s }, { commit, nonce });
      return suiteOutcome({ exit_code: r.exit_code, timed_out: r.timed_out, ...(r.cause === undefined ? {} : { cause: r.cause }), stdout: r.stdout ?? null, nonce });
    };
    // Only the set may differ from the default branch, so that nothing of it can run before the reporter takes the nonce
    // (D-100). A head that changes anything else is refused before any suite runs.
    const changed = (await git(['diff', '--name-only', '-z', '--no-renames', base, head, '--'], { cwd: this.#abs(this.#rel(id, 'base')) })).split('\0').filter((p) => p !== '');
    const outside = changesOutsideTheSet(changed, req.key);
    if (outside.length > 0) {
      this.#log('tests_before_done', { workspace_id: id, fit: false, outside_set: outside.length, duration_ms: Date.now() - started });
      return { base_sha: base, head_sha: head, duration_ms: Date.now() - started, ...outsideTheSetAnswer(outside) };
    }
    // The check takes one verify slot and keeps it from the first run of the suite to the end of the type check (D-160).
    // Given up between them, the slot went to another check's run of several minutes, and the type check, which may wait
    // 90 seconds for a slot, ended without a verdict (Run log row 837).
    const slot = newId('v');
    await this.#verifySlots.acquire(slot);
    let before: { files: ReportFile[] } | { error: string };
    let after: { files: ReportFile[] } | { error: string } | null;
    let types: TypecheckOutcome | null = null;
    try {
      before = await suite(base);
      after = 'files' in before ? await suite(head) : null;
      // The type check of the head, in a copy of its own, since the suite has run the set's code in the other (D-108).
      if ('files' in before && after !== null && 'files' in after) types = await this.#typecheckAt(ws, head, req.key);
    } finally {
      this.#verifySlots.release();
    }
    const common = { base_sha: base, head_sha: head, duration_ms: Date.now() - started };
    if (!('files' in before)) {
      this.#log('tests_before_done', { workspace_id: id, error: 'base_' + before.error, duration_ms: common.duration_ms });
      return { ...common, error: 'base_' + before.error };
    }
    if (after === null || !('files' in after)) {
      const error = 'head_' + (after === null ? 'not_run' : after.error);
      this.#log('tests_before_done', { workspace_id: id, error, duration_ms: common.duration_ms });
      return { ...common, error };
    }
    // Made whenever both suites gave a report, so null here is a check that never ran, which judges nothing.
    if (types === null) types = { kind: 'unavailable', error: 'failed' };
    const total_ms = common.duration_ms;
    if (types.kind === 'unavailable') {
      const error = 'typecheck_' + types.error;
      this.#log('tests_before_done', { workspace_id: id, error, duration_ms: total_ms });
      return { ...common, duration_ms: total_ms, error };
    }
    const answer = withTypeErrors(classify(before.files, after.files, req.key), types.report);
    this.#log('tests_before_done', { workspace_id: id, fit: answer.fit, tests: answer.tests, type_errors: types.report.own, duration_ms: total_ms });
    return { ...common, duration_ms: total_ms, ...answer };
  }

  /**
   * The type check of a commit of the workspace, in a fresh copy of the clean clone at that commit (D-108), under the
   * verify slot the check of the agreed tests already holds (D-160).
   */
  async #typecheckAt(ws: WorkspaceRecord, commit: string, key: string): Promise<TypecheckOutcome> {
    const vid = newId('v');
    const copyRel = this.#rel(ws.id, 'verify', vid);
    const copy = this.#abs(copyRel);
    try {
      await this.#withLock(ws.id, async () => {
        await fs.mkdir(path.dirname(copy), { recursive: true });
        await cloneReachable(this.#abs(this.#rel(ws.id, 'base')), copy);
      });
      await git(['checkout', '-q', '-f', '--detach', commit], { cwd: copy });
      await git(['remote', 'remove', 'origin'], { cwd: copy });
      // The copy is mounted read-only, so the place where the dependencies go is made here.
      const nm = await fs.lstat(path.join(copy, 'node_modules')).catch(() => null);
      if (nm === null) await fs.mkdir(path.join(copy, 'node_modules'));
      else if (!nm.isDirectory() || nm.isSymbolicLink()) return { kind: 'unavailable', error: 'node_modules_not_a_directory' };
      return await this.#typecheck(ws, vid, copyRel, key, monotonicNow() + TYPECHECK_TIMEOUT_S * 1000, true);
    } catch {
      return { kind: 'unavailable', error: 'failed' };
    } finally {
      await this.#remove(copy);
    }
  }

  /**
   * Runs the runner's type check script over a copy, mounted read-only, with the workspace's dependencies, in a verify
   * container (D-108). The deadline, on the monotonic clock (D-160), covers the wait for a verify slot and the run. A
   * caller that already holds a slot for this check says so with slotHeld, and the check neither waits for one nor gives
   * one back. The compiler reads the copy and runs nothing of it, so the one line it prints is the report. Anything else,
   * a time-out included, is no report.
   */
  async #typecheck(ws: WorkspaceRecord, vid: string, copyRel: string, key: string, deadline: number, slotHeld = false): Promise<TypecheckOutcome> {
    if (!slotHeld) {
      const late = setTimeout(() => this.#verifySlots.cancel(vid, new Error('the type check found no free slot in time')), Math.max(0, deadline - monotonicNow()));
      try {
        await this.#verifySlots.acquire(vid);
      } catch {
        return { kind: 'unavailable', error: 'no_slot' };
      } finally {
        clearTimeout(late);
      }
    }
    const scriptRel = this.#rel(ws.id, 'verify', vid + '-typecheck');
    let containerId: string | null = null;
    const started = Date.now();
    try {
      const left = Math.floor((deadline - monotonicNow()) / 1000);
      if (left < 5) return { kind: 'unavailable', error: 'timed_out' };
      await fs.mkdir(path.dirname(this.#abs(scriptRel)), { recursive: true });
      await fs.mkdir(this.#abs(scriptRel), { recursive: false });
      await fs.writeFile(path.join(this.#abs(scriptRel), TYPECHECK_SCRIPT_FILE), typecheckScript(key), { flag: 'wx', mode: 0o444 });
      const depsRel = ws.deps.status === 'ready' && ws.deps.key !== null ? path.posix.join('deps', ws.deps.key, 'node_modules') : null;
      containerId = await createContainer(
        this.#docker,
        `${this.#config.namePrefix}-${ws.id}-${vid}`,
        verifySpec({
          image: this.#config.verifyImage,
          instance: this.#config.instance,
          id: `verify-${vid}`,
          volume: this.#volume,
          copyRel,
          copyReadOnly: true,
          depsRel,
          typecheckRel: scriptRel,
          command: ['node', `${TYPECHECK_SCRIPT_MOUNT}/${TYPECHECK_SCRIPT_FILE}`],
          memoryBytes: this.#config.agentMemoryBytes,
          pidsLimit: this.#config.agentPidsLimit,
          nanoCpus: this.#config.cpus.verify,
        }),
      );
      await startContainer(this.#docker, containerId);
      let timedOut = false;
      let code: number | null = null;
      const timeout = AbortSignal.timeout(left * 1000);
      try {
        code = await waitContainer(this.#docker, containerId, timeout);
      } catch (err) {
        if (!timeout.aborted) throw err;
        timedOut = true;
        await stopContainer(this.#docker, containerId, 2).catch(() => undefined);
      }
      const stdout = timedOut ? '' : await containerStdout(this.#docker, containerId, TYPECHECK_STDOUT_MAX_BYTES);
      const outcome = readTypecheck(code, timedOut, stdout, key);
      this.#log('typecheck_done', {
        workspace_id: ws.id,
        exit_code: code,
        timed_out: timedOut,
        duration_ms: Date.now() - started,
        ...(outcome.kind === 'checked' ? { errors: outcome.report.errors, own: outcome.report.own } : { error: outcome.error }),
      });
      return outcome;
    } catch {
      return { kind: 'unavailable', error: 'failed' };
    } finally {
      if (containerId !== null) await removeContainer(this.#docker, containerId).catch(() => undefined);
      await this.#remove(this.#abs(scriptRel)).catch(() => undefined);
      if (!slotHeld) this.#verifySlots.release();
    }
  }

  async #verify(ws: WorkspaceRecord, vid: string, req: VerifyRequest, at?: { commit: string; nonce: string }): Promise<VerifyResult & { stdout?: string | null }> {
    const id = ws.id;
    const copyRel = this.#rel(id, 'verify', vid);
    const copy = this.#abs(copyRel);
    const head = at === undefined ? ws.head_sha : at.commit;
    await this.#withLock(id, async () => {
      await fs.mkdir(path.dirname(copy), { recursive: true });
      await cloneReachable(this.#abs(this.#rel(id, 'base')), copy);
    });
    let containerId: string | null = null;
    const started = Date.now();
    // The directory that holds the nonce until the reporter takes it, and the one that holds the reporter, outside the copy.
    const nonceRel = at === undefined ? undefined : this.#rel(id, 'verify', vid + '-nonce');
    const reporterRel = at === undefined ? undefined : this.#rel(id, 'verify', vid + '-reporter');
    try {
      if (at !== undefined && nonceRel !== undefined && reporterRel !== undefined) {
        // The runner and the container run as the same user. The reporter reads the nonce and removes it, so the directory
        // is writable, and it is watched with the copy under one cap, so a write to it cannot fill the disk.
        await fs.mkdir(this.#abs(nonceRel), { recursive: false, mode: 0o700 });
        await fs.writeFile(path.join(this.#abs(nonceRel), TESTS_NONCE_FILE), at.nonce + '\n', { flag: 'wx', mode: 0o400 });
        await fs.mkdir(this.#abs(reporterRel), { recursive: false });
        await fs.writeFile(path.join(this.#abs(reporterRel), TESTS_REPORTER_FILE), testsReporter(`${NONCE_MOUNT}/${TESTS_NONCE_FILE}`), { flag: 'wx', mode: 0o444 });
      }
      await git(['checkout', '-q', '-f', '--detach', head], { cwd: copy });
      await git(['remote', 'remove', 'origin'], { cwd: copy });
      const depsRel = ws.deps.status === 'ready' && ws.deps.key !== null ? path.posix.join('deps', ws.deps.key, 'node_modules') : null;
      if (depsRel !== null) {
        const nm = await fs.lstat(path.join(copy, 'node_modules')).catch(() => null);
        if (nm === null) await fs.mkdir(path.join(copy, 'node_modules'));
        else if (!nm.isDirectory()) throw new RunnerError(409, 'node_modules in the repository is not a directory');
        await alignLockfileTime(copy, this.#abs(path.posix.join('deps', ws.deps.key ?? '')), ws.deps.key ?? '');
      }
      containerId = await createContainer(
        this.#docker,
        `${this.#config.namePrefix}-${id}-${vid}`,
        verifySpec({
          image: this.#config.verifyImage,
          instance: this.#config.instance,
          id: `verify-${vid}`,
          volume: this.#volume,
          copyRel,
          depsRel,
          ...(nonceRel === undefined || reporterRel === undefined ? {} : { nonceRel, reporterRel }),
          command: req.command,
          memoryBytes: this.#config.agentMemoryBytes,
          pidsLimit: this.#config.agentPidsLimit,
          nanoCpus: this.#config.cpus.verify,
        }),
      );
      await startContainer(this.#docker, containerId);
      let timedOut = false;
      let code: number | null = null;
      const timeout = AbortSignal.timeout(req.timeout_s * 1000);
      const full = new AbortController();
      const name = containerId;
      const disk = watchDisk(verifyDiskDirs(copy, nonceRel === undefined ? undefined : this.#abs(nonceRel)), this.#diskLimits(), () => {
        full.abort();
        void stopContainer(this.#docker, name, 2).catch(() => undefined);
      });
      try {
        code = await waitContainer(this.#docker, containerId, AbortSignal.any([timeout, full.signal]));
      } catch (err) {
        if (!timeout.aborted && !full.signal.aborted) throw err;
        timedOut = timeout.aborted;
        await stopContainer(this.#docker, containerId, 2).catch(() => undefined);
        code = (await inspectContainer(this.#docker, containerId))?.State.ExitCode ?? null;
      } finally {
        disk.stop();
      }
      const limit = this.#config.verifyOutputBytes;
      const raw = await containerOutput(this.#docker, containerId, limit + 1);
      const duration = Date.now() - started;
      this.#log('verify_done', { workspace_id: id, exit_code: code, timed_out: timedOut, disk_limit: disk.reason, duration_ms: duration });
      // The standard output of a run of the suite, which holds its report, read whole up to the cap or not at all.
      const stdout = at === undefined ? undefined : await containerStdout(this.#docker, containerId, TESTS_STDOUT_MAX_BYTES);
      return {
        ...(stdout === undefined ? {} : { stdout }),
        exit_code: code,
        timed_out: timedOut,
        ...(disk.exceeded ? { cause: 'disk_limit' as const } : {}),
        duration_ms: duration,
        head_sha: head,
        output: raw.length > limit ? raw.slice(raw.length - limit) : raw,
        output_truncated: Buffer.byteLength(raw) > limit,
      };
    } finally {
      if (containerId !== null) await removeContainer(this.#docker, containerId).catch(() => undefined);
      await this.#remove(copy);
      if (nonceRel !== undefined) await this.#remove(this.#abs(nonceRel));
      if (reporterRel !== undefined) await this.#remove(this.#abs(reporterRel));
    }
  }

  // ------------------------------------------------------------ push and tag

  /**
   * The checks before a push or a tag, made under the workspace lock, so
   * that no run can move the head between them and the push. The caller's
   * expect_sha comes first: nothing reaches the remote unless the head is
   * the commit the caller verified.
   */
  #pushable(ws: WorkspaceRecord, expectSha: string): void {
    if (ws.merge?.status === 'conflict') throw new RunnerError(409, MERGE_UNSETTLED, 'merge_unsettled');
    if (ws.head_sha !== expectSha) throw new RunnerError(409, 'the workspace head is not the expected commit');
    if (ws.active_run !== null) throw new RunnerError(409, 'a run is in progress on this workspace');
    if (ws.head_sha === ws.base_sha) throw new RunnerError(409, 'no commits have been applied to this workspace');
    const last = ws.last_inspection;
    if (last?.head_sha !== ws.head_sha) throw new RunnerError(409, 'the branch head has not been inspected');
    if (last.findings.length > 0) throw new RunnerError(409, `the last inspection has ${String(last.findings.length)} finding(s)`);
  }

  async #remoteRef(repo: string, ref: string, token: Secret): Promise<string | null> {
    const out = await git(['ls-remote', '--', 'origin', ref], { cwd: repo, auth: this.#auth(token), timeoutMs: 120_000 });
    const line = out.split('\n').find((l) => l.endsWith(`\t${ref}`));
    return line === undefined ? null : (line.split('\t')[0] ?? null);
  }

  async #remoteDefaultBranch(repo: string, token: Secret): Promise<string | null> {
    const out = await git(['ls-remote', '--symref', '--', 'origin', 'HEAD'], { cwd: repo, auth: this.#auth(token), timeoutMs: 120_000 });
    const m = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(out);
    return m?.[1] ?? null;
  }

  async push(id: string, req: PushRequest, token: Secret): Promise<{ branch: string; sha: string; created: boolean; forced: boolean }> {
    const ws = this.workspace(id);
    if (!this.#config.branchPattern.test(req.branch)) throw new RunnerError(403, 'the branch name does not match the allowed pattern');
    if (req.branch === ws.default_branch) throw new RunnerError(403, 'the default branch is never pushed');
    if (compileTerms(ws.identity_terms).lineHits(req.branch).length > 0) throw new RunnerError(403, 'the branch name contains an identity term');
    if (hasUnusualLetter(req.branch)) throw new RunnerError(403, 'the branch name holds a letter outside the allowed set');
    return this.#withLock(id, async () => {
      this.#pushable(this.workspace(id), req.expect_sha);
      const repo = this.#abs(this.#rel(id, 'base'));
      const ref = `refs/heads/${req.branch}`;
      try {
        const remoteDefault = await this.#remoteDefaultBranch(repo, token);
        if (remoteDefault === req.branch) throw new RunnerError(403, 'the default branch is never pushed');
        const existing = await this.#remoteRef(repo, ref, token);
        const sha = ws.head_sha;
        let forced = false;
        const args = ['push', '--porcelain', '--no-verify', '--no-follow-tags'];
        if (existing !== null && existing !== sha) {
          const ours = ws.created_branches.includes(req.branch);
          let fastForward = false;
          try {
            await git(['merge-base', '--is-ancestor', existing, sha], { cwd: repo });
            fastForward = true;
          } catch {
            fastForward = false;
          }
          if (!fastForward) {
            // A branch with a merge in it only moves forward: the remote may hold commits the merge never saw.
            if (ws.merge !== undefined) throw new RunnerError(409, 'the remote branch has diverged, and a workspace made with a merge never forces a push', 'merge_not_fast_forward');
            if (!req.force) throw new RunnerError(409, 'the remote branch has diverged and force was not asked for');
            if (!ours) throw new RunnerError(403, 'force push is refused for a branch this workspace did not create');
            args.push(`--force-with-lease=${ref}:${existing}`);
            forced = true;
          }
        }
        args.push('--', 'origin', `${sha}:${ref}`);
        await git(args, { cwd: repo, auth: this.#auth(token), timeoutMs: 600_000 });
        const created = existing === null;
        if (created && !ws.created_branches.includes(req.branch)) ws.created_branches.push(req.branch);
        ws.pushes.push({ branch: req.branch, sha, at: now() });
        await this.#store.saveWorkspace(ws);
        this.#log('pushed', { workspace_id: id, sha, created, forced });
        return { branch: req.branch, sha, created, forced };
      } catch (err) {
        if (err instanceof RunnerError) throw err;
        // Nothing was recorded before the push, so the same request can follow.
        const failure = remoteFailure(err, 'push failed');
        this.#log('push_failed', { workspace_id: id, status: failure.status, ...(failure.status === 401 ? { auth_refused: true } : {}) });
        throw failure;
      }
    });
  }

  async tag(id: string, req: TagRequest, token: Secret): Promise<{ tag: string; sha: string }> {
    const ws = this.workspace(id);
    const tag = req.tag;
    if (!this.#config.tagPattern.test(tag)) throw new RunnerError(403, 'the tag name does not match the allowed pattern');
    return this.#withLock(id, async () => {
      this.#pushable(this.workspace(id), req.expect_sha);
      const repo = this.#abs(this.#rel(id, 'base'));
      const ref = `refs/tags/${tag}`;
      const sha = ws.head_sha;
      try {
        const existing = await this.#remoteRef(repo, ref, token);
        if (existing !== null) {
          if (existing === sha) return { tag, sha };
          throw new RunnerError(409, 'the tag exists and points elsewhere, and tags are never moved');
        }
        await git(['tag', '-f', tag, sha], { cwd: repo });
        // No + in the refspec and no --force: the remote refuses to move a tag that appeared meanwhile.
        await git(['push', '--porcelain', '--no-verify', '--', 'origin', `${ref}:${ref}`], { cwd: repo, auth: this.#auth(token), timeoutMs: 600_000 });
        ws.tags.push({ tag, sha, at: now() });
        await this.#store.saveWorkspace(ws);
        this.#log('tagged', { workspace_id: id, sha });
        return { tag, sha };
      } catch (err) {
        if (err instanceof RunnerError) throw err;
        // The local tag goes too, so the clean clone is as it was before the request.
        await git(['tag', '-d', tag], { cwd: repo }).catch(() => undefined);
        const failure = remoteFailure(err, 'tag push failed');
        this.#log('tag_failed', { workspace_id: id, status: failure.status, ...(failure.status === 401 ? { auth_refused: true } : {}) });
        throw failure;
      }
    });
  }

  // ------------------------------------------------------------ runs

  run(id: string): RunRecord {
    const run = this.#store.runs.get(id);
    if (run === undefined) throw new RunnerError(404, 'no such run');
    return run;
  }

  async transcript(id: string): Promise<Buffer | null> {
    const run = this.run(id);
    return readUntrusted(this.#abs(this.#rel(run.workspace_id, 'runs', run.id, 'out', 'transcript.jsonl')), MAX_TRANSCRIPT_BYTES);
  }

  /**
   * Starts a run under the reservation it names, or refuses. The ledger is
   * asked before anything is created: the reservation must be held, for the
   * provider of the run's upstream host, and no run may have been started
   * under it before, here or before a restart. The amount held is the cost
   * cap. A request's own cost cap is refused when it is parsed. The ledger
   * is asked once more, once the run has its slot and just before its proxy
   * is armed (#confirmAgain). Before all that, the model must be in the
   * runner's table of models, and the run is armed with, for each price, the
   * larger of the request's figure and the table's (armPrices).
   */
  async startRun(wsId: string, req: RunRequest, key: Secret): Promise<string> {
    this.workspace(wsId);
    // The model must be in the table baked into the image, at the run's upstream host, and the
    // proxy counts at no less than the table's prices. Checked before the ledger is asked, so the ref stays free.
    const model = this.#models.modelFor(req);
    if (model === undefined) throw new RunnerError(400, MODEL_NOT_IN_TABLE, 'model_not_in_table');
    // Checked before the ledger is asked as well, so the ref stays free.
    termsInForce(this.workspace(wsId), req);
    reviewHeadInForce(this.workspace(wsId), req);
    const priced: RunRequest = { ...req, ...armPrices(req, model) };
    const ref = req.reservation_ref;
    // Checked and marked with no await between, so a second request with the ref waits for nothing and is refused.
    if (this.#startingRefs.has(ref) || this.#refUsed(ref)) throw refusal('reservation_used');
    this.#startingRefs.add(ref);
    try {
      const provider = this.#config.upstreamProviders.get(req.upstream_host);
      // loadConfig refuses an allowed host without a provider, so this is a fault of the runner and not of the request.
      if (provider === undefined) throw new RunnerError(500, 'the upstream host has no provider in RUNNER_UPSTREAM_PROVIDERS');
      const held = await this.#reservations.read(ref);
      if (held.kind === 'unavailable') this.#log('reservation_unconfirmed', { workspace_id: wsId, detail: held.detail });
      const cap = capUnder(held, provider);
      // The same lock as deleteWorkspace, and the checks again once it is held.
      return await this.#withLock(wsId, () => this.#startRun(this.workspace(wsId), priced, key, { ref, provider, cap }));
    } finally {
      this.#startingRefs.delete(ref);
    }
  }

  /**
   * Applies a prepared change to the workspace head in place of a writer's
   * run (D-157), and returns the id of the run that records it. Nothing is
   * sent to a model, no container is started and no reservation is asked
   * for, since nothing is spent. The change is read from the folder of
   * prepared changes, which no container sees, by a name the request gives,
   * and it goes through the very step a writer's patches go through, with the
   * author, the rules and the identity terms of the request. The run is
   * recorded with the role prepared, a cost of nothing and no request sent,
   * so that the workflow reads it as it reads a writer's run. A change that
   * does not apply, or changes nothing, leaves the head where it was.
   */
  async applyPrepared(wsId: string, req: PreparedChangeRequest): Promise<string> {
    const dir = this.#config.preparedDir;
    if (dir === null) throw new RunnerError(404, 'no folder of prepared changes is configured', 'prepared_changes_off');
    this.workspace(wsId);
    let mbox: Buffer | null;
    try {
      mbox = await readUntrusted(path.join(dir, `${req.change}.patch`), MAX_PATCH_BYTES);
    } catch (err) {
      if (err instanceof UnsafeFileError) throw new RunnerError(400, 'the prepared change is not a regular file within the limit', 'prepared_change_unsafe');
      throw err;
    }
    if (mbox === null) throw new RunnerError(404, 'no prepared change has that name', 'prepared_change_missing');
    const text = mbox;
    return this.#withLock(wsId, async () => {
      const ws = this.workspace(wsId);
      if (ws.active_run !== null) throw new RunnerError(409, 'a run is already in progress on this workspace');
      if (ws.merge?.status === 'conflict') throw new RunnerError(409, 'the workspace\'s merge is in conflict', 'merge_in_conflict');
      const settledWith = ws.merge?.terms_digest ?? null;
      if (settledWith !== null && termsDigest(req.identity_terms) !== settledWith) throw new RunnerError(409, IDENTITY_TERMS_CHANGED, 'identity_terms_changed');
      const id = newId('r');
      const run: RunRecord = {
        id,
        workspace_id: wsId,
        role: PREPARED_ROLE,
        model: '',
        status: 'queued',
        error: null,
        created_at: now(),
        caps: { cost_usd: 0, requests: 0, max_in_flight: 0, wall_clock_s: 0, max_turns: 0 },
        policy: req.policy,
        git_author: req.git_author,
        start_sha: ws.head_sha,
        head_sha: null,
        branch: null,
        applied: false,
        timings: { queued_at: now() },
        exit: null,
        result: null,
        usage: structuredClone(NOTHING_SENT),
        cost_usd: '0',
        export: null,
        commits: [],
        files: [],
        stats: null,
        findings: [],
        summary_findings: [],
      };
      ws.active_run = id;
      ws.runs.push(id);
      await this.#store.saveRun(run);
      await this.#store.saveWorkspace(ws);
      // Counted as active while it applies, so that /healthz shows it and stop-all stops it and waits for it.
      let finished: () => void = () => undefined;
      const active: ActiveRun = { cancel: new AbortController(), done: new Promise<void>((resolve) => { finished = resolve; }) };
      this.#active.set(id, active);
      const started = Date.now();
      try {
        await this.#setStatus(run, 'running');
        await this.#setStatus(run, 'exporting');
        // The terms of the last run are the ones the push checks the branch name against.
        ws.identity_terms = req.identity_terms;
        const change = { mbox: text, author: req.git_author, policy: req.policy, identity: compileTerms(req.identity_terms), terms: req.identity_terms };
        await this.#applyChange(run, ws, change, [], active.cancel.signal);
        if (active.cancel.signal.aborted) throw new Error('stopped by stop-all');
        run.timings['duration_ms'] = Date.now() - started;
        await this.#setStatus(run, 'done');
        this.#log('prepared_change_applied', { run_id: id, workspace_id: wsId, applied: run.applied, findings: run.findings.length, duration_ms: Date.now() - started });
      } catch (err) {
        run.error = short(err);
        run.timings['duration_ms'] = Date.now() - started;
        if (isActive(run.status)) await this.#setStatus(run, 'failed').catch(() => undefined);
        this.#log('run_failed', { run_id: id, workspace_id: wsId, reason: active.cancel.signal.aborted ? 'stopped' : 'error', duration_ms: Date.now() - started });
      } finally {
        ws.active_run = null;
        await this.#store.saveWorkspace(ws).catch(() => undefined);
        this.#active.delete(id);
        finished();
      }
      return id;
    });
  }

  /**
   * What the runner knows of the run started under a ledger ref, for the
   * workflow that settles what a failed execution left held (D-143). Run
   * records outlive their workspace and a restart, so `run` null with
   * `starting` false means that no run was started under the ref. A run is
   * given with what its proxy metered: the cost and the forwarded requests,
   * and the sum of the four counts of requests whose cost the proxy may not
   * hold, or null when any of them is missing. Nothing else of the run.
   */
  reservationRun(ref: string): ReservationRun {
    let found: RunRecord | undefined;
    for (const run of this.#store.runs.values()) if (run.reservation_ref === ref) found = run;
    if (found === undefined) return { ref, starting: this.#startingRefs.has(ref), run: null };
    const usage = found.usage !== null && typeof found.usage === 'object' ? (found.usage as { requests?: unknown }) : {};
    const requests = usage.requests !== null && typeof usage.requests === 'object' ? (usage.requests as Record<string, unknown>) : undefined;
    const count = (k: string): number | null => {
      const v = requests?.[k];
      return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
    };
    const counts = ['in_flight', 'upstream_failures', 'unmetered_success_responses', 'incomplete_streams'].map(count);
    const unmetered = counts.some((c) => c === null) ? null : counts.reduce<number>((a, c) => a + (c ?? 0), 0);
    return {
      ref,
      starting: false,
      run: {
        id: found.id,
        status: found.status,
        finished: isFinal(found.status),
        cost_usd: found.cost_usd,
        requests_forwarded: count('forwarded'),
        requests_unmetered: unmetered,
      },
    };
  }

  /**
   * Whether a run was started under the ref, or a stream recorded under it. Run records outlive their workspace and a
   * restart, and the refs of recordings are kept in memory since the runner started (D-140).
   */
  #refUsed(ref: string): boolean {
    if (this.#recordingRefs.has(ref)) return true;
    for (const run of this.#store.runs.values()) if (run.reservation_ref === ref) return true;
    return false;
  }

  /**
   * The second read of the run's reservation, once the run has its slot and
   * just before its proxy is armed. A run can wait in the queue for as long
   * as the run before it takes, and its reservation may be settled, released
   * or lowered meanwhile, or the loop stopped. The same checks as at the
   * start apply, and the run is capped at the smaller of the two amounts.
   * When they fail, the run records the refusal's code as its cause, with
   * nothing sent and nothing spent, and the error ends it before the key
   * reaches the proxy and before any writer is made.
   */
  async #confirmAgain(run: RunRecord, wsId: string): Promise<void> {
    try {
      // Set by #startRun on every run it makes.
      if (run.reservation_ref === undefined || run.provider === undefined) throw refusal('ledger_unavailable');
      const held = await this.#reservations.read(run.reservation_ref);
      if (held.kind === 'unavailable') this.#log('reservation_unconfirmed', { run_id: run.id, workspace_id: wsId, detail: held.detail });
      const cap = capUnder(held, run.provider);
      if (cap < run.caps.cost_usd) {
        run.caps.cost_usd = cap;
        await this.#store.saveRun(run);
      }
    } catch (err) {
      if (err instanceof RunnerError && err.code !== undefined) {
        run.cause = err.code;
        run.usage = structuredClone(NOTHING_SENT);
        run.cost_usd = '0';
        this.#log('reservation_refused_at_second_read', { run_id: run.id, workspace_id: wsId, code: err.code });
      }
      throw err;
    }
  }

  async #startRun(ws: WorkspaceRecord, req: RunRequest, key: Secret, under: { ref: string; provider: string; cap: number }): Promise<string> {
    const wsId = ws.id;
    if (ws.active_run !== null) throw new RunnerError(409, 'a run is already in progress on this workspace');
    termsInForce(ws, req);
    reviewHeadInForce(ws, req);
    const id = newId('r');
    const run: RunRecord = {
      id,
      workspace_id: wsId,
      role: req.role,
      model: req.model,
      status: 'queued',
      error: null,
      created_at: now(),
      reservation_ref: under.ref,
      provider: under.provider,
      // The cap last, so that nothing in the request's caps can stand in for it.
      caps: { ...req.caps, cost_usd: under.cap },
      policy: req.policy,
      git_author: req.git_author,
      start_sha: startOf(ws),
      ...(ws.merge?.status === 'conflict' ? { settles: true } : {}),
      head_sha: null,
      branch: null,
      applied: false,
      timings: { queued_at: now() },
      exit: null,
      result: null,
      usage: null,
      cost_usd: null,
      export: null,
      commits: [],
      files: [],
      stats: null,
      findings: [],
      summary_findings: [],
    };
    ws.active_run = id;
    ws.runs.push(id);
    await this.#store.saveRun(run);
    await this.#store.saveWorkspace(ws);
    const active: ActiveRun = { cancel: new AbortController(), done: Promise.resolve() };
    this.#active.set(id, active);
    this.#log('run_queued', { run_id: id, workspace_id: wsId, role: req.role, slots_free: this.#slots.free });
    active.done = this.#execute(run, ws, req, key, active);
    return id;
  }

  /**
   * Records the skill set of the commit the work copy was made at, from the
   * clean clone (D-087). A failure to read it is recorded as null and does
   * not stop the run.
   */
  async #recordSkills(run: RunRecord, ws: WorkspaceRecord): Promise<void> {
    try {
      run.skills = await skillSetAt(path.join(this.#abs(this.#rel(ws.id)), 'base'), run.start_sha);
    } catch {
      run.skills = null;
      this.#log('skills_unread', { run_id: run.id, workspace_id: ws.id });
    }
    await this.#store.saveRun(run);
  }

  async #setStatus(run: RunRecord, to: RunStatus): Promise<void> {
    run.status = move(run.status, to);
    run.timings[`${to}_at`] = now();
    await this.#store.saveRun(run);
  }

  async #execute(run: RunRecord, ws: WorkspaceRecord, req: RunRequest, key: Secret, active: ActiveRun): Promise<void> {
    const signal = active.cancel.signal;
    let slot = false;
    const started = Date.now();
    try {
      await this.#slots.acquire(run.id);
      slot = true;
      if (signal.aborted) throw new Error('stopped');
      await this.#setStatus(run, 'running');
      // The work copy may hold what a previous agent left. Start clean.
      run.start_sha = startOf(ws);
      if (req.review === undefined) {
        await this.#withLock(ws.id, () => this.#recreateWork(ws));
        await this.#recordSkills(run, ws);
        await this.#runAgent(run, ws, req, key, signal);
        key.forget();
        if (signal.aborted) throw new Error('stopped');
        await this.#setStatus(run, 'exporting');
        // stop-all is checked under the lock before the head moves. Once it
        // has moved, the run is finished and is recorded as done.
        await this.#exportAndApply(run, ws, req, signal);
      } else {
        const review = await this.#withLock(ws.id, () => this.#prepareReview(run, ws, req));
        await this.#runAgent(run, ws, req, key, signal, review);
        key.forget();
        if (signal.aborted) throw new Error('stopped');
        await this.#setStatus(run, 'exporting');
        await this.#readVerdict(run, ws, req);
      }
      run.timings['duration_ms'] = Date.now() - started;
      await this.#setStatus(run, 'done');
      this.#log('run_done', {
        run_id: run.id,
        workspace_id: ws.id,
        commits: run.stats?.commits ?? 0,
        findings: run.findings.length,
        applied: run.applied,
        timed_out: run.exit?.timed_out ?? false,
        duration_ms: Date.now() - started,
      });
    } catch (err) {
      key.forget();
      if (isActive(run.status)) {
        run.error = signal.aborted ? 'stopped by stop-all' : short(err);
        run.timings['duration_ms'] = Date.now() - started;
        await this.#setStatus(run, 'failed').catch(() => undefined);
        this.#log('run_failed', { run_id: run.id, workspace_id: ws.id, reason: signal.aborted ? 'stopped' : 'error', duration_ms: Date.now() - started });
      }
    } finally {
      if (slot) this.#slots.release();
      await this.#withLock(ws.id, () => this.#cleanRun(ws, run)).catch(() => undefined);
      this.#active.delete(run.id);
      ws.active_run = null;
      await this.#store.saveWorkspace(ws).catch(() => undefined);
    }
  }

  /**
   * A run has reached a final state: its export and its task go, its out
   * directory keeps only the transcript, cut to the configured size, and the
   * sanitised result, and the work copy goes, since the next run makes a
   * fresh one.
   */
  async #cleanRun(ws: WorkspaceRecord, run: RunRecord): Promise<void> {
    const runRel = this.#rel(ws.id, 'runs', run.id);
    // A review's copy goes whole, with anything the agent may have written in it.
    const review = run.role === REVIEWER_ROLE ? [this.#rel(ws.id, 'review'), path.posix.join(runRel, 'material'), path.posix.join(runRel, 'skills')] : [];
    await this.#cleanRunFiles(run, [this.#rel(ws.id, 'work'), ...review]);
  }

  /**
   * Makes the review's copy, its material and the skills of the default branch, and
   * scans what the reviewer will read. A hit ends the run with its findings
   * and nothing sent, as a refusal of the ledger does. Run under the
   * workspace's lock, since it reads the clean clone.
   */
  async #prepareReview(run: RunRecord, ws: WorkspaceRecord, req: RunRequest): Promise<PreparedReview> {
    const review = req.review;
    if (review === undefined) throw new Error('not a review');
    const runRel = this.#rel(ws.id, 'runs', run.id);
    const prepared: PreparedReview = {
      copyRel: this.#rel(ws.id, 'review'),
      materialRel: path.posix.join(runRel, 'material'),
      skillsRel: path.posix.join(runRel, 'skills'),
      changedPaths: [],
    };
    const clean = path.join(this.#abs(this.#rel(ws.id)), 'base');
    const ended = async (err: ReviewError): Promise<never> => {
      run.cause = err.code;
      run.findings = err.findings;
      run.usage = structuredClone(NOTHING_SENT);
      run.cost_usd = '0';
      await this.#store.saveRun(run);
      this.#log('review_refused', { run_id: run.id, workspace_id: ws.id, code: err.code, findings: err.findings.length });
      throw err;
    };
    try {
      // The head may have moved between the request and the slot.
      if (startOf(ws) !== review.head_sha || ws.merge?.status === 'conflict') throw new ReviewError('review_head_moved');
      const bases = await recordedBases(clean, review.head_sha, {
        base_sha: ws.base_sha,
        inspect_from: inspectFrom(ws),
        merged_default: ws.merge !== undefined && ws.merge.status !== 'up_to_date' ? ws.merge.default_sha : null,
        default_branch: ws.default_branch,
      });
      if (!bases.includes(review.base_sha)) throw new ReviewError('review_base_not_recorded');
      await this.#remove(this.#abs(prepared.copyRel));
      await makeReviewCopy(clean, this.#abs(prepared.copyRel), review);
      const scan = await scanReview(this.#abs(prepared.copyRel), review, req.identity_terms, req.policy, this.#config.maxFileBytes);
      if (scan.findings.length > 0) throw new ReviewError('review_material_named', scan.findings);
      if (scan.unscanned.length > 0) throw new ReviewError('review_file_unscanned', scan.unscanned);
      prepared.changedPaths = scan.changed_paths;
      run.stats = scan.stats;
      await writeMaterial(this.#abs(prepared.materialRel), review.material);
      // What the reviewer may load: the skills of the default branch's head as the clean clone fetched it, a commit
      // neither the request nor the change chooses. Without a default branch it gets none.
      const skillsFrom = await defaultHead(clean, ws.default_branch);
      await fs.mkdir(this.#abs(prepared.skillsRel), { recursive: true, mode: 0o755 });
      if (skillsFrom !== null) await writeSkillsAt(clean, skillsFrom, this.#abs(prepared.skillsRel));
      run.skills = skillsFrom === null ? null : await skillSetAt(clean, skillsFrom).catch(() => null);
      run.review = { base_sha: review.base_sha, head_sha: review.head_sha, tests_tag: review.tests_tag ?? null, material: Object.keys(review.material).sort(), changed_paths: scan.changed_paths.length };
      await this.#store.saveRun(run);
      return prepared;
    } catch (err) {
      if (err instanceof ReviewError) return ended(err);
      throw err;
    }
  }

  /** The reviewer's word: its result, and the hits in its final message, which the workflow reads with the verdict. Nothing is applied. */
  async #readVerdict(run: RunRecord, ws: WorkspaceRecord, req: RunRequest): Promise<void> {
    const outDir = this.#abs(path.posix.join(this.#rel(ws.id, 'runs', run.id), 'out'));
    run.result = await readRunResult(path.join(outDir, 'result.json'));
    const message = (run.result as { final_message?: unknown } | null)?.final_message;
    run.verdict_findings = verdictFindings(req.identity_terms, typeof message === 'string' ? message : null);
    run.timings['exported_at'] = now();
    await this.#store.saveRun(run);
  }

  /**
   * Removes the export and the task, keeps what keepRunOutput keeps, records
   * any cut of the transcript in the run, and removes the other paths given.
   * Each removal is tried whatever became of the others. What could not be
   * removed is logged and recorded in the run as files_remain.
   */
  async #cleanRunFiles(run: RunRecord, more: readonly string[] = []): Promise<void> {
    const runRel = this.#rel(run.workspace_id, 'runs', run.id);
    const runDir = this.#abs(runRel);
    const remain: string[] = [];
    const reasons = new Set<string>();
    const attempt = async (rel: string, removal: () => Promise<void>): Promise<void> => {
      try {
        await removal();
      } catch (err) {
        remain.push(rel);
        const message = err instanceof Error ? err.message : '';
        // not_ended: the removal gave up on a tool that had not ended after it was killed.
        reasons.add(/had not ended/.test(message) ? 'not_ended' : /took longer/.test(message) ? 'time_limit' : 'failed');
      }
    };
    await attempt(path.posix.join(runRel, 'export'), () => this.#remove(path.join(runDir, 'export')));
    await attempt(path.posix.join(runRel, 'task'), () => this.#remove(path.join(runDir, 'task')));
    const outDir = path.join(runDir, 'out');
    const outRel = path.posix.join(runRel, 'out');
    // The output directory is kept, so each entry that could not be removed is reported by itself, and the rest are still removed.
    await attempt(outRel, async () => {
      const cut = await keepRunOutput(outDir, this.#config.keptTranscriptBytes, (entry) =>
        attempt(path.posix.join(outRel, path.basename(entry)), () => removeTreeUnder(entry, outDir, { timeoutMs: this.#config.removeTimeoutMs })),
      );
      run.transcript_truncated = cut.truncated;
      run.transcript_kept_bytes = cut.kept_bytes;
    });
    for (const rel of more) await attempt(rel, () => this.#remove(this.#abs(rel)));
    // Only a path that is still there once every attempt has ended is reported.
    const left: string[] = [];
    for (const rel of remain) if ((await fs.lstat(this.#abs(rel)).catch(() => null)) !== null) left.push(rel);
    if (left.length > 0) {
      run.files_remain = left;
      this.#log('run_files_remain', { run_id: run.id, workspace_id: run.workspace_id, paths: left, reason: [...reasons].join(',') });
    }
    await this.#store.saveRun(run);
  }

  /** Removes a tree on the data volume that a run or a repository could have filled, in a child process and under a time limit. */
  #remove(target: string): Promise<void> {
    return removeTreeUnder(target, this.#config.dataDir, { timeoutMs: this.#config.removeTimeoutMs });
  }

  async #allocateProxyAddress(): Promise<string> {
    const net = await inspectNetwork(this.#docker, this.#config.outNetwork);
    const ipam = net.IPAM.Config?.[0];
    if (ipam?.Subnet === undefined || ipam.IPRange === undefined || ipam.IPRange === '') {
      throw new Error('the out network needs a subnet and an ip_range');
    }
    const taken = new Set(this.#reservedAddresses);
    for (const c of Object.values(net.Containers ?? {})) taken.add(c.IPv4Address.split('/')[0] ?? '');
    const address = pickStaticAddress(ipam.Subnet, ipam.IPRange, ipam.Gateway, taken);
    if (address === undefined) throw new Error('no free address for a proxy on the out network');
    this.#reservedAddresses.add(address);
    return address;
  }

  // ------------------------------------------------------------ recording a stream

  /**
   * Records one real response stream through the proxy (D-140). Under a
   * reservation of the kind run, as a run is, the runner starts a proxy and
   * arms it for one request to the model at the table's prices with the
   * amount held as its cost cap, asks it to keep the next response, and
   * starts a small client on the run network that sends one message with the
   * prompt. The client holds no key and the proxy puts it on. The answer is
   * the proxy's recording, its usage and the body that was sent. One at a
   * time, and each ref once.
   */
  async recordStream(req: StreamRecordingRequest, key: Secret): Promise<Record<string, unknown>> {
    const model = this.#models.modelFor(req);
    if (model === undefined) {
      key.forget();
      throw new RunnerError(400, MODEL_NOT_IN_TABLE, 'model_not_in_table');
    }
    const ref = req.reservation_ref;
    if (this.#recording) {
      key.forget();
      throw new RunnerError(409, 'a stream is being recorded already', 'recording_busy');
    }
    if (this.#startingRefs.has(ref) || this.#refUsed(ref)) {
      key.forget();
      throw refusal('reservation_used');
    }
    this.#recording = true;
    this.#recordingRefs.add(ref);
    try {
      const provider = this.#config.upstreamProviders.get(req.upstream_host);
      if (provider === undefined) throw new RunnerError(500, 'the upstream host has no provider in RUNNER_UPSTREAM_PROVIDERS');
      const cap = capUnder(await this.#reservations.read(ref), provider);
      return await this.#recordStream(req, key, armPrices({ prices: model.prices, ...(model.long_prompt === undefined ? {} : { long_prompt: model.long_prompt }) }, model), cap);
    } finally {
      key.forget();
      this.#recording = false;
    }
  }

  async #recordStream(req: StreamRecordingRequest, key: Secret, prices: ArmPrices, cap: number): Promise<Record<string, unknown>> {
    const id = newId('s');
    const prefix = `${this.#config.namePrefix}-${id}`;
    const labels = { 'agentic-lab.runner': this.#config.instance, 'agentic-lab.run': id, 'agentic-lab.kind': 'run-network' };
    const adminToken = randomBytes(32).toString('hex');
    const body = JSON.stringify({ model: req.model, max_tokens: req.max_tokens, stream: true, messages: [{ role: 'user', content: req.prompt }] });
    let networkId: string | null = null;
    let proxyId: string | null = null;
    let clientId: string | null = null;
    let address: string | null = null;
    try {
      networkId = await createNetwork(this.#docker, `${prefix}-net`, labels);
      if (!runNetworkIsolated(await inspectNetwork(this.#docker, networkId))) throw new Error('the run network has a host address on its bridge');
      address = await this.#allocateProxyAddress();
      proxyId = await createContainer(
        this.#docker,
        `${prefix}-proxy`,
        proxySpec({ image: this.#config.egressImage, instance: this.#config.instance, run: id, runNetwork: `${prefix}-net`, outNetwork: this.#config.outNetwork, outAddress: address, adminToken, upstreamHost: req.upstream_host }),
      );
      await startContainer(this.#docker, proxyId);
      let healthy = false;
      for (let i = 0; i < 100 && !healthy; i++) {
        try {
          healthy = (await this.#admin(address, adminToken, 'GET', '/healthz', undefined, 2000)).status === 200;
        } catch {
          // not listening yet
        }
        if (!healthy) await sleep(200);
      }
      if (!healthy) throw new Error('the egress proxy did not become ready');
      const priced: Record<string, unknown> = { ...prices.prices };
      if (prices.long_prompt !== undefined) priced['long_prompt'] = prices.long_prompt;
      const arm = {
        upstream: req.upstream,
        auth_header: req.auth_header,
        key: key.reveal(),
        allowed_betas: [],
        models: { [req.model]: priced },
        caps: { cost_usd: cap, requests: 1, max_in_flight: 1 },
        upstream_timeout_ms: 90_000,
      };
      const armed = await this.#admin(address, adminToken, 'POST', '/arm', arm);
      arm.key = '';
      key.forget();
      if (armed.status !== 200) throw new Error(`the egress proxy refused to arm (${String(armed.status)})`);
      const recordingArmed = await this.#admin(address, adminToken, 'POST', '/recording', { responses: 1 });
      if (recordingArmed.status !== 200) throw new Error(`the egress proxy refused to record (${String(recordingArmed.status)})`);
      clientId = await createContainer(this.#docker, `${prefix}-client`, streamClientSpec({ image: this.#config.verifyImage, instance: this.#config.instance, run: id, network: `${prefix}-net`, body }));
      await startContainer(this.#docker, clientId);
      let exit: number | null = null;
      try {
        exit = await waitContainer(this.#docker, clientId, AbortSignal.timeout(120_000));
      } catch {
        await stopContainer(this.#docker, clientId, 2).catch(() => undefined);
      }
      const recording = await this.#admin(address, adminToken, 'GET', '/recording', undefined, 10_000);
      const usage = await this.#admin(address, adminToken, 'GET', '/usage', undefined, 10_000);
      const responses = isRecord(recording.json) && Array.isArray(recording.json['responses']) ? recording.json['responses'] : [];
      const totals = isRecord(usage.json) && isRecord(usage.json['totals']) ? usage.json['totals'] : {};
      const costUsd = typeof totals['cost_usd'] === 'string' ? totals['cost_usd'] : null;
      this.#log('stream_recorded', { provider: this.#config.upstreamProviders.get(req.upstream_host) ?? null, client_exit: exit, responses: responses.length, cost_usd: costUsd });
      return {
        model: req.model,
        request: { method: 'POST', path: '/v1/messages', body: JSON.parse(body) as unknown },
        client_exit: exit,
        recording: responses[0] ?? null,
        usage: usage.status === 200 ? usage.json : null,
        cost_usd: costUsd,
      };
    } catch (err) {
      this.#log('stream_not_recorded', { message: err instanceof Error ? err.message.slice(0, 200) : 'unknown', client_started: clientId !== null });
      // Before the client was made nothing can have been sent. After, whether the request reached the provider is not
      // known, so the caller settles all it held.
      if (clientId === null) throw new RunnerError(503, 'the stream could not be recorded, and nothing was sent', 'recording_not_started');
      throw new RunnerError(503, 'the stream could not be recorded, and the request may have been sent', 'recording_failed');
    } finally {
      if (address !== null) await this.#admin(address, adminToken, 'POST', '/disarm', undefined, 10_000).catch(() => undefined);
      if (clientId !== null) await removeContainer(this.#docker, clientId).catch(() => undefined);
      if (proxyId !== null) await removeContainer(this.#docker, proxyId).catch(() => undefined);
      if (address !== null) this.#reservedAddresses.delete(address);
      if (networkId !== null) await removeNetwork(this.#docker, networkId).catch(() => undefined);
    }
  }

  async #admin(address: string, token: string, method: string, route: string, body?: unknown, timeoutMs = 10_000, stop?: AbortSignal): Promise<{ status: number; json: unknown }> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const init: RequestInit = {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      signal: stop === undefined ? timeout : AbortSignal.any([timeout, stop]),
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await fetch(`http://${address}:${String(PROXY_ADMIN_PORT)}${route}`, init);
    const text = await res.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, json };
  }

  /** Steps 1 to 3: network, proxy, agent, time cap, usage, clean-up. */
  async #runAgent(run: RunRecord, ws: WorkspaceRecord, req: RunRequest, key: Secret, signal: AbortSignal, review?: PreparedReview): Promise<void> {
    const workRel = review?.copyRel ?? this.#rel(ws.id, 'work');
    const prefix = `${this.#config.namePrefix}-${run.id}`;
    const runDirRel = this.#rel(ws.id, 'runs', run.id);
    for (const sub of ['task', 'out', 'export']) await fs.mkdir(this.#abs(path.posix.join(runDirRel, sub)), { recursive: true, mode: 0o755 });

    const task = harnessTask(req);
    // Read-only twice over: the mount is read-only, and so is the file.
    await fs.writeFile(this.#abs(path.posix.join(runDirRel, 'task', 'task.json')), `${JSON.stringify(task, null, 2)}\n`, { mode: 0o444 });

    const labels = { 'agentic-lab.runner': this.#config.instance, 'agentic-lab.run': run.id, 'agentic-lab.kind': 'run-network' };
    let networkId: string | null = null;
    let proxyId: string | null = null;
    let agentId: string | null = null;
    let address: string | null = null;
    const adminToken = randomBytes(32).toString('hex');
    try {
      networkId = await createNetwork(this.#docker, `${prefix}-net`, labels);
      if (!runNetworkIsolated(await inspectNetwork(this.#docker, networkId))) {
        throw new Error('the run network has a host address on its bridge. Docker Engine 28 or later is needed for an isolated gateway');
      }
      address = await this.#allocateProxyAddress();
      proxyId = await createContainer(
        this.#docker,
        `${prefix}-proxy`,
        proxySpec({
          image: this.#config.egressImage,
          instance: this.#config.instance,
          run: run.id,
          runNetwork: `${prefix}-net`,
          outNetwork: this.#config.outNetwork,
          outAddress: address,
          adminToken,
          upstreamHost: req.upstream_host,
        }),
      );
      await startContainer(this.#docker, proxyId);
      let healthy = false;
      for (let i = 0; i < 100 && !signal.aborted; i++) {
        try {
          if ((await this.#admin(address, adminToken, 'GET', '/healthz', undefined, 2000)).status === 200) {
            healthy = true;
            break;
          }
        } catch {
          // not listening yet
        }
        await sleep(200);
      }
      if (!healthy) throw new Error('the egress proxy did not become ready');

      await this.#confirmAgain(run, ws.id);
      if (signal.aborted) throw new Error('stopped');

      const model: Record<string, unknown> = { ...req.prices };
      if (req.long_prompt !== undefined) model['long_prompt'] = req.long_prompt;
      const arm: Record<string, unknown> = {
        upstream: req.upstream,
        auth_header: req.auth_header,
        key: key.reveal(),
        allowed_betas: req.allowed_betas,
        models: { [req.model]: model },
        // The cost cap is the smaller of what the reservation held at the start and at the second read.
        caps: { cost_usd: run.caps.cost_usd, requests: req.caps.requests, max_in_flight: req.caps.max_in_flight },
      };
      if (req.drop_system_blocks !== undefined) arm['drop_system_blocks'] = req.drop_system_blocks;
      if (req.max_structural_tokens !== undefined) arm['max_structural_tokens'] = req.max_structural_tokens;
      const armed = await this.#admin(address, adminToken, 'POST', '/arm', arm);
      arm['key'] = null;
      key.forget();
      if (armed.status !== 200) {
        // The proxy's errors name fields and never repeat values.
        const errors = (armed.json as { errors?: unknown } | null)?.errors;
        throw new Error(`the egress proxy refused to arm (${String(armed.status)})${Array.isArray(errors) ? `: ${errors.map(String).join('; ').slice(0, 400)}` : ''}`);
      }
      if (signal.aborted) throw new Error('stopped');

      const depsRel = ws.deps.status === 'ready' && ws.deps.key !== null ? path.posix.join('deps', ws.deps.key, 'node_modules') : null;
      agentId = await createContainer(
        this.#docker,
        `${prefix}-agent`,
        agentSpec({
          image: this.#config.harnessImage,
          instance: this.#config.instance,
          run: run.id,
          role: req.role,
          network: `${prefix}-net`,
          volume: this.#volume,
          workRel,
          taskRel: path.posix.join(runDirRel, 'task'),
          outRel: path.posix.join(runDirRel, 'out'),
          // A reviewer runs nothing, so it gets no dependencies.
          depsRel: review === undefined ? depsRel : null,
          ...(review === undefined ? {} : { readOnly: { [MATERIAL_MOUNT]: review.materialRel, [SKILLS_MOUNT]: review.skillsRel } }),
          memoryBytes: this.#config.agentMemoryBytes,
          pidsLimit: this.#config.agentPidsLimit,
          nanoCpus: this.#config.cpus.agent,
        }),
      );
      await startContainer(this.#docker, agentId);
      const agentStarted = Date.now();
      run.timings['agent_started_at'] = now();
      await this.#store.saveRun(run);
      this.#log('agent_started', { run_id: run.id, workspace_id: ws.id });

      let timedOut = false;
      let code: number | null = null;
      const timeout = AbortSignal.timeout(req.caps.wall_clock_s * 1000);
      // The directories the agent can write, summed every few seconds.
      const full = new AbortController();
      const agentName = agentId;
      const disk = watchDisk([this.#abs(workRel), this.#abs(path.posix.join(runDirRel, 'out'))], this.#diskLimits(), () => {
        full.abort();
        void stopContainer(this.#docker, agentName, 2).catch(() => undefined);
      });
      const planKey = req.answer_check?.kind === 'plan' ? req.answer_check.issue_key : null;
      const answers =
        req.answer_check === undefined
          ? null
          : watchAnswers({
              outDir: this.#abs(path.posix.join(runDirRel, 'out')),
              taskDir: this.#abs(path.posix.join(runDirRel, 'task')),
              // A verdict is checked against the paths the change touches, as the runner read them from the review's copy.
              spec: req.answer_check.kind === 'plan' ? req.answer_check : { ...req.answer_check, changed_paths: review?.changedPaths ?? [] },
              checker: this.#answerChecker,
              // The planner's own copy, as it stands, is type checked beside the plan, so that it is told of a type error
              // its tests have while it can still mend them (D-108). A reviewer's verdict has no tests of its own.
              ...(planKey === null ? {} : { typecheck: () => this.#typecheck(ws, newId('v'), workRel, planKey, monotonicNow() + TYPECHECK_IN_RUN_S * 1000) }),
              onCheck: (record) => {
                run.answer_checks = [...(run.answer_checks ?? []), record];
                // Saved with the rest of the run once the agent has stopped.
                this.#log('answer_checked', { run_id: run.id, n: record.n, valid: record.valid, findings: record.findings });
              },
            });
      try {
        code = await waitContainer(this.#docker, agentId, AbortSignal.any([signal, timeout, full.signal]));
      } catch (err) {
        if (signal.aborted) throw new Error('stopped', { cause: err });
        if (!timeout.aborted && !full.signal.aborted) throw err;
        timedOut = timeout.aborted;
        await stopContainer(this.#docker, agentId, full.signal.aborted ? 2 : 5);
      } finally {
        disk.stop();
        await answers?.stop();
      }
      const state = await inspectContainer(this.#docker, agentId);
      if (state !== null && code === null) code = state.State.ExitCode;
      run.exit = { code, timed_out: timedOut, oom_killed: state?.State.OOMKilled ?? false, stopped: timedOut || disk.exceeded };
      if (disk.exceeded) run.exit.cause = 'disk_limit';
      run.timings['agent_finished_at'] = now();
      run.timings['agent_ms'] = Date.now() - agentStarted;
      this.#log('agent_exited', { run_id: run.id, code, timed_out: timedOut, disk_limit: disk.reason, duration_ms: Date.now() - agentStarted });

      try {
        // A stop cuts these short: the proxy may already be gone.
        const usage = await this.#admin(address, adminToken, 'GET', '/usage', undefined, 10_000, signal);
        if (usage.status === 200) {
          run.usage = usage.json;
          const totals = (usage.json as { totals?: { cost_usd?: unknown } } | null)?.totals;
          run.cost_usd = typeof totals?.cost_usd === 'string' ? totals.cost_usd : null;
        }
      } catch {
        run.usage = null;
      }
      await this.#admin(address, adminToken, 'POST', '/disarm', undefined, 10_000, signal).catch(() => undefined);
      await this.#store.saveRun(run);
      if (run.exit.cause === 'disk_limit') throw new DiskLimitError();
    } finally {
      key.forget();
      if (agentId !== null) await removeContainer(this.#docker, agentId).catch(() => undefined);
      if (proxyId !== null) await removeContainer(this.#docker, proxyId).catch(() => undefined);
      if (address !== null) this.#reservedAddresses.delete(address);
      if (networkId !== null) await removeNetwork(this.#docker, networkId).catch(() => undefined);
    }
  }

  /** Steps 4 to 6: export in a container, apply in the clean clone, make the runner's commit, inspect. */
  async #exportAndApply(run: RunRecord, ws: WorkspaceRecord, req: RunRequest, signal: AbortSignal): Promise<void> {
    const runDirRel = this.#rel(ws.id, 'runs', run.id);
    const outDir = this.#abs(path.posix.join(runDirRel, 'out'));
    // The agent's word, kept as plain values only. See result.ts.
    run.result = await readRunResult(path.join(outDir, 'result.json'));
    const identity = compileTerms(req.identity_terms);
    // The terms of the last run are the ones the push checks the branch name against.
    ws.identity_terms = req.identity_terms;
    // The writer's hand-over summary. Hits are listed apart and do not block a push.
    const summary = summaryOf(run.result);
    run.summary_findings =
      summary === null
        ? []
        : capFindings([
            ...scanText(identity, summary).map((h) => ({ rule: 'identity_term', path: 'summary', line: h.line, term_index: h.term_index })),
            ...scanUnusualLetters(summary).map((line) => ({ rule: 'unusual_letter', path: 'summary', line })),
          ]);

    const exportRel = path.posix.join(runDirRel, 'export');
    const exportDir = this.#abs(exportRel);
    const container = await createContainer(
      this.#docker,
      `${this.#config.namePrefix}-${run.id}-export`,
      exportSpec({
        image: this.#config.harnessImage,
        instance: this.#config.instance,
        run: run.id,
        volume: this.#volume,
        workRel: this.#rel(ws.id, 'work'),
        exportRel,
        startSha: run.start_sha,
        nanoCpus: this.#config.cpus.export,
        maxPatchBytes: MAX_PATCH_BYTES,
        maxCommits: MAX_PATCHES,
      }),
    );
    let code: number;
    // The fresh repository and the patches are written into the export
    // directory, so it is watched as the writer's directories are. The
    // patches are also cut inside the script, at one byte past the limit.
    const full = new AbortController();
    const disk = watchDisk([exportDir], this.#diskLimits(), () => {
      full.abort();
      void stopContainer(this.#docker, container, 2).catch(() => undefined);
    });
    try {
      await startContainer(this.#docker, container);
      try {
        code = await waitContainer(this.#docker, container, AbortSignal.any([signal, AbortSignal.timeout(this.#config.exportTimeoutMs), full.signal]));
      } catch (err) {
        if (!full.signal.aborted) throw err;
        code = -1;
      }
    } finally {
      disk.stop();
      await removeContainer(this.#docker, container).catch(() => undefined);
    }
    run.timings['exported_at'] = now();
    const refusal = exportRefusal(code, disk.reason);
    if (refusal === 'error') throw new Error(`the export container exited with ${String(code)}`);

    // What the export container wrote is untrusted: a hostile repository
    // configuration may have run inside it. Its size is checked before
    // anything in it is read.
    const exportSize =
      refusal === null ? await measureTrees([exportDir], { maxBytes: MAX_PATCH_BYTES + 64 * 1024, maxEntries: 16, walkMs: this.#config.diskWalkMs }) : null;
    const refused =
      refusal ??
      (exportSize?.over === null || exportSize === null
        ? null
        : [
            { rule: 'export_too_large', path: '', detail: `the export directory is over the patch limit (${exportSize.over})` },
            { rule: 'patch_not_applied', path: '', detail: 'the export was refused' },
          ]);
    if (refused !== null) {
      run.findings = capFindings(refused);
      run.stats = { commits: 0, files: 0, added: 0, deleted: 0 };
      ws.last_inspection = { run_id: run.id, head_sha: ws.head_sha, findings: run.findings };
      await this.#store.saveWorkspace(ws);
      await this.#store.saveRun(run);
      return;
    }
    let hint: Record<string, unknown> = {};
    try {
      const raw = await readUntrusted(path.join(exportDir, 'export.json'), 64 * 1024);
      const parsed = raw === null ? null : (JSON.parse(raw.toString('utf8')) as unknown);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) hint = parsed as Record<string, unknown>;
    } catch {
      hint = { unreadable: true };
    }
    run.export = hint;
    const findings: Finding[] = [];
    if (hint['ancestor'] === false) findings.push({ rule: 'history_rewritten', path: '', detail: 'the agent head does not descend from the start commit' });
    if (typeof hint['merges'] === 'number' && hint['merges'] > 0) findings.push({ rule: 'merge_commit', path: '', detail: 'merge commits are not exported' });

    let names: string[] = [];
    try {
      names = (await listUntrustedFiles(path.join(exportDir, 'patches'), MAX_PATCHES)).filter((n) => /^[0-9]{4}-[A-Za-z0-9._-]*\.patch$/.test(n)).sort();
    } catch (err) {
      const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
      if (!missing) findings.push({ rule: 'export_unreadable', path: 'patches', detail: short(err) });
    }
    const texts: Buffer[] = [];
    let total = 0;
    for (const name of names) {
      const data = await readUntrusted(path.join(exportDir, 'patches', name), MAX_PATCH_BYTES);
      if (data === null) continue;
      total += data.length;
      if (total > MAX_PATCH_BYTES) throw new Error('the patches are larger than the limit');
      texts.push(data);
    }

    if (texts.length === 0) {
      if (run.settles === true) findings.push({ rule: 'merge_unsettled', path: '', detail: 'the run changed nothing, so the merge is still in conflict' });
      run.findings = capFindings(findings);
      run.stats = { commits: 0, files: 0, added: 0, deleted: 0 };
      run.no_change = true;
      if (findings.length > 0) {
        ws.last_inspection = { run_id: run.id, head_sha: ws.head_sha, findings: run.findings };
        await this.#store.saveWorkspace(ws);
      }
      await this.#store.saveRun(run);
      return;
    }

    await this.#withLock(ws.id, () =>
      this.#applyChange(run, ws, { mbox: Buffer.concat(texts), author: req.git_author, policy: req.policy, identity, terms: req.identity_terms }, findings, signal),
    );
  }

  /**
   * Applies a change, a writer's patches or a prepared change (D-157), to the
   * clean clone at the workspace head, inspects it and records the outcome on
   * the run and the workspace. Both go through this alone, so a prepared
   * change meets every check a writer's patches meet. The caller holds the
   * workspace lock.
   */
  async #applyChange(
    run: RunRecord,
    ws: WorkspaceRecord,
    change: { mbox: Buffer; author: { name: string; email: string }; policy: RunRequest['policy']; identity: ReturnType<typeof compileTerms>; terms: readonly string[] },
    findings: Finding[],
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) throw new Error('stopped');
    const merge = ws.merge;
    const settling = run.settles === true;
    // The settling commit's first parent must be the head, so that the branch only moves forward.
    if (settling && (merge?.status !== 'conflict' || merge.conflict_sha !== run.start_sha || merge.ref_sha !== ws.head_sha)) throw new Error('the merge this run was to settle is no longer in conflict');
    const back = ws.head_sha;
    // The runner's merge commit, or the run's commit that settled the merge: its message is scanned again with this run's terms.
    const mergeCommit = inspectFrom(ws) === ws.base_sha ? [] : [inspectFrom(ws)];
    const outcome = await applyPatches({
      repo: this.#abs(this.#rel(ws.id, 'base')),
      runId: run.id,
      startSha: run.start_sha,
      // A run that settles a merge is the first on its branch beyond the ref's head, and is inspected from the commit with the marks.
      baseSha: settling ? run.start_sha : inspectFrom(ws),
      carried: settling ? [] : (merge?.carried ?? []),
      rescan: settling ? [] : mergeCommit,
      restoreSha: back,
      ...(settling && merge !== undefined ? { settle: { conflicts: merge.conflicts, markerSize: merge.marker_size, parents: [merge.ref_sha, merge.default_sha] as const } } : {}),
      mbox: change.mbox,
      author: change.author,
      policy: change.policy,
      identity: change.identity,
      maxFileBytes: this.#config.maxFileBytes,
      now: new Date(),
      limits: { applyBytes: this.#config.applyMaxBytes, cloneBytes: this.#config.diskCapBytes, maxEntries: this.#config.diskMaxEntries, walkMs: this.#config.diskWalkMs },
      log: this.#log,
    });
    if (outcome.kind !== 'applied') {
      // The workspace head stays where it was, so the next run starts from it.
      run.findings = capFindings([...findings, ...outcome.findings]);
      run.stats = { commits: 0, files: 0, added: 0, deleted: 0 };
      if (outcome.kind === 'no_change') {
        run.no_change = true;
        run.agent_commits = outcome.agent_commits;
      }
      if (run.findings.length > 0) {
        ws.last_inspection = { run_id: run.id, head_sha: ws.head_sha, findings: run.findings };
        await this.#store.saveWorkspace(ws);
      }
      await this.#store.saveRun(run);
      return;
    }
    const repo = this.#abs(this.#rel(ws.id, 'base'));
    await recordApplied({
      run,
      ws,
      outcome,
      findings,
      saveRun: (r) => this.#store.saveRun(r),
      saveWorkspace: (w) => this.#store.saveWorkspace(w),
      undo: async () => {
        await git(['checkout', '-q', '-f', '--detach', back], { cwd: repo });
        await git(['branch', '-q', '-D', outcome.branch], { cwd: repo });
        await dropUnreachable(repo);
      },
      signal,
      termsDigest: termsDigest(change.terms),
    });
    if (settling) {
      // Settled: the commit with the marks goes, with everything only it reached.
      await git(['update-ref', '-d', CONFLICT_REF], { cwd: repo });
      await dropUnreachable(repo);
    }
  }

  // ------------------------------------------------------------ stop-all

  // ------------------------------------------------------------ lists of models

  /**
   * Reads one provider's list of models through a proxy of its own (D-144).
   * The proxy is started as for a run, on a run network that nothing else
   * joins, and is never armed. The runner asks it on the admin listener for
   * the list, with the key n8n sent, and the proxy puts the key on the
   * requests to the provider. What comes back is the ids alone. No reservation
   * is asked for, since a list is not billed.
   */
  async listModels(req: ModelListRequest, key: Secret): Promise<{ provider: string; ids: string[]; pages: number; dropped: number }> {
    const host = this.#models.hostOfProvider(req.provider);
    if (host === undefined || !this.#config.allowedUpstreamHosts.has(host)) {
      key.forget();
      throw new RunnerError(400, 'the runner serves no models of this provider from an allowed host', 'provider_not_served');
    }
    const id = newId('m');
    const prefix = `${this.#config.namePrefix}-${id}`;
    const labels = { 'agentic-lab.runner': this.#config.instance, 'agentic-lab.run': id, 'agentic-lab.kind': 'run-network' };
    const adminToken = randomBytes(32).toString('hex');
    let networkId: string | null = null;
    let proxyId: string | null = null;
    let address: string | null = null;
    let answer: { status: number; json: unknown };
    try {
      networkId = await createNetwork(this.#docker, `${prefix}-net`, labels);
      if (!runNetworkIsolated(await inspectNetwork(this.#docker, networkId))) {
        throw new Error('the run network has a host address on its bridge');
      }
      address = await this.#allocateProxyAddress();
      proxyId = await createContainer(
        this.#docker,
        `${prefix}-proxy`,
        proxySpec({
          image: this.#config.egressImage,
          instance: this.#config.instance,
          run: id,
          runNetwork: `${prefix}-net`,
          outNetwork: this.#config.outNetwork,
          outAddress: address,
          adminToken,
          upstreamHost: host,
        }),
      );
      await startContainer(this.#docker, proxyId);
      let healthy = false;
      for (let i = 0; i < 100 && !healthy; i++) {
        try {
          healthy = (await this.#admin(address, adminToken, 'GET', '/healthz', undefined, 2000)).status === 200;
        } catch {
          // not listening yet
        }
        if (!healthy) await sleep(200);
      }
      if (!healthy) throw new Error('the egress proxy did not become ready');
      const revealed = key.reveal();
      if (revealed === undefined) throw new Error('the key was forgotten');
      // The proxy reads up to twenty pages of twenty seconds each.
      answer = await this.#admin(address, adminToken, 'POST', '/models', { format: req.provider, upstream: `https://${host}`, key: revealed }, 450_000);
    } catch (err) {
      this.#log('models_not_listed', { provider: req.provider, reason: 'proxy', message: err instanceof Error ? err.message.slice(0, 200) : 'unknown' });
      throw new RunnerError(503, 'the proxy for the list could not be started or did not answer', 'list_proxy_failed');
    } finally {
      key.forget();
      if (address !== null) await this.#admin(address, adminToken, 'POST', '/disarm', undefined, 10_000).catch(() => undefined);
      if (proxyId !== null) await removeContainer(this.#docker, proxyId).catch(() => undefined);
      if (address !== null) this.#reservedAddresses.delete(address);
      if (networkId !== null) await removeNetwork(this.#docker, networkId).catch(() => undefined);
    }
    const body = isRecord(answer.json) ? answer.json : {};
    const ids = body['ids'];
    if (answer.status === 200 && Array.isArray(ids) && ids.every((m) => typeof m === 'string' && MODEL_ID.test(m))) {
      const pages = typeof body['pages'] === 'number' ? body['pages'] : 0;
      const dropped = typeof body['dropped'] === 'number' ? body['dropped'] : 0;
      this.#log('models_listed', { provider: req.provider, models: ids.length, pages, dropped });
      return { provider: req.provider, ids: ids as string[], pages, dropped };
    }
    // The proxy's reasons are its own words, never the provider's.
    const reason = typeof body['error'] === 'string' && /^[a-z_]{1,40}$/.test(body['error']) ? body['error'] : `answer_${String(answer.status)}`;
    const status = typeof body['status'] === 'number' && Number.isInteger(body['status']) ? body['status'] : undefined;
    this.#log('models_not_listed', { provider: req.provider, reason, status: status ?? null });
    throw new RunnerError(502, `the list of models could not be read: ${reason}${status === undefined ? '' : ` (the provider answered ${String(status)})`}`, 'list_not_read');
  }

  async stopAll(): Promise<{ runs: number; containers: number; networks: number }> {
    const runs = [...this.#active.entries()];
    for (const [id, active] of runs) {
      active.cancel.abort();
      this.#slots.cancel(id, new Error('stopped'));
    }
    const removed = await this.#removeAllResources();
    // Wait for the stopped runs to unwind, so that their workspaces are free
    // when this returns. A run stuck past the wait keeps its workspace.
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled(runs.map(([, active]) => active.done)),
      new Promise((resolve) => {
        timer = setTimeout(resolve, STOP_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    let marked = 0;
    for (const [id] of runs) {
      const run = this.#store.runs.get(id);
      if (run !== undefined && isActive(run.status)) {
        run.status = move(run.status, 'failed');
        run.error = 'stopped by stop-all';
        run.timings['failed_at'] = now();
        await this.#store.saveRun(run);
        marked += 1;
      }
    }
    this.#log('stop_all', { runs: runs.length, marked_here: marked, ...removed });
    return { runs: runs.length, ...removed };
  }

  status(): { active_runs: number; queued_runs: number; slots_free: number; verify_slots_free: number; verify_waiting: number } {
    return {
      active_runs: this.#active.size,
      queued_runs: this.#slots.waiting,
      slots_free: this.#slots.free,
      verify_slots_free: this.#verifySlots.free,
      verify_waiting: this.#verifySlots.waiting,
    };
  }
}
