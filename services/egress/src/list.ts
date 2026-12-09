// A provider's list of models, read through the proxy so that the proxy puts
// the key on the request (D-144). The runner starts a proxy for this alone and
// calls POST /models on the admin listener with the list's format, the
// upstream and the key. The path and the query of every page are fixed here
// for each format, and nothing of the provider's answer comes back but the
// model ids. The writer listener plays no part: it stays unarmed and refuses
// every request, a proxy that has listed cannot be armed, and one that was
// armed cannot list.

import http from 'node:http';
import https from 'node:https';

import { parseUpstream, VISIBLE_ASCII, type ArmOptions, type AuthForm, type Upstream } from './arm.js';
import { Secret } from './secret.js';

export type ListFormat = 'anthropic' | 'fireworks';

export interface ListRequest {
  format: ListFormat;
  upstream: Upstream;
  auth: AuthForm;
  key: Secret;
}

export type ListRequestResult = { ok: true; request: ListRequest } | { ok: false; errors: string[] };

/** Why a list could not be read. None of them carries anything the provider wrote. */
export type ListFailure =
  | 'provider_status'
  | 'unreachable'
  | 'timeout'
  | 'too_large'
  | 'unreadable'
  | 'too_many_pages'
  | 'too_many_models'
  | 'stopped';

export type ListResult =
  | { ok: true; ids: string[]; pages: number; dropped: number }
  | { ok: false; reason: ListFailure; status?: number };

interface Page {
  ids: unknown[];
  next: string | undefined;
}

interface Format {
  /** The form of an id in the list, stricter than a model id in an arm body. */
  id: RegExp;
  auth: AuthForm;
  path: string;
  /** The query of a page, with the cursor of the page before when there is one. */
  query(cursor: string | undefined): string;
  headers: Readonly<Record<string, string>>;
  /** The ids and the next cursor of a page, or undefined when the page is not in the documented form. */
  read(body: unknown): Page | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Read on 9 December 2026: Anthropic's List Models reference
// (platform.claude.com/docs/en/api/models/list) and Fireworks' List Models
// reference and its page on checking whether a model is served without a
// deployment (docs.fireworks.ai/api-reference/list-models).
const FORMATS: Readonly<Record<ListFormat, Format>> = {
  anthropic: {
    auth: 'x-api-key',
    id: /^[a-z0-9][a-z0-9._-]{0,99}$/,
    path: '/v1/models',
    // Up to 1000 a page. Active and deprecated models, which is the default.
    query: (cursor) => (cursor === undefined ? 'limit=1000' : `limit=1000&after_id=${encodeURIComponent(cursor)}`),
    headers: { 'anthropic-version': '2023-06-01' },
    read(body) {
      if (!isRecord(body) || !Array.isArray(body['data'])) return undefined;
      const ids = body['data'].map((m) => (isRecord(m) ? m['id'] : undefined));
      const last = body['last_id'];
      return { ids, next: body['has_more'] === true && typeof last === 'string' ? last : undefined };
    },
  },
  fireworks: {
    auth: 'bearer',
    id: /^accounts\/[a-z0-9][a-z0-9-]{0,62}\/models\/[a-z0-9][a-z0-9._-]{0,99}$/,
    // The models of the account fireworks that are served without a deployment of one's own, which is how the loop uses them.
    path: '/v1/accounts/fireworks/models',
    query: (cursor) => `pageSize=200&filter=supports_serverless%3Dtrue${cursor === undefined ? '' : `&pageToken=${encodeURIComponent(cursor)}`}`,
    headers: {},
    read(body) {
      if (!isRecord(body)) return undefined;
      // An empty list is left out of the JSON form of the provider's answer.
      const models = body['models'] ?? [];
      if (!Array.isArray(models)) return undefined;
      // The query asks for serverless models only, with the spelling of Fireworks' serverless FAQ. The reference spells
      // only the response field, supportsServerless, so a model is also read from that field, and one that does not say
      // true is left out, whether the filter was ignored or not.
      const ids = models.filter((m) => isRecord(m) && m['supportsServerless'] === true).map((m) => (m as Record<string, unknown>)['name']);
      const token = body['nextPageToken'];
      return { ids, next: typeof token === 'string' && token !== '' ? token : undefined };
    },
  },
};

export const LIST_FORMATS: readonly ListFormat[] = ['anthropic', 'fireworks'];
export const MAX_LIST_PAGES = 20;
export const MAX_LIST_MODELS = 5000;
const MAX_PAGE_BYTES = 8 * 1024 * 1024;
const PAGE_TIMEOUT_MS = 20_000;
const MAX_CURSOR = 512;
const FIELDS = new Set(['format', 'upstream', 'key']);

/**
 * Checks the body of POST /models. The auth header follows from the format, and
 * the upstream is the provider's origin: a path prefix is refused, since the
 * path of the list is fixed here. Messages name fields and never repeat values.
 */
export function parseListRequest(body: unknown, options: ArmOptions): ListRequestResult {
  if (!isRecord(body)) return { ok: false, errors: ['body must be a JSON object'] };
  const errors: string[] = [];
  for (const name of Object.keys(body)) {
    if (!FIELDS.has(name)) errors.push('body has an unknown field');
  }
  const formatRaw = body['format'];
  const format = formatRaw === 'anthropic' || formatRaw === 'fireworks' ? formatRaw : undefined;
  if (format === undefined) errors.push('format must be "anthropic" or "fireworks"');
  const upstream = parseUpstream(body['upstream'], options, errors);
  if (upstream !== undefined && upstream.pathPrefix !== '') errors.push('upstream must be an origin without a path');
  const keyRaw = body['key'];
  let key: Secret | undefined;
  if (typeof keyRaw === 'string' && keyRaw.length >= 8 && keyRaw.length <= 4096 && VISIBLE_ASCII.test(keyRaw)) key = new Secret(keyRaw);
  else errors.push('key must be 8 to 4096 visible ASCII characters');
  if (errors.length > 0 || format === undefined || upstream === undefined || key === undefined) {
    key?.forget();
    return { ok: false, errors: errors.length > 0 ? errors : ['body is not valid'] };
  }
  return { ok: true, request: { format, upstream, auth: FORMATS[format].auth, key } };
}

type Fetched = { status: number; body: Buffer } | { failure: 'unreachable' | 'timeout' | 'too_large' | 'stopped' };

function getPage(upstream: Upstream, path: string, headers: http.OutgoingHttpHeaders, signal: AbortSignal): Promise<Fetched> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value: Fetched): void => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const transport = upstream.protocol === 'https:' ? https : http;
    const req = transport.request({
      protocol: upstream.protocol,
      hostname: upstream.hostname,
      port: upstream.port,
      method: 'GET',
      path,
      headers,
      agent: false,
      timeout: PAGE_TIMEOUT_MS,
      signal,
    });
    req.on('timeout', () => {
      req.destroy();
      settle({ failure: 'timeout' });
    });
    req.on('error', () => {
      settle({ failure: signal.aborted ? 'stopped' : 'unreachable' });
    });
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_PAGE_BYTES) {
          req.destroy();
          settle({ failure: 'too_large' });
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        settle({ status: res.statusCode ?? 502, body: Buffer.concat(chunks, size) });
      });
      res.on('error', () => {
        settle({ failure: signal.aborted ? 'stopped' : 'unreachable' });
      });
    });
    req.end();
  });
}

