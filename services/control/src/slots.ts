// The run slots (GitHub issue 174, D-152). An execution of the loop takes a
// slot here before it holds anything in the ledger, so that an execution that
// waits for its turn holds nothing, and a live execution claims its issue in
// the same step, so that two executions that start together cannot take the
// same issue. A slot is a lease of 70 minutes, the hour n8n gives an
// execution and a margin, so that an execution that stopped without giving
// its slot back frees it by itself. The leases are kept in memory and in one
// file under the data directory, and a file that cannot be read or written
// refuses every take until a person has looked: the error is on the side of
// fewer runs, never more.
//
// Every take and release checks and changes in one synchronous step, as the
// ledger does, so that two requests whose bodies finish in the same tick are
// decided one after the other.
//
// A hand-back claims its issue with a lease that holds no slot (D-154, GitHub
// issue 181), so that two executions that look at the open pull requests
// together cannot both hand one back, and a hand-back is never held up by the
// runs that hold the slots.

import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';

import { isRecord, parseJsonText } from './json.js';
import { isIssueKey } from './paths.js';

export const SLOTS_FILE = 'slots.json';
/** How long a slot is held when nobody gives it back: the hour n8n gives an execution, and ten minutes. */
export const LEASE_MS = 70 * 60 * 1000;
export const MIN_RUNS_AT_ONCE = 1;
export const MAX_RUNS_AT_ONCE = 16;
/** No file this service writes is larger, so a larger one was not written here. */
export const MAX_SLOTS_FILE_BYTES = 64 * 1024;

/**
 * The holder of a slot: the execution of the loop and the time it started, as
 * the ledger's refs begin, such as e645-20261204T074610. n8n counts
 * executions from 1 again when its database is replaced, and the time tells
 * two executions with one number apart (D-045). A probe takes no slot.
 */
export const HOLDER = /^e[1-9][0-9]{0,19}-[0-9]{8}T[0-9]{6}$/;
/** An execution by its number alone, as the workflow for a failed execution knows it (D-143). */
export const EXECUTION = /^e[1-9][0-9]{0,19}$/;

export const SLOT_STAGES = ['plan', 'write', 'update', 'review', 'hand_back'] as const;
/** The stage of a claim that holds no slot: a hand-back, which starts no run (D-154). */
export const CLAIM_ONLY: SlotStage = 'hand_back';
/** The most claims without a slot at once, so that the file stays one this service reads back. */
export const MAX_CLAIMS_WITHOUT_SLOT = MAX_RUNS_AT_ONCE;
export const SLOT_SOURCES = ['loop', 'replay'] as const;
export type SlotStage = (typeof SLOT_STAGES)[number];
export type SlotSource = (typeof SLOT_SOURCES)[number];

export interface TakeRequest {
  holder: string;
  issue_key: string;
  stage: SlotStage;
  source: SlotSource;
}

export type ReleaseRequest = { holder: string } | { execution: string };

export interface SlotAnswer {
  status: number;
  body: Record<string, unknown>;
}

export type SlotsState = 'ok' | 'unreadable' | 'unwritable';

export const SLOT_TEXT = {
  noSlot: 'every run slot is taken, so this execution holds nothing and takes nothing',
  issueClaimed: 'another live execution holds this issue',
  holderDiffers: 'this holder already holds a slot for another issue, stage or source',
  noClaim: 'as many claims without a slot as the service keeps are held, so this hand-back claims nothing',
  unreadable: 'the file of run slots could not be read, so no slot is given until a person has looked at it',
  unwritable: 'the file of run slots could not be written, so no slot is given until the service restarts',
  notWritten: 'the file of run slots could not be written, so no slot was given, and none is given until the service restarts',
} as const;

const LIMIT_TEXT = `CONTROL_RUNS_AT_ONCE must be a whole number from ${String(MIN_RUNS_AT_ONCE)} to ${String(MAX_RUNS_AT_ONCE)}`;

