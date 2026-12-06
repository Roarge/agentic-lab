// The router (D-082). It answers which writer, or planner, a live run is to
// use, by applying fixed rules to a table that scripts/routing-table.py
// computes and that is baked into the image. route() in that script is the
// same function in Python, and the table carries examples of its answers and
// of the asks it refuses. checkExamples() holds this module to them at start,
// so a service that would answer otherwise does not start.
//
// Nothing here works out a pass rate or a cost. The table holds the default
// of each difficulty and the variant a stronger attempt goes to, and this
// module applies the steps after a failed attempt, the admission and the
// budget. At start it also checks that the table agrees with itself where
// no example reaches: each link goes up its ladder or to the reference and
// never to a variant the one it leaves is above, each ladder is in order,
// and each model has one provider and one figure. Whether the table is the
// one the records give now is not something the service can tell: a table
// the script wrote on fewer rows passes every check here.
// scripts/routing-table.py --check, run before the image is built, is what
// guards that. Money is compared in nano-dollars, as the ledger compares it, and
// the headroom it is compared with is the ledger's, read at the moment of the
// ask. Nothing here writes anything.
//
// A number is told apart by the text it was written as, as Python tells an
// int from a float: an attempt written 1.0 is refused by the script, so the
// table and a request body are read with the text of each number kept.

import { isDeepStrictEqual } from 'node:util';

import { isRecord, JsonNumber, parseJsonText, type JsonLimits } from './json.js';
import { MAX_AMOUNT_TEXT, MAX_REQUEST_USD, PROVIDER_NAME, readWhole, usdToNano } from './ledger.js';
import { ValidationError } from './validate.js';

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
export const DIFFICULTIES = ['simple', 'medium', 'hard'] as const;
export type Difficulty = (typeof DIFFICULTIES)[number];
export const STAGES = ['plan', 'write', 'update'] as const;
export type Stage = (typeof STAGES)[number];
export const MODES = ['shadow', 'on'] as const;
export type Mode = (typeof MODES)[number];
/** What a review said of the author of the attempt before, empty when it said nothing. */
export const WORDS = ['', 'same_author', 'stronger_author'] as const;
export type Word = (typeof WORDS)[number];
/** The rules an answer can follow, in the words the Run log keeps. */
export const RULES = ['default', 'no_choice', 'same_variant', 'stronger_variant', 'reference_last', 'pull_request_writer', 'person', 'planner_reference', 'budget'] as const;
export type Rule = (typeof RULES)[number];
/** Why a variant was passed over. */
export const REASONS = ['held_out', 'candidate', 'not_configured', 'budget'] as const;
export type Reason = (typeof REASONS)[number];
/** Why a variant of the table is not admitted, empty when it is. */
export type Why = '' | 'held_out' | 'candidate' | 'not_configured';
export type Step = 'same_variant' | 'stronger_variant' | 'person';

const WHYS: readonly Why[] = ['', 'held_out', 'candidate', 'not_configured'];
const STEPS: readonly Step[] = ['same_variant', 'stronger_variant', 'person'];
/** The causes the rules may name a step for. Any other cause is a person's to decide. */
const CAUSES_WITH_A_STEP = ['check_failed', 'check_timed_out', 'review_blocking', 'review_weakened_check'] as const;
type CauseWithAStep = (typeof CAUSES_WITH_A_STEP)[number];
const ASK_KEYS = ['source', 'mode', 'stage', 'difficulty', 'attempt', 'earlier', 'pull_request_writer'] as const;
const TOP_KEYS = ['generated_by', 'version', 'inputs_sha256', 'last_row', 'reference', 'fixed_writer', 'attempts_max', 'escalation', 'variants', 'difficulties', 'planner', 'examples'] as const;

const MODEL_ID = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const CAUSE = /^[a-z][a-z_]{0,39}$/;
/** A JSON number Python reads as an int: no fraction and no exponent. */
const INTEGER_TEXT = /^-?(0|[1-9][0-9]*)$/;
const SHA256 = /^[0-9a-f]{64}$/;
const VERSION = /^[0-9]{1,16}-[0-9a-f]{12}$/;

export const GENERATED_BY = 'scripts/routing-table.py';
/** The most variants a table may hold, and the most stronger links at one difficulty. */
export const MAX_VARIANTS = 64;
export const MAX_LINKS = 64;
const MAX_EXAMPLES = 1000;
const MAX_ATTEMPTS = 1000;
export const TABLE_LIMITS: JsonLimits = { maxDepth: 16, maxTokens: 400_000 };

