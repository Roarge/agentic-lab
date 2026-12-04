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

import { closeSync, constants, fstatSync, fsyncSync, ftruncateSync, lstatSync, openSync, readSync, writeSync, type Stats } from 'node:fs';
import path from 'node:path';

import { isScalar, parseDocument } from 'yaml';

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
}

export interface Budget {
  stopFraction: number;
  noticeFraction: number;
  providers: ReadonlyMap<string, ProviderBudget>;
}

/** The text a value of the budget was written as, or undefined when it was not a plain scalar. */
export type SourceOf = (keys: readonly string[]) => string | undefined;

const PROVIDER_NAME = /^[a-z][a-z0-9_-]{0,31}$/;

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
  return { value, text: writtenAs(value, ['budget', key], sourceOf) };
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
  if (notice.value > stop.value) throw new BudgetError('budget.notice_fraction must not be above budget.stop_fraction');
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
    const budgetNano = usdToNano(writtenAs(usd, ['budget', 'providers', name, 'usd'], sourceOf), 'down');
    const stopLineNano = fractionOf(budgetNano, stop.text);
    const noticeLineNano = fractionOf(budgetNano, notice.text);
    if (noticeLineNano < 1n) throw new BudgetError(`${where}.usd is too small to draw a line in nano-dollars`);
    providers.set(name, { usd, budgetNano, stopLineNano, noticeLineNano });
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
  const doc = parseDocument(text, { schema: 'core', uniqueKeys: true, stringKeys: true, prettyErrors: false });
  if (doc.errors.length > 0) throw new BudgetError(`the budget file is not valid YAML: ${doc.errors[0]?.code ?? 'error'}`);
  if (doc.warnings.length > 0) throw new BudgetError(`the budget file has a YAML warning: ${doc.warnings[0]?.code ?? 'warning'}`);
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
    return isScalar(node) && node.type === 'PLAIN' && typeof node.source === 'string' ? node.source : undefined;
  };
  return budgetFromData(data, sourceOf);
}

