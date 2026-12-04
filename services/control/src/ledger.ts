// The budget ledger. Before a run starts the caller reserves the most the run
// can cost, and the ledger refuses when that would take the provider past its
// stop line. After the run the caller settles with what the run did cost.
//
// Money is held as whole nano-dollars in bigints, so no comparison at a line
// depends on floating point. An amount from a request is rounded up to the
// next nano-dollar, and a budget and the lines drawn from it are rounded down,
// so rounding can only make the ledger stricter.
//
// Every change is one line appended to a journal under the data directory and
// synced before it is applied in memory and answered. At start the journal is
// replayed. A last line without its line break was never answered, so it is
// dropped and the file is cut back to the last whole line. Any other line the
// ledger cannot read leaves the ledger refusing everything until a person has
// repaired the journal, and the file is left as it is.
//
// The check and the change happen in one synchronous step with no await
// between them, so two requests cannot both pass a check that only one of
// them fits.

import { closeSync, fsyncSync, ftruncateSync, openSync, readFileSync, writeSync } from 'node:fs';
import path from 'node:path';

import { parseDocument } from 'yaml';

import { isRecord, parseJsonText } from './json.js';
import { isIssueKey } from './paths.js';

// ------------------------------------------------------------------ money

export const NANO_PER_USD = 1_000_000_000n;
/** The most one request may reserve or settle. */
export const MAX_REQUEST_USD = 100_000;
/** The most a budget may be. */
export const MAX_BUDGET_USD = 1_000_000;

/** A finite number of zero or more as digits times a power of ten, read from its shortest decimal form. */
function decimal(x: number): { digits: bigint; exp: number } {
  if (!Number.isFinite(x) || x < 0) throw new RangeError('an amount must be a finite number of zero or more');
  // String() gives the shortest decimal that reads back as the same double,
  // which for a number written with up to 15 significant digits is the number as written.
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(x));
  if (m === null) throw new RangeError('an amount must be a finite number of zero or more');
  const whole = m[1] ?? '0';
  const frac = m[2] ?? '';
  return { digits: BigInt(whole + frac), exp: Number(m[3] ?? '0') - frac.length };
}

/** Dollars as whole nano-dollars. `up` for what is reserved or spent, `down` for a budget. */
export function usdToNano(usd: number, round: 'up' | 'down'): bigint {
  const { digits, exp } = decimal(usd);
  const shift = exp + 9;
  if (shift >= 0) return digits * 10n ** BigInt(shift);
  const divisor = 10n ** BigInt(-shift);
  const quotient = digits / divisor;
  return round === 'up' && quotient * divisor !== digits ? quotient + 1n : quotient;
}

/** Nano-dollars as a JSON number of dollars, for display. Every decision is made on the nano-dollars. */
export function nanoToUsd(nano: bigint): number {
  return Number(`${(nano / NANO_PER_USD).toString()}.${(nano % NANO_PER_USD).toString().padStart(9, '0')}`);
}

/** A fraction of an amount, rounded down. */
export function fractionOf(nano: bigint, fraction: number): bigint {
  const { digits, exp } = decimal(fraction);
  if (exp >= 0) return nano * digits * 10n ** BigInt(exp);
  return (nano * digits) / 10n ** BigInt(-exp);
}

// ------------------------------------------------------------------ budget

export class BudgetError extends Error {
  override name = 'BudgetError';
}

export interface ProviderBudget {
  usd: number;
  budgetNano: bigint;
  stopLineNano: bigint;
  noticeLineNano: bigint;
}

export interface Budget {
  stopFraction: number;
  noticeFraction: number;
  providers: ReadonlyMap<string, ProviderBudget>;
}

const PROVIDER_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

function onlyKeys(obj: Record<string, unknown>, where: string, allowed: readonly string[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw new BudgetError(`${where}.${key} is not accepted`);
  }
}

function fraction(obj: Record<string, unknown>, key: string): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
    throw new BudgetError(`budget.${key} must be a number above 0 and at most 1`);
  }
  return value;
}

