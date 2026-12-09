// Validation of the one-shot arm body. Every field is checked and any field
// that is not known is refused. Error messages name fields and never repeat
// values, so the key cannot come back in an error.

import { PRICE_DECIMALS, toScaledInteger } from './money.js';
import { DEFAULT_MAX_STRUCTURAL_TOKENS } from './request.js';
import { Secret } from './secret.js';
import type { ModelPricing, PriceSet } from './usage.js';

export type AuthForm = 'x-api-key' | 'bearer';

export interface Upstream {
  protocol: 'https:' | 'http:';
  hostname: string;
  /** Host with a port when the port is not the default, as in a URL. */
  host: string;
  port: number;
  /** Path prefix without a trailing slash, or the empty string. */
  pathPrefix: string;
}

export interface ArmConfig {
  upstream: Upstream;
  auth: AuthForm;
  key: Secret;
  allowedPaths: ReadonlySet<string>;
  /** Values the writer may send in anthropic-beta. Empty means none. */
  allowedBetas: ReadonlySet<string>;
  models: ReadonlyMap<string, ModelPricing>;
  /** Cost cap in micro-USD. */
  costCapMicro: bigint;
  requestCap: number;
  maxInFlight: number;
  upstreamTimeoutMs: number;
  maxRequestBytes: number;
  /** Brackets, commas and colons outside strings allowed in one request body. */
  maxStructuralTokens: number;
  /** System text blocks removed before forwarding, trimmed. */
  dropSystemBlocks: ReadonlySet<string>;
}

export interface ArmOptions {
  allowedUpstreamHosts: ReadonlySet<string>;
  allowInsecureUpstream: boolean;
}

export type ArmResult = { ok: true; config: ArmConfig } | { ok: false; errors: string[] };

export const DEFAULT_ALLOWED_PATHS = ['/v1/messages', '/v1/messages/count_tokens'] as const;
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 600_000;
export const DEFAULT_MAX_REQUEST_BYTES = 16 * 1024 * 1024;

const TOP_LEVEL_FIELDS = new Set([
  'upstream',
  'auth_header',
  'key',
  'allowed_paths',
  'allowed_betas',
  'models',
  'caps',
  'upstream_timeout_ms',
  'max_request_bytes',
  'max_structural_tokens',
  'drop_system_blocks',
]);
const PRICE_FIELDS = ['input', 'output', 'cache_read', 'cache_write_5m', 'cache_write_1h'] as const;
const LONG_PROMPT_FIELDS = new Set<string>([...PRICE_FIELDS, 'threshold_tokens']);
const CAP_FIELDS = new Set(['cost_usd', 'requests', 'max_in_flight']);
const MAX_IN_FLIGHT = 16;

export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/;
const API_PATH = /^\/v1(\/[a-z0-9_]+)+$/;
// Beta names in use look like interleaved-thinking-2025-05-14.
export const BETA_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const MAX_BETAS = 64;
const PATH_SEGMENT = /^[A-Za-z0-9._~-]+$/;
export const VISIBLE_ASCII = /^[\x21-\x7e]+$/;
const MAX_PRICE_USD = 1_000_000;
const MAX_MODELS = 64;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unknownFields(obj: Record<string, unknown>, known: ReadonlySet<string>, where: string, errors: string[]): void {
  for (const name of Object.keys(obj)) {
    if (!known.has(name)) errors.push(`${where} has an unknown field`);
  }
}

function boundedInteger(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : undefined;
}

export function parseUpstream(value: unknown, options: ArmOptions, errors: string[]): Upstream | undefined {
  if (typeof value !== 'string' || value.length > 2048 || !VISIBLE_ASCII.test(value) || value.includes('\\')) {
    errors.push('upstream must be an absolute URL without spaces or backslashes');
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    errors.push('upstream must be an absolute URL');
    return undefined;
  }
  const insecureAllowed = options.allowInsecureUpstream && url.protocol === 'http:';
  if (url.protocol !== 'https:' && !insecureAllowed) {
    errors.push('upstream must use https');
    return undefined;
  }
  if (url.username !== '' || url.password !== '' || value.includes('@')) {
    errors.push('upstream must not carry credentials');
    return undefined;
  }
  if (value.includes('?') || value.includes('#')) {
    errors.push('upstream must not carry a query or a fragment');
    return undefined;
  }
  if (!options.allowedUpstreamHosts.has(url.host)) {
    errors.push('upstream host is not in the allowed list');
    return undefined;
  }
  // The URL parser resolves dot segments and their encoded forms, so the path
  // is checked as written, before any of that happens.
  const afterScheme = value.slice(value.indexOf('//') + 2);
  const slash = afterScheme.indexOf('/');
  let prefix = slash === -1 ? '' : afterScheme.slice(slash);
  if (prefix.endsWith('/')) prefix = prefix.slice(0, -1);
  if (prefix !== '') {
    const segments = prefix.split('/').slice(1);
    const bad = segments.some((s) => !PATH_SEGMENT.test(s) || s === '.' || s === '..');
    if (bad || prefix !== url.pathname.replace(/\/$/, '')) {
      errors.push('upstream path prefix may hold only plain path segments');
      return undefined;
    }
  }
  const protocol = url.protocol === 'https:' ? 'https:' : 'http:';
  const port = url.port === '' ? (protocol === 'https:' ? 443 : 80) : Number(url.port);
  return { protocol, hostname: url.hostname, host: url.host, port, pathPrefix: prefix };
}

