// The budget ledger. Before a run starts the caller reserves the most the run
// can cost, and the ledger refuses when that would take the provider past its
// stop line. After the run the caller settles with what the run did cost.
//
// Money is held as whole nano-dollars in bigints, so no comparison at a line
// depends on floating point. An amount is read from the text it was written
// as and rounded up to the next nano-dollar, and a budget and the lines drawn
// from it are rounded down, so rounding can only make the ledger stricter.
//
// Every change is one line appended to a journal under the data directory and
// synced before it is applied in memory and answered. At start the journal is
// replayed. A last line that is the unfinished start of a line this ledger
// writes was never answered, so it is dropped. A last line that is a whole
// entry without its line break is kept, and the line break is added. Anything
// else the ledger cannot read leaves it refusing everything, and the file is
// left as it is.
//
// Before every operation the ledger checks that the file at the journal's
// path is still the one it opened and has the size it left it at, so a second
// process on the same directory, or a journal replaced or removed under it,
// stops the ledger instead of letting it count from a wrong total.
//
// The check and the change happen in one synchronous step with no await
// between them, so two requests cannot both pass a check that only one of
// them fits.
//
// Each provider also has a budget for the calendar month, counted in UTC,
// with lines drawn by the same fractions. Every line of the journal already
// carries its time, so the month of a spend is read from the line that
// records it: a settle counts in the month it was settled, and a correction
// adds what it adds in the month it was made. A hold that is still open
// counts against the month in which a new reservation is asked, whichever
// month it was made in, because its settle will land in that month or a
// later one. Nothing new is written to the journal for the month.

import { closeSync, constants, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync, readSync, writeSync, type BigIntStats } from 'node:fs';
import path from 'node:path';

import { isMap, isNode, isPair, isScalar, isSeq, parseDocument } from 'yaml';

import { isRecord, parseJsonText } from './json.js';
import { isIssueKey } from './paths.js';

// ------------------------------------------------------------------ money

export const NANO_PER_USD = 1_000_000_000n;
/** The most one request may reserve or settle. */
export const MAX_REQUEST_USD = 100_000;
/** The most a budget may be. */
export const MAX_BUDGET_USD = 1_000_000;
/** The longest text an amount may be written with, in a request or in the budget. */
export const MAX_AMOUNT_TEXT = 40;

// A JSON number, which is also what String() gives for a finite double.
const NUMBER_TEXT = /^-?(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/;
/** How the budget's numbers must be written: digits, and a fraction after a point. */
export const PLAIN_DECIMAL = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;

/** The text of a number of zero or more as significant digits and a power of ten. */
function decimalParts(text: string): { digits: string; exp: number } {
  if (text.length > MAX_AMOUNT_TEXT) throw new RangeError('an amount is written with too many characters');
  const m = NUMBER_TEXT.exec(text);
  if (m === null) throw new RangeError('an amount must be a number written in decimal');
  const frac = m[2] ?? '';
  const digits = `${m[1] ?? ''}${frac}`.replace(/^0+/, '');
  if (text.startsWith('-') && digits !== '') throw new RangeError('an amount must not be below zero');
  return { digits, exp: Number(m[3] ?? '0') - frac.length };
}

/**
 * Dollars as whole nano-dollars. `up` for what is reserved or spent, `down`
 * for a budget. A string is the amount as it was written, and is read exactly.
 * A number is read from its shortest decimal form.
 */
export function usdToNano(usd: number | string, round: 'up' | 'down'): bigint {
  if (typeof usd === 'number' && (!Number.isFinite(usd) || usd < 0)) throw new RangeError('an amount must be a finite number of zero or more');
  const { digits, exp } = decimalParts(typeof usd === 'number' ? String(usd) : usd);
  if (digits === '') return 0n;
  const shift = exp + 9;
  if (shift >= 0) {
    if (shift + digits.length > 60) throw new RangeError('an amount is too large');
    return BigInt(digits) * 10n ** BigInt(shift);
  }
  // Cut the digits below a nano-dollar off as text, so no power of ten is
  // built from an exponent the sender chose.
  const cut = -shift;
  if (cut >= digits.length) return round === 'up' ? 1n : 0n;
  const whole = BigInt(digits.slice(0, digits.length - cut));
  return round === 'up' && /[1-9]/.test(digits.slice(digits.length - cut)) ? whole + 1n : whole;
}

/** Nano-dollars as a JSON number of dollars, for display. Every decision is made on the nano-dollars. */
export function nanoToUsd(nano: bigint): number {
  return Number(`${(nano / NANO_PER_USD).toString()}.${(nano % NANO_PER_USD).toString().padStart(9, '0')}`);
}

/**
 * Compares two numbers written in decimal, exactly. Used on the budget, whose
 * texts are plain decimals of at most 40 characters or the shortest form of a
 * finite double, so the powers of ten stay small.
 */
export function compareDecimal(a: string, b: string): -1 | 0 | 1 {
  const x = decimalParts(a);
  const y = decimalParts(b);
  const low = Math.min(x.exp, y.exp);
  const xs = BigInt(x.digits === '' ? '0' : x.digits) * 10n ** BigInt(x.exp - low);
  const ys = BigInt(y.digits === '' ? '0' : y.digits) * 10n ** BigInt(y.exp - low);
  return xs < ys ? -1 : xs > ys ? 1 : 0;
}

/** A fraction of an amount, rounded down. A string is the fraction as written. */
export function fractionOf(nano: bigint, fraction: number | string): bigint {
  const { digits, exp } = decimalParts(typeof fraction === 'number' ? String(fraction) : fraction);
  if (digits === '') return 0n;
  if (exp >= 0) return nano * BigInt(digits) * 10n ** BigInt(exp);
  return (nano * BigInt(digits)) / 10n ** BigInt(-exp);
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
  /** The budget of one calendar month in UTC, below the total. */
  monthlyUsd: number;
  monthNano: bigint;
  monthStopLineNano: bigint;
  monthNoticeLineNano: bigint;
}

export interface Budget {
  stopFraction: number;
  noticeFraction: number;
  providers: ReadonlyMap<string, ProviderBudget>;
}

/** The text a value of the budget was written as, or undefined when it was not a plain scalar. */
export type SourceOf = (keys: readonly string[]) => string | undefined;

export const PROVIDER_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

function onlyKeys(obj: Record<string, unknown>, where: string, allowed: readonly string[]): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) throw new BudgetError(`${where}.${key} is not accepted`);
  }
}

/** The text of a number in the budget: as written when the file is known, else the number's own. */
function writtenAs(value: number, keys: readonly string[], sourceOf: SourceOf | undefined): string {
  if (sourceOf === undefined) return String(value);
  const text = sourceOf(keys);
  if (text === undefined || text.length > MAX_AMOUNT_TEXT || !PLAIN_DECIMAL.test(text)) {
    throw new BudgetError(`${keys.join('.')} must be written as a plain decimal number, such as 240 or 0.95`);
  }
  return text;
}

function fraction(obj: Record<string, unknown>, key: string, sourceOf: SourceOf | undefined): { value: number; text: string } {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1) {
    throw new BudgetError(`budget.${key} must be a number above 0 and at most 1`);
  }
  const text = writtenAs(value, ['budget', key], sourceOf);
  // The double can round a text such as 1.0000000000000000001 into range, so the text is checked too.
  if (compareDecimal(text, '0') <= 0 || compareDecimal(text, '1') > 0) throw new BudgetError(`budget.${key} must be a number above 0 and at most 1`);
  return { value, text };
}

/**
 * The budget section of the loop configuration, checked. Throws BudgetError
 * on any problem. With `sourceOf`, each number must have been written as a
 * plain decimal and is read from that text.
 */
