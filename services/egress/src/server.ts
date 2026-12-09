// The egress proxy: a writer-facing listener that forwards a fixed set of
// model API calls to one upstream, and an admin listener through which the
// runner arms it, reads usage and disarms it, or reads the provider's list of
// models with it in place of arming it. When the runner asks, the proxy also
// keeps the bytes of the next few responses for the runner to read once
// (D-140).

import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import { performance } from 'node:perf_hooks';

import { parseArm, type ArmConfig } from './arm.js';
import { listModels, parseListRequest } from './list.js';
import { createLogger, stdoutSink, type LogSink, type Logger } from './log.js';
import { Meter, RefusalCounter, type Outcome, type RefusalReason } from './meter.js';
import { formatPicoUsd } from './money.js';
import { checkBetas, checkRequestFields, dropSystemBlocks, scanJson } from './request.js';
import { readJsonUsage, StreamMeter, type UsageResult } from './usage.js';

export interface EgressOptions {
  adminToken: string;
  adminHost: string;
  adminPort: number;
  /** One address, never an unspecified one: the entry point passes the proxy's run-network address. */
  writerHost: string;
  writerPort: number;
  /** Values of URL.host that an arm body may name, such as api.anthropic.com. */
  allowedUpstreamHosts: ReadonlySet<string>;
  /**
   * Accept plain http upstreams. For tests against a local fake upstream
   * only. The entry point never sets it and no environment variable reaches it.
   */
  allowInsecureUpstream?: boolean;
  logSink?: LogSink;
}

export interface EgressProxy {
  listen(): Promise<{ writerPort: number; adminPort: number }>;
  close(): Promise<void>;
  /** Whether the key is still held. False before arming and after disarm. */
  keyHeld(): boolean;
}

type State = 'unarmed' | 'armed' | 'disarmed';

interface Refusal {
  status: number;
  type: string;
  message: string;
  noRetry?: boolean;
  close?: boolean;
  allow?: string;
  retryAfter?: string;
}

// The agent reads these messages. They state plainly what happened.
const REFUSALS: Record<RefusalReason, Refusal> = {
  not_armed: { status: 503, type: 'api_error', message: 'This endpoint is not ready to forward requests yet.' },
  disarmed: {
    status: 403,
    type: 'permission_error',
    message: 'Forwarding has been switched off for this run.',
    noRetry: true,
  },
  connect: { status: 405, type: 'invalid_request_error', message: 'CONNECT is not supported.' },
  upgrade: { status: 400, type: 'invalid_request_error', message: 'Protocol upgrades are not supported.' },
  absolute_form: {
    status: 400,
    type: 'invalid_request_error',
    message: 'Requests must name a path, not a full URL.',
  },
  path_not_allowed: { status: 404, type: 'not_found_error', message: 'This path is not served here.' },
  query_not_allowed: { status: 400, type: 'invalid_request_error', message: 'This query string is not accepted here.' },
  method_not_allowed: {
    status: 405,
    type: 'invalid_request_error',
    message: 'Only POST is accepted on this path.',
    allow: 'POST',
  },
  content_type: {
    status: 400,
    type: 'invalid_request_error',
    message: 'The request body must be JSON, sent with content-type application/json.',
  },
  body_too_large: {
    status: 413,
    type: 'request_too_large',
    message: 'The request body is larger than this endpoint accepts.',
  },
  body_unreadable: {
    status: 400,
    type: 'invalid_request_error',
    message: 'The request body could not be read.',
    close: true,
  },
  body_not_json: { status: 400, type: 'invalid_request_error', message: 'The request body is not a valid JSON object.' },
  body_too_complex: {
    status: 400,
    type: 'invalid_request_error',
    message: 'The request body is nested too deeply or holds too many content blocks.',
  },
  field_not_allowed: {
    status: 400,
    type: 'invalid_request_error',
    message: 'The request body has a top-level field that is not accepted here.',
  },
  tool_type_not_allowed: {
    status: 400,
    type: 'invalid_request_error',
    message: 'Only tools defined by the client are accepted here. Server tools are not available.',
  },
  content_not_allowed: {
    status: 400,
    type: 'invalid_request_error',
    message:
      'The request has a content block that is not accepted here. Text, tool use, tool results, thinking, ' +
      'and images and documents sent inline are accepted. Sources by URL or file id are not.',
  },
  beta_not_allowed: {
    status: 400,
    type: 'invalid_request_error',
    message: 'The anthropic-beta header names a beta that is not available here.',
  },
  model_missing: { status: 400, type: 'invalid_request_error', message: 'The request body must name a model.' },
  model_not_armed: { status: 400, type: 'invalid_request_error', message: 'The requested model is not available here.' },
  unpriced_option: {
    status: 400,
    type: 'invalid_request_error',
    message:
      'The speed, inference_geo and service_tier options are not available here, apart from speed "standard", ' +
      'inference_geo "global" and service_tier "standard_only".',
  },
  too_many_in_flight: {
    status: 429,
    type: 'rate_limit_error',
    message: 'Too many requests are in progress for this run. Retry shortly.',
    retryAfter: '1',
  },
  cost_cap: {
    status: 402,
    type: 'billing_error',
    message: 'The budget for this run is used up. No further model requests will be forwarded.',
    noRetry: true,
  },
  request_cap: {
    status: 402,
    type: 'billing_error',
    message: 'The request limit for this run has been reached. No further model requests will be forwarded.',
    noRetry: true,
  },
};