function parsePrice(value: unknown, where: string, errors: string[]): bigint | undefined {
  if (typeof value !== 'number' || value > MAX_PRICE_USD) {
    errors.push(`${where} must be a number from 0 to ${String(MAX_PRICE_USD)}`);
    return undefined;
  }
  const scaled = toScaledInteger(value, PRICE_DECIMALS);
  if (scaled === undefined) {
    errors.push(`${where} must be non-negative with at most ${String(PRICE_DECIMALS)} decimals`);
  }
  return scaled;
}

function parsePriceSet(
  entry: Record<string, unknown>,
  where: string,
  errors: string[],
): PriceSet | undefined {
  const prices: Partial<Record<(typeof PRICE_FIELDS)[number], bigint>> = {};
  for (const field of PRICE_FIELDS) {
    const parsed = parsePrice(entry[field], `${where}.${field}`, errors);
    if (parsed !== undefined) prices[field] = parsed;
  }
  const { input, output, cache_read, cache_write_5m, cache_write_1h } = prices;
  if (
    input === undefined ||
    output === undefined ||
    cache_read === undefined ||
    cache_write_5m === undefined ||
    cache_write_1h === undefined
  ) {
    return undefined;
  }
  return { input, output, cache_read, cache_write_5m, cache_write_1h };
}

function parseModels(value: unknown, errors: string[]): Map<string, ModelPricing> | undefined {
  if (!isRecord(value)) {
    errors.push('models must be an object of model ids to prices');
    return undefined;
  }
  const ids = Object.keys(value);
  if (ids.length === 0 || ids.length > MAX_MODELS) {
    errors.push(`models must name from 1 to ${String(MAX_MODELS)} models`);
    return undefined;
  }
  const known = new Set<string>([...PRICE_FIELDS, 'long_prompt']);
  const models = new Map<string, ModelPricing>();
  for (const id of ids) {
    if (!MODEL_ID.test(id)) {
      errors.push('models has an id with characters that are not allowed');
      continue;
    }
    const where = `models.${id}`;
    const entry = value[id];
    if (!isRecord(entry)) {
      errors.push(`${where} must be an object`);
      continue;
    }
    unknownFields(entry, known, where, errors);
    const base = parsePriceSet(entry, where, errors);
    const longRaw = entry['long_prompt'];
    let longPrompt: ModelPricing['longPrompt'];
    if (longRaw !== undefined) {
      const longWhere = `${where}.long_prompt`;
      if (!isRecord(longRaw)) {
        errors.push(`${longWhere} must be an object`);
        continue;
      }
      unknownFields(longRaw, LONG_PROMPT_FIELDS, longWhere, errors);
      const thresholdTokens = boundedInteger(longRaw['threshold_tokens'], 1, 100_000_000);
      if (thresholdTokens === undefined) errors.push(`${longWhere}.threshold_tokens must be a whole number from 1 to 100000000`);
      const prices = parsePriceSet(longRaw, longWhere, errors);
      if (thresholdTokens === undefined || prices === undefined) continue;
      longPrompt = { thresholdTokens, prices };
    }
    if (base === undefined) continue;
    models.set(id, longPrompt === undefined ? { base } : { base, longPrompt });
  }
  return models;
}

function parseAllowedPaths(value: unknown, errors: string[]): Set<string> | undefined {
  if (value === undefined) return new Set(DEFAULT_ALLOWED_PATHS);
  if (!Array.isArray(value) || value.length === 0 || value.length > 16) {
    errors.push('allowed_paths must be a list of 1 to 16 paths');
    return undefined;
  }
  const paths = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || item.length > 200 || !API_PATH.test(item)) {
      errors.push('allowed_paths may hold only paths of the form /v1/name/name');
      return undefined;
    }
    paths.add(item);
  }
  if (paths.size !== value.length) {
    errors.push('allowed_paths has a duplicate');
    return undefined;
  }
  return paths;
}

function parseAllowedBetas(value: unknown, errors: string[]): Set<string> | undefined {
  // Required, so that a run cannot get beta features without someone listing them.
  if (!Array.isArray(value) || value.length > MAX_BETAS) {
    errors.push(`allowed_betas must be a list of at most ${String(MAX_BETAS)} names, which may be empty`);
    return undefined;
  }
  const betas = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || !BETA_NAME.test(item)) {
      errors.push('allowed_betas may hold only lower-case names of letters, digits, dots, dashes and underscores');
      return undefined;
    }
    betas.add(item);
  }
  if (betas.size !== value.length) {
    errors.push('allowed_betas has a duplicate');
    return undefined;
  }
  return betas;
}