export function budgetFromData(data: unknown, sourceOf?: SourceOf): Budget {
  if (!isRecord(data) || !Object.hasOwn(data, 'budget')) throw new BudgetError('the configuration has no budget section');
  const section = data['budget'];
  if (!isRecord(section)) throw new BudgetError('budget must be a mapping');
  onlyKeys(section, 'budget', ['stop_fraction', 'notice_fraction', 'providers']);
  const stop = fraction(section, 'stop_fraction', sourceOf);
  const notice = fraction(section, 'notice_fraction', sourceOf);
  if (notice.value > stop.value || compareDecimal(notice.text, stop.text) > 0) throw new BudgetError('budget.notice_fraction must not be above budget.stop_fraction');
  const raw = section['providers'];
  if (!isRecord(raw) || Object.keys(raw).length < 1 || Object.keys(raw).length > 16) throw new BudgetError('budget.providers must name 1 to 16 providers');
  const providers = new Map<string, ProviderBudget>();
  for (const [name, entry] of Object.entries(raw)) {
    if (!PROVIDER_NAME.test(name)) throw new BudgetError('budget.providers has a name that is not accepted');
    const where = `budget.providers.${name}`;
    if (!isRecord(entry)) throw new BudgetError(`${where} must be a mapping`);
    onlyKeys(entry, where, ['usd', 'monthly_usd']);
    const amount = (key: 'usd' | 'monthly_usd'): { value: number; text: string } => {
      const value = entry[key];
      const range = `${where}.${key} must be a finite number above 0 and at most ${String(MAX_BUDGET_USD)}`;
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAX_BUDGET_USD) throw new BudgetError(range);
      const text = writtenAs(value, ['budget', 'providers', name, key], sourceOf);
      if (compareDecimal(text, '0') <= 0 || compareDecimal(text, String(MAX_BUDGET_USD)) > 0) throw new BudgetError(range);
      return { value, text };
    };
    const usd = amount('usd');
    const budgetNano = usdToNano(usd.text, 'down');
    const stopLineNano = fractionOf(budgetNano, stop.text);
    const noticeLineNano = fractionOf(budgetNano, notice.text);
    if (noticeLineNano < 1n) throw new BudgetError(`${where}.usd is too small to draw a line in nano-dollars`);
    const monthly = amount('monthly_usd');
    const monthNano = usdToNano(monthly.text, 'down');
    const monthStopLineNano = fractionOf(monthNano, stop.text);
    const monthNoticeLineNano = fractionOf(monthNano, notice.text);
    // The lines themselves are compared, as drawn in nano-dollars and rounded down. A month as large as the total, or
    // below it by less than the rounding takes away, draws a line where the total's is and never refuses before it.
    if (monthStopLineNano >= stopLineNano || monthNoticeLineNano >= noticeLineNano) {
      throw new BudgetError(`${where}.monthly_usd must be below ${where}.usd by enough to draw its stop and notice lines below the total's`);
    }
    if (monthNoticeLineNano < 1n) throw new BudgetError(`${where}.monthly_usd is too small to draw a line in nano-dollars`);
    providers.set(name, { usd: usd.value, budgetNano, stopLineNano, noticeLineNano, monthlyUsd: monthly.value, monthNano, monthStopLineNano, monthNoticeLineNano });
  }
  return { stopFraction: stop.value, noticeFraction: notice.value, providers };
}

