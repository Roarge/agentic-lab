// The loop's table of models, which scripts/build-loop-config.py writes to
// config/generated/loop-config.json from config/models.yaml. The runner
// image bakes the file in at /app/config/loop-config.json, so the runner
// knows each model's provider, upstream and prices without taking them from
// the caller, and a changed table takes effect only once the image is built
// again.
//
// The runner uses it twice. At start, its map of upstream hosts to providers
// must agree with the table, or it does not start. For each run, the model
// must be in the table at the run's upstream host, and the proxy is armed
// with, for each price, the larger of the request's figure and the table's,
// so a request cannot make the cost cap count less than the table says.

import { readFileSync } from 'node:fs';

import type { PriceSet, RunRequest } from './validate.js';

const PRICE_FIELDS = ['input', 'output', 'cache_read', 'cache_write_5m', 'cache_write_1h'] as const;
// The same bounds as a run request's prices and the proxy's.
const MAX_PRICE = 1_000_000;
const PROVIDER = /^[a-z][a-z0-9_-]{0,31}$/;
const API_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/;
const MAX_MODELS = 200;

type LongPrompt = PriceSet & { threshold_tokens: number };

/** One model of the table, under the id a run request carries in `model`, which is the table's `api_model`. */
export interface TableModel {
  /** The table's own key, for messages. */
  id: string;
  provider: string;
  /** The host of the model's upstream, as URL.host gives it, the form RUNNER_UPSTREAM_PROVIDERS keys are in. */
  host: string;
  prices: PriceSet;
  long_prompt?: LongPrompt;
}

