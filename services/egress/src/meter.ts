// Totals for one run. Each request is assigned to one price set: the model's
// base prices, its long-prompt prices, or the fallback for a model that was
// not armed. Token counts are kept as integers per price set and cost is
// always computed from those totals, so the reported total is exact and does
// not depend on the order in which requests finished.

import { formatPicoUsd, microToPico } from './money.js';
import { addCounts, costOf, promptTokens, zeroCounts, type ModelPricing, type PriceSet, type TokenCounts } from './usage.js';

export type Outcome = 'completed' | 'incomplete' | 'upstream_failed' | 'stopped_by_disarm';

export interface RequestRecord {
  id: number;
  time: string;
  path: string;
  /** Model named in the request. */
  model: string;
  /** Model the response says served it, when it said so. */
  served_model: string | null;
  /** The price set the request was charged to. */
  priced_as: string | null;
  status: number | null;
  duration_ms: number;
  streamed: boolean;
  outcome: Outcome;
  metered: boolean;
  tokens: TokenCounts | null;
  cost_usd: string;
  /** System blocks removed before forwarding, as the run asked. */
  system_blocks_dropped: number;
  flags: string[];
}

export type RefusalReason =
  | 'not_armed'
  | 'disarmed'
  | 'connect'
  | 'upgrade'
  | 'absolute_form'
  | 'path_not_allowed'
  | 'query_not_allowed'
  | 'method_not_allowed'
  | 'content_type'
  | 'body_too_large'
  | 'body_unreadable'
  | 'body_not_json'
  | 'body_too_complex'
  | 'field_not_allowed'
  | 'tool_type_not_allowed'
  | 'content_not_allowed'
  | 'beta_not_allowed'
  | 'model_missing'
  | 'model_not_armed'
  | 'unpriced_option'
  | 'too_many_in_flight'
  | 'cost_cap'
  | 'request_cap';

const MAX_RECORDS = 10_000;
const MAX_DISTINCT_NAMES = 100;

/** Refusals are counted from start-up, before any arm body exists. */
export class RefusalCounter {
  private readonly counts = new Map<RefusalReason, number>();
  /** Field names and tool types that were refused, so the harness's needs can be found. */
  private readonly names = new Map<string, number>();

  add(reason: RefusalReason, name?: string): void {
    this.counts.set(reason, (this.counts.get(reason) ?? 0) + 1);
    if (name === undefined) return;
    const key = `${reason}:${name}`;
    if (this.names.has(key) || this.names.size < MAX_DISTINCT_NAMES) this.names.set(key, (this.names.get(key) ?? 0) + 1);
  }

  snapshot(): Record<string, number> {
    return Object.fromEntries(this.counts);
  }

  namesSnapshot(): Record<string, number> {
    return Object.fromEntries(this.names);
  }
}

interface PriceTotals {
  prices: PriceSet;
  tokens: TokenCounts;
  requests: number;
}

export const FALLBACK_KEY = '(served model not armed)';

function maxPrices(sets: readonly PriceSet[]): PriceSet {
  const max = (pick: (p: PriceSet) => bigint): bigint => sets.reduce((m, p) => (pick(p) > m ? pick(p) : m), 0n);
  return {
    input: max((p) => p.input),
    output: max((p) => p.output),
    cache_read: max((p) => p.cache_read),
    cache_write_5m: max((p) => p.cache_write_5m),
    cache_write_1h: max((p) => p.cache_write_1h),
  };
}

export class Meter {
  private readonly totals = new Map<string, PriceTotals>();
  private readonly records: RequestRecord[] = [];
  private droppedRecords = 0;
  private nextId = 1;
  private readonly fallbackPrices: PriceSet;
  forwarded = 0;
  inFlight = 0;
  upstreamFailures = 0;
  nonSuccessResponses = 0;
  unmetered = 0;
  incompleteStreams = 0;
  clientClosed = 0;
  servedModelNotArmed = 0;
  serverToolUseReported = 0;
  capReachedAt: string | undefined;