// ------------------------------------------------------------------ types

export interface ModelEffort {
  readonly model: string;
  readonly effort: Effort;
}

export interface Variant extends ModelEffort {
  /** Empty exactly when the model is not configured. */
  readonly provider: string;
  readonly admitted: boolean;
  readonly why: Why;
  /** The cap as the table gives it, in US dollars, for the answer. */
  readonly costCapUsd: number;
  /** The same cap in whole nano-dollars, as the ledger would hold it. */
  readonly costCapNano: bigint;
  /** The model's published figure, as a fraction, by which one variant is above another, and null for a model without a seed. */
  readonly figure: number | null;
}

export interface Escalation {
  readonly check_failed: Step;
  readonly check_timed_out: Step;
  readonly review_blocking: { readonly same_author: Step; readonly stronger_author: Step; readonly none: Step };
  readonly review_weakened_check: 'person';
  readonly last_attempt: 'reference';
}

export interface DifficultyRow {
  readonly default: ModelEffort;
  readonly rule: 'default' | 'no_choice';
  /** From the tag of a variant, model@effort, to the variant a stronger attempt after it goes to. */
  readonly stronger: ReadonlyMap<string, ModelEffort>;
  /** The admitted variants with a pass estimate, by tag, lowest first: what the links are checked against. */
  readonly ladder: readonly { readonly tag: string; readonly estimate: number }[];
}

export interface Planner {
  readonly default: ModelEffort;
  readonly provider: string;
  readonly costCapUsd: number;
  readonly costCapNano: bigint;
}

export interface Example {
  /** The ask as the table holds it, each number with its text, so that an attempt written 1.0 stays one. */
  readonly ask: unknown;
  /** The example's headroom in US dollars, rounded down to whole nano-dollars as the ledger draws a budget. */
  readonly headroomNano: ReadonlyMap<string, bigint>;
  /** The script's answer, as plain JSON. */
  readonly answer: unknown;
}

export interface RoutingTable {
  readonly version: string;
  readonly attemptsMax: number;
  readonly reference: ModelEffort;
  readonly fixedWriter: ModelEffort;
  readonly escalation: Escalation;
  /** Every variant by its tag, model@effort, in the table's order. */
  readonly variants: ReadonlyMap<string, Variant>;
  readonly difficulties: Readonly<Record<Difficulty, DifficultyRow>>;
  readonly planner: Planner;
  readonly examples: { readonly answers: readonly Example[]; readonly refused: readonly unknown[] };
}

export interface Earlier extends ModelEffort {
  readonly cause: string;
  readonly review_next_attempt: Word;
}

export interface Ask {
  readonly source: 'loop';
  readonly mode: Mode;
  readonly stage: Stage;
  readonly difficulty: Difficulty | null;
  /** The number the attempt counts as against attempts.max (D-083): its number less the earlier attempts at the same tests
   *  that a fault in the test set-up stopped, as `attempt_counted` of `Pick one issue` gives it. */
  readonly attempt: number;
  readonly earlier: Earlier | null;
  readonly pull_request_writer: ModelEffort | null;
}

export interface PassedOver {
  model: string;
  effort: string;
  why: Reason;
}

/** The answer, with the keys of the script's answer in its order. The variant's fields are null exactly when the rule is person or budget. */
export interface Answer {
  rule: Rule;
  model: string | null;
  effort: Effort | null;
  provider: string | null;
  cost_cap_usd: number | null;
  passed_over: PassedOver[];
  table: string;
}

export class RoutingTableError extends Error {
  override name = 'RoutingTableError';
}

export function tag(v: ModelEffort): string {
  return `${v.model}@${v.effort}`;
}

function oneOf<T extends string>(values: readonly T[], v: unknown): v is T {
  return typeof v === 'string' && (values as readonly string[]).includes(v);
}

/** True when the object has exactly these keys. */
function exactly(obj: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(obj);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(obj, k));
}

/**
 * A number with the text it was written as: a JsonNumber from a file or a
 * body, or a number a caller built, whose text is its shortest form.
 * Undefined for anything else, and for a JsonNumber whose text the runtime
 * did not give.
 */
function numberText(v: unknown): { value: number; text: string } | undefined {
  if (v instanceof JsonNumber) return v.source === undefined ? undefined : { value: v.value, text: v.source };
  if (typeof v === 'number') return { value: v, text: String(v) };
  return undefined;
}