/** Reads the budget section of a YAML file, the loop configuration in the image. */
export function loadBudget(file: string): Budget {
  let bytes: Buffer;
  try {
    bytes = readWhole(file);
  } catch {
    throw new BudgetError('the budget file cannot be read');
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new BudgetError('the budget file is not valid UTF-8');
  }
  // YAML 1.1, which scripts/build-loop-config.py reads with, takes these three for line breaks, and YAML 1.2 takes
  // them for characters of a line. The script refuses them anywhere in the file, and so does the service.
  const odd = /[\u0085\u2028\u2029]/.exec(text);
  if (odd !== null) {
    const name = `U+${odd[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
    throw new BudgetError(`the budget file holds ${name}, which YAML 1.1 reads as a line break and YAML 1.2 does not`);
  }
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true, stringKeys: true, prettyErrors: false });
  if (doc.errors.length > 0) throw new BudgetError(`the budget file is not valid YAML: ${doc.errors[0]?.code ?? 'error'}`);
  if (doc.warnings.length > 0) throw new BudgetError(`the budget file has a YAML warning: ${doc.warnings[0]?.code ?? 'warning'}`);
  // A tag on a key or a mapping is refused anywhere in the section, as the configuration script refuses it.
  // A tagged number is refused below, where its text is read.
  const tagged = taggedIn(doc.get('budget', true), 'budget');
  if (tagged !== undefined) throw new BudgetError(`${tagged} has a YAML tag, which is not accepted`);
  let data: unknown;
  try {
    data = doc.toJS({ maxAliasCount: 0 });
  } catch {
    throw new BudgetError('the budget file uses a YAML alias, which is not accepted');
  }
  // YAML 1.2 reads 0x10, 0o17 and 2.4e2 as numbers, and YAML 1.1, which the
  // configuration script reads with, reads some of them otherwise. Only a
  // plain decimal means the same to both.
  const sourceOf: SourceOf = (keys) => {
    const node = doc.getIn(keys, true);
    // An explicit tag such as !!int or !!str is refused, as the configuration script refuses it.
    return isScalar(node) && node.type === 'PLAIN' && node.tag === undefined && typeof node.source === 'string' ? node.source : undefined;
  };
  return budgetFromData(data, sourceOf);
}

/**
 * Where under a node of the budget section a key or a collection carries an
 * explicit tag, named as the configuration script names it: a tagged key by
 * the mapping it is in. Undefined when there is none.
 */
function taggedIn(node: unknown, where: string): string | undefined {
  if (!isMap(node) && !isSeq(node)) return undefined;
  if (node.tag !== undefined) return where;
  for (const [i, item] of node.items.entries()) {
    if (isPair(item)) {
      if (isNode(item.key) && item.key.tag !== undefined) return where;
      const found = taggedIn(item.value, `${where}.${isScalar(item.key) ? String(item.key.value) : '?'}`);
      if (found !== undefined) return found;
    } else {
      const found = taggedIn(item, `${where}[${String(i)}]`);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** A whole small file, read with the same care as the journal: no link followed, a regular file only. */
export function readWhole(file: string): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 4 * 1024 * 1024) throw new Error('not a small regular file');
    const buffer = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) {
      const n = readSync(fd, buffer, got, st.size - got, got);
      if (n === 0) break;
      got += n;
    }
    return buffer.subarray(0, got);
  } finally {
    closeSync(fd);
  }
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
  /** A number, or the amount as it was written in the request, which is read exactly. */
  usd: number | string;
  /** On a settle: true when this amount corrects one already settled under the ref. */
  correction?: boolean;
  /** On a reserve: `run` when the reservation is a run's own, the one thing the runner starts a run under. */
  kind?: 'run';
}

export interface LedgerAnswer {
  status: number;
  body: Record<string, unknown>;
}

/** What each provider can still hold now, in nano-dollars, or the answer that refuses to say. */
export type Headroom = { ok: true; nano: ReadonlyMap<string, bigint> } | { ok: false; answer: LedgerAnswer };

export const LEDGER_TEXT = {
  unknownProvider: 'body.provider is not a configured provider',
  refused: 'the reservation would take the provider past its stop line',
  refusedMonth: "the reservation would take the provider past this month's stop line",
  unknownRef: 'nothing is recorded under this ref',
  reservedOtherwise: 'the ref already holds a reservation with another amount, provider or kind',
  closed: 'the ref is closed, because it was settled or released',
  settledOtherwise: 'the ref was already settled with another amount or provider',
  nothingToCorrect: 'there is no settled amount under this ref to correct',
  otherProvider: 'the ref holds a reservation for another provider',
  alreadySettled: 'the ref is already settled',
  notReserved: 'no reservation is held under this ref',
  notCrossed: 'the notice line has not been crossed',
  unreadable: 'the ledger journal could not be read, so the ledger accepts nothing until it is repaired',
  missing: 'there is no ledger journal and CONTROL_LEDGER_NEW is not yes, so the ledger accepts nothing',
  unwritable: 'the ledger journal could not be written, so the ledger accepts nothing until the journal can be written and the service has restarted',
  changed: 'the ledger journal was changed by something other than this service, so the ledger accepts nothing until the service restarts',
  notWritten: 'the ledger journal could not be written, so nothing was recorded',
  full: 'the ledger journal is full, so nothing was recorded',
  nearlyFull: 'the ledger journal is nearly full, so it accepts only the settle or release of a reservation already held, and acknowledgements',
  tooManyOpen: 'too many reservations are open, so no new reservation is accepted until one is settled or released',
  lowerCorrection: 'a correction must be higher than the amount already settled, because a settled amount is never lowered',
  clockBehind: 'the clock is more than an hour behind the latest time in the ledger journal, so no reservation is made until the clock has caught up',
  outcomeUnknown: 'a write to the ledger journal failed and could not be taken back, so whether it was recorded is not known, and the ledger accepts no change until the service restarts',
} as const;

// ------------------------------------------------------------------ journal

export const LEDGER_FILE = 'ledger.jsonl';
/**
 * A journal larger than this is not read. The replay of a journal this size
 * made of the smallest entries, measured as the README says, stays well
 * inside the container's 256 MiB.
 */
export const MAX_JOURNAL_BYTES = 8 * 1024 * 1024;
/**
 * Room kept at the end of the journal for the lines that close the open
 * reservations. Past the reservation limit, which is this far below the full
 * size, the ledger takes only the settle or release of a reservation it holds,
 * and an acknowledgement that leaves room for those. At most this many bytes
 * divided by MAX_LINE_BYTES reservations may be open at once, so every one of
 * them can always be closed.
 */
export const RESERVE_HEADROOM_BYTES = 512 * 1024;
/** No line the ledger writes is longer than this. A test writes the longest one. */
export const MAX_LINE_BYTES = 512;
/** How far the clock may be behind the latest time in the journal before reservations are refused. */
export const CLOCK_BEHIND_MS = 60 * 60 * 1000;

export interface FileState {
  dev: number;
  ino: number;
  size: number;
  regular: boolean;
  /** Modification and change times in nanoseconds, so two writes in one millisecond differ. */
  mtimeNs: bigint;
  ctimeNs: bigint;
}

/** The file operations the ledger uses, so that tests can make them fail. */
export interface LedgerFs {
  /** Opens for reading without following a link and without waiting on a FIFO. */
  openRead(file: string): number;
  /** Opens for appending without following a link. `create` makes a new file and fails if one is there. */
  openAppend(file: string, create: boolean): number;
  fstat(fd: number): FileState;
  /** The file at a path, without following a link. */
  lstat(file: string): FileState;
  read(fd: number, buffer: Buffer, offset: number): number;
  write(fd: number, data: Buffer): void;
  fsync(fd: number): void;
  truncate(fd: number, length: number): void;
  close(fd: number): void;
  syncDir(dir: string): void;
}

function state(st: BigIntStats): FileState {
  return { dev: Number(st.dev), ino: Number(st.ino), size: Number(st.size), regular: st.isFile(), mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs };
}

export const REAL_LEDGER_FS: LedgerFs = {
  openRead: (file) => openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK),
  openAppend: (file, create) => openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | (create ? constants.O_CREAT | constants.O_EXCL : 0), 0o600),
  fstat: (fd) => state(fstatSync(fd, { bigint: true })),
  lstat: (file) => state(lstatSync(file, { bigint: true })),
  read: (fd, buffer, offset) => readSync(fd, buffer, offset, buffer.length - offset, offset),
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
  close: (fd) => {
    closeSync(fd);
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
  | { op: 'created'; at: string }
  // Only a reserve carries a kind. A journal from before kinds has none, which means "not a run".
  | ({ op: 'reserve'; ref: string; provider: string; nano: bigint; at: string; kind?: 'run' } & LedgerNotes)
  | ({ op: 'settle' | 'correct'; ref: string; provider: string; nano: bigint; at: string } & LedgerNotes)
  | { op: 'release'; ref: string; at: string }
  | { op: 'ack'; provider: string; line: bigint; at: string };

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/**
 * Whether a journal time is one the ledger could have written. Every time it
 * writes comes from toISOString, so a time that does not come back from it
 * unchanged was not written here. Date.parse takes 2026-11-31 for 1 December
 * and 24:00 for midnight of the next day, while the month is read from the
 * text, so such a line would count in one month and date in another.
 */
function isWrittenTime(at: string): boolean {
  if (!TIME.test(at)) return false;
  const ms = Date.parse(at);
  return Number.isFinite(ms) && new Date(ms).toISOString() === at;
}

/**
 * The calendar month in UTC of a time in the form the ledger writes, as
 * 2026-12. Every time in the journal has passed isWrittenTime, and the
 * ledger's own times come from toISOString, which is always in UTC.
 */
export function monthOf(at: string): string {
  return at.slice(0, 7);
}
const NANO = /^(0|[1-9][0-9]{0,29})$/;
const JOURNAL_LIMITS = { maxDepth: 1, maxTokens: 64 };

// The key order here is the order of the grammar below, which recognises the
// unfinished start of a line.
function serialise(entry: Entry): string {
  switch (entry.op) {
    case 'created':
      return JSON.stringify({ op: entry.op, at: entry.at });
    case 'reserve':
    case 'settle':
    case 'correct': {
      const notes = { ...(entry.model === undefined ? {} : { model: entry.model }), ...(entry.issue_key === undefined ? {} : { issue_key: entry.issue_key }), ...(entry.source === undefined ? {} : { source: entry.source }) };
      const kind = entry.op === 'reserve' && entry.kind !== undefined ? { kind: entry.kind } : {};
      return JSON.stringify({ op: entry.op, ref: entry.ref, provider: entry.provider, at: entry.at, ...notes, ...kind, nano: entry.nano.toString() });
    }
    case 'release':
      return JSON.stringify({ op: entry.op, ref: entry.ref, at: entry.at });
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
  if (at === undefined || !isWrittenTime(at)) return 'no valid time';
  const op = v['op'];
  if (op === 'created') {
    if (!has(['op', 'at'])) return 'fields not as written';
    return { op, at };
  }
  if (op === 'reserve' || op === 'settle' || op === 'correct') {
    if (!has(['op', 'ref', 'provider', 'nano', 'at'], op === 'reserve' ? ['model', 'issue_key', 'source', 'kind'] : ['model', 'issue_key', 'source'])) return 'fields not as written';
    const ref = text('ref');
    const provider = text('provider');
    const nano = text('nano');
    if (ref === undefined || !isRef(ref)) return 'no valid ref';
    if (provider === undefined || !providers.has(provider)) return 'a provider that is not configured';
    if (nano === undefined || !NANO.test(nano)) return 'no valid amount';
    const amount = BigInt(nano);
    if ((op === 'reserve' || op === 'correct') && amount === 0n) return `a ${op === 'reserve' ? 'reservation' : 'correction'} of nothing`;
    const entry: Extract<Entry, { nano: bigint }> = { op, ref, provider, nano: amount, at };
    if (Object.hasOwn(v, 'kind')) {
      // A reserve may say it is a run's, with that one word. Nothing else is written with a kind.
      if (entry.op !== 'reserve' || v['kind'] !== 'run') return 'no valid kind';
      entry.kind = 'run';
    }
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

// --------------------------------------------------- the start of a line
//
// The lines this ledger writes, as a grammar, to tell the unfinished start of
// one from anything else. A literal, a run of characters from a class, or a
// choice between sequences.

type Part = { lit: string } | { run: [first: RegExp, rest: RegExp, min: number, max: number] } | { any: Part[][] };

const digits = (n: number): Part => ({ run: [/[0-9]/, /[0-9]/, n, n] });
const TIME_PARTS: Part[] = [digits(4), { lit: '-' }, digits(2), { lit: '-' }, digits(2), { lit: 'T' }, digits(2), { lit: ':' }, digits(2), { lit: ':' }, digits(2), { lit: '.' }, digits(3), { lit: 'Z' }];
const REF_PART: Part = { run: [/[A-Za-z0-9]/, /[A-Za-z0-9._:-]/, 1, 64] };
const NANO_PART: Part = { any: [[{ lit: '0' }], [{ run: [/[1-9]/, /[0-9]/, 1, 30] }]] };
const optional = (parts: Part[]): Part => ({ any: [parts, []] });

function lineGrammar(providers: readonly string[]): Part[][] {
  const provider: Part = { any: providers.map((p) => [{ lit: p }]) };
  // A reserve, a settle and a correction share their fields, and only a reserve may say it is a run's.
  const spend = (ops: string[], kind: boolean): Part[] => [
    { lit: '{"op":"' },
    { any: ops.map((op) => [{ lit: op }]) },
    { lit: '","ref":"' },
    REF_PART,
    { lit: '","provider":"' },
    provider,
    { lit: '","at":"' },
    ...TIME_PARTS,
    { lit: '"' },
    optional([{ lit: ',"model":"' }, { run: [/[a-z0-9]/, /[a-z0-9./_-]/, 1, 100] }, { lit: '"' }]),
    optional([{ lit: ',"issue_key":"' }, { run: [/[A-Z]/, /[A-Z0-9]/, 1, 19] }, { lit: '-' }, { run: [/[0-9]/, /[0-9]/, 1, 18] }, { lit: '"' }]),
    optional([{ lit: ',"source":"' }, { run: [/[a-z]/, /[a-z0-9_-]/, 1, 32] }, { lit: '"' }]),
    ...(kind ? [optional([{ lit: ',"kind":"run"' }])] : []),
    { lit: ',"nano":"' },
    NANO_PART,
    { lit: '"}' },
  ];
  return [
    spend(['reserve'], true),
    spend(['settle', 'correct'], false),
    [{ lit: '{"op":"release","ref":"' }, REF_PART, { lit: '","at":"' }, ...TIME_PARTS, { lit: '"}' }],
    [{ lit: '{"op":"ack","provider":"' }, provider, { lit: '","line":"' }, NANO_PART, { lit: '","at":"' }, ...TIME_PARTS, { lit: '"}' }],
  ];
}

/** True when s ends before the parts are matched in full: a strict prefix of a line. */
function strictPrefix(s: string, parts: readonly Part[], k: number, pos: number): boolean {
  if (pos === s.length) return k < parts.length;
  const part = parts[k];
  if (part === undefined) return false;
  if ('lit' in part) {
    for (let j = 0; j < part.lit.length; j++) {
      if (pos + j === s.length) return true;
      if (s[pos + j] !== part.lit[j]) return false;
    }
    return strictPrefix(s, parts, k + 1, pos + part.lit.length);
  }
  if ('run' in part) {
    const [first, rest, min, max] = part.run;
    let n = 0;
    while (pos + n < s.length && n < max && (n === 0 ? first : rest).test(s[pos + n] ?? '')) n++;
    if (pos + n === s.length) return true;
    if (n < min) return false;
    // What follows a run is never in the run's class, so the longest run is the only one.
    return strictPrefix(s, parts, k + 1, pos + n);
  }
  return part.any.some((choice) => strictPrefix(s, [...choice, ...parts.slice(k + 1)], 0, pos));
}

/** The first line of every journal, which says when it was created. */
const CREATED_LINE: Part[] = [{ lit: '{"op":"created","at":"' }, ...TIME_PARTS, { lit: '"}' }];

/** A file that is empty or holds only the unfinished start of the first line: a journal whose creation did not finish. */
function isUnfinishedCreation(bytes: Buffer): boolean {
  if (bytes.length === 0) return true;
  for (const byte of bytes) if (byte < 0x20 || byte > 0x7e) return false;
  return strictPrefix(bytes.toString('latin1'), CREATED_LINE, 0, 0);
}

/** A last line that is the unfinished start of a line this ledger writes after the first. */
function isTornLine(tail: Buffer, providers: readonly string[]): boolean {
  if (tail.length === 0 || tail.length >= MAX_LINE_BYTES) return false;
  // Every line is printable ASCII, which also rules out NUL, CR and invalid UTF-8.
  for (const byte of tail) if (byte < 0x20 || byte > 0x7e) return false;
  const s = tail.toString('latin1');
  return lineGrammar(providers).some((parts) => strictPrefix(s, parts, 0, 0));
}

// ------------------------------------------------------------------ ledger

// `run` says whether the ref was reserved with the kind run. It stays with the ref once it is settled or released, and so
// do the notes it was reserved with, or for a ref settled without a reservation the notes of its settle.
type RefState =
  | { state: 'reserved'; provider: string; nano: bigint; since: string; run: boolean; notes: LedgerNotes }
  | {
      state: 'settled';
      provider: string;
      nano: bigint;
      releasedNano: bigint;
      /** Whether a write for this ref, its settle or a correction, crossed the notice line. */
      crossed: boolean;
      afterRelease: boolean;
      /** The amounts this ref held before its corrections, oldest first: the settle, then each correction but the latest. */
      earlier: bigint[] | undefined;
      run: boolean;
      notes: LedgerNotes;
      /** The amount the reservation held before this ref was settled, or undefined for a ref settled without one. */
      heldNano: bigint | undefined;
    }
  | { state: 'released'; provider: string; nano: bigint; run: boolean; notes: LedgerNotes };

interface Totals {
  spent: bigint;
  /** Spend by the calendar month, in UTC, of the line that recorded it, as 2026-12. */
  months: Map<string, bigint>;
  reserved: bigint;
  open: number;
  crossedAt: string | undefined;
  acknowledgedAt: string | undefined;
  /** Settles that arrived for a ref already released: the caller released a run that did spend. */
  lateSettles: number;
  lateNano: bigint;
  /** Corrections that raised a settled amount, and what they added. */
  corrections: number;
  correctedNano: bigint;
}

export type LedgerProblem = 'unreadable' | 'missing' | 'unwritable' | 'changed' | 'outcome_unknown';

export interface LedgerOptions {
  fs?: LedgerFs;
  now?: () => Date;
  /** Whether a missing or empty journal may be started. CONTROL_LEDGER_NEW=yes in the service. */
  createIfMissing?: boolean;
  /** For tests. MAX_JOURNAL_BYTES otherwise. */
  maxJournalBytes?: number;
  /** For tests. RESERVE_HEADROOM_BYTES otherwise. */
  reserveHeadroomBytes?: number;
  /** Told when the ledger stops accepting after it has started. */
  onProblem?: (problem: LedgerProblem, detail: string) => void;
}

/** What a write does to the open reservations, which decides whether it may go past the reservation limit. */
type WriteKind = 'reserve' | 'closing' | 'ack' | 'other';

/** The most open reservations GET /ledger lists, oldest first. */
const MAX_LISTED = 100;

export class Ledger {
  /** Set when the ledger accepts nothing. */
  problem: LedgerProblem | undefined;
  /** What went wrong, for the log. Never shown in an answer. */
  detail: string | undefined;
  /** Bytes of an unfinished last line dropped at start. */
  tornBytesDropped = 0;
  /** True when the last line was a whole entry without its line break, and the break was added at start. */
  lineBreakAdded = false;
  /** True when this start began the journal: created it, or wrote the first line of an empty one. */
  created = false;

  private readonly file: string;
  private readonly fs: LedgerFs;
  private readonly now: () => Date;
  private readonly maxJournalBytes: number;
  private readonly reserveLimit: number;
  private readonly maxOpen: number;
  private readonly onProblem: ((problem: LedgerProblem, detail: string) => void) | undefined;
  private readonly refs = new Map<string, RefState>();
  private readonly totals = new Map<string, Totals>();
  private fd: number | undefined;
  /** The file this ledger writes, as it left it after its own last write. */
  private seen: FileState | undefined;
  private size = 0;
  private entries = 0;
  /**
   * The latest time of any line in the journal, read at start and moved on by
   * every write. A line counts in the month of the later of its own time and
   * this, so the month never goes back when the clock does.
   */
  private latest: string | undefined;
  private open = 0;
  private started = false;

  constructor(
    private readonly dataDir: string,
    private readonly budget: Budget,
    private readonly options: LedgerOptions = {},
  ) {
    this.file = path.join(dataDir, LEDGER_FILE);
    this.fs = options.fs ?? REAL_LEDGER_FS;
    this.now = options.now ?? (() => new Date());
    this.maxJournalBytes = options.maxJournalBytes ?? MAX_JOURNAL_BYTES;
    const headroom = options.reserveHeadroomBytes ?? RESERVE_HEADROOM_BYTES;
    this.reserveLimit = this.maxJournalBytes - headroom;
    this.maxOpen = Math.floor(headroom / MAX_LINE_BYTES);
    this.onProblem = options.onProblem;
    for (const name of budget.providers.keys()) {
      this.totals.set(name, { spent: 0n, months: new Map(), reserved: 0n, open: 0, crossedAt: undefined, acknowledgedAt: undefined, lateSettles: 0, lateNano: 0n, corrections: 0, correctedNano: 0n });
    }
    this.load();
    this.started = true;
  }

  hasProvider(name: string): boolean {
    return this.budget.providers.has(name);
  }

  /** True once a new reservation may no longer fit below the reservation limit. */
  private get nearlyFull(): boolean {
    return this.size + MAX_LINE_BYTES > this.reserveLimit;
  }

  /** ok, nearly_full when reservations are about to stop for want of room, or why the ledger accepts nothing. */
  get health(): 'ok' | 'nearly_full' | LedgerProblem {
    return this.problem ?? (this.nearlyFull ? 'nearly_full' : 'ok');
  }

  private fail(problem: LedgerProblem, detail: string): void {
    if (this.problem !== undefined) return;
    this.problem = problem;
    this.detail = detail;
    if (this.started) this.onProblem?.(problem, detail);
  }

  private closeQuietly(fd: number): void {
    try {
      this.fs.close(fd);
    } catch {
      // Nothing more can be done.
    }
  }

  /** Notes the file as this ledger's own write left it, so the next check does not take that write for another's. */
  private remember(fd: number): void {
    this.seen = this.fs.fstat(fd);
  }

  private load(): void {
    let readFd: number;
    try {
      readFd = this.fs.openRead(this.file);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') this.create();
      else this.fail('unreadable', code === 'ELOOP' ? 'the journal is a symbolic link' : 'the journal cannot be opened');
      return;
    }
    let bytes: Buffer;
    let read: FileState;
    try {
      read = this.fs.fstat(readFd);
      // The size is known before anything is read, so a large or endless file costs nothing.
      if (!read.regular) {
        this.fail('unreadable', 'the journal is not a regular file');
        return;
      }
      if (read.size > this.maxJournalBytes) {
        this.fail('unreadable', 'the journal is larger than the ledger reads');
        return;
      }
      bytes = Buffer.alloc(read.size);
      let got = 0;
      while (got < read.size) {
        const n = this.fs.read(readFd, bytes, got);
        if (n === 0) break;
        got += n;
      }
      if (got !== read.size) {
        this.fail('unreadable', 'the journal changed while it was read');
        return;
      }
    } catch {
      this.fail('unreadable', 'the journal cannot be read');
      return;
    } finally {
      this.closeQuietly(readFd);
    }

    // A journal begins with the line that says it was created. An empty file,
    // or one cut off inside that line, is a creation that did not finish, or a
    // journal emptied by hand. Only CONTROL_LEDGER_NEW=yes starts it again.
    if (isUnfinishedCreation(bytes)) {
      if (this.options.createIfMissing !== true) {
        this.fail('unreadable', 'the journal is empty or holds only the start of its first line, and a new one was not allowed');
        return;
      }
      this.begin(read);
      return;
    }

    const decoder = new TextDecoder('utf-8', { fatal: true });
    let pos = 0;
    let lineNo = 0;
    for (;;) {
      const end = bytes.indexOf(0x0a, pos);
      if (end < 0) break;
      lineNo += 1;
      const problem = this.replay(bytes.subarray(pos, end), decoder, lineNo === 1);
      if (problem !== undefined) {
        this.fail('unreadable', `journal line ${String(lineNo)}: ${problem}`);
        return;
      }
      pos = end + 1;
    }
    let whole = pos;
    let addBreak = false;
    const tail = bytes.subarray(pos);
    if (tail.length > 0) {
      // A whole entry without its line break, as an editor may save it, is kept.
      if (tail.length <= MAX_LINE_BYTES && this.replay(tail, decoder, lineNo === 0) === undefined) {
        whole = bytes.length;
        addBreak = true;
      } else if (lineNo === 0 || !isTornLine(tail, [...this.budget.providers.keys()])) {
        this.fail('unreadable', lineNo === 0 ? 'the journal does not begin with the line that says it was created' : 'the last line is neither a whole entry nor the unfinished start of one');
        return;
      }
    }

    try {
      this.fd = this.fs.openAppend(this.file, false);
      const opened = this.fs.fstat(this.fd);
      if (!sameFile(opened, read)) {
        this.fail('changed', 'the journal was replaced or written while it was read');
        return;
      }
      if (addBreak) {
        this.fs.write(this.fd, Buffer.from('\n'));
        this.fs.fsync(this.fd);
        this.lineBreakAdded = true;
        whole += 1;
      } else if (whole < bytes.length) {
        // The unfinished line was never answered. Cut it off, so that the next
        // entry starts on a line of its own.
        this.fs.truncate(this.fd, whole);
        this.fs.fsync(this.fd);
        this.tornBytesDropped = bytes.length - whole;
      }
      this.remember(this.fd);
    } catch {
      this.fail('unwritable', 'the journal could not be opened for writing, or its last line could not be mended');
      return;
    }
    this.size = whole;
  }

  /** Applies one line at start. A string says why the journal cannot be read. */
  private replay(line: Buffer, decoder: { decode(input: Uint8Array): string }, first: boolean): string | undefined {
    let text: string;
    try {
      text = decoder.decode(line);
    } catch {
      return 'not valid UTF-8';
    }
    const entry = readEntry(text, this.budget.providers);
    if (typeof entry === 'string') return entry;
    if (first !== (entry.op === 'created')) return first ? 'the journal does not begin with the line that says it was created' : 'a second line saying the journal was created';
    if (entry.op === 'created') {
      this.noteTime(entry.at);
      return undefined;
    }
    const problem = this.apply(entry).problem;
    if (problem === undefined) this.entries += 1;
    return problem;
  }

  /** A journal that is not there: created, with its first line, when allowed. */
  private create(): void {
    if (this.options.createIfMissing !== true) {
      this.fail('missing', 'there is no journal, and a new one was not allowed');
      return;
    }
    try {
      this.fd = this.fs.openAppend(this.file, true);
      this.writeFirstLine(this.fd);
      // A new file's name is durable only once its directory is.
      this.fs.syncDir(this.dataDir);
      this.remember(this.fd);
    } catch {
      this.fail('unwritable', 'a new journal could not be created');
      return;
    }
    this.created = true;
  }

  /** An empty journal, or one whose creation did not finish: started again, when allowed. */
  private begin(read: FileState): void {
    try {
      this.fd = this.fs.openAppend(this.file, false);
      if (!sameFile(this.fs.fstat(this.fd), read)) {
        this.fail('changed', 'the journal was replaced or written while it was read');
        return;
      }
      if (read.size > 0) this.fs.truncate(this.fd, 0);
      this.writeFirstLine(this.fd);
      this.remember(this.fd);
    } catch {
      this.fail('unwritable', 'the journal could not be started');
      return;
    }
    this.created = true;
  }

  private writeFirstLine(fd: number): void {
    const at = this.at();
    const line = Buffer.from(`${serialise({ op: 'created', at })}\n`, 'utf8');
    this.fs.write(fd, line);
    this.fs.fsync(fd);
    this.size = line.length;
    this.noteTime(at);
  }

  /**
   * Before every operation: the file at the path must still be the one this
   * ledger opened, with the size and the modification and change times its
   * own last write left. Two processes writing one journal, a journal edited,
   * replaced or removed, stop the ledger here.
   */
  private check(): LedgerAnswer | undefined {
    if (this.problem !== undefined) return this.refusal();
    if (this.fd === undefined || this.seen === undefined) {
      this.fail('unwritable', 'the journal is not open');
      return this.refusal();
    }
    try {
      const open = this.fs.fstat(this.fd);
      const named = this.fs.lstat(this.file);
      if (!named.regular || named.dev !== this.seen.dev || named.ino !== this.seen.ino || open.dev !== this.seen.dev || open.ino !== this.seen.ino) {
        this.fail('changed', 'the file at the journal path is no longer the one this service opened');
      } else if (open.size !== this.size) {
        this.fail('changed', 'the journal has a size this service did not leave it at');
      } else if (open.mtimeNs !== this.seen.mtimeNs || open.ctimeNs !== this.seen.ctimeNs) {
        this.fail('changed', 'the journal was written by something other than this service');
      }
    } catch {
      this.fail('changed', 'the journal is no longer at its path');
    }
    return this.problem === undefined ? undefined : this.refusal();
  }

  /** Applies an entry to the state in memory. A problem means the entry could not have been written by this ledger. */
  private apply(entry: Exclude<Entry, { op: 'created' }>): { problem?: string; releasedNano?: bigint; crossedNow?: boolean; afterRelease?: boolean; correctedFromNano?: bigint } {
    // The same at start as when the line was written: the later of its time and every time before it.
    const month = monthOf(this.noteTime(entry.at));
    if (entry.op === 'ack') {
      const t = this.totals.get(entry.provider);
      const b = this.budget.providers.get(entry.provider);
      if (t === undefined || b === undefined) return { problem: 'a provider that is not configured' };
      // An acknowledgement is given for a line that has been crossed. One that
      // comes before its crossing would silence a notice nobody was told of.
      if (t.spent < entry.line) return { problem: 'an acknowledgement before its notice line was crossed' };
      // It counts for the notice line it was given for. When a budget change moves
      // the line, the new crossing needs an acknowledgement of its own.
      if (entry.line === b.noticeLineNano && t.acknowledgedAt === undefined) t.acknowledgedAt = entry.at;
      return {};
    }
    const existing = this.refs.get(entry.ref);
    if (entry.op === 'reserve') {
      const t = this.totals.get(entry.provider);
      if (t === undefined) return { problem: 'a provider that is not configured' };
      if (existing !== undefined) return { problem: 'a ref reserved twice' };
      if (this.open >= this.maxOpen) return { problem: 'more reservations open at once than the ledger allows' };
      this.refs.set(entry.ref, { state: 'reserved', provider: entry.provider, nano: entry.nano, since: entry.at, run: entry.kind === 'run', notes: Ledger.notes(entry) });
      t.reserved += entry.nano;
      t.open += 1;
      this.open += 1;
      return {};
    }
    if (entry.op === 'release') {
      if (existing === undefined) return { problem: 'a release of a ref never reserved' };
      if (existing.state !== 'reserved') return { problem: 'a ref released after it was closed' };
      const t = this.totals.get(existing.provider);
      if (t === undefined) return { problem: 'a provider that is not configured' };
      t.reserved -= existing.nano;
      t.open -= 1;
      this.open -= 1;
      this.refs.set(entry.ref, { state: 'released', provider: existing.provider, nano: existing.nano, run: existing.run, notes: existing.notes });
      return { releasedNano: existing.nano };
    }
    const t = this.totals.get(entry.provider);
    const b = this.budget.providers.get(entry.provider);
    if (t === undefined || b === undefined) return { problem: 'a provider that is not configured' };
    const cross = (): boolean => {
      if (t.crossedAt !== undefined || t.spent < b.noticeLineNano) return false;
      t.crossedAt = entry.at;
      return true;
    };
    if (entry.op === 'correct') {
      if (existing?.state !== 'settled' || existing.provider !== entry.provider) return { problem: 'a correction of a ref not settled for that provider' };
      if (entry.nano <= existing.nano) return { problem: 'a correction that does not raise the settled amount' };
      const added = entry.nano - existing.nano;
      t.spent += added;
      addToMonth(t, month, added);
      t.corrections += 1;
      t.correctedNano += added;
      if (existing.afterRelease) t.lateNano += added;
      const crossedNow = cross();
      this.refs.set(entry.ref, { ...existing, nano: entry.nano, crossed: existing.crossed || crossedNow, earlier: [...(existing.earlier ?? []), existing.nano] });
      return { releasedNano: existing.releasedNano, crossedNow, afterRelease: existing.afterRelease, correctedFromNano: existing.nano };
    }
    // settle
    let releasedNano = 0n;
    let afterRelease = false;
    if (existing !== undefined) {
      if (existing.state === 'settled') return { problem: 'a ref settled twice' };
      if (existing.state === 'reserved') {
        if (existing.provider !== entry.provider) return { problem: 'a settle for another provider than its reservation' };
        t.reserved -= existing.nano;
        t.open -= 1;
        this.open -= 1;
        releasedNano = existing.nano;
      } else {
        afterRelease = true;
        t.lateSettles += 1;
        t.lateNano += entry.nano;
      }
    }
    t.spent += entry.nano;
    addToMonth(t, month, entry.nano);
    const crossedNow = cross();
    this.refs.set(entry.ref, {
      state: 'settled',
      provider: entry.provider,
      nano: entry.nano,
      releasedNano,
      crossed: crossedNow,
      afterRelease,
      earlier: undefined,
      run: existing?.run ?? false,
      notes: existing === undefined ? Ledger.notes(entry) : existing.notes,
      heldNano: existing === undefined ? undefined : existing.nano,
    });
    return { releasedNano, crossedNow, afterRelease };
  }

  /**
   * Appends one entry and syncs it. An answer when it could not be written.
   *
   * The journal is read whole at start, so it has a size it may not pass, and
   * below that a reservation limit. A reservation is refused once the longest
   * line would no longer fit below the limit. Any other write that records
   * spend may go up to the limit. Only a write that closes an open
   * reservation may go past the limit unchecked, and an acknowledgement may as
   * long as it leaves a line's room for every open reservation. Since at most
   * maxOpen reservations are open, and the room past the limit holds that many
   * lines, every open reservation can always be settled or released.
   */
  private persist(entry: Entry, kind: WriteKind): LedgerAnswer | undefined {
    if (this.fd === undefined) return this.refusal();
    const data = Buffer.from(`${serialise(entry)}\n`, 'utf8');
    const end = this.size + data.length;
    if (end > this.maxJournalBytes) return { status: 503, body: { error: LEDGER_TEXT.full } };
    const pastLimit = end > this.reserveLimit;
    if (kind === 'reserve') {
      // A reservation stops a whole line short of the limit, so once any line
      // that records spend has been refused for want of room, no reservation
      // can follow it and commit money the journal could not record.
      if (this.nearlyFull) return { status: 503, body: { error: LEDGER_TEXT.nearlyFull } };
    } else if (kind === 'other') {
      if (pastLimit) return { status: 503, body: { error: LEDGER_TEXT.nearlyFull } };
    } else if (kind === 'ack' && pastLimit && end + this.open * MAX_LINE_BYTES > this.maxJournalBytes) {
      return { status: 503, body: { error: LEDGER_TEXT.nearlyFull } };
    }
    try {
      this.fs.write(this.fd, data);
      this.fs.fsync(this.fd);
    } catch {
      return this.cutBack(data);
    }
    this.size = end;
    try {
      this.remember(this.fd);
    } catch {
      // The line is written and synced, so it is applied and answered. The
      // next operation finds the file cannot be checked and stops.
      this.seen = undefined;
    }
    if (entry.op !== 'created') this.entries += 1;
    return undefined;
  }

  /**
   * After a failed write, takes the file back to its last whole entry, so a
   * half-written line does not run into the next one. Only bytes that are the
   * start of what this ledger tried to write are cut. Anything else is another
   * writer's, and cutting it would erase a line that writer was answered for,
   * so the ledger stops instead.
   *
   * In that case this caller's line may still be whole in the file, before or
   * after the other writer's, so the caller is told the outcome is not known.
   * The ledger itself stops as changed: memory now lacks the other writer's
   * lines as well, so it is no basis for a read, possibly stale or not.
   */
  private cutBack(tried: Buffer): LedgerAnswer {
    if (this.fd === undefined) return this.refusal();
    try {
      const now = this.fs.fstat(this.fd);
      if (now.size < this.size || now.size > this.size + tried.length || !this.endIsOurs(now.size, tried)) {
        this.fail('changed', 'a write failed and the journal holds bytes this service did not write');
        return { status: 503, body: { error: LEDGER_TEXT.outcomeUnknown, code: 'outcome_unknown' } };
      }
      this.fs.truncate(this.fd, this.size);
      this.fs.fsync(this.fd);
      this.remember(this.fd);
    } catch {
      // The line may be on disk whole, half or not at all, and the next start
      // reads whatever is there. Nobody can be told it was refused.
      this.fail('outcome_unknown', 'a write failed and the journal could not be cut back, so what it holds is not known');
      return this.refusal();
    }
    return { status: 500, body: { error: LEDGER_TEXT.notWritten } };
  }

  /** Whether the bytes past the last whole entry, up to `size`, are the start of `tried`. */
  private endIsOurs(size: number, tried: Buffer): boolean {
    if (size === this.size) return true;
    const fd = this.fs.openRead(this.file);
    try {
      if (!sameFile(this.fs.fstat(fd), { ...this.fs.fstat(this.fd ?? fd), size })) return false;
      const bytes = Buffer.alloc(size);
      let got = this.size;
      while (got < size) {
        const n = this.fs.read(fd, bytes, got);
        if (n === 0) return false;
        got += n;
      }
      return bytes.subarray(this.size).equals(tried.subarray(0, size - this.size));
    } finally {
      this.closeQuietly(fd);
    }
  }

  private refusal(): LedgerAnswer {
    if (this.problem === 'outcome_unknown') return { status: 503, body: { error: LEDGER_TEXT.outcomeUnknown, code: 'outcome_unknown' } };
    const text = { unreadable: LEDGER_TEXT.unreadable, missing: LEDGER_TEXT.missing, unwritable: LEDGER_TEXT.unwritable, changed: LEDGER_TEXT.changed } as const;
    return { status: 503, body: { error: text[this.problem ?? 'unwritable'] } };
  }

  private at(): string {
    return this.now().toISOString();
  }

  /** Moves the latest time in the journal on to a line's time when that is later. */
  private noteTime(at: string): string {
    // Every time has passed TIME, so times compare as text.
    if (this.latest === undefined || at > this.latest) this.latest = at;
    return this.latest;
  }

  /** The month a line written at this time counts in: that of the later of the time and the latest time in the journal. */
  private monthAt(at: string): string {
    return monthOf(this.latest !== undefined && this.latest > at ? this.latest : at);
  }

  /** True while the clock reads more than CLOCK_BEHIND_MS before the latest time in the journal. */
  private clockBehind(at: string): boolean {
    return this.latest !== undefined && Date.parse(this.latest) - Date.parse(at) > CLOCK_BEHIND_MS;
  }

  /**
   * A provider's state, with the month given beside the totals. `free_usd`
   * is the most a new reservation may hold under both lines, so a caller
   * that reads only it after a refusal is told the truth whichever line
   * refused. `total_free_usd` and `month.free_usd` give each line's own.
   */
  private summary(name: string, month: string): Record<string, unknown> {
    const b = this.budget.providers.get(name);
    const t = this.totals.get(name);
    if (b === undefined || t === undefined) return {};
    const room = roomUnder(b, t, month);
    const atLeastZero = (nano: bigint): bigint => (nano < 0n ? 0n : nano);
    const totalFree = atLeastZero(room.total);
    const monthSpent = spentIn(t, month);
    const monthFree = atLeastZero(room.month);
    return {
      budget_usd: nanoToUsd(b.budgetNano),
      stop_fraction: this.budget.stopFraction,
      notice_fraction: this.budget.noticeFraction,
      stop_line_usd: nanoToUsd(b.stopLineNano),
      notice_line_usd: nanoToUsd(b.noticeLineNano),
      spent_usd: nanoToUsd(t.spent),
      reserved_usd: nanoToUsd(t.reserved),
      free_usd: nanoToUsd(totalFree < monthFree ? totalFree : monthFree),
      total_free_usd: nanoToUsd(totalFree),
      month: {
        month,
        budget_usd: nanoToUsd(b.monthNano),
        stop_line_usd: nanoToUsd(b.monthStopLineNano),
        notice_line_usd: nanoToUsd(b.monthNoticeLineNano),
        spent_usd: nanoToUsd(monthSpent),
        // Every open hold, whichever month it was made in, since its settle lands in this month or a later one.
        reserved_usd: nanoToUsd(t.reserved),
        free_usd: nanoToUsd(monthFree),
        over_stop_line: monthSpent > b.monthStopLineNano,
        // A figure to read, reached as the total's notice line is crossed. The month has no notice of its own to acknowledge.
        notice_line_reached: monthSpent >= b.monthNoticeLineNano,
      },
      open_reservations: t.open,
      over_stop_line: t.spent > b.stopLineNano,
      settled_after_release: t.lateSettles,
      settled_after_release_usd: nanoToUsd(t.lateNano),
      corrections: t.corrections,
      corrections_usd: nanoToUsd(t.correctedNano),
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

  /**
   * Holds the most a run can cost, or refuses. A refusal records nothing and
   * says in `line` which line refused it: `total` when the provider's total
   * would be passed, which waiting for the next month does not mend, and
   * `month` when only the month's would be.
   */
  reserve(r: LedgerRequest): LedgerAnswer {
    const refused = this.check();
    if (refused !== undefined) return refused;
    const b = this.budget.providers.get(r.provider);
    const t = this.totals.get(r.provider);
    if (b === undefined || t === undefined) return { status: 400, body: { error: LEDGER_TEXT.unknownProvider } };
    const nano = usdToNano(r.usd, 'up');
    // One reading of the clock decides the month that is checked and the time the line is written with.
    const at = this.at();
    const month = this.monthAt(at);
    const existing = this.refs.get(r.ref);
    if (existing !== undefined) {
      if (existing.state !== 'reserved') return { status: 409, body: { error: LEDGER_TEXT.closed } };
      // A repeat must be the same reservation, its kind included, or a ref could be marked a run's after the fact.
      if (existing.provider !== r.provider || existing.nano !== nano || existing.run !== (r.kind === 'run')) return { status: 409, body: { error: LEDGER_TEXT.reservedOtherwise } };
      return { status: 200, body: { allowed: true, duplicate: true, ref: r.ref, provider: r.provider, reserved_usd: nanoToUsd(nano), ledger: this.summary(r.provider, month) } };
    }
    // A clock this far behind the journal is wrong, or the journal was written by one that ran ahead. Which month it is
    // is not known, so nothing new is held until the clock has caught up. No command lifts this.
    if (this.clockBehind(at)) return { status: 503, body: { error: LEDGER_TEXT.clockBehind, code: 'clock_behind' } };
    const refusal = (line: 'total' | 'month'): LedgerAnswer => ({
      status: 409,
      body: { error: line === 'total' ? LEDGER_TEXT.refused : LEDGER_TEXT.refusedMonth, allowed: false, line, ref: r.ref, provider: r.provider, ledger: this.summary(r.provider, month) },
    });
    const room = roomUnder(b, t, month);
    if (nano > room.total) return refusal('total');
    if (nano > room.month) return refusal('month');
    if (this.open >= this.maxOpen) return { status: 503, body: { error: LEDGER_TEXT.tooManyOpen } };
    const entry: Entry = { op: 'reserve', ref: r.ref, provider: r.provider, nano, at, ...Ledger.notes(r), ...(r.kind === 'run' ? { kind: 'run' as const } : {}) };
    const failed = this.persist(entry, 'reserve');
    if (failed !== undefined) return failed;
    this.apply(entry);
    return { status: 200, body: { allowed: true, duplicate: false, ref: r.ref, provider: r.provider, reserved_usd: nanoToUsd(nano), ledger: this.summary(r.provider, month) } };
  }

  /**
   * Records what a run cost and releases its reservation. Never refused for
   * being over the line. A repeat answers what the first settle answered. An
   * amount sent with `correction: true` raises one already settled, and a
   * settled amount is never lowered.
   */
  settle(r: LedgerRequest): LedgerAnswer {
    const refused = this.check();
    if (refused !== undefined) return refused;
    const t = this.totals.get(r.provider);
    if (t === undefined) return { status: 400, body: { error: LEDGER_TEXT.unknownProvider } };
    const nano = usdToNano(r.usd, 'up');
    // The spend counts in the month of this time, which the line is written with.
    const at = this.at();
    const existing = this.refs.get(r.ref);
    const answer = (state: Extract<RefState, { state: 'settled' }>, duplicate: boolean, crossedNow: boolean): LedgerAnswer => ({
      status: 200,
      body: {
        settled: true,
        duplicate,
        // A repeat of an amount this ref held before a correction. The answer
        // gives the amount it holds now.
        superseded: duplicate && nano !== state.nano,
        ref: r.ref,
        provider: r.provider,
        spent_usd: nanoToUsd(state.nano),
        released_usd: nanoToUsd(state.releasedNano),
        after_release: state.afterRelease,
        corrected: state.earlier !== undefined,
        corrected_from_usd: state.earlier === undefined ? null : nanoToUsd(state.earlier.at(-1) ?? 0n),
        // A repeat says the line was crossed only while that is still news.
        notice_crossed_now: duplicate ? state.crossed && t.acknowledgedAt === undefined : crossedNow,
        ledger: this.summary(r.provider, this.monthAt(at)),
      },
    });
    let entry: Entry;
    if (r.correction === true) {
      if (existing?.state !== 'settled') return { status: 409, body: { error: LEDGER_TEXT.nothingToCorrect } };
      if (existing.provider !== r.provider) return { status: 409, body: { error: LEDGER_TEXT.settledOtherwise } };
      if (nano <= existing.nano) {
        // A correction sent again after its answer was lost repeats one already recorded.
        const corrections = existing.earlier === undefined ? [] : [...existing.earlier.slice(1), existing.nano];
        if (corrections.includes(nano)) return answer(existing, true, false);
        return { status: 409, body: { error: LEDGER_TEXT.lowerCorrection } };
      }
      entry = { op: 'correct', ref: r.ref, provider: r.provider, nano, at, ...Ledger.notes(r) };
    } else if (existing?.state === 'settled') {
      if (existing.provider === r.provider && (nano === existing.nano || existing.earlier?.includes(nano) === true)) return answer(existing, true, false);
      return { status: 409, body: { error: LEDGER_TEXT.settledOtherwise } };
    } else {
      if (existing?.state === 'reserved' && existing.provider !== r.provider) return { status: 409, body: { error: LEDGER_TEXT.otherProvider } };
      entry = { op: 'settle', ref: r.ref, provider: r.provider, nano, at, ...Ledger.notes(r) };
    }
    const failed = this.persist(entry, entry.op === 'settle' && existing?.state === 'reserved' ? 'closing' : 'other');
    if (failed !== undefined) return failed;
    const applied = this.apply(entry);
    const now = this.refs.get(r.ref);
    if (now?.state !== 'settled') throw new Error('a settle was not applied');
    return answer(now, false, applied.crossedNow === true);
  }

  /** Frees the reservation of a run the runner refused to start. A repeat answers what the first release answered. */
  release(ref: string): LedgerAnswer {
    const refused = this.check();
    if (refused !== undefined) return refused;
    const existing = this.refs.get(ref);
    if (existing === undefined) return { status: 409, body: { error: LEDGER_TEXT.notReserved } };
    if (existing.state === 'settled') return { status: 409, body: { error: LEDGER_TEXT.alreadySettled } };
    const at = this.at();
    if (existing.state === 'released') {
      return { status: 200, body: { released: true, duplicate: true, ref, provider: existing.provider, released_usd: nanoToUsd(existing.nano), ledger: this.summary(existing.provider, this.monthAt(at)) } };
    }
    const entry: Entry = { op: 'release', ref, at };
    const failed = this.persist(entry, 'closing');
    if (failed !== undefined) return failed;
    const applied = this.apply(entry);
    return { status: 200, body: { released: true, duplicate: false, ref, provider: existing.provider, released_usd: nanoToUsd(applied.releasedNano ?? 0n), ledger: this.summary(existing.provider, this.monthAt(at)) } };
  }

  /** Records that the crossing of the notice line has been passed on. */
  ack(provider: string): LedgerAnswer {
    const refused = this.check();
    if (refused !== undefined) return refused;
    const b = this.budget.providers.get(provider);
    const t = this.totals.get(provider);
    if (b === undefined || t === undefined) return { status: 400, body: { error: LEDGER_TEXT.unknownProvider } };
    if (t.crossedAt === undefined) return { status: 409, body: { error: LEDGER_TEXT.notCrossed } };
    const at = this.at();
    if (t.acknowledgedAt !== undefined) return { status: 200, body: { acknowledged: true, duplicate: true, provider, ledger: this.summary(provider, this.monthAt(at)) } };
    const entry: Entry = { op: 'ack', provider, line: b.noticeLineNano, at };
    const failed = this.persist(entry, 'ack');
    if (failed !== undefined) return failed;
    this.apply(entry);
    return { status: 200, body: { acknowledged: true, duplicate: false, provider, ledger: this.summary(provider, this.monthAt(at)) } };
  }

  /**
   * One ref as the ledger holds it. The runner asks this before it starts a
   * run, and starts it only under a reservation that is held, for the
   * provider the run spends at, with the amount held as the run's cost cap.
   * `reserved_nano` is that amount exactly, as a string of digits. A ref the
   * ledger has never seen is 404 with the code `unknown_ref`, so that a
   * route that is not there, on an older image, is not taken for it.
   */
  reservation(ref: string): LedgerAnswer {
    const refused = this.check();
    if (refused !== undefined) return refused;
    const s = this.refs.get(ref);
    if (s === undefined) return { status: 404, body: { error: LEDGER_TEXT.unknownRef, code: 'unknown_ref' } };
    // `run` when the ref was reserved for a run's own spend, null otherwise and for every reservation from before kinds.
    const kind = s.run ? 'run' : null;
    if (s.state === 'reserved') return { status: 200, body: { ref, provider: s.provider, state: 'reserved', kind, reserved_usd: nanoToUsd(s.nano), reserved_nano: s.nano.toString(), since: s.since } };
    if (s.state === 'released') return { status: 200, body: { ref, provider: s.provider, state: 'released', kind, released_usd: nanoToUsd(s.nano) } };
    return { status: 200, body: { ref, provider: s.provider, state: 'settled', kind, spent_usd: nanoToUsd(s.nano) } };
  }

  /**
   * Every ref one execution of a workflow held or settled, GET
   * /ledger/executions/<execution>. A ref names its execution first, as
   * `e645-20261204T074610-anthropic` for execution 645 of the loop or
   * `p12-...` for a probe, so the refs of `e645` are those that start with
   * `e645-`. The workflow that n8n starts when an execution fails reads this
   * to settle what the execution left held (D-143). n8n counts executions
   * from 1 again if its database is replaced, so refs of two executions with
   * the same number may be listed, and each ref keeps the time in it for the
   * caller to tell them apart. At most MAX_LISTED refs are listed, in the
   * order they were first written, and `more` says whether others were left
   * out. It reads only.
   */
  execution(execution: string): LedgerAnswer {
    const refused = this.check();
    if (refused !== undefined) return refused;
    const prefix = `${execution}-`;
    const refs: Record<string, unknown>[] = [];
    let more = false;
    for (const [ref, s] of this.refs) {
      if (!ref.startsWith(prefix)) continue;
      if (refs.length >= MAX_LISTED) {
        more = true;
        break;
      }
      const kind = s.run ? 'run' : null;
      const notes = { model: s.notes.model ?? null, issue_key: s.notes.issue_key ?? null, source: s.notes.source ?? null };
      if (s.state === 'reserved') refs.push({ ref, provider: s.provider, state: 'reserved', kind, reserved_usd: nanoToUsd(s.nano), since: s.since, ...notes });
      else if (s.state === 'released') refs.push({ ref, provider: s.provider, state: 'released', kind, released_usd: nanoToUsd(s.nano), ...notes });
      else refs.push({ ref, provider: s.provider, state: 'settled', kind, reserved_usd: s.heldNano === undefined ? null : nanoToUsd(s.heldNano), spent_usd: nanoToUsd(s.nano), ...notes });
    }
    return { status: 200, body: { execution, refs, more } };
  }

  /**
   * What each provider of the budget can still hold now, in nano-dollars: the
   * smaller of its room under the total's stop line and under this month's,
   * worked out by the arithmetic reserve() refuses by, at the month reserve()
   * would check at this moment. An amount at most this is one reserve() would
   * take under a new ref, and one above it is one reserve() would refuse at a
   * line. Below zero when what is spent and held already passes a line. It
   * reads only, and writes nothing to the journal. It is refused with the
   * answer reserve() would give while the ledger accepts nothing, and while
   * reserve() refuses every amount: the clock behind the journal, too many
   * reservations open, or the journal nearly full.
   */
  headroom(): Headroom {
    const refused = this.check();
    if (refused !== undefined) return { ok: false, answer: refused };
    const at = this.at();
    if (this.clockBehind(at)) return { ok: false, answer: { status: 503, body: { error: LEDGER_TEXT.clockBehind, code: 'clock_behind' } } };
    if (this.open >= this.maxOpen) return { ok: false, answer: { status: 503, body: { error: LEDGER_TEXT.tooManyOpen } } };
    if (this.nearlyFull) return { ok: false, answer: { status: 503, body: { error: LEDGER_TEXT.nearlyFull } } };
    const month = this.monthAt(at);
    const nano = new Map<string, bigint>();
    for (const [name, b] of this.budget.providers) {
      const t = this.totals.get(name);
      if (t === undefined) continue;
      const room = roomUnder(b, t, month);
      nano.set(name, room.total < room.month ? room.total : room.month);
    }
    return { ok: true, nano };
  }

  /** The state of every provider, the open reservations and the journal. */
  view(): LedgerAnswer {
    // After a write whose outcome is not known the state in memory may differ
    // from the journal by that one write. It is still the best answer there
    // is, so it is given, marked as possibly stale.
    const stale = this.problem === 'outcome_unknown';
    if (!stale) {
      const refused = this.check();
      if (refused !== undefined) return refused;
    }
    const at = this.at();
    const month = this.monthAt(at);
    const providers: Record<string, unknown> = {};
    for (const name of this.budget.providers.keys()) providers[name] = this.summary(name, month);
    const reservations: Record<string, unknown>[] = [];
    for (const [ref, s] of this.refs) {
      if (s.state !== 'reserved') continue;
      if (reservations.length >= MAX_LISTED) break;
      reservations.push({ ref, provider: s.provider, usd: nanoToUsd(s.nano), since: s.since });
    }
    return {
      status: 200,
      body: {
        stale,
        providers,
        reservations,
        journal: {
          entries: this.entries,
          bytes: this.size,
          max_bytes: this.maxJournalBytes,
          reserve_limit_bytes: this.reserveLimit,
          nearly_full: this.nearlyFull,
          open_reservations: this.open,
          max_open_reservations: this.maxOpen,
          torn_bytes_dropped: this.tornBytesDropped,
          line_break_added: this.lineBreakAdded,
          latest_at: this.latest ?? null,
          clock_behind: this.clockBehind(at),
        },
      },
    };
  }
}

/** Counts spend in a month: that of the line that records it, or a later one already in the journal. */
function addToMonth(t: Totals, month: string, nano: bigint): void {
  if (nano === 0n) return;
  t.months.set(month, (t.months.get(month) ?? 0n) + nano);
}

/** What was settled in a month, corrections made in it included. */
function spentIn(t: Totals, month: string): bigint {
  return t.months.get(month) ?? 0n;
}

/**
 * How far below each of a provider's stop lines what is spent and held
 * stands: the total's, against everything spent, and the month's, against
 * what was spent in the month. Every open hold counts against both. A new
 * hold of n nano-dollars passes a line exactly when n is above its room, so
 * reserve() refuses by these and headroom() gives the smaller. Below zero
 * when a line is already passed.
 */
function roomUnder(b: ProviderBudget, t: Totals, month: string): { total: bigint; month: bigint } {
  return { total: b.stopLineNano - t.spent - t.reserved, month: b.monthStopLineNano - spentIn(t, month) - t.reserved };
}

/** The same file, unchanged: device, inode, size and both times. */
function sameFile(a: FileState, b: FileState): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