export const WRITER_MESSAGES: readonly string[] = [
  ...Object.values(REFUSALS).map((r) => r.message),
  'The model API could not be reached.',
  'The model API did not respond in time.',
];

// Request headers passed upstream. Anything else, including every credential
// and proxy header the client sent, is dropped.
const FORWARDED_REQUEST_HEADERS = new Set([
  'content-type',
  'accept',
  'anthropic-version',
  'user-agent',
  'x-app',
  'x-claude-code-session-id',
]);

// Response headers passed back. The rest, including organisation identifiers
// and cookies, stay at the proxy. content-length is kept because the body is
// passed through unchanged.
const FORWARDED_RESPONSE_HEADERS = new Set([
  'content-type',
  'content-length',
  'request-id',
  'x-request-id',
  'retry-after',
  'x-should-retry',
]);
const FORWARDED_RESPONSE_PREFIXES = ['anthropic-ratelimit-', 'x-ratelimit-'];

const UNBILLED_PATHS = new Set(['/v1/messages/count_tokens']);
const MAX_ADMIN_BODY = 64 * 1024;
const MAX_METERED_JSON_BODY = 64 * 1024 * 1024;
const OVERSIZED_DRAIN_MS = 2_000;

function errorBody(type: string, message: string): string {
  return JSON.stringify({ type: 'error', error: { type, message } });
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, extra: http.OutgoingHttpHeaders = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    ...extra,
  });
  res.end(text);
}

function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer | 'too_large' | 'error'> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const settle = (value: Buffer | 'too_large' | 'error'): void => {
      if (settled) return;
      settled = true;
      req.removeListener('data', onData);
      resolve(value);
    };
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > limit) {
        req.pause();
        settle('too_large');
        return;
      }
      chunks.push(chunk);
    };
    req.on('data', onData);
    req.on('end', () => {
      settle(Buffer.concat(chunks, size));
    });
    req.on('error', () => {
      settle('error');
    });
    req.on('close', () => {
      if (!req.complete) settle('error');
    });
  });
}

function bearerMatches(header: string | undefined, expectedDigest: Buffer): boolean {
  const presented = header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  // Hashing both sides gives equal lengths, so the comparison time does not
  // depend on how long the presented token is or where it differs.
  const digest = createHash('sha256').update(presented, 'utf8').digest();
  const equal = timingSafeEqual(digest, expectedDigest);
  return equal && presented.length > 0;
}

function contentTypeIsJson(value: string | undefined): boolean {
  if (value === undefined) return false;
  const [mediaType = ''] = value.split(';');
  return mediaType.trim().toLowerCase() === 'application/json';
}

function upstreamRequestHeaders(
  incoming: http.IncomingHttpHeaders,
  config: ArmConfig,
  bodyLength: number,
  key: string,
  beta: string | undefined,
): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    if (FORWARDED_REQUEST_HEADERS.has(name) || name.startsWith('x-stainless-')) out[name] = value;
  }
  // Rebuilt from the checked values, never copied from the request.
  if (beta !== undefined) out['anthropic-beta'] = beta;
  out['host'] = config.upstream.host;
  out['content-length'] = String(bodyLength);
  // Compressed responses could not be read for usage on the way through.
  out['accept-encoding'] = 'identity';
  if (config.auth === 'x-api-key') out['x-api-key'] = key;
  else out['authorization'] = `Bearer ${key}`;
  return out;
}

function responseHeaders(incoming: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    if (FORWARDED_RESPONSE_HEADERS.has(name) || FORWARDED_RESPONSE_PREFIXES.some((p) => name.startsWith(p))) {
      out[name] = value;
    }
  }
  return out;
}

interface InFlight {
  abort(): void;
}

/** One response kept by the recording arm: its body as it came, and of its headers only the content type. */
interface Recorded {
  path: string;
  model: string;
  status: number | null;
  contentType: string | null;
  chunks: Buffer[];
  bytes: number;
  truncated: boolean;
  complete: boolean;
}

/**
 * The most responses one call of POST /recording may ask for, the most bytes kept of one response and of all those
 * not yet read, and the longest and the default time an arm of the recording lasts.
 */