/** A whole number as Python takes one from JSON: written without a fraction or an exponent. */
function wholeNumber(v: unknown): number | undefined {
  const n = numberText(v);
  if (n === undefined || !INTEGER_TEXT.test(n.text) || !Number.isSafeInteger(n.value)) return undefined;
  return n.value;
}

// ------------------------------------------------------------------ the table

function bad(where: string, what: string): never {
  throw new RoutingTableError(`${where} ${what}`);
}

function record(v: unknown, where: string, keys: readonly string[]): Record<string, unknown> {
  if (!isRecord(v)) bad(where, 'is not an object');
  // A key that is not accepted is not named: the file is checked, not quoted.
  for (const k of Object.keys(v)) if (!keys.includes(k)) bad(where, 'has a key the script does not write');
  for (const k of keys) if (!Object.hasOwn(v, k)) bad(where, `has no ${k}`);
  return v;
}

function list(v: unknown, where: string, min: number, max: number): unknown[] {
  if (!Array.isArray(v) || v.length < min || v.length > max) bad(where, `is not a list of ${String(min)} to ${String(max)} items`);
  return v;
}

function modelEffort(v: unknown, where: string, extra: readonly string[] = []): ModelEffort & Record<string, unknown> {
  const obj = record(v, where, ['model', 'effort', ...extra]);
  if (typeof obj['model'] !== 'string' || !MODEL_ID.test(obj['model'])) bad(`${where}.model`, 'is not a model id');
  if (!oneOf(EFFORTS, obj['effort'])) bad(`${where}.effort`, 'is not an effort');
  return { ...obj, model: obj['model'], effort: obj['effort'] };
}

function plainModelEffort(v: unknown, where: string): ModelEffort {
  const me = modelEffort(v, where);
  return { model: me.model, effort: me.effort };
}

function whole(v: unknown, where: string, min: number, max: number): number {
  const n = wholeNumber(v);
  if (n === undefined || n < min || n > max) bad(where, `is not a whole number from ${String(min)} to ${String(max)}`);
  return n;
}

/** A number of the table that need not be whole, read from its text. */
function finite(v: unknown, where: string, min: number, max: number): number {
  const n = numberText(v);
  if (n === undefined || !Number.isFinite(n.value) || n.value < min || n.value > max) bad(where, `is not a number from ${String(min)} to ${String(max)}`);
  return n.value;
}

/**
 * A cost cap: above 0, at most what one reservation may hold, and in whole
 * nano-dollars, so that rounding it up as the ledger rounds an amount it is
 * asked to hold changes nothing. A headroom rounded down then holds the cap
 * exactly when the dollars themselves do, as the script compares them.
 */
function cap(v: unknown, where: string): { usd: number; nano: bigint } {
  const n = numberText(v);
  const range = `is not an amount above 0 and at most ${String(MAX_REQUEST_USD)} US dollars`;
  if (n === undefined || !Number.isFinite(n.value) || n.value <= 0 || n.value > MAX_REQUEST_USD || n.text.length > MAX_AMOUNT_TEXT) bad(where, range);
  let up: bigint;
  let down: bigint;
  try {
    up = usdToNano(n.text, 'up');
    down = usdToNano(n.text, 'down');
  } catch {
    bad(where, range);
  }
  if (up !== down || down <= 0n) bad(where, 'is not a whole number of nano-dollars');
  return { usd: n.value, nano: up };
}

function provider(v: unknown, where: string): string {
  if (typeof v !== 'string' || !PROVIDER_NAME.test(v)) bad(where, 'is not a provider name');
  return v;
}

function step(v: unknown, where: string): Step {
  if (!oneOf(STEPS, v)) bad(where, `is not one of ${STEPS.join(', ')}`);
  return v;
}

function escalation(v: unknown): Escalation {
  const e = record(v, 'escalation', ['check_failed', 'check_timed_out', 'review_blocking', 'review_weakened_check', 'last_attempt']);
  const b = record(e['review_blocking'], 'escalation.review_blocking', ['same_author', 'stronger_author', 'none']);
  // As the script's rules require: a weakened check goes to a person (D-077), and the last attempt to the reference.
  if (e['review_weakened_check'] !== 'person') bad('escalation.review_weakened_check', 'is not person');
  if (e['last_attempt'] !== 'reference') bad('escalation.last_attempt', 'is not reference');
  return {
    check_failed: step(e['check_failed'], 'escalation.check_failed'),
    check_timed_out: step(e['check_timed_out'], 'escalation.check_timed_out'),
    review_blocking: {
      same_author: step(b['same_author'], 'escalation.review_blocking.same_author'),
      stronger_author: step(b['stronger_author'], 'escalation.review_blocking.stronger_author'),
      none: step(b['none'], 'escalation.review_blocking.none'),
    },
    review_weakened_check: 'person',
    last_attempt: 'reference',
  };
}