function parseDropSystemBlocks(value: unknown, errors: string[]): Set<string> | undefined {
  if (value === undefined) return new Set();
  const message = 'drop_system_blocks must be a list of up to 16 texts of 1 to 500 characters, not only whitespace';
  if (!Array.isArray(value) || value.length > 16) {
    errors.push(message);
    return undefined;
  }
  const texts = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string' || item.length < 1 || item.length > 500 || item.trim() === '') {
      errors.push(message);
      return undefined;
    }
    texts.add(item.trim());
  }
  return texts;
}

export function parseArm(body: unknown, options: ArmOptions): ArmResult {
  const errors: string[] = [];
  if (!isRecord(body)) return { ok: false, errors: ['body must be a JSON object'] };
  unknownFields(body, TOP_LEVEL_FIELDS, 'body', errors);

  const upstream = parseUpstream(body['upstream'], options, errors);

  const authRaw = body['auth_header'];
  let auth: AuthForm | undefined;
  if (authRaw === 'x-api-key' || authRaw === 'bearer') auth = authRaw;
  else errors.push('auth_header must be "x-api-key" or "bearer"');

  const keyRaw = body['key'];
  let key: Secret | undefined;
  if (typeof keyRaw === 'string' && keyRaw.length >= 8 && keyRaw.length <= 4096 && VISIBLE_ASCII.test(keyRaw)) {
    key = new Secret(keyRaw);
  } else {
    errors.push('key must be 8 to 4096 visible ASCII characters');
  }

  const allowedPaths = parseAllowedPaths(body['allowed_paths'], errors);
  const allowedBetas = parseAllowedBetas(body['allowed_betas'], errors);
  const dropSystemBlocks = parseDropSystemBlocks(body['drop_system_blocks'], errors);
  const models = parseModels(body['models'], errors);

  let costCapMicro: bigint | undefined;
  let requestCap: number | undefined;
  let maxInFlight: number | undefined;
  const caps = body['caps'];
  if (!isRecord(caps)) {
    errors.push('caps must be an object');
  } else {
    unknownFields(caps, CAP_FIELDS, 'caps', errors);
    const cost = caps['cost_usd'];
    const scaled = typeof cost === 'number' && cost <= MAX_PRICE_USD ? toScaledInteger(cost, PRICE_DECIMALS) : undefined;
    if (scaled === undefined || scaled === 0n) {
      errors.push(`caps.cost_usd must be above 0, at most ${String(MAX_PRICE_USD)}, with at most 6 decimals`);
    } else {
      costCapMicro = scaled;
    }
    requestCap = boundedInteger(caps['requests'], 1, 10_000_000);
    if (requestCap === undefined) errors.push('caps.requests must be a whole number from 1 to 10000000');
    maxInFlight = boundedInteger(caps['max_in_flight'], 1, MAX_IN_FLIGHT);
    if (maxInFlight === undefined) errors.push(`caps.max_in_flight must be a whole number from 1 to ${String(MAX_IN_FLIGHT)}`);
  }

  let upstreamTimeoutMs = DEFAULT_UPSTREAM_TIMEOUT_MS;
  if (body['upstream_timeout_ms'] !== undefined) {
    const parsed = boundedInteger(body['upstream_timeout_ms'], 1_000, 3_600_000);
    if (parsed === undefined) errors.push('upstream_timeout_ms must be a whole number from 1000 to 3600000');
    else upstreamTimeoutMs = parsed;
  }

  let maxRequestBytes = DEFAULT_MAX_REQUEST_BYTES;
  if (body['max_request_bytes'] !== undefined) {
    const parsed = boundedInteger(body['max_request_bytes'], 1024, 128 * 1024 * 1024);
    if (parsed === undefined) errors.push('max_request_bytes must be a whole number from 1024 to 134217728');
    else maxRequestBytes = parsed;
  }

  let maxStructuralTokens = DEFAULT_MAX_STRUCTURAL_TOKENS;
  if (body['max_structural_tokens'] !== undefined) {
    const parsed = boundedInteger(body['max_structural_tokens'], 1_000, 20_000_000);
    if (parsed === undefined) errors.push('max_structural_tokens must be a whole number from 1000 to 20000000');
    else maxStructuralTokens = parsed;
  }

  if (
    errors.length > 0 ||
    upstream === undefined ||
    auth === undefined ||
    key === undefined ||
    allowedPaths === undefined ||
    allowedBetas === undefined ||
    dropSystemBlocks === undefined ||
    models === undefined ||
    costCapMicro === undefined ||
    requestCap === undefined ||
    maxInFlight === undefined
  ) {
    key?.forget();
    return { ok: false, errors: errors.length > 0 ? errors : ['body is not valid'] };
  }
  return {
    ok: true,
    config: {
      upstream,
      auth,
      key,
      allowedPaths,
      allowedBetas,
      models,
      costCapMicro,
      requestCap,
      maxInFlight,
      upstreamTimeoutMs,
      maxRequestBytes,
      maxStructuralTokens,
      dropSystemBlocks,
    },
  };
}