/** The budget section of the loop configuration, checked. Throws BudgetError on any problem. */
export function budgetFromData(data: unknown): Budget {
  if (!isRecord(data) || !Object.hasOwn(data, 'budget')) throw new BudgetError('the configuration has no budget section');
  const section = data['budget'];
  if (!isRecord(section)) throw new BudgetError('budget must be a mapping');
  onlyKeys(section, 'budget', ['stop_fraction', 'notice_fraction', 'providers']);
  const stopFraction = fraction(section, 'stop_fraction');
  const noticeFraction = fraction(section, 'notice_fraction');
  if (noticeFraction > stopFraction) throw new BudgetError('budget.notice_fraction must not be above budget.stop_fraction');
  const raw = section['providers'];
  if (!isRecord(raw) || Object.keys(raw).length < 1 || Object.keys(raw).length > 16) throw new BudgetError('budget.providers must name 1 to 16 providers');
  const providers = new Map<string, ProviderBudget>();
  for (const [name, entry] of Object.entries(raw)) {
    if (!PROVIDER_NAME.test(name)) throw new BudgetError('budget.providers has a name that is not accepted');
    const where = `budget.providers.${name}`;
    if (!isRecord(entry)) throw new BudgetError(`${where} must be a mapping`);
    onlyKeys(entry, where, ['usd']);
    const usd = entry['usd'];
    if (typeof usd !== 'number' || !Number.isFinite(usd) || usd <= 0 || usd > MAX_BUDGET_USD) {
      throw new BudgetError(`${where}.usd must be a finite number above 0 and at most ${String(MAX_BUDGET_USD)}`);
    }
    const budgetNano = usdToNano(usd, 'down');
    const stopLineNano = fractionOf(budgetNano, stopFraction);
    const noticeLineNano = fractionOf(budgetNano, noticeFraction);
    if (noticeLineNano < 1n) throw new BudgetError(`${where}.usd is too small to draw a line in nano-dollars`);
    providers.set(name, { usd, budgetNano, stopLineNano, noticeLineNano });
  }
  return { stopFraction, noticeFraction, providers };
}

/** Reads the budget section of a YAML file, the loop configuration in the image. */
export function loadBudget(file: string): Budget {
  let bytes: Buffer;
  try {
    bytes = readFileSync(file);
  } catch {
    throw new BudgetError('the budget file cannot be read');
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new BudgetError('the budget file is not valid UTF-8');
  }
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true, stringKeys: true, prettyErrors: false });
  if (doc.errors.length > 0) throw new BudgetError(`the budget file is not valid YAML: ${doc.errors[0]?.code ?? 'error'}`);
  if (doc.warnings.length > 0) throw new BudgetError(`the budget file has a YAML warning: ${doc.warnings[0]?.code ?? 'warning'}`);
  let data: unknown;
  try {
    data = doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw new BudgetError('the budget file uses a YAML alias, which is not accepted');
  }
  return budgetFromData(data);
}

// ------------------------------------------------------------------ requests

/** A ref: the caller's key for one run. */
export function isRef(s: string): boolean {
  return s.length >= 1 && s.length <= 64 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(s);
}
export function isModelNote(s: string): boolean {
  return s.length >= 1 && s.length <= 100 && /^[a-z0-9][a-z0-9./_-]*$/.test(s);
}
export function isSourceNote(s: string): boolean {
  return s.length >= 1 && s.length <= 32 && /^[a-z][a-z0-9_-]*$/.test(s);
}

export interface LedgerNotes {
  model?: string;
  issue_key?: string;
  source?: string;
}

export interface LedgerRequest extends LedgerNotes {
  ref: string;
  provider: string;
  usd: number;
}

export interface LedgerAnswer {
  status: number;
  body: Record<string, unknown>;
}

export const LEDGER_TEXT = {
  unknownProvider: 'body.provider is not a configured provider',
  refused: 'the reservation would take the provider past its stop line',
  reservedOtherwise: 'the ref already holds a reservation with another amount or provider',
  closed: 'the ref is closed, because it was settled or released',
  settledOtherwise: 'the ref was already settled with another amount or provider',
  otherProvider: 'the ref holds a reservation for another provider',
  alreadySettled: 'the ref is already settled',
  notCrossed: 'the notice line has not been crossed',
  unreadable: 'the ledger journal could not be read, so the ledger accepts nothing until it is repaired',
  unwritable: 'the ledger journal could not be written, so the ledger accepts nothing until the service restarts',
  notWritten: 'the ledger journal could not be written, so nothing was recorded',
  full: 'the ledger journal is full, so nothing was recorded',
} as const;