/** The limit from the environment: 1 when unset or empty, and otherwise a whole number from 1 to 16 written plainly. */
export function parseRunsAtOnce(raw: string | undefined): number {
  if (raw === undefined || raw === '') return MIN_RUNS_AT_ONCE;
  if (!/^[1-9][0-9]?$/.test(raw)) throw new Error(LIMIT_TEXT);
  const n = Number(raw);
  if (n < MIN_RUNS_AT_ONCE || n > MAX_RUNS_AT_ONCE) throw new Error(LIMIT_TEXT);
  return n;
}

/** The file operations the slots use, so that tests can make one fail. */
export interface SlotsFs {
  openFile(path: string, flags: string): number;
  write(fd: number, text: string): void;
  fsync(fd: number): void;
  close(fd: number): void;
  rename(from: string, to: string): void;
  remove(path: string): void;
}

export const REAL_SLOTS_FS: SlotsFs = {
  openFile: (p, flags) => openSync(p, flags, 0o600),
  write: (fd, text) => {
    writeSync(fd, text);
  },
  fsync: (fd) => {
    fsyncSync(fd);
  },
  close: (fd) => {
    closeSync(fd);
  },
  rename: (from, to) => {
    renameSync(from, to);
  },
  remove: (p) => {
    rmSync(p, { force: true });
  },
};

export interface SlotsOptions {
  fs?: SlotsFs;
  now?: () => Date;
}

interface Lease {
  holder: string;
  issue_key: string;
  stage: SlotStage;
  source: SlotSource;
  since: string;
  expires_at: string;
}

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/** A time as toISOString writes it, and nothing Date.parse would read as another day. */
function isWrittenTime(at: unknown): at is string {
  if (typeof at !== 'string' || !TIME.test(at)) return false;
  const ms = Date.parse(at);
  return Number.isFinite(ms) && new Date(ms).toISOString() === at;
}

const LEASE_KEYS = ['holder', 'issue_key', 'stage', 'source', 'since', 'expires_at'] as const;

/** One lease of the file, checked as strictly as a request, or undefined. */
function readLease(v: unknown): Lease | undefined {
  if (!isRecord(v)) return undefined;
  const keys = Object.keys(v);
  if (keys.length !== LEASE_KEYS.length || !LEASE_KEYS.every((k) => keys.includes(k))) return undefined;
  const { holder, issue_key: key, stage, source, since, expires_at: expires } = v;
  if (typeof holder !== 'string' || !HOLDER.test(holder)) return undefined;
  if (typeof key !== 'string' || !isIssueKey(key)) return undefined;
  if (typeof stage !== 'string' || !(SLOT_STAGES as readonly string[]).includes(stage)) return undefined;
  if (typeof source !== 'string' || !(SLOT_SOURCES as readonly string[]).includes(source)) return undefined;
  if (source === 'replay' && stage !== 'write') return undefined;
  if (!isWrittenTime(since) || !isWrittenTime(expires)) return undefined;
  const length = Date.parse(expires) - Date.parse(since);
  if (length <= 0 || length > LEASE_MS) return undefined;
  return { holder, issue_key: key, stage: stage as SlotStage, source: source as SlotSource, since, expires_at: expires };
}

/** Whether a lease claims its issue: only a live execution does. A replay leaves nothing in Linear or on GitHub. */
const claims = (l: Lease): boolean => l.source === 'loop';
/** Whether a lease holds a run slot: every lease but the claim of a hand-back. */
const holdsSlot = (l: Lease): boolean => l.stage !== CLAIM_ONLY;

export class RunSlots {
  readonly limit: number;
  /** Set when the slots give nothing: the file could not be read at start, or could not be written since. */
  problem: 'unreadable' | 'unwritable' | undefined;

  private leases: Lease[] = [];
  private readonly file: string;
  private readonly dir: string;
  private readonly fs: SlotsFs;
  private readonly now: () => Date;