  constructor(
    private readonly pricing: ReadonlyMap<string, ModelPricing>,
    private readonly costCapMicro: bigint,
    readonly requestCap: number,
    readonly maxInFlight: number,
  ) {
    const sets: PriceSet[] = [];
    for (const p of pricing.values()) {
      sets.push(p.base);
      if (p.longPrompt !== undefined) sets.push(p.longPrompt.prices);
    }
    // An unexpected model is priced at the highest armed price in each
    // category, so it cannot come out cheaper than any expected one.
    this.fallbackPrices = maxPrices(sets);
  }

  newId(): number {
    const id = this.nextId;
    this.nextId += 1;
    return id;
  }

  /** Chooses the price set for one response and adds its tokens to that set's totals. */
  addUsage(
    servedModel: string | undefined,
    requestedModel: string,
    tokens: TokenCounts,
  ): { pico: bigint; pricedAs: string; flags: string[] } {
    const flags: string[] = [];
    const model = servedModel ?? requestedModel;
    const pricing = this.pricing.get(model);
    let key: string;
    let prices: PriceSet;
    if (pricing === undefined) {
      key = FALLBACK_KEY;
      prices = this.fallbackPrices;
      flags.push('served_model_not_armed');
      this.servedModelNotArmed += 1;
    } else if (pricing.longPrompt !== undefined && promptTokens(tokens) > pricing.longPrompt.thresholdTokens) {
      key = `${model} (prompt over ${String(pricing.longPrompt.thresholdTokens)} tokens)`;
      prices = pricing.longPrompt.prices;
    } else {
      key = model;
      prices = pricing.base;
    }
    let entry = this.totals.get(key);
    if (entry === undefined) {
      entry = { prices, tokens: zeroCounts(), requests: 0 };
      this.totals.set(key, entry);
    }
    addCounts(entry.tokens, tokens);
    entry.requests += 1;
    if (tokens.web_search_requests > 0 || tokens.web_fetch_requests > 0) this.serverToolUseReported += 1;
    if (this.capReachedAt === undefined && this.costCapReached()) this.capReachedAt = new Date().toISOString();
    return { pico: costOf(tokens, prices), pricedAs: key, flags };
  }

  record(entry: RequestRecord): void {
    this.records.push(entry);
    if (this.records.length > MAX_RECORDS) {
      this.records.shift();
      this.droppedRecords += 1;
    }
  }

  totalPico(): bigint {
    let sum = 0n;
    for (const entry of this.totals.values()) sum += costOf(entry.tokens, entry.prices);
    return sum;
  }

  capPico(): bigint {
    return microToPico(this.costCapMicro);
  }

  costCapReached(): boolean {
    return this.totalPico() >= this.capPico();
  }

  requestCapReached(): boolean {
    return this.forwarded >= this.requestCap;
  }

  report(state: string, refusals: RefusalCounter): unknown {
    const totalTokens = zeroCounts();
    const priceSets: Record<string, unknown> = {};
    for (const [key, entry] of this.totals) {
      addCounts(totalTokens, entry.tokens);
      priceSets[key] = {
        requests: entry.requests,
        tokens: { ...entry.tokens },
        cost_usd: formatPicoUsd(costOf(entry.tokens, entry.prices)),
      };
    }
    const total = this.totalPico();
    const cap = this.capPico();
    return {
      state,
      cap: {
        cost_usd: formatPicoUsd(cap),
        requests: this.requestCap,
        max_in_flight: this.maxInFlight,
        cost_cap_reached: total >= cap,
        request_cap_reached: this.requestCapReached(),
        cost_cap_reached_at: this.capReachedAt ?? null,
        overshoot_usd: formatPicoUsd(total > cap ? total - cap : 0n),
      },
      totals: { tokens: totalTokens, cost_usd: formatPicoUsd(total) },
      models: priceSets,
      requests: {
        forwarded: this.forwarded,
        in_flight: this.inFlight,
        refused: refusals.snapshot(),
        refused_names: refusals.namesSnapshot(),
        upstream_failures: this.upstreamFailures,
        non_success_responses: this.nonSuccessResponses,
        unmetered_success_responses: this.unmetered,
        incomplete_streams: this.incompleteStreams,
        client_closed: this.clientClosed,
        served_model_not_armed: this.servedModelNotArmed,
        server_tool_use_reported: this.serverToolUseReported,
      },
      log: this.records,
      log_entries_dropped: this.droppedRecords,
    };
  }
}