// ------------------------------------------------------------------ journal

export const LEDGER_FILE = 'ledger.jsonl';
/** A journal larger than this is not read. At a few hundred bytes a line it holds well over a hundred thousand entries. */
export const MAX_JOURNAL_BYTES = 64 * 1024 * 1024;

/** The file operations the ledger uses, so that tests can make them fail. */
export interface LedgerFs {
  readFile(file: string): Buffer;
  openAppend(file: string): number;
  write(fd: number, data: Buffer): void;
  fsync(fd: number): void;
  truncate(fd: number, length: number): void;
  syncDir(dir: string): void;
}

export const REAL_LEDGER_FS: LedgerFs = {
  readFile: (file) => readFileSync(file),
  openAppend: (file) => openSync(file, 'a', 0o600),
  write: (fd, data) => {
    let done = 0;
    while (done < data.length) done += writeSync(fd, data, done, data.length - done);
  },
  fsync: (fd) => {
    fsyncSync(fd);
  },
  truncate: (fd, length) => {
    ftruncateSync(fd, length);
  },
  syncDir: (dir) => {
    const fd = openSync(dir, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  },
};

type Entry =
  | ({ op: 'reserve' | 'settle'; ref: string; provider: string; nano: bigint; at: string } & LedgerNotes)
  | { op: 'release'; ref: string; at: string }
  | { op: 'ack'; provider: string; line: bigint; at: string };

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const NANO = /^(0|[1-9][0-9]{0,29})$/;
const JOURNAL_LIMITS = { maxDepth: 1, maxTokens: 64 };

function serialise(entry: Entry): string {
  switch (entry.op) {
    case 'reserve':
    case 'settle': {
      const { nano, ...rest } = entry;
      return JSON.stringify({ ...rest, nano: nano.toString() });
    }
    case 'release':
      return JSON.stringify(entry);
    case 'ack':
      return JSON.stringify({ op: entry.op, provider: entry.provider, line: entry.line.toString(), at: entry.at });
  }
}

/** One journal line, checked as strictly as a request. A string says what is wrong with it. */
function readEntry(line: string, providers: ReadonlyMap<string, ProviderBudget>): Entry | string {
  const parsed = parseJsonText(line, JOURNAL_LIMITS);
  if (!parsed.ok || !isRecord(parsed.value)) return 'not a JSON object';
  const v = parsed.value;
  const text = (key: string): string | undefined => (typeof v[key] === 'string' ? v[key] : undefined);
  const has = (keys: readonly string[], optional: readonly string[] = []): boolean =>
    keys.every((k) => Object.hasOwn(v, k)) && Object.keys(v).every((k) => keys.includes(k) || optional.includes(k));
  const at = text('at');
  if (at === undefined || !TIME.test(at) || !Number.isFinite(Date.parse(at))) return 'no valid time';
  const op = v['op'];
  if (op === 'reserve' || op === 'settle') {
    if (!has(['op', 'ref', 'provider', 'nano', 'at'], ['model', 'issue_key', 'source'])) return 'fields not as written';
    const ref = text('ref');
    const provider = text('provider');
    const nano = text('nano');
    if (ref === undefined || !isRef(ref)) return 'no valid ref';
    if (provider === undefined || !providers.has(provider)) return 'a provider that is not configured';
    if (nano === undefined || !NANO.test(nano)) return 'no valid amount';
    const amount = BigInt(nano);
    if (op === 'reserve' && amount === 0n) return 'a reservation of nothing';
    const entry: Entry = { op, ref, provider, nano: amount, at };
    const model = text('model');
    const issueKey = text('issue_key');
    const source = text('source');
    if (Object.hasOwn(v, 'model')) {
      if (model === undefined || !isModelNote(model)) return 'no valid model';
      entry.model = model;
    }
    if (Object.hasOwn(v, 'issue_key')) {
      if (issueKey === undefined || !isIssueKey(issueKey)) return 'no valid issue key';
      entry.issue_key = issueKey;
    }
    if (Object.hasOwn(v, 'source')) {
      if (source === undefined || !isSourceNote(source)) return 'no valid source';
      entry.source = source;
    }
    return entry;
  }
  if (op === 'release') {
    if (!has(['op', 'ref', 'at'])) return 'fields not as written';
    const ref = text('ref');
    if (ref === undefined || !isRef(ref)) return 'no valid ref';
    return { op, ref, at };
  }
  if (op === 'ack') {
    if (!has(['op', 'provider', 'line', 'at'])) return 'fields not as written';
    const provider = text('provider');
    const line = text('line');
    if (provider === undefined || !providers.has(provider)) return 'a provider that is not configured';
    if (line === undefined || !NANO.test(line)) return 'no valid line';
    return { op, provider, line: BigInt(line), at };
  }
  return 'an unknown operation';
}

// ------------------------------------------------------------------ ledger

type RefState =
  | { state: 'reserved'; provider: string; nano: bigint; since: string }
  | { state: 'settled'; provider: string; nano: bigint }
  | { state: 'released'; provider: string | undefined };

interface Totals {
  spent: bigint;
  reserved: bigint;
  open: number;
  crossedAt: string | undefined;
  acknowledgedAt: string | undefined;
}

export interface LedgerOptions {
  fs?: LedgerFs;
  now?: () => Date;
  /** For tests. MAX_JOURNAL_BYTES otherwise. */
  maxJournalBytes?: number;
}

export type LedgerProblem = 'unreadable' | 'unwritable';

/** The most open reservations GET /ledger lists, oldest first. */
const MAX_LISTED = 100;

export class Ledger {
  /** Set when the ledger accepts nothing. */
  problem: LedgerProblem | undefined;
  /** What went wrong, for the log. Never shown in an answer. */
  detail: string | undefined;
  /** Bytes of a torn last line dropped at start. */
  tornBytesDropped = 0;

  private readonly file: string;
  private readonly fs: LedgerFs;
  private readonly now: () => Date;
  private readonly maxJournalBytes: number;
  private readonly refs = new Map<string, RefState>();
  private readonly totals = new Map<string, Totals>();
  private fd: number | undefined;
  private size = 0;
  private entries = 0;

  constructor(
    private readonly dataDir: string,
    private readonly budget: Budget,
    options: LedgerOptions = {},
  ) {
    this.file = path.join(dataDir, LEDGER_FILE);
    this.fs = options.fs ?? REAL_LEDGER_FS;
    this.now = options.now ?? (() => new Date());
    this.maxJournalBytes = options.maxJournalBytes ?? MAX_JOURNAL_BYTES;
    for (const name of budget.providers.keys()) this.totals.set(name, { spent: 0n, reserved: 0n, open: 0, crossedAt: undefined, acknowledgedAt: undefined });
    this.load();
  }

  hasProvider(name: string): boolean {
    return this.budget.providers.has(name);
  }

  /** ok, or why the ledger accepts nothing. */
  get health(): 'ok' | LedgerProblem {
    return this.problem ?? 'ok';
  }

  private fail(problem: LedgerProblem, detail: string): void {
    this.problem = problem;
    this.detail = detail;
  }

  private load(): void {
    let bytes: Buffer | undefined;
    try {
      bytes = this.fs.readFile(this.file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.fail('unreadable', 'the journal cannot be read');
        return;
      }
    }
    let whole = 0;
    if (bytes !== undefined) {
      if (bytes.length > this.maxJournalBytes) {
        this.fail('unreadable', 'the journal is larger than the ledger reads');
        return;
      }
      whole = bytes.lastIndexOf(0x0a) + 1;
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, whole));
      } catch {
        this.fail('unreadable', 'the journal is not valid UTF-8');
        return;
      }
      const lines = text.split('\n');
      lines.pop();
      for (const [i, line] of lines.entries()) {
        const entry = readEntry(line, this.budget.providers);
        const problem = typeof entry === 'string' ? entry : this.apply(entry).problem;
        if (problem !== undefined) {
          this.fail('unreadable', `journal line ${String(i + 1)}: ${problem}`);
          return;
        }
      }
      this.entries = lines.length;
    }
    try {
      this.fd = this.fs.openAppend(this.file);
      if (bytes === undefined) {
        // A new file's name is durable only once its directory is.
        this.fs.fsync(this.fd);
        this.fs.syncDir(this.dataDir);
      } else if (whole < bytes.length) {
        // The last line was never finished, so it was never answered. Cut it off,
        // so that the next entry starts on a line of its own.
        this.fs.truncate(this.fd, whole);
        this.fs.fsync(this.fd);
        this.tornBytesDropped = bytes.length - whole;
      }
    } catch {
      this.fail('unwritable', 'the journal could not be opened or cut back');
      return;
    }
    this.size = whole;
  }

  /** Applies an entry to the state in memory. A problem means the entry could not have been written by this ledger. */
  private apply(entry: Entry): { problem?: string; releasedNano?: bigint; crossedNow?: boolean } {
    if (entry.op === 'ack') {
      const t = this.totals.get(entry.provider);
      const b = this.budget.providers.get(entry.provider);
      if (t === undefined || b === undefined) return { problem: 'a provider that is not configured' };
      // An acknowledgement counts for the notice line it was given for. When the
      // owner moves the line, the new crossing needs an acknowledgement of its own.
      if (entry.line === b.noticeLineNano && t.acknowledgedAt === undefined) t.acknowledgedAt = entry.at;
      return {};
    }
    const existing = this.refs.get(entry.ref);
    if (entry.op === 'reserve') {
      const t = this.totals.get(entry.provider);
      if (t === undefined) return { problem: 'a provider that is not configured' };
      if (existing !== undefined) return { problem: 'a ref reserved twice' };
      this.refs.set(entry.ref, { state: 'reserved', provider: entry.provider, nano: entry.nano, since: entry.at });
      t.reserved += entry.nano;
      t.open += 1;
      return {};
    }
    if (entry.op === 'release') {
      if (existing === undefined) {
        this.refs.set(entry.ref, { state: 'released', provider: undefined });
        return { releasedNano: 0n };
      }
      if (existing.state !== 'reserved') return { problem: 'a ref released after it was closed' };
      const t = this.totals.get(existing.provider);
      if (t === undefined) return { problem: 'a provider that is not configured' };
      t.reserved -= existing.nano;
      t.open -= 1;
      this.refs.set(entry.ref, { state: 'released', provider: existing.provider });
      return { releasedNano: existing.nano };
    }
    // settle
    const t = this.totals.get(entry.provider);
    const b = this.budget.providers.get(entry.provider);
    if (t === undefined || b === undefined) return { problem: 'a provider that is not configured' };
    let releasedNano = 0n;
    if (existing !== undefined) {
      if (existing.state === 'settled') return { problem: 'a ref settled twice' };
      if (existing.state === 'reserved') {
        if (existing.provider !== entry.provider) return { problem: 'a settle for another provider than its reservation' };
        t.reserved -= existing.nano;
        t.open -= 1;
        releasedNano = existing.nano;
      }
    }
    this.refs.set(entry.ref, { state: 'settled', provider: entry.provider, nano: entry.nano });
    t.spent += entry.nano;
    let crossedNow = false;
    if (t.crossedAt === undefined && t.spent >= b.noticeLineNano) {
      t.crossedAt = entry.at;
      crossedNow = true;
    }
    return { releasedNano, crossedNow };
  }

  /** Appends one entry and syncs it. An answer when it could not be written. */
  private persist(entry: Entry): LedgerAnswer | undefined {
    if (this.fd === undefined) return this.refusal();
    const data = Buffer.from(`${serialise(entry)}\n`, 'utf8');
    // A journal past the size the ledger reads at start would leave it
    // refusing everything after the next restart, so it is not written.
    if (this.size + data.length > this.maxJournalBytes) return { status: 503, body: { error: LEDGER_TEXT.full } };
    try {
      this.fs.write(this.fd, data);
      this.fs.fsync(this.fd);
    } catch {
      // Take the file back to its last whole entry, so a half-written line
      // does not run into the next one. If even that fails, accept nothing.
      try {
        this.fs.truncate(this.fd, this.size);
        this.fs.fsync(this.fd);
      } catch {
        this.fail('unwritable', 'a write failed and the journal could not be cut back');
        return this.refusal();
      }
      return { status: 500, body: { error: LEDGER_TEXT.notWritten } };
    }
    this.size += data.length;
    this.entries += 1;
    return undefined;
  }

  private refusal(): LedgerAnswer {
    return { status: 503, body: { error: this.problem === 'unwritable' ? LEDGER_TEXT.unwritable : LEDGER_TEXT.unreadable } };
  }

  private at(): string {
    return this.now().toISOString();
  }

  private summary(name: string): Record<string, unknown> {
    const b = this.budget.providers.get(name);
    const t = this.totals.get(name);
    if (b === undefined || t === undefined) return {};
    const used = t.spent + t.reserved;
    return {
      budget_usd: nanoToUsd(b.budgetNano),
      stop_fraction: this.budget.stopFraction,
      notice_fraction: this.budget.noticeFraction,
      stop_line_usd: nanoToUsd(b.stopLineNano),
      notice_line_usd: nanoToUsd(b.noticeLineNano),
      spent_usd: nanoToUsd(t.spent),
      reserved_usd: nanoToUsd(t.reserved),
      free_usd: nanoToUsd(used >= b.stopLineNano ? 0n : b.stopLineNano - used),
      open_reservations: t.open,
      over_stop_line: t.spent > b.stopLineNano,
      notice_crossed: t.crossedAt !== undefined,
      notice_crossed_at: t.crossedAt ?? null,
      notice_acknowledged: t.acknowledgedAt !== undefined,
      notice_acknowledged_at: t.acknowledgedAt ?? null,
    };
  }

  private static notes(r: LedgerNotes): LedgerNotes {
    const out: LedgerNotes = {};
    if (r.model !== undefined) out.model = r.model;
    if (r.issue_key !== undefined) out.issue_key = r.issue_key;
    if (r.source !== undefined) out.source = r.source;
    return out;
  }

  /** Holds the most a run can cost, or refuses. A refusal records nothing. */
  reserve(r: LedgerRequest): LedgerAnswer {
    if (this.problem !== undefined) return this.refusal();
    const b = this.budget.providers.get(r.provider);
    const t = this.totals.get(r.provider);
    if (b === undefined || t === undefined) return { status: 400, body: { error: LEDGER_TEXT.unknownProvider } };
    const nano = usdToNano(r.usd, 'up');
    const existing = this.refs.get(r.ref);
    if (existing !== undefined) {
      if (existing.state !== 'reserved') return { status: 409, body: { error: LEDGER_TEXT.closed } };
      if (existing.provider !== r.provider || existing.nano !== nano) return { status: 409, body: { error: LEDGER_TEXT.reservedOtherwise } };
      return { status: 200, body: { allowed: true, duplicate: true, ref: r.ref, provider: r.provider, reserved_usd: nanoToUsd(nano), ledger: this.summary(r.provider) } };
    }
    if (t.spent + t.reserved + nano > b.stopLineNano) {
      return { status: 409, body: { error: LEDGER_TEXT.refused, allowed: false, ref: r.ref, provider: r.provider, ledger: this.summary(r.provider) } };
    }
    const entry: Entry = { op: 'reserve', ref: r.ref, provider: r.provider, nano, at: this.at(), ...Ledger.notes(r) };
    const failed = this.persist(entry);
    if (failed !== undefined) return failed;
    this.apply(entry);
    return { status: 200, body: { allowed: true, duplicate: false, ref: r.ref, provider: r.provider, reserved_usd: nanoToUsd(nano), ledger: this.summary(r.provider) } };
  }

  /** Records what a run cost and releases its reservation. Never refused for being over the line. */
  settle(r: LedgerRequest): LedgerAnswer {
    if (this.problem !== undefined) return this.refusal();
    if (!this.budget.providers.has(r.provider)) return { status: 400, body: { error: LEDGER_TEXT.unknownProvider } };
    const nano = usdToNano(r.usd, 'up');
    const existing = this.refs.get(r.ref);
    if (existing?.state === 'settled') {
      if (existing.provider !== r.provider || existing.nano !== nano) return { status: 409, body: { error: LEDGER_TEXT.settledOtherwise } };
      return { status: 200, body: { settled: true, duplicate: true, ref: r.ref, provider: r.provider, spent_usd: nanoToUsd(nano), released_usd: 0, notice_crossed_now: false, ledger: this.summary(r.provider) } };
    }
    if (existing?.state === 'reserved' && existing.provider !== r.provider) return { status: 409, body: { error: LEDGER_TEXT.otherProvider } };
    const entry: Entry = { op: 'settle', ref: r.ref, provider: r.provider, nano, at: this.at(), ...Ledger.notes(r) };
    const failed = this.persist(entry);
    if (failed !== undefined) return failed;
    const applied = this.apply(entry);
    return {
      status: 200,
      body: {
        settled: true,
        duplicate: false,
        ref: r.ref,
        provider: r.provider,
        spent_usd: nanoToUsd(nano),
        released_usd: nanoToUsd(applied.releasedNano ?? 0n),
        notice_crossed_now: applied.crossedNow === true,
        ledger: this.summary(r.provider),
      },
    };
  }

  /** Frees the reservation of a run that never started, and closes the ref. */
  release(ref: string): LedgerAnswer {
    if (this.problem !== undefined) return this.refusal();
    const existing = this.refs.get(ref);
    if (existing?.state === 'settled') return { status: 409, body: { error: LEDGER_TEXT.alreadySettled } };
    if (existing?.state === 'released') {
      const provider = existing.provider ?? null;
      return { status: 200, body: { released: true, duplicate: true, ref, provider, held: false, released_usd: 0, ...(existing.provider === undefined ? {} : { ledger: this.summary(existing.provider) }) } };
    }
    const entry: Entry = { op: 'release', ref, at: this.at() };
    const failed = this.persist(entry);
    if (failed !== undefined) return failed;
    const applied = this.apply(entry);
    const provider = existing?.provider;
    return {
      status: 200,
      body: { released: true, duplicate: false, ref, provider: provider ?? null, held: existing !== undefined, released_usd: nanoToUsd(applied.releasedNano ?? 0n), ...(provider === undefined ? {} : { ledger: this.summary(provider) }) },
    };
  }

  /** Records that the owner has been told the notice line was crossed. */
  ack(provider: string): LedgerAnswer {
    if (this.problem !== undefined) return this.refusal();
    const b = this.budget.providers.get(provider);
    const t = this.totals.get(provider);
    if (b === undefined || t === undefined) return { status: 400, body: { error: LEDGER_TEXT.unknownProvider } };
    if (t.crossedAt === undefined) return { status: 409, body: { error: LEDGER_TEXT.notCrossed } };
    if (t.acknowledgedAt !== undefined) return { status: 200, body: { acknowledged: true, duplicate: true, provider, ledger: this.summary(provider) } };
    const entry: Entry = { op: 'ack', provider, line: b.noticeLineNano, at: this.at() };
    const failed = this.persist(entry);
    if (failed !== undefined) return failed;
    this.apply(entry);
    return { status: 200, body: { acknowledged: true, duplicate: false, provider, ledger: this.summary(provider) } };
  }

  /** The state of every provider, the open reservations and the journal. */
  view(): LedgerAnswer {
    if (this.problem !== undefined) return this.refusal();
    const providers: Record<string, unknown> = {};
    for (const name of this.budget.providers.keys()) providers[name] = this.summary(name);
    const reservations: Record<string, unknown>[] = [];
    for (const [ref, s] of this.refs) {
      if (s.state !== 'reserved') continue;
      if (reservations.length >= MAX_LISTED) break;
      reservations.push({ ref, provider: s.provider, usd: nanoToUsd(s.nano), since: s.since });
    }
    return { status: 200, body: { providers, reservations, journal: { entries: this.entries, torn_bytes_dropped: this.tornBytesDropped } } };
  }
}