  constructor(dataDir: string, limit: number, options: SlotsOptions = {}) {
    if (!Number.isInteger(limit) || limit < MIN_RUNS_AT_ONCE || limit > MAX_RUNS_AT_ONCE) throw new Error(LIMIT_TEXT);
    this.limit = limit;
    this.dir = dataDir;
    this.file = path.join(dataDir, SLOTS_FILE);
    this.fs = options.fs ?? REAL_SLOTS_FS;
    this.now = options.now ?? (() => new Date());
    this.load();
  }

  get state(): SlotsState {
    return this.problem ?? 'ok';
  }

  /** Reads the file. A file that is not there is a first start. Anything else that is not a file this service writes stops every take. */
  private load(): void {
    let bytes: Buffer;
    try {
      bytes = readFileSync(this.file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      this.problem = 'unreadable';
      return;
    }
    const leases = bytes.length > MAX_SLOTS_FILE_BYTES ? undefined : RunSlots.parse(bytes);
    if (leases === undefined) {
      this.problem = 'unreadable';
      return;
    }
    this.leases = leases;
  }

  private static parse(bytes: Buffer): Lease[] | undefined {
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return undefined;
    }
    const parsed = parseJsonText(text, { maxDepth: 3, maxTokens: 4096 });
    if (!parsed.ok || !isRecord(parsed.value)) return undefined;
    const keys = Object.keys(parsed.value);
    if (keys.length !== 1 || keys[0] !== 'leases') return undefined;
    const raw = parsed.value['leases'];
    if (!Array.isArray(raw) || raw.length > MAX_RUNS_AT_ONCE + MAX_CLAIMS_WITHOUT_SLOT) return undefined;
    const leases: Lease[] = [];
    for (const item of raw) {
      const lease = readLease(item);
      if (lease === undefined) return undefined;
      // Two leases of one holder, or two live claims of one issue, are not what a take ever leaves.
      if (leases.some((l) => l.holder === lease.holder || (claims(l) && claims(lease) && l.issue_key === lease.issue_key))) return undefined;
      leases.push(lease);
    }
    const slots = leases.filter(holdsSlot).length;
    if (slots > MAX_RUNS_AT_ONCE || leases.length - slots > MAX_CLAIMS_WITHOUT_SLOT) return undefined;
    return leases;
  }

  /** The leases that have not expired at this moment, oldest first. */
  private live(at: number): Lease[] {
    return this.leases.filter((l) => Date.parse(l.expires_at) > at);
  }