function variants(v: unknown): Map<string, Variant> {
  const out = new Map<string, Variant>();
  list(v, 'variants', 1, MAX_VARIANTS).forEach((item, i) => {
    const where = `variants[${String(i)}]`;
    const me = modelEffort(item, where, ['provider', 'admitted', 'why', 'cost_cap_usd', 'figure']);
    const why = me['why'];
    if (!oneOf(WHYS, why)) bad(`${where}.why`, 'is not a reason the script gives');
    if (typeof me['admitted'] !== 'boolean') bad(`${where}.admitted`, 'is not true or false');
    // The script admits a variant exactly when it has no reason not to, and gives a provider exactly when the model is configured.
    if (me['admitted'] !== (why === '')) bad(where, 'is admitted with a reason, or not admitted without one');
    let name = '';
    if (why !== 'not_configured') name = provider(me['provider'], `${where}.provider`);
    else if (me['provider'] !== '') bad(`${where}.provider`, 'is given for a model that is not configured');
    const c = cap(me['cost_cap_usd'], `${where}.cost_cap_usd`);
    const figure = me['figure'] === null ? null : finite(me['figure'], `${where}.figure`, 0, 1);
    const variant: Variant = { model: me.model, effort: me.effort, provider: name, admitted: me['admitted'], why, costCapUsd: c.usd, costCapNano: c.nano, figure };
    if (out.has(tag(variant))) bad(where, 'names a model and an effort another variant names');
    out.set(tag(variant), variant);
  });
  return out;
}

function difficultyRow(v: unknown, where: string): DifficultyRow {
  const d = record(v, where, ['default', 'rule', 'e_reference', 'stronger', 'ladder']);
  const rule = d['rule'];
  if (rule !== 'default' && rule !== 'no_choice') bad(`${where}.rule`, 'is not default or no_choice');
  // The script gives E(reference) exactly when the rule chose the default.
  if (d['e_reference'] !== null) finite(d['e_reference'], `${where}.e_reference`, 0, Number.MAX_VALUE);
  if ((rule === 'default') !== (d['e_reference'] !== null)) bad(where, 'has E(reference) without the rule default, or the rule default without it');
  const links = d['stronger'];
  if (!isRecord(links)) bad(`${where}.stronger`, 'is not an object');
  const keys = Object.keys(links);
  if (keys.length > MAX_LINKS) bad(`${where}.stronger`, `has more than ${String(MAX_LINKS)} links`);
  const stronger = new Map<string, ModelEffort>();
  for (const key of keys) {
    const at = key.indexOf('@');
    if (at < 0 || !MODEL_ID.test(key.slice(0, at)) || !oneOf(EFFORTS, key.slice(at + 1))) bad(`${where}.stronger`, 'has a key that is not a model and an effort');
    stronger.set(key, plainModelEffort(links[key], `${where}.stronger`));
  }
  const ladder = list(d['ladder'], `${where}.ladder`, 0, MAX_VARIANTS).map((step, i) => {
    const at = `${where}.ladder[${String(i)}]`;
    const s = modelEffort(step, at, ['pass_estimate', 'counted_runs']);
    whole(s['counted_runs'], `${at}.counted_runs`, 0, Number.MAX_SAFE_INTEGER);
    return { tag: tag(s), estimate: finite(s['pass_estimate'], `${at}.pass_estimate`, 0, 1) };
  });
  return { default: plainModelEffort(d['default'], `${where}.default`), rule, stronger, ladder };
}

function planner(v: unknown): Planner {
  const p = record(v, 'planner', ['default', 'rule', 'cost_cap_usd', 'provider', 'sets']);
  if (p['rule'] !== 'planner_reference') bad('planner.rule', 'is not planner_reference');
  list(p['sets'], 'planner.sets', 0, MAX_VARIANTS).forEach((item, i) => {
    const s = modelEffort(item, `planner.sets[${String(i)}]`, ['sets']);
    whole(s['sets'], `planner.sets[${String(i)}].sets`, 1, Number.MAX_SAFE_INTEGER);
  });
  const c = cap(p['cost_cap_usd'], 'planner.cost_cap_usd');
  return { default: plainModelEffort(p['default'], 'planner.default'), provider: provider(p['provider'], 'planner.provider'), costCapUsd: c.usd, costCapNano: c.nano };
}