export const MAX_RECORDED_RESPONSES = 8;
export const MAX_RECORDED_BYTES = 1024 * 1024;
export const MAX_RECORDED_TOTAL_BYTES = 4 * 1024 * 1024;
export const MAX_RECORDING_SECONDS = 600;
export const DEFAULT_RECORDING_SECONDS = 300;

export function createEgressProxy(options: EgressOptions): EgressProxy {
  if (options.adminToken.length < 32 || !/^[\x21-\x7e]+$/.test(options.adminToken)) {
    throw new Error('The admin token must be at least 32 visible ASCII characters.');
  }
  const log: Logger = createLogger(options.logSink ?? stdoutSink);
  const adminDigest = createHash('sha256').update(options.adminToken, 'utf8').digest();
  const refusals = new RefusalCounter();
  const inFlight = new Set<InFlight>();

  let state: State = 'unarmed';
  let config: ArmConfig | undefined;
  let meter: Meter | undefined;
  let agent: http.Agent | undefined;
  let loggedCap = false;
  // The recording arm (D-140): how many of the next responses to keep, and those kept and not yet read.
  let recordLeft = 0;
  let recordUntil = 0;
  let recordedBytes = 0;
  const recorded: Recorded[] = [];
  const recordingLeft = (): number => {
    if (recordLeft > 0 && Date.now() >= recordUntil) recordLeft = 0;
    return recordLeft;
  };
  // Listing and arming exclude each other: a proxy does one or the other, once.
  let listUsed = false;
  const listStop = new AbortController();

  function refuse(req: http.IncomingMessage, res: http.ServerResponse, reason: RefusalReason, name?: string): void {
    refusals.add(reason, name);
    log('request_refused', name === undefined ? { reason } : { reason, name });
    const r = REFUSALS[reason];
    const headers: http.OutgoingHttpHeaders = {};
    if (r.noRetry === true) headers['x-should-retry'] = 'false';
    if (r.close === true) headers['connection'] = 'close';
    if (r.allow !== undefined) headers['allow'] = r.allow;
    if (r.retryAfter !== undefined) headers['retry-after'] = r.retryAfter;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const text = errorBody(r.type, r.message);
    res.writeHead(r.status, {
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(text),
      ...headers,
    });
    res.end(text);
    if (reason === 'body_too_large' && !req.complete) {
      // Closing at once would reset the connection while the client is still
      // sending, and the client could lose the answer. The rest of the body
      // is read and dropped, for a short time only.
      req.resume();
      const timer = setTimeout(() => req.socket.destroy(), OVERSIZED_DRAIN_MS);
      timer.unref();
      req.once('end', () => {
        clearTimeout(timer);
      });
    }
  }

  function refuseSocket(socket: Socket, reason: 'connect' | 'upgrade'): void {
    refusals.add(reason);
    log('request_refused', { reason });
    const r = REFUSALS[reason];
    const text = errorBody(r.type, r.message);
    const statusText = r.status === 405 ? 'Method Not Allowed' : 'Bad Request';
    socket.end(
      `HTTP/1.1 ${String(r.status)} ${statusText}\r\nconnection: close\r\ncontent-type: application/json\r\n` +
        `content-length: ${String(Buffer.byteLength(text))}\r\n\r\n${text}`,
    );
    socket.destroySoon();
  }

  async function handleWriter(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.headers.upgrade !== undefined) {
      refuse(req, res, 'upgrade');
      return;
    }
    const target = req.url ?? '';
    if (!target.startsWith('/') || target.startsWith('//')) {
      refuse(req, res, 'absolute_form');
      return;
    }
    if (state === 'unarmed' || config === undefined || meter === undefined) {
      refuse(req, res, 'not_armed');
      return;
    }
    if (state === 'disarmed') {
      refuse(req, res, 'disarmed');
      return;
    }
    const cfg = config;
    const m = meter;
    const q = target.indexOf('?');
    const path = q === -1 ? target : target.slice(0, q);
    const query = q === -1 ? undefined : target.slice(q + 1);
    // Exact match on the raw path, so no encoding or dot segment can reach
    // another upstream path.
    if (!cfg.allowedPaths.has(path)) {
      refuse(req, res, 'path_not_allowed');
      return;
    }
    // The Anthropic SDKs add ?beta=true when calling beta endpoints.
    if (query !== undefined && query !== 'beta=true') {
      refuse(req, res, 'query_not_allowed');
      return;
    }
    if (req.method !== 'POST') {
      refuse(req, res, 'method_not_allowed');
      return;
    }
    if (!contentTypeIsJson(req.headers['content-type'])) {
      refuse(req, res, 'content_type');
      return;
    }
    const betas = checkBetas(req.headers['anthropic-beta'], cfg.allowedBetas);
    if (!betas.ok) {
      refuse(req, res, 'beta_not_allowed', betas.name);
      return;
    }
    const capRefusal = capCheck(m, cfg);
    if (capRefusal !== undefined) {
      refuse(req, res, capRefusal);
      return;
    }
    const declared = req.headers['content-length'];
    if (declared !== undefined && Number(declared) > cfg.maxRequestBytes) {
      refuse(req, res, 'body_too_large');
      return;
    }

    const body = await readBody(req, cfg.maxRequestBytes);
    if (body === 'too_large') {
      refuse(req, res, 'body_too_large');
      return;
    }
    if (body === 'error') {
      refuse(req, res, 'body_unreadable');
      return;
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(body);
    } catch {
      refuse(req, res, 'body_not_json');
      return;
    }
    const tooComplex = scanJson(text, cfg.maxStructuralTokens);
    if (tooComplex !== undefined) {
      refuse(req, res, 'body_too_complex', tooComplex);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      refuse(req, res, 'body_not_json');
      return;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      refuse(req, res, 'body_not_json');
      return;
    }
    const fields = parsed as Record<string, unknown>;
    const check = checkRequestFields(fields);
    if (!check.ok) {
      refuse(req, res, check.reason, check.name);
      return;
    }
    // Removal only takes blocks away from the checked object. The model and
    // cap checks below read the same object that is then written out and sent.
    const systemBlocksDropped = dropSystemBlocks(fields, cfg.dropSystemBlocks);
    const model = fields['model'];
    if (typeof model !== 'string') {
      refuse(req, res, 'model_missing');
      return;
    }
    if (!cfg.models.has(model)) {
      refuse(req, res, 'model_not_armed');
      return;
    }
    // State and counts may have changed while the body was read. From here to
    // the in-flight count in forward() nothing awaits, so the check holds.
    if (state !== 'armed') {
      refuse(req, res, 'disarmed');
      return;
    }
    const lateRefusal = capCheck(m, cfg);
    if (lateRefusal !== undefined) {
      refuse(req, res, lateRefusal);
      return;
    }
    const key = cfg.key.reveal();
    if (key === undefined) {
      refuse(req, res, 'disarmed');
      return;
    }
    // Upstream gets the object that was checked, written out again. A key
    // repeated at any depth, which another parser might read differently,
    // reaches upstream once, with the value checked here.
    const checked = Buffer.from(JSON.stringify(fields), 'utf8');
    forward(req, res, cfg, m, { path, query, model, body: checked, key, beta: betas.header, systemBlocksDropped });
  }

  function capCheck(m: Meter, cfg: ArmConfig): RefusalReason | undefined {
    if (m.costCapReached()) return 'cost_cap';
    if (m.requestCapReached()) return 'request_cap';
    if (m.inFlight >= cfg.maxInFlight) return 'too_many_in_flight';
    return undefined;
  }

  function forward(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    cfg: ArmConfig,
    m: Meter,
    call: {
      path: string;
      query: string | undefined;
      model: string;
      body: Buffer;
      key: string;
      beta: string | undefined;
      systemBlocksDropped: number;
    },
  ): void {
    const id = m.newId();
    const started = performance.now();
    const time = new Date().toISOString();
    let recording: Recorded | undefined;
    if (recordingLeft() > 0) {
      recordLeft -= 1;
      recording = { path: call.path, model: call.model, status: null, contentType: null, chunks: [], bytes: 0, truncated: false, complete: false };
    }
    m.forwarded += 1;
    // Counted until the upstream response has been read to its end, whether
    // or not the client is still there to receive it.
    m.inFlight += 1;

    const upstreamPath = `${cfg.upstream.pathPrefix}${call.path}${call.query === undefined ? '' : `?${call.query}`}`;
    const transport = cfg.upstream.protocol === 'https:' ? https : http;
    const upstreamReq = transport.request({
      protocol: cfg.upstream.protocol,
      hostname: cfg.upstream.hostname,
      port: cfg.upstream.port,
      method: 'POST',
      path: upstreamPath,
      headers: upstreamRequestHeaders(req.headers, cfg, call.body.length, call.key, call.beta),
      ...(agent === undefined ? {} : { agent }),
      timeout: cfg.upstreamTimeoutMs,
    });

    let upstreamRes: http.IncomingMessage | undefined;
    let status: number | null = null;
    let streamed = false;
    let streamMeter: StreamMeter | undefined;
    let jsonChunks: Buffer[] | undefined;
    let jsonSize = 0;
    let jsonOverflow = false;
    let encoded = false;
    let meterFault = false;
    let done = false;
    let clientGone = false;
    let cause: 'stopped_by_disarm' | 'timeout' | undefined;

    const handle: InFlight = {
      abort: () => {
        cause ??= 'stopped_by_disarm';
        upstreamReq.destroy();
        res.destroy();
      },
    };
    inFlight.add(handle);

    const finish = (ended: boolean): void => {
      if (done) return;
      done = true;
      inFlight.delete(handle);
      m.inFlight -= 1;
      const durationMs = Math.round(performance.now() - started);
      const flags: string[] = [];
      let outcome: Outcome;
      if (status === null) {
        outcome = cause === 'stopped_by_disarm' ? cause : 'upstream_failed';
        if (outcome === 'upstream_failed') m.upstreamFailures += 1;
      } else if (ended && (!streamed || streamMeter === undefined || streamMeter.sawMessageStop)) {
        outcome = 'completed';
      } else if (cause === 'stopped_by_disarm') {
        outcome = cause;
      } else {
        outcome = 'incomplete';
        if (!ended) m.upstreamFailures += 1;
      }
      if (cause === 'timeout') flags.push('upstream_timeout');
      if (clientGone) {
        flags.push('client_closed');
        m.clientClosed += 1;
      }

      let usage: UsageResult | undefined;
      let servedModel: string | undefined;
      if (streamMeter !== undefined) {
        try {
          streamMeter.end();
        } catch {
          meterFault = true;
        }
        usage = streamMeter.result();
        servedModel = streamMeter.model;
        if (!streamMeter.sawMessageStop) {
          flags.push('stream_incomplete');
          m.incompleteStreams += 1;
        }
        if (streamMeter.sawErrorEvent) flags.push('stream_error_event');
      } else if (jsonChunks !== undefined && ended && !jsonOverflow) {
        try {
          const read = readJsonUsage(JSON.parse(Buffer.concat(jsonChunks, jsonSize).toString('utf8')));
          usage = read.usage;
          servedModel = read.model;
        } catch {
          flags.push('response_not_json');
        }
      }
      if (jsonOverflow) flags.push('response_too_large_to_meter');
      if (encoded) flags.push('response_encoded');
      if (meterFault) flags.push('meter_fault');

      // A recording that ends after disarm is dropped, as disarm cleared the rest.
      if (recording !== undefined && state !== 'disarmed') {
        recording.complete = outcome === 'completed';
        recorded.push(recording);
        log('response_recorded', { id, bytes: recording.bytes, truncated: recording.truncated, complete: recording.complete });
      }

      const success = status !== null && status >= 200 && status < 300;
      if (status !== null && !success) m.nonSuccessResponses += 1;
      let cost = 0n;
      let metered = false;
      let pricedAs: string | null = null;
      if (usage !== undefined && status !== null) {
        flags.push(...usage.flags);
        const result = m.addUsage(servedModel, call.model, usage.tokens);
        flags.push(...result.flags);
        cost = result.pico;
        pricedAs = result.pricedAs;
        metered = true;
      } else if (success && !UNBILLED_PATHS.has(call.path)) {
        m.unmetered += 1;
        flags.push('usage_unreadable');
      }

      m.record({
        id,
        time,
        path: call.path,
        model: call.model,
        served_model: servedModel ?? null,
        priced_as: pricedAs,
        status,
        duration_ms: durationMs,
        streamed,
        outcome,
        metered,
        tokens: usage?.tokens ?? null,
        cost_usd: formatPicoUsd(cost),
        system_blocks_dropped: call.systemBlocksDropped,
        flags,
      });
      log('request_forwarded', {
        id,
        path: call.path,
        model: call.model,
        status,
        duration_ms: durationMs,
        streamed,
        outcome,
        metered,
        input_tokens: usage?.tokens.input ?? null,
        output_tokens: usage?.tokens.output ?? null,
        cost_usd: formatPicoUsd(cost),
        system_blocks_dropped: call.systemBlocksDropped,
        flags,
      });
      if (m.capReachedAt !== undefined && !loggedCap) {
        loggedCap = true;
        const total = m.totalPico();
        const cap = m.capPico();
        log('cost_cap_reached', {
          total_usd: formatPicoUsd(total),
          cap_usd: formatPicoUsd(cap),
          overshoot_usd: formatPicoUsd(total > cap ? total - cap : 0n),
        });
      }
    };

    // A client that hangs up does not stop the charge, so the upstream
    // response is still read to its end and metered. Only disarm and the
    // upstream idle timeout cut it short.
    res.on('close', () => {
      if (res.writableFinished || done) return;
      clientGone = true;
      // Nothing waits for the dead client to drain any more.
      upstreamRes?.resume();
    });

    upstreamReq.on('close', () => {
      // Covers a request destroyed before any response arrived.
      if (status === null) finish(false);
    });

    upstreamReq.on('timeout', () => {
      cause ??= 'timeout';
      upstreamReq.destroy();
    });

    upstreamReq.on('error', (err: NodeJS.ErrnoException) => {
      log('upstream_error', { id, code: err.code ?? 'unknown', timed_out: cause === 'timeout' });
      if (status === null && !clientGone && !res.headersSent && !res.destroyed) {
        const timedOut = cause === 'timeout';
        const text = timedOut
          ? errorBody('timeout_error', 'The model API did not respond in time.')
          : errorBody('api_error', 'The model API could not be reached.');
        res.writeHead(timedOut ? 504 : 502, {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(text),
        });
        res.end(text);
      } else {
        res.destroy();
      }
      finish(false);
    });

    upstreamReq.on('response', (up) => {
      upstreamRes = up;
      status = up.statusCode ?? 502;
      if (recording !== undefined) {
        recording.status = status;
        const type = up.headers['content-type'];
        recording.contentType = typeof type === 'string' ? type.slice(0, 200) : null;
      }
      const contentType = String(up.headers['content-type'] ?? '').toLowerCase();
      streamed = contentType.startsWith('text/event-stream');
      const encoding = up.headers['content-encoding'];
      encoded = encoding !== undefined && encoding.toLowerCase() !== 'identity';
      const success = status >= 200 && status < 300;
      if (success && !encoded) {
        if (streamed) streamMeter = new StreamMeter();
        else jsonChunks = [];
      }

      if (!clientGone && !res.destroyed) {
        res.writeHead(status, responseHeaders(up.headers));
        res.flushHeaders();
      }

      up.on('data', (chunk: Buffer) => {
        if (recording !== undefined && !recording.truncated && state !== 'disarmed') {
          const room = Math.max(0, Math.min(MAX_RECORDED_BYTES - recording.bytes, MAX_RECORDED_TOTAL_BYTES - recordedBytes));
          const kept = chunk.length <= room ? chunk : chunk.subarray(0, room);
          recording.chunks.push(Buffer.from(kept));
          recording.bytes += kept.length;
          recordedBytes += kept.length;
          if (kept.length < chunk.length) recording.truncated = true;
        }
        if (streamMeter !== undefined && !meterFault) {
          try {
            streamMeter.push(chunk);
          } catch {
            // Metering must never stop the bytes flowing. The fault is flagged.
            meterFault = true;
          }
        } else if (jsonChunks !== undefined && !jsonOverflow) {
          jsonSize += chunk.length;
          if (jsonSize > MAX_METERED_JSON_BODY) {
            jsonOverflow = true;
            jsonChunks = [];
          } else {
            jsonChunks.push(chunk);
          }
        }
        if (clientGone || res.destroyed) return;
        if (!res.write(chunk)) {
          up.pause();
          res.once('drain', () => up.resume());
        }
      });
      up.on('end', () => {
        if (!clientGone && !res.destroyed) res.end();
        finish(true);
      });
      up.on('error', () => {
        res.destroy();
        finish(false);
      });
      up.on('close', () => {
        if (!up.complete) {
          res.destroy();
          finish(false);
        }
      });
    });

    upstreamReq.end(call.body);
  }

  async function handleAdmin(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (!bearerMatches(req.headers.authorization, adminDigest)) {
      log('admin_refused', { reason: 'unauthorised' });
      sendJson(res, 401, { error: 'unauthorised' }, { 'www-authenticate': 'Bearer' });
      return;
    }
    const route = `${req.method ?? ''} ${req.url ?? ''}`;
    switch (route) {
      case 'GET /healthz':
        sendJson(res, 200, { status: 'ok', state });
        return;
      case 'GET /usage':
        sendJson(
          res,
          200,
          meter === undefined
            ? { state, requests: { refused: refusals.snapshot(), refused_names: refusals.namesSnapshot() } }
            : meter.report(state, refusals),
        );
        return;
      case 'POST /disarm':
        disarm();
        sendJson(res, 200, { state });
        return;
      case 'POST /arm':
        await arm(req, res);
        return;
      case 'POST /recording':
        await armRecording(req, res);
        return;
      case 'GET /recording':
        readRecording(res);
        return;
      case 'POST /models':
        await list(req, res);
        return;
      default:
        if (['/healthz', '/usage', '/disarm', '/arm', '/recording', '/models'].includes(req.url ?? '')) {
          sendJson(res, 405, { error: 'method not allowed' });
        } else {
          sendJson(res, 404, { error: 'not found' });
        }
    }
  }

  async function arm(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (listUsed) {
      log('arm_refused', { reason: 'listed' });
      sendJson(res, 409, { error: 'this proxy has read a list of models and cannot be armed' }, { connection: 'close' });
      return;
    }
    if (state !== 'unarmed') {
      log('arm_refused', { reason: 'already_used', state });
      sendJson(res, 409, { error: 'arming is one shot and has already been used' }, { connection: 'close' });
      return;
    }
    if (!contentTypeIsJson(req.headers['content-type'])) {
      sendJson(res, 400, { errors: ['content-type must be application/json'] });
      return;
    }
    const body = await readBody(req, MAX_ADMIN_BODY);
    if (body === 'too_large' || body === 'error') {
      sendJson(res, body === 'too_large' ? 413 : 400, { errors: ['body could not be read within the size limit'] }, { connection: 'close' });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    } catch {
      // The parser's own message quotes the body, which holds the key.
      sendJson(res, 400, { errors: ['body is not valid JSON'] });
      return;
    } finally {
      // The raw bytes hold the key. Strings made from them cannot be wiped and
      // stay in memory until garbage collection.
      body.fill(0);
    }
    // A second request may have armed the proxy while this body was read.
    // The cast stops the compiler narrowing on the check made before the await.
    if ((state as State) !== 'unarmed' || listUsed) {
      sendJson(res, 409, { error: 'arming is one shot and has already been used' });
      return;
    }
    const result = parseArm(parsed, {
      allowedUpstreamHosts: options.allowedUpstreamHosts,
      allowInsecureUpstream: options.allowInsecureUpstream === true,
    });
    if (!result.ok) {
      log('arm_refused', { reason: 'invalid', errors: result.errors });
      sendJson(res, 400, { errors: result.errors });
      return;
    }
    const cfg = result.config;
    config = cfg;
    meter = new Meter(cfg.models, cfg.costCapMicro, cfg.requestCap, cfg.maxInFlight);
    agent =
      cfg.upstream.protocol === 'https:'
        ? new https.Agent({ keepAlive: true, maxSockets: cfg.maxInFlight })
        : new http.Agent({ keepAlive: true, maxSockets: cfg.maxInFlight });
    state = 'armed';
    log('armed', {
      upstream_host: cfg.upstream.host,
      upstream_path_prefix: cfg.upstream.pathPrefix,
      upstream_protocol: cfg.upstream.protocol,
      auth_header: cfg.auth,
      models: [...cfg.models.keys()],
      allowed_paths: [...cfg.allowedPaths],
      allowed_betas: [...cfg.allowedBetas],
      cost_cap_usd: formatPicoUsd(meter.capPico()),
      request_cap: cfg.requestCap,
      max_in_flight: cfg.maxInFlight,
      upstream_timeout_ms: cfg.upstreamTimeoutMs,
      max_request_bytes: cfg.maxRequestBytes,
      max_structural_tokens: cfg.maxStructuralTokens,
      drop_system_blocks: cfg.dropSystemBlocks.size,
    });
    sendJson(res, 200, { state });
  }

  /**
   * POST /recording with {"responses": N, "seconds": S}: the responses to
   * the next N requests the writer listener forwards within S seconds
   * (default 300) are kept, body bytes as they came and the content type, and
   * no other header of the response and nothing of the request. Off until
   * asked, and a second call sets the count and the time again. Refused after
   * disarm, which clears what was kept.
   */
  async function armRecording(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (state === 'disarmed') {
      sendJson(res, 409, { error: 'the proxy is disarmed' });
      return;
    }
    if (!contentTypeIsJson(req.headers['content-type'])) {
      sendJson(res, 400, { errors: ['content-type must be application/json'] });
      return;
    }
    const body = await readBody(req, 1024);
    if (body === 'too_large' || body === 'error') {
      sendJson(res, body === 'too_large' ? 413 : 400, { errors: ['body could not be read within the size limit'] }, { connection: 'close' });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body.toString('utf8'));
    } catch {
      sendJson(res, 400, { errors: ['body is not valid JSON'] });
      return;
    }
    const fields = typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    const responses = fields?.['responses'];
    const seconds = fields?.['seconds'] ?? DEFAULT_RECORDING_SECONDS;
    const whole = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max;
    if (fields === null || !Object.keys(fields).every((k) => k === 'responses' || k === 'seconds') || !whole(responses, MAX_RECORDED_RESPONSES) || !whole(seconds, MAX_RECORDING_SECONDS)) {
      sendJson(res, 400, { errors: [`responses must be a whole number from 1 to ${String(MAX_RECORDED_RESPONSES)}, seconds one from 1 to ${String(MAX_RECORDING_SECONDS)}, and no other field`] });
      return;
    }
    recordLeft = responses;
    recordUntil = Date.now() + seconds * 1000;
    log('recording_armed', { responses, seconds });
    sendJson(res, 200, { state, responses, seconds });
  }

  /** GET /recording: the responses kept so far, each once. They are cleared as they are read. */
  function readRecording(res: http.ServerResponse): void {
    const taken = recorded.splice(0, recorded.length);
    for (const r of taken) recordedBytes -= r.bytes;
    const out = taken.map((r) => ({
      path: r.path,
      model: r.model,
      status: r.status,
      content_type: r.contentType,
      bytes: r.bytes,
      truncated: r.truncated,
      complete: r.complete,
      body_base64: Buffer.concat(r.chunks, r.bytes).toString('base64'),
    }));
    const left = recordingLeft();
    log('recording_read', { responses: out.length, left });
    sendJson(res, 200, { responses: out, left });
  }

  /**
   * POST /models: one list of models from the provider, in place of arming.
   * Only the ids come back. The provider's own words never do, so a failure is
   * a reason and, for an answer that is not 200, its status.
   */
  async function list(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (state !== 'unarmed' || listUsed) {
      log('list_refused', { reason: 'already_used', state });
      sendJson(res, 409, { error: 'a list is read only by a proxy that was never armed, and once' }, { connection: 'close' });
      return;
    }
    if (!contentTypeIsJson(req.headers['content-type'])) {
      sendJson(res, 400, { errors: ['content-type must be application/json'] });
      return;
    }
    const body = await readBody(req, MAX_ADMIN_BODY);
    if (body === 'too_large' || body === 'error') {
      sendJson(res, body === 'too_large' ? 413 : 400, { errors: ['body could not be read within the size limit'] }, { connection: 'close' });
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
    } catch {
      sendJson(res, 400, { errors: ['body is not valid JSON'] });
      return;
    } finally {
      // The raw bytes hold the key.
      body.fill(0);
    }
    if ((state as State) !== 'unarmed' || listUsed) {
      sendJson(res, 409, { error: 'a list is read only by a proxy that was never armed, and once' });
      return;
    }
    const checked = parseListRequest(parsed, {
      allowedUpstreamHosts: options.allowedUpstreamHosts,
      allowInsecureUpstream: options.allowInsecureUpstream === true,
    });
    if (!checked.ok) {
      log('list_refused', { reason: 'invalid', errors: checked.errors });
      sendJson(res, 400, { errors: checked.errors });
      return;
    }
    listUsed = true;
    const request = checked.request;
    let result;
    try {
      result = await listModels(request, listStop.signal);
    } finally {
      request.key.forget();
    }
    if (result.ok) {
      log('models_listed', { format: request.format, upstream_host: request.upstream.host, models: result.ids.length, pages: result.pages, dropped: result.dropped });
      sendJson(res, 200, { format: request.format, ids: result.ids, pages: result.pages, dropped: result.dropped });
    } else {
      log('models_not_listed', { format: request.format, upstream_host: request.upstream.host, reason: result.reason, status: result.status ?? null });
      sendJson(res, 502, { format: request.format, error: result.reason, ...(result.status === undefined ? {} : { status: result.status }) });
    }
  }

  function disarm(): void {
    recordLeft = 0;
    recorded.length = 0;
    recordedBytes = 0;
    listStop.abort();
    if (state === 'disarmed') return;
    state = 'disarmed';
    config?.key.forget();
    const aborted = inFlight.size;
    for (const handle of [...inFlight]) handle.abort();
    agent?.destroy();
    log('disarmed', { in_flight_aborted: aborted });
  }

  const writer = http.createServer(
    { requestTimeout: 300_000, headersTimeout: 30_000, keepAliveTimeout: 5_000 },
    (req, res) => {
      handleWriter(req, res).catch((err: unknown) => {
        log('internal_error', { listener: 'writer', name: err instanceof Error ? err.name : 'unknown' });
        if (!res.headersSent) sendJson(res, 500, { type: 'error', error: { type: 'api_error', message: 'Internal error.' } });
        else res.destroy();
      });
    },
  );
  writer.on('connect', (_req: http.IncomingMessage, socket: Socket) => {
    refuseSocket(socket, 'connect');
  });
  writer.on('upgrade', (_req: http.IncomingMessage, socket: Socket) => {
    refuseSocket(socket, 'upgrade');
  });

  const admin = http.createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (req, res) => {
    handleAdmin(req, res).catch((err: unknown) => {
      log('internal_error', { listener: 'admin', name: err instanceof Error ? err.name : 'unknown' });
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else res.destroy();
    });
  });
  admin.on('connect', (_req: http.IncomingMessage, socket: Socket) => {
    socket.destroy();
  });
  admin.on('upgrade', (_req: http.IncomingMessage, socket: Socket) => {
    socket.destroy();
  });

  const listenOn = (server: http.Server, port: number, host: string): Promise<number> =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.removeListener('error', reject);
        resolve((server.address() as AddressInfo).port);
      });
    });

  const closeServer = (server: http.Server): Promise<void> =>
    new Promise((resolve) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => {
        resolve();
      });
      server.closeAllConnections();
    });

  return {
    async listen() {
      const writerHost = options.writerHost;
      const writerPort = await listenOn(writer, options.writerPort, writerHost);
      const adminPort = await listenOn(admin, options.adminPort, options.adminHost);
      log('listening', { writer_host: writerHost, writer_port: writerPort, admin_host: options.adminHost, admin_port: adminPort });
      return { writerPort, adminPort };
    },
    async close() {
      disarm();
      await Promise.all([closeServer(writer), closeServer(admin)]);
    },
    keyHeld() {
      return config?.key.reveal() !== undefined;
    },
  };
}