  /**
   * Writes the leases to a new file, syncs it, renames it into place and syncs
   * the directory, so that the new name survives a crash. False when any step
   * failed. The rename either happened or not, so the file holds the leases
   * before or after, never a part of either.
   */
  private persist(leases: readonly Lease[]): boolean {
    const tmp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      const fd = this.fs.openFile(tmp, 'wx');
      try {
        this.fs.write(fd, JSON.stringify({ leases }));
        this.fs.fsync(fd);
      } finally {
        this.fs.close(fd);
      }
      this.fs.rename(tmp, this.file);
    } catch {
      try {
        this.fs.remove(tmp);
      } catch {
        // Nothing more can be done.
      }
      return false;
    }
    try {
      const dirFd = this.fs.openFile(this.dir, 'r');
      try {
        this.fs.fsync(dirFd);
      } finally {
        this.fs.close(dirFd);
      }
    } catch {
      return false;
    }
    return true;
  }

  private static shown(l: Lease): Record<string, unknown> {
    return { holder: l.holder, issue_key: l.issue_key, claimed: claims(l), slot: holdsSlot(l), stage: l.stage, source: l.source, since: l.since, expires_at: l.expires_at };
  }

  /**
   * Takes a slot for the holder, and for a live execution claims its issue
   * with it. A repeat of a take the holder already has is answered as the
   * first was, without lengthening the lease. Refused with no_slot when every
   * slot is taken, issue_claimed when another live execution holds the issue,
   * and holder_differs when the holder holds a slot for anything else. The
   * claim of a hand-back holds no slot and is refused only when its issue is
   * claimed, or with no_claim when 16 such claims are held. held counts the
   * slots, never such a claim. Nothing is written for a refusal.
   */
  take(r: TakeRequest): SlotAnswer {
    if (this.problem !== undefined) {
      return { status: 503, body: { error: this.problem === 'unreadable' ? SLOT_TEXT.unreadable : SLOT_TEXT.unwritable, code: 'slots_unavailable', taken: false } };
    }
    const at = this.now();
    const live = this.live(at.getTime());
    const held = live.filter(holdsSlot);
    const mine = live.find((l) => l.holder === r.holder);
    if (mine !== undefined) {
      if (mine.issue_key !== r.issue_key || mine.stage !== r.stage || mine.source !== r.source) {
        return { status: 409, body: { error: SLOT_TEXT.holderDiffers, code: 'holder_differs', taken: false } };
      }
      return { status: 200, body: { taken: true, duplicate: true, ...RunSlots.shown(mine), held: held.length, limit: this.limit } };
    }
    if (r.source === 'loop' && live.some((l) => claims(l) && l.issue_key === r.issue_key)) {
      return { status: 409, body: { error: SLOT_TEXT.issueClaimed, code: 'issue_claimed', taken: false, held: held.length, limit: this.limit } };
    }
    if (r.stage === CLAIM_ONLY) {
      if (live.length - held.length >= MAX_CLAIMS_WITHOUT_SLOT) {
        return { status: 409, body: { error: SLOT_TEXT.noClaim, code: 'no_claim', taken: false, held: held.length, limit: this.limit } };
      }
    } else if (held.length >= this.limit) {
      const next = held.map((l) => l.expires_at).sort()[0] ?? null;
      return { status: 409, body: { error: SLOT_TEXT.noSlot, code: 'no_slot', taken: false, held: held.length, limit: this.limit, next_free_at: next } };
    }
    const since = at.toISOString();
    const lease: Lease = { holder: r.holder, issue_key: r.issue_key, stage: r.stage, source: r.source, since, expires_at: new Date(at.getTime() + LEASE_MS).toISOString() };
    const next = [...live, lease];
    if (!this.persist(next)) {
      // Whether the rename reached the disk is not known. Memory keeps the leases as they were, and every later take is
      // refused, so the file can only hold one lease more than memory, which errs towards fewer runs.
      this.problem = 'unwritable';
      return { status: 503, body: { error: SLOT_TEXT.notWritten, code: 'slots_unavailable', taken: false } };
    }
    this.leases = next;
    return { status: 200, body: { taken: true, duplicate: false, ...RunSlots.shown(lease), held: next.filter(holdsSlot).length, limit: this.limit } };
  }

  /**
   * Gives back the slot of a holder, or of every holder of one execution. A
   * release of nothing is answered with released false. The slot is freed in
   * memory even when the file cannot be written, and written says so: the
   * file then keeps the lease until it expires after a restart, which errs
   * towards fewer runs. While the file could not be read at start nothing is
   * held and nothing is written, so the file stays as a person found it.
   */
  release(r: ReleaseRequest): SlotAnswer {
    if (this.problem === 'unreadable') return { status: 200, body: { released: false, holders: [], written: false } };
    const at = this.now().getTime();
    const live = this.live(at);
    const gone = 'holder' in r ? live.filter((l) => l.holder === r.holder) : live.filter((l) => l.holder.startsWith(`${r.execution}-`));
    if (gone.length === 0) return { status: 200, body: { released: false, holders: [], written: true } };
    const kept = live.filter((l) => !gone.includes(l));
    this.leases = kept;
    const written = this.persist(kept);
    return { status: 200, body: { released: true, holders: gone.map((l) => l.holder), written } };
  }

  /** The limit, the length of a lease, the state of the file and every lease that has not expired, oldest first. */
  view(): SlotAnswer {
    const held = this.problem === 'unreadable' ? [] : this.live(this.now().getTime()).map((l) => RunSlots.shown(l));
    return { status: 200, body: { limit: this.limit, lease_minutes: LEASE_MS / 60_000, state: this.state, held } };
  }
}