/** A value read with the text of each number kept, as plain JSON: each number as its value. */
function plain(v: unknown): unknown {
  if (v instanceof JsonNumber) return v.value;
  if (Array.isArray(v)) return v.map(plain);
  if (isRecord(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

function examples(v: unknown): RoutingTable['examples'] {
  const e = record(v, 'examples', ['answers', 'refused']);
  const answers = list(e['answers'], 'examples.answers', 1, MAX_EXAMPLES).map((item, i): Example => {
    const where = `examples.answers[${String(i)}]`;
    const x = record(item, where, ['ask', 'headroom', 'answer']);
    const room = x['headroom'];
    if (!isRecord(room)) bad(`${where}.headroom`, 'is not an object');
    const headroomNano = new Map<string, bigint>();
    for (const [name, usd] of Object.entries(room)) {
      provider(name, `${where}.headroom`);
      const n = numberText(usd);
      if (n === undefined || !Number.isFinite(n.value) || n.value < 0 || n.text.length > MAX_AMOUNT_TEXT) bad(`${where}.headroom`, 'holds an amount that is not a number of US dollars from 0');
      try {
        headroomNano.set(name, usdToNano(n.text, 'down'));
      } catch {
        bad(`${where}.headroom`, 'holds an amount that is not a number of US dollars from 0');
      }
    }
    return { ask: x['ask'], headroomNano, answer: plain(x['answer']) };
  });
  const refused = list(e['refused'], 'examples.refused', 1, MAX_EXAMPLES);
  return { answers, refused };
}

/**
 * The table as scripts/routing-table.py writes it, checked strictly: every
 * key the script writes and no other, each value in the form the script
 * gives it. Throws RoutingTableError on anything else. A number may be a
 * JsonNumber, as the table is read, or a plain number. The examples are not
 * checked here but by checkExamples.
 */
export function parseRoutingTable(data: unknown): RoutingTable {
  const t = record(data, 'the routing table', TOP_KEYS);
  if (t['generated_by'] !== GENERATED_BY) bad('generated_by', `is not ${GENERATED_BY}`);
  const sha = t['inputs_sha256'];
  if (typeof sha !== 'string' || !SHA256.test(sha)) bad('inputs_sha256', 'is not a SHA-256 in hexadecimal');
  const lastRow = whole(t['last_row'], 'last_row', 0, Number.MAX_SAFE_INTEGER);
  const version = t['version'];
  // The script's version is the last row it read and the start of the hash of its inputs.
  if (typeof version !== 'string' || !VERSION.test(version) || version !== `${String(lastRow)}-${sha.slice(0, 12)}`) bad('version', 'is not the last row and the start of inputs_sha256');
  const rows = record(t['difficulties'], 'difficulties', DIFFICULTIES);
  const table: RoutingTable = {
    version,
    attemptsMax: whole(t['attempts_max'], 'attempts_max', 1, MAX_ATTEMPTS),
    reference: plainModelEffort(t['reference'], 'reference'),
    fixedWriter: plainModelEffort(t['fixed_writer'], 'fixed_writer'),
    escalation: escalation(t['escalation']),
    variants: variants(t['variants']),
    difficulties: {
      simple: difficultyRow(rows['simple'], 'difficulties.simple'),
      medium: difficultyRow(rows['medium'], 'difficulties.medium'),
      hard: difficultyRow(rows['hard'], 'difficulties.hard'),
    },
    planner: planner(t['planner']),
    examples: examples(t['examples']),
  };
  consistent(table);
  return table;
}

/**
 * True when the variant tagged w is above the one tagged v, both variants of
 * the table: a reader would call w the stronger (D-082). It is the same model
 * at a higher effort, or a model whose published figure is higher, or the
 * reference over a variant whose model has no seed. above in the script.
 */
export function above(t: Pick<RoutingTable, 'variants' | 'reference'>, w: string, v: string): boolean {
  const a = t.variants.get(w);
  const b = t.variants.get(v);
  if (a === undefined || b === undefined || w === v) return false;
  if (a.model === b.model) return EFFORTS.indexOf(a.effort) > EFFORTS.indexOf(b.effort);
  if (a.figure !== null && b.figure !== null) return a.figure > b.figure;
  return w === tag(t.reference) && b.figure === null;
}

/**
 * What the script's table always meets and no example need reach: the
 * reference is a variant of the table, each model has one provider and one
 * figure, the planner's model is on its provider, each ladder holds admitted
 * variants once in the script's order, and each variant but the reference
 * has the link the rule gives: the first variant up its ladder above it, the
 * reference, or nowhere when it is itself above the reference.
 */
function consistent(t: RoutingTable): void {
  const ref = tag(t.reference);
  if (!t.variants.has(ref)) bad('reference', 'is not a variant of the table');
  const byModel = new Map<string, Variant>();
  for (const v of t.variants.values()) {
    const first = byModel.get(v.model) ?? v;
    if (first.provider !== v.provider) bad('variants', 'give one model two providers');
    if (first.figure !== v.figure) bad('variants', 'give one model two figures');
    byModel.set(v.model, first);
  }
  const planned = byModel.get(t.planner.default.model);
  if (planned !== undefined && planned.provider !== t.planner.provider) bad('planner.provider', 'is not the provider of its model');
  const order = [...t.variants.keys()];
  for (const d of DIFFICULTIES) {
    const where = `difficulties.${d}`;
    const row = t.difficulties[d];
    const estimate = new Map<string, number>();
    row.ladder.forEach((step, i) => {
      if (t.variants.get(step.tag)?.admitted !== true) bad(`${where}.ladder`, 'holds a variant that is not an admitted one of the table');
      if (estimate.has(step.tag)) bad(`${where}.ladder`, 'holds a variant twice');
      const before = row.ladder[i - 1];
      if (before !== undefined && (before.estimate > step.estimate || (before.estimate === step.estimate && order.indexOf(before.tag) > order.indexOf(step.tag)))) {
        bad(`${where}.ladder`, 'is not in order of pass estimate, ties in the order of the variants');
      }
      estimate.set(step.tag, step.estimate);
    });
    if (row.stronger.size !== t.variants.size - 1 || row.stronger.has(ref)) bad(`${where}.stronger`, 'is not one link for each variant but the reference');
    for (const [v, link] of row.stronger) {
      const w = tag(link);
      if (!t.variants.has(v) || !t.variants.has(w)) bad(`${where}.stronger`, 'has a link from or to a variant the table lacks');
      // The rule's link: the first variant up the ladder that is above v, with a higher estimate when v has one, else the
      // reference, and v itself when v is above the reference. rule_link in the script.
      const fromEstimate = estimate.get(v);
      const first = row.ladder.find((x) => above(t, x.tag, v) && (fromEstimate === undefined || x.estimate > fromEstimate));
      const want = first !== undefined ? first.tag : above(t, v, ref) ? v : ref;
      if (w !== want) bad(`${where}.stronger`, 'has a link that is not the first variant up the ladder above it, or the reference, as the rule gives');
    }
  }
}

// ------------------------------------------------------------------ an ask

// The texts of the script's refusals, word for word. None repeats a value.
export const ASK_TEXT = {
  keys: 'an ask has source, mode, stage, difficulty, attempt, earlier and pull_request_writer, and nothing else',
  source: 'only a live run asks the router',
  mode: 'the mode is shadow or on',
  stage: 'the stage is plan, write or update',
  difficulty: 'the difficulty is simple, medium, hard or null',
  attempt: 'the attempt is a whole number from 1 to attempts.max',
  later: 'only a write has a later attempt',
  earlier: 'a later attempt names the attempt before it, and a first one names none',
  cause: 'earlier.cause is not a cause',
  word: 'earlier.review_next_attempt is same_author, stronger_author or empty',
  writer: 'an update names the variant that wrote its pull request, and nothing else does',
} as const;

/** a_variant in the script: a model and an effort, with the extra keys given, and nothing else. */
function askVariant(v: unknown, where: 'earlier' | 'pull_request_writer', extra: readonly string[]): Record<string, unknown> & ModelEffort {
  if (!isRecord(v) || !exactly(v, ['model', 'effort', ...extra])) {
    throw new ValidationError(`${where} is a model and an effort${extra.length > 0 ? ` with ${extra.join(' and ')}` : ''}, and nothing else`);
  }
  const model = v['model'];
  if (typeof model !== 'string' || !MODEL_ID.test(model)) throw new ValidationError(`${where}.model is not a model id`);
  const effort = v['effort'];
  if (!oneOf(EFFORTS, effort)) throw new ValidationError(`${where}.effort is not an effort`);
  return { ...v, model, effort };
}

/**
 * check_ask in the script: the ask a live run makes, each field checked and
 * no other field taken. Throws ValidationError with the script's own text
 * for anything else. An attempt must be a whole number as Python reads one,
 * so one written 1.0 or 1e0, or given as a JsonNumber without its text, is
 * refused as the script refuses it.
 */
export function parseAsk(t: RoutingTable, input: unknown): Ask {
  if (!isRecord(input) || !exactly(input, ASK_KEYS)) throw new ValidationError(ASK_TEXT.keys);
  if (input['source'] !== 'loop') throw new ValidationError(ASK_TEXT.source);
  const mode = input['mode'];
  if (!oneOf(MODES, mode)) throw new ValidationError(ASK_TEXT.mode);
  const stage = input['stage'];
  if (!oneOf(STAGES, stage)) throw new ValidationError(ASK_TEXT.stage);
  const difficulty = input['difficulty'];
  if (difficulty !== null && !oneOf(DIFFICULTIES, difficulty)) throw new ValidationError(ASK_TEXT.difficulty);
  const attempt = wholeNumber(input['attempt']);
  if (attempt === undefined || attempt < 1 || attempt > t.attemptsMax) throw new ValidationError(ASK_TEXT.attempt);
  if (stage !== 'write' && attempt !== 1) throw new ValidationError(ASK_TEXT.later);
  const rawEarlier = input['earlier'];
  if ((attempt > 1) !== (rawEarlier !== null)) throw new ValidationError(ASK_TEXT.earlier);
  let earlier: Earlier | null = null;
  if (rawEarlier !== null) {
    const e = askVariant(rawEarlier, 'earlier', ['cause', 'review_next_attempt']);
    const cause = e['cause'];
    if (typeof cause !== 'string' || !CAUSE.test(cause)) throw new ValidationError(ASK_TEXT.cause);
    const word = e['review_next_attempt'];
    if (!oneOf(WORDS, word)) throw new ValidationError(ASK_TEXT.word);
    earlier = { model: e.model, effort: e.effort, cause, review_next_attempt: word };
  }
  const rawWriter = input['pull_request_writer'];
  if ((stage === 'update') !== (rawWriter !== null)) throw new ValidationError(ASK_TEXT.writer);
  let writer: ModelEffort | null = null;
  if (rawWriter !== null) {
    const w = askVariant(rawWriter, 'pull_request_writer', []);
    writer = { model: w.model, effort: w.effort };
  }
  return { source: 'loop', mode, stage, difficulty, attempt, earlier, pull_request_writer: writer };
}

// ------------------------------------------------------------------ the answer

function hasAStep(cause: string): cause is CauseWithAStep {
  return (CAUSES_WITH_A_STEP as readonly string[]).includes(cause);
}

/** The step the rules name after a cause, with the review's word for review_blocking. Undefined for a cause the rules name no step for. */
function stepAfter(e: Escalation, cause: string, word: Word): string | undefined {
  if (!hasAStep(cause)) return undefined;
  const named = e[cause];
  if (typeof named === 'string') return named;
  return named[word === '' ? 'none' : word];
}

/**
 * route in the script, step for step: the router's answer to one ask on the
 * table, with headroomNano what each provider can still hold now, in
 * nano-dollars. A provider missing from it has no headroom. The ask is
 * checked again here, so an ask out of turn is refused whoever built it.
 */
export function route(t: RoutingTable, input: Ask, headroomNano: ReadonlyMap<string, bigint>): Answer {
  const ask = parseAsk(t, input);
  const passedOver: PassedOver[] = [];
  const answer = (rule: Rule, v?: { model: string; effort: Effort; provider: string; costCapUsd: number }): Answer => ({
    rule,
    model: v?.model ?? null,
    effort: v?.effort ?? null,
    provider: v?.provider ?? null,
    cost_cap_usd: v?.costCapUsd ?? null,
    passed_over: passedOver,
    table: t.version,
  });
  const fits = (name: string, capNano: bigint): boolean => {
    const room = headroomNano.get(name);
    return room !== undefined && capNano <= room;
  };

  if (ask.stage === 'plan') {
    const p = t.planner;
    if (fits(p.provider, p.costCapNano)) return answer('planner_reference', { ...p.default, provider: p.provider, costCapUsd: p.costCapUsd });
    passedOver.push({ model: p.default.model, effort: p.default.effort, why: 'budget' });
    return answer('budget');
  }

  const d = ask.difficulty;
  const ref = tag(t.reference);
  // The variant a stronger attempt after `at` goes to: the table's link, and for a variant it has no link for, or without a
  // difficulty, the reference, unless the variant is above it.
  const next = (at: string): string => {
    const link = d === null ? undefined : t.difficulties[d].stronger.get(at);
    if (link !== undefined) return tag(link);
    return above(t, at, ref) ? at : ref;
  };
  // From the start up the stronger links, each variant once.
  const chain = (start: string): string[] => {
    const seen: string[] = [];
    for (let at = start; !seen.includes(at); at = next(at)) seen.push(at);
    return seen;
  };

  let start: string;
  let rule: Rule;
  if (ask.stage === 'update') {
    if (ask.pull_request_writer === null) throw new ValidationError(ASK_TEXT.writer);
    start = tag(ask.pull_request_writer);
    rule = 'pull_request_writer';
  } else if (ask.attempt === 1) {
    start = tag(d === null ? t.fixedWriter : t.difficulties[d].default);
    rule = d === null ? 'no_choice' : t.difficulties[d].rule;
  } else {
    const earlier = ask.earlier;
    if (earlier === null) throw new ValidationError(ASK_TEXT.earlier);
    // The rules name a step for some causes. Any other cause, and a weakened check whatever the rules say (D-077), is a
    // person's to decide, and the router names no variant.
    const named = stepAfter(t.escalation, earlier.cause, earlier.review_next_attempt);
    if ((named !== 'same_variant' && named !== 'stronger_variant') || earlier.cause === 'review_weakened_check') return answer('person');
    // The last counted attempt goes to the reference, unless the attempt before it was on a variant above the reference.
    if (ask.attempt === t.attemptsMax && !above(t, tag(earlier), ref)) {
      start = ref;
      rule = 'reference_last';
    } else if (named === 'same_variant') {
      start = tag(earlier);
      rule = 'same_variant';
    } else {
      start = next(tag(earlier));
      rule = 'stronger_variant';
    }
  }
  for (const at of chain(start)) {
    const v = t.variants.get(at);
    if (v === undefined || !v.admitted) {
      // Every tag here is a model id, which holds no @, then the effort.
      const cut = at.indexOf('@');
      passedOver.push({ model: at.slice(0, cut), effort: at.slice(cut + 1), why: v === undefined || v.why === '' ? 'not_configured' : v.why });
    } else if (!fits(v.provider, v.costCapNano)) {
      passedOver.push({ model: v.model, effort: v.effort, why: 'budget' });
    } else {
      return answer(rule, v);
    }
  }
  return answer('budget');
}

// ------------------------------------------------------------------ the check at start

/**
 * Holds this module to the script on the table's own examples: the same
 * answer to every ask the script answered, on its headroom rounded down to
 * whole nano-dollars, and a refusal of every ask the script refused. Throws
 * RoutingTableError on the first disagreement, naming the example and
 * nothing of its content.
 */
export function checkExamples(t: RoutingTable): void {
  t.examples.answers.forEach((e, i) => {
    let ask: Ask;
    try {
      ask = parseAsk(t, e.ask);
    } catch (err) {
      if (!(err instanceof ValidationError)) throw err;
      throw new RoutingTableError(`examples.answers[${String(i)}] is an ask the script answers and this service refuses`);
    }
    if (!isDeepStrictEqual(route(t, ask, e.headroomNano), e.answer)) throw new RoutingTableError(`examples.answers[${String(i)}] is answered otherwise by this service than by the script`);
  });
  t.examples.refused.forEach((r, i) => {
    try {
      parseAsk(t, r);
    } catch (err) {
      if (err instanceof ValidationError) return;
      throw err;
    }
    throw new RoutingTableError(`examples.refused[${String(i)}] is an ask the script refuses and this service answers`);
  });
}

/** Reads the table from a file with the text of each number kept, checks it, and checks it against its examples. */
export function loadRoutingTable(file: string): RoutingTable {
  let bytes: Buffer;
  try {
    bytes = readWhole(file);
  } catch {
    throw new RoutingTableError('the routing table cannot be read');
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new RoutingTableError('the routing table is not valid UTF-8');
  }
  const parsed = parseJsonText(text, TABLE_LIMITS, { numberSource: true });
  if (!parsed.ok) throw new RoutingTableError(`the routing table is not JSON the service reads: ${parsed.problem}`);
  const t = parseRoutingTable(parsed.value);
  checkExamples(t);
  return t;
}