/** A whole small file, read with the same care as the journal: no link followed, a regular file only. */
function readWhole(file: string): Buffer {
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
  notReserved: 'no reservation is held under this ref',
  notCrossed: 'the notice line has not been crossed',
  unreadable: 'the ledger journal could not be read, so the ledger accepts nothing until it is repaired',
  missing: 'there is no ledger journal and CONTROL_LEDGER_NEW is not yes, so the ledger accepts nothing',
  unwritable: 'the ledger journal could not be written, so the ledger accepts nothing until the journal can be written and the service has restarted',
  changed: 'the ledger journal was changed by something other than this service, so the ledger accepts nothing until the service restarts',
  notWritten: 'the ledger journal could not be written, so nothing was recorded',
  full: 'the ledger journal is full, so nothing was recorded',
  nearlyFull: 'the ledger journal is nearly full, so no new reservation is accepted',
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
 * Room kept at the end of the journal for what follows a reservation: its
 * settle or release, a settle after a release, and acknowledgements. A new
 * reservation is refused once the journal is this close to full.
 */
export const RESERVE_HEADROOM_BYTES = 512 * 1024;
/** No line the ledger writes is longer than this. A test writes the longest one. */
export const MAX_LINE_BYTES = 512;

export interface FileState {
  dev: number;
  ino: number;
  size: number;
  regular: boolean;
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

function state(st: Stats): FileState {
  return { dev: st.dev, ino: st.ino, size: st.size, regular: st.isFile() };
}

export const REAL_LEDGER_FS: LedgerFs = {
  openRead: (file) => openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK),
  openAppend: (file, create) => openSync(file, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | (create ? constants.O_CREAT | constants.O_EXCL : 0), 0o600),
  fstat: (fd) => state(fstatSync(fd)),
  lstat: (file) => state(lstatSync(file)),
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
  | ({ op: 'reserve' | 'settle'; ref: string; provider: string; nano: bigint; at: string } & LedgerNotes)
  | { op: 'release'; ref: string; at: string }
  | { op: 'ack'; provider: string; line: bigint; at: string };

const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const NANO = /^(0|[1-9][0-9]{0,29})$/;
const JOURNAL_LIMITS = { maxDepth: 1, maxTokens: 64 };

// The key order here is the order of the grammar below, which recognises the
// unfinished start of a line.
function serialise(entry: Entry): string {
  switch (entry.op) {
    case 'reserve':
    case 'settle': {
      const notes = { ...(entry.model === undefined ? {} : { model: entry.model }), ...(entry.issue_key === undefined ? {} : { issue_key: entry.issue_key }), ...(entry.source === undefined ? {} : { source: entry.source }) };
      return JSON.stringify({ op: entry.op, ref: entry.ref, provider: entry.provider, at: entry.at, ...notes, nano: entry.nano.toString() });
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
  return [
    [
      { lit: '{"op":"' },
      { any: [[{ lit: 'reserve' }], [{ lit: 'settle' }]] },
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
      { lit: ',"nano":"' },
      NANO_PART,
      { lit: '"}' },
    ],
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

/** A last line that is the unfinished start of a line this ledger writes. */
function isTornLine(tail: Buffer, providers: readonly string[]): boolean {
  if (tail.length === 0 || tail.length >= MAX_LINE_BYTES) return false;
  // Every line is printable ASCII, which also rules out NUL, CR and invalid UTF-8.
  for (const byte of tail) if (byte < 0x20 || byte > 0x7e) return false;
  const s = tail.toString('latin1');
  return lineGrammar(providers).some((parts) => strictPrefix(s, parts, 0, 0));
}

// ------------------------------------------------------------------ ledger

type RefState =
  | { state: 'reserved'; provider: string; nano: bigint; since: string }
  | { state: 'settled'; provider: string; nano: bigint; releasedNano: bigint; crossedNow: boolean; afterRelease: boolean }
  | { state: 'released'; provider: string; nano: bigint };

interface Totals {
  spent: bigint;
  reserved: bigint;
  open: number;
  crossedAt: string | undefined;
  acknowledgedAt: string | undefined;
  /** Settles that arrived for a ref already released: the caller released a run that did spend. */
  lateSettles: number;
  lateNano: bigint;
}

export type LedgerProblem = 'unreadable' | 'missing' | 'unwritable' | 'changed';

export interface LedgerOptions {
  fs?: LedgerFs;
  now?: () => Date;
  /** Whether a missing journal may be created. CONTROL_LEDGER_NEW=yes in the service. */
  createIfMissing?: boolean;
  /** For tests. MAX_JOURNAL_BYTES otherwise. */
  maxJournalBytes?: number;
  /** For tests. RESERVE_HEADROOM_BYTES otherwise. */
  reserveHeadroomBytes?: number;
  /** Told when the ledger stops accepting after it has started. */
  onProblem?: (problem: LedgerProblem, detail: string) => void;
}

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
  /** True when this start created the journal. */
  created = false;

  private readonly file: string;
  private readonly fs: LedgerFs;
  private readonly now: () => Date;
  private readonly maxJournalBytes: number;
  private readonly reserveHeadroomBytes: number;
  private readonly onProblem: ((problem: LedgerProblem, detail: string) => void) | undefined;
  private readonly refs = new Map<string, RefState>();
  private readonly totals = new Map<string, Totals>();
  private fd: number | undefined;
  private id: { dev: number; ino: number } | undefined;
  private size = 0;
  private entries = 0;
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
    this.reserveHeadroomBytes = options.reserveHeadroomBytes ?? RESERVE_HEADROOM_BYTES;
    this.onProblem = options.onProblem;
    for (const name of budget.providers.keys()) {
      this.totals.set(name, { spent: 0n, reserved: 0n, open: 0, crossedAt: undefined, acknowledgedAt: undefined, lateSettles: 0, lateNano: 0n });
    }
    this.load();
    this.started = true;
  }

  hasProvider(name: string): boolean {
    return this.budget.providers.has(name);
  }

  /** ok, or why the ledger accepts nothing. */
  get health(): 'ok' | LedgerProblem {
    return this.problem ?? 'ok';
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

    const decoder = new TextDecoder('utf-8', { fatal: true });
    let pos = 0;
    let lineNo = 0;
    for (;;) {
      const end = bytes.indexOf(0x0a, pos);
      if (end < 0) break;
      lineNo += 1;
      const problem = this.replay(bytes.subarray(pos, end), decoder);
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
      if (tail.length <= MAX_LINE_BYTES && this.replay(tail, decoder) === undefined) {
        whole = bytes.length;
        addBreak = true;
      } else if (!isTornLine(tail, [...this.budget.providers.keys()])) {
        this.fail('unreadable', 'the last line is neither a whole entry nor the unfinished start of one');
        return;
      }
    }

    try {
      this.fd = this.fs.openAppend(this.file, false);
      const opened = this.fs.fstat(this.fd);
      if (opened.dev !== read.dev || opened.ino !== read.ino || opened.size !== read.size) {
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
      this.id = { dev: opened.dev, ino: opened.ino };
    } catch {
      this.fail('unwritable', 'the journal could not be opened for writing, or its last line could not be mended');
      return;
    }
    this.size = whole;
  }

  /** Applies one line at start. A string says why the journal cannot be read. */
  private replay(line: Buffer, decoder: { decode(input: Uint8Array): string }): string | undefined {
    let text: string;
    try {
      text = decoder.decode(line);
    } catch {
      return 'not valid UTF-8';
    }
    const entry = readEntry(text, this.budget.providers);
    if (typeof entry === 'string') return entry;
    const problem = this.apply(entry).problem;
    if (problem === undefined) this.entries += 1;
    return problem;
  }

  private create(): void {
    if (this.options.createIfMissing !== true) {
      this.fail('missing', 'there is no journal, and a new one was not allowed');
      return;
    }
    try {
      this.fd = this.fs.openAppend(this.file, true);
      // A new file's name is durable only once its directory is.
      this.fs.fsync(this.fd);
      this.fs.syncDir(this.dataDir);
      const opened = this.fs.fstat(this.fd);
      this.id = { dev: opened.dev, ino: opened.ino };
    } catch {
      this.fail('unwritable', 'a new journal could not be created');
      return;
    }
    this.size = 0;
    this.created = true;
  }

  /**
   * Before every operation: the file at the path must still be the one this
   * ledger opened, with the size it left it at. Two processes writing one
   * journal, or a journal replaced or removed, stop the ledger here.
   */
  private check(): LedgerAnswer | undefined {
    if (this.problem !== undefined) return this.refusal();
    if (this.fd === undefined || this.id === undefined) {
      this.fail('unwritable', 'the journal is not open');
      return this.refusal();
    }
    try {
      const open = this.fs.fstat(this.fd);
      const named = this.fs.lstat(this.file);
      if (!named.regular || named.dev !== this.id.dev || named.ino !== this.id.ino || open.dev !== this.id.dev || open.ino !== this.id.ino) {
        this.fail('changed', 'the file at the journal path is no longer the one this service opened');
      } else if (open.size !== this.size) {
        this.fail('changed', 'the journal has a size this service did not leave it at');
      }
    } catch {
      this.fail('changed', 'the journal is no longer at its path');
    }
    return this.problem === undefined ? undefined : this.refusal();
  }

  /** Applies an entry to the state in memory. A problem means the entry could not have been written by this ledger. */
  private apply(entry: Entry): { problem?: string; releasedNano?: bigint; crossedNow?: boolean; afterRelease?: boolean } {
    if (entry.op === 'ack') {
      const t = this.totals.get(entry.provider);
      const b = this.budget.providers.get(entry.provider);
      if (t === undefined || b === undefined) return { problem: 'a provider that is not configured' };
      // An acknowledgement is given for a line that has been crossed. One that
      // comes before its crossing would silence a notice nobody was told of.
      if (t.spent < entry.line) return { problem: 'an acknowledgement before its notice line was crossed' };
      // It counts for the notice line it was given for. When the owner moves
      // the line, the new crossing needs an acknowledgement of its own.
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
      if (existing === undefined) return { problem: 'a release of a ref never reserved' };
      if (existing.state !== 'reserved') return { problem: 'a ref released after it was closed' };
      const t = this.totals.get(existing.provider);
      if (t === undefined) return { problem: 'a provider that is not configured' };
      t.reserved -= existing.nano;
      t.open -= 1;
      this.refs.set(entry.ref, { state: 'released', provider: existing.provider, nano: existing.nano });
      return { releasedNano: existing.nano };
    }
    // settle
    const t = this.totals.get(entry.provider);
    const b = this.budget.providers.get(entry.provider);
    if (t === undefined || b === undefined) return { problem: 'a provider that is not configured' };
    let releasedNano = 0n;
    let afterRelease = false;
    if (existing !== undefined) {
      if (existing.state === 'settled') return { problem: 'a ref settled twice' };
      if (existing.state === 'reserved') {
        if (existing.provider !== entry.provider) return { problem: 'a settle for another provider than its reservation' };
        t.reserved -= existing.nano;
        t.open -= 1;
        releasedNano = existing.nano;
      } else {
        afterRelease = true;
        t.lateSettles += 1;
        t.lateNano += entry.nano;
      }
    }
    t.spent += entry.nano;
    let crossedNow = false;
    if (t.crossedAt === undefined && t.spent >= b.noticeLineNano) {
      t.crossedAt = entry.at;
      crossedNow = true;
    }
    this.refs.set(entry.ref, { state: 'settled', provider: entry.provider, nano: entry.nano, releasedNano, crossedNow, afterRelease });
    return { releasedNano, crossedNow, afterRelease };
  }

  /** Appends one entry and syncs it. An answer when it could not be written. */
  private persist(entry: Entry): LedgerAnswer | undefined {
    if (this.fd === undefined) return this.refusal();
    const data = Buffer.from(`${serialise(entry)}\n`, 'utf8');
    // The journal is read whole at start, so it has a size it may not pass. A
    // new reservation stops short of it, which leaves room for the settles
    // and releases of the reservations already held.
    const limit = entry.op === 'reserve' ? this.maxJournalBytes - this.reserveHeadroomBytes : this.maxJournalBytes;
    if (this.size + data.length > limit) return { status: 503, body: { error: entry.op === 'reserve' ? LEDGER_TEXT.nearlyFull : LEDGER_TEXT.full } };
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
    const text = { unreadable: LEDGER_TEXT.unreadable, missing: LEDGER_TEXT.missing, unwritable: LEDGER_TEXT.unwritable, changed: LEDGER_TEXT.changed } as const;
    return { status: 503, body: { error: text[this.problem ?? 'unwritable'] } };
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
      settled_after_release: t.lateSettles,
      settled_after_release_usd: nanoToUsd(t.lateNano),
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
    const refused = this.check();
    if (refused !== undefined) return refused;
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

  /**
   * Records what a run cost and releases its reservation. Never refused for
   * being over the line. A repeat answers what the first settle answered.
   */
  settle(r: LedgerRequest): LedgerAnswer {
    const refused = this.check();
    if (refused !== undefined) return refused;
    if (!this.budget.providers.has(r.provider)) return { status: 400, body: { error: LEDGER_TEXT.unknownProvider } };
    const nano = usdToNano(r.usd, 'up');
    const existing = this.refs.get(r.ref);
    if (existing?.state === 'settled') {
      if (existing.provider !== r.provider || existing.nano !== nano) return { status: 409, body: { error: LEDGER_TEXT.settledOtherwise } };
      return {
        status: 200,
        body: {
          settled: true,
          duplicate: true,
          ref: r.ref,
          provider: r.provider,
          spent_usd: nanoToUsd(nano),
          released_usd: nanoToUsd(existing.releasedNano),
          after_release: existing.afterRelease,
          notice_crossed_now: existing.crossedNow,
          ledger: this.summary(r.provider),
        },
      };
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
        after_release: applied.afterRelease === true,
        notice_crossed_now: applied.crossedNow === true,
        ledger: this.summary(r.provider),
      },
    };
  }

  /** Frees the reservation of a run the runner refused to start. A repeat answers what the first release answered. */
  release(ref: string): LedgerAnswer {
    const refused = this.check();
    if (refused !== undefined) return refused;
    const existing = this.refs.get(ref);
    if (existing === undefined) return { status: 409, body: { error: LEDGER_TEXT.notReserved } };
    if (existing.state === 'settled') return { status: 409, body: { error: LEDGER_TEXT.alreadySettled } };
    if (existing.state === 'released') {
      return { status: 200, body: { released: true, duplicate: true, ref, provider: existing.provider, released_usd: nanoToUsd(existing.nano), ledger: this.summary(existing.provider) } };
    }
    const entry: Entry = { op: 'release', ref, at: this.at() };
    const failed = this.persist(entry);
    if (failed !== undefined) return failed;
    const applied = this.apply(entry);
    return { status: 200, body: { released: true, duplicate: false, ref, provider: existing.provider, released_usd: nanoToUsd(applied.releasedNano ?? 0n), ledger: this.summary(existing.provider) } };
  }

  /** Records that the owner has been told the notice line was crossed. */
  ack(provider: string): LedgerAnswer {
    const refused = this.check();
    if (refused !== undefined) return refused;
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
    const refused = this.check();
    if (refused !== undefined) return refused;
    const providers: Record<string, unknown> = {};
    for (const name of this.budget.providers.keys()) providers[name] = this.summary(name);
    const reservations: Record<string, unknown>[] = [];
    for (const [ref, s] of this.refs) {
      if (s.state !== 'reserved') continue;
      if (reservations.length >= MAX_LISTED) break;
      reservations.push({ ref, provider: s.provider, usd: nanoToUsd(s.nano), since: s.since });
    }
    return {
      status: 200,
      body: { providers, reservations, journal: { entries: this.entries, bytes: this.size, max_bytes: this.maxJournalBytes, torn_bytes_dropped: this.tornBytesDropped, line_break_added: this.lineBreakAdded } },
    };
  }
}