/**
 * Reads every page of the list, at most MAX_LIST_PAGES of them, and gives the
 * ids sorted and without repeats. An id that is not in the strict form of
 * the provider's ids, or that holds the key, is dropped and counted. The key is read once, at the start.
 */
export async function listModels(request: ListRequest, signal: AbortSignal): Promise<ListResult> {
  const format = FORMATS[request.format];
  const key = request.key.reveal();
  if (key === undefined) return { ok: false, reason: 'stopped' };
  const headers: http.OutgoingHttpHeaders = {
    host: request.upstream.host,
    accept: 'application/json',
    'accept-encoding': 'identity',
    ...format.headers,
  };
  if (request.auth === 'x-api-key') headers['x-api-key'] = key;
  else headers['authorization'] = `Bearer ${key}`;

  const ids = new Set<string>();
  let dropped = 0;
  let cursor: string | undefined;
  for (let page = 1; page <= MAX_LIST_PAGES; page++) {
    if (signal.aborted) return { ok: false, reason: 'stopped' };
    const fetched = await getPage(request.upstream, `${format.path}?${format.query(cursor)}`, headers, signal);
    if ('failure' in fetched) return { ok: false, reason: fetched.failure };
    if (fetched.status !== 200) return { ok: false, reason: 'provider_status', status: fetched.status };
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(fetched.body));
    } catch {
      return { ok: false, reason: 'unreadable' };
    }
    const read = format.read(parsed);
    if (read === undefined) return { ok: false, reason: 'unreadable' };
    for (const id of read.ids) {
      // An id is dropped when it is not in the format's form, or when it holds the key, which a provider that echoed
      // the request could put there.
      if (typeof id === 'string' && format.id.test(id) && !id.includes(key)) ids.add(id);
      else dropped += 1;
    }
    if (ids.size > MAX_LIST_MODELS) return { ok: false, reason: 'too_many_models' };
    if (read.next === undefined) return { ok: true, ids: [...ids].sort(), pages: page, dropped };
    // A cursor that does not move, or one that could not be sent back, would never end.
    if (read.next === cursor || read.next.length > MAX_CURSOR || !VISIBLE_ASCII.test(read.next)) return { ok: false, reason: 'unreadable' };
    cursor = read.next;
  }
  return { ok: false, reason: 'too_many_pages' };
}