/** The prices the proxy is armed with for one run. */
export interface ArmPrices {
  prices: PriceSet;
  long_prompt?: LongPrompt;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Input and output must cost something, as scripts/build-loop-config.py
// requires, since a price of 0 would let a run spend without counting. A
// cache price may be 0.
const CHARGED: ReadonlySet<string> = new Set(['input', 'output']);

function priceSet(value: unknown, where: string): PriceSet {
  if (!isRecord(value)) throw new Error(`${where} must be an object`);
  const out: Record<string, number> = {};
  for (const field of PRICE_FIELDS) {
    const n = value[field];
    const number = typeof n === 'number' && Number.isFinite(n) && n <= MAX_PRICE;
    if (CHARGED.has(field)) {
      if (!number || n <= 0) throw new Error(`${where}.${field} must be a number above 0 and at most ${String(MAX_PRICE)}`);
    } else if (!number || n < 0) {
      throw new Error(`${where}.${field} must be a number from 0 to ${String(MAX_PRICE)}`);
    }
    out[field] = n;
  }
  return out as unknown as PriceSet;
}

function hostOf(upstream: unknown, where: string): string {
  if (typeof upstream !== 'string') throw new Error(`${where}.upstream must be an https URL`);
  let url: URL;
  try {
    url = new URL(upstream);
  } catch {
    throw new Error(`${where}.upstream must be an https URL`);
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') throw new Error(`${where}.upstream must be an https URL`);
  return url.host;
}

export class ModelTable {
  readonly #byApiModel: ReadonlyMap<string, TableModel>;
  /** The hash of the inputs the table was built from, when the file has one, for the start log. */
  readonly inputsSha256: string | undefined;

  private constructor(byApiModel: ReadonlyMap<string, TableModel>, inputsSha256: string | undefined) {
    this.#byApiModel = byApiModel;
    this.inputsSha256 = inputsSha256;
  }

  /**
   * Reads the table from the generated file's JSON, and checks the runner's
   * map of upstream hosts to providers against it. Every host in the map
   * must be the upstream host of a model in the table, billed to the same
   * provider. A host the table does not know, or a provider the table does
   * not give that host, is refused, and so is a table that is not in the
   * generated form. Fields the runner does not use are left alone.
   */
  static parse(input: unknown, upstreamProviders: ReadonlyMap<string, string>): ModelTable {
    if (!isRecord(input) || !isRecord(input['models'])) throw new Error('the model table has no models');
    const ids = Object.keys(input['models']);
    if (ids.length === 0 || ids.length > MAX_MODELS) throw new Error(`the model table must hold from 1 to ${String(MAX_MODELS)} models`);
    const byApiModel = new Map<string, TableModel>();
    const providerOfHost = new Map<string, string>();
    for (const id of ids) {
      const where = `the model table's models.${id}`;
      const entry = input['models'][id];
      if (!isRecord(entry)) throw new Error(`${where} must be an object`);
      const provider = entry['provider'];
      if (typeof provider !== 'string' || !PROVIDER.test(provider)) throw new Error(`${where}.provider is not a provider name`);
      const apiModel = entry['api_model'];
      if (typeof apiModel !== 'string' || !API_MODEL.test(apiModel)) throw new Error(`${where}.api_model is not a model id`);
      if (byApiModel.has(apiModel)) throw new Error(`the model table gives two models the api_model ${apiModel}`);
      const host = hostOf(entry['upstream'], where);
      const known = providerOfHost.get(host);
      if (known !== undefined && known !== provider) throw new Error(`the model table bills ${host} to both ${known} and ${provider}`);
      providerOfHost.set(host, provider);
      const model: TableModel = { id, provider, host, prices: priceSet(entry['prices'], `${where}.prices`) };
      const long = entry['long_prompt'];
      if (long !== undefined) {
        if (!isRecord(long)) throw new Error(`${where}.long_prompt must be an object`);
        const threshold = long['threshold_tokens'];
        if (typeof threshold !== 'number' || !Number.isSafeInteger(threshold) || threshold < 1 || threshold > 100_000_000) {
          throw new Error(`${where}.long_prompt.threshold_tokens must be a whole number from 1 to 100000000`);
        }
        model.long_prompt = { ...priceSet(long, `${where}.long_prompt`), threshold_tokens: threshold };
      }
      byApiModel.set(apiModel, model);
    }
    for (const [host, provider] of upstreamProviders) {
      const tableProvider = providerOfHost.get(host);
      if (tableProvider === undefined) throw new Error(`RUNNER_UPSTREAM_PROVIDERS names ${host}, and no model in the runner's model table is served from it`);
      if (tableProvider !== provider) throw new Error(`RUNNER_UPSTREAM_PROVIDERS bills ${host} to ${provider}, and the runner's model table bills it to ${tableProvider}`);
    }
    const sha = input['inputs_sha256'];
    return new ModelTable(byApiModel, typeof sha === 'string' && /^[0-9a-f]{64}$/.test(sha) ? sha : undefined);
  }

  /** Reads and checks the file. The runner does not start when this throws. */
  static read(file: string | URL, upstreamProviders: ReadonlyMap<string, string>): ModelTable {
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      throw new Error('the model table could not be read from the image');
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('the model table is not JSON');
    }
    return ModelTable.parse(json, upstreamProviders);
  }

  /**
   * The one upstream host the table gives a provider's models, or undefined
   * when it gives none or more than one. The list of models of a provider is
   * read from that host (D-144).
   */
  hostOfProvider(provider: string): string | undefined {
    const hosts = new Set<string>();
    for (const model of this.#byApiModel.values()) if (model.provider === provider) hosts.add(model.host);
    return hosts.size === 1 ? [...hosts][0] : undefined;
  }

  /** The model a run request names in `model`, when the table has it at the request's upstream host. */
  modelFor(req: Pick<RunRequest, 'model' | 'upstream_host'>): TableModel | undefined {
    const model = this.#byApiModel.get(req.model);
    return model?.host === req.upstream_host ? model : undefined;
  }
}

/**
 * The prices the proxy is armed with: for each field, the larger of the
 * request's figure and the table's. A long-prompt set, from either side,
 * applies from the lower of the two thresholds, and each of its figures is
 * at least every figure either side would charge for that field at any
 * prompt length. So the proxy never counts a response at less than the
 * request or the table would have counted it.
 */
export function armPrices(req: Pick<RunRequest, 'prices' | 'long_prompt'>, model: TableModel): ArmPrices {
  const prices = {} as Record<(typeof PRICE_FIELDS)[number], number>;
  for (const field of PRICE_FIELDS) prices[field] = Math.max(req.prices[field], model.prices[field]);
  const longs = [req.long_prompt, model.long_prompt].filter((l): l is LongPrompt => l !== undefined);
  if (longs.length === 0) return { prices };
  const long = { threshold_tokens: Math.min(...longs.map((l) => l.threshold_tokens)) } as LongPrompt;
  for (const field of PRICE_FIELDS) long[field] = Math.max(prices[field], ...longs.map((l) => l[field]));
  return { prices, long_prompt: long };
}
