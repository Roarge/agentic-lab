// The HTTP API. JSON in and out, every route POST except the health check,
// reading the ledger, one ref in it or the refs of one execution, reading the run slots, and reading or clearing the stop.
// Errors have fixed texts and never repeat a value from the request.

import http from 'node:http';

import { checkPlan, checkReviewVerdict, combineGate } from './decisions.js';
import { parseJsonText, type JsonLimits } from './json.js';
import type { Ledger, LedgerAnswer } from './ledger.js';
import type { Logger } from './log.js';
import { evaluateDiff, evaluateGate, type Policy } from './policy.js';
import { parseAsk, route as routeAsk, type RoutingTable } from './route.js';
import type { Schemas } from './schemas.js';
import type { RunSlots, SlotAnswer } from './slots.js';
import type { StopSwitch } from './stop.js';
import {
  parseAckRequest,
  parseCombine,
  parseDiffRequest,
  parseIssue,
  parsePlanRequest,
  parseRefInPath,
  parseReleaseRequest,
  parseReserveRequest,
  parseReviewRequest,
  parseSettleRequest,
  parseSlotReleaseRequest,
  parseStopRequest,
  parseTakeRequest,
  ValidationError,
} from './validate.js';

export const MAX_BODY = 1024 * 1024;
const REQUEST_LIMITS: JsonLimits = { maxDepth: 32, maxTokens: 200_000 };

export const STOPPED_BODY = { error: 'the loop is stopped' } as const;
export const STOP_NOT_WRITTEN_BODY = { error: 'the loop is stopped, but the stop could not be written to disk, so it will not survive a restart', stopped: true } as const;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** True when the connection is not to be used again after the answer. */
    readonly close = false,
  ) {
    super(message);
  }
}

export const BUSY_TEXT = 'too many requests are being read at once, try again shortly';

/** Limits on what the server holds at once. */
export interface ServerLimits {
  /** Bytes of request bodies held across all requests in flight. Past it a request is answered 503. */
  maxBytesInFlight?: number;
  /** Open connections. Past it a new connection is closed at once. */
  maxConnections?: number;
}

export const DEFAULT_MAX_BYTES_IN_FLIGHT = 24 * 1024 * 1024;
export const DEFAULT_MAX_CONNECTIONS = 64;

/** Counts the body bytes held by all requests together. */
interface Holding {
  /** Takes n more bytes for this request. False when that would pass the cap. */
  take(n: number): boolean;
  /** Gives back everything this request took. */
  release(): void;
}

// A body over the limit is still read, and thrown away, up to this many
// bytes, so that the answer 413 arrives and the connection closes cleanly
// instead of being reset with the body half sent. A longer body is cut off.
const MAX_DISCARD = 16 * 1024 * 1024;

function send(res: http.ServerResponse, status: number, body: unknown, close = false): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...(close ? { connection: 'close' } : {}),
  });
  res.end(text);
}

function readBody(req: http.IncomingMessage, holding: Holding): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let chunks: Buffer[] = [];
    let size = 0;
    let busy = false;
    const refusal = (): HttpError => (busy ? new HttpError(503, BUSY_TEXT, true) : new HttpError(413, 'the body is too large', true));
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (!busy && size <= MAX_BODY) {
        if (holding.take(chunk.length)) {
          chunks.push(chunk);
        } else {
          // Past the cap on bytes in flight: stop holding this body, and read
          // the rest only to throw it away.
          busy = true;
          chunks = [];
          holding.release();
        }
      } else if (size > MAX_DISCARD) {
        req.off('data', onData);
        req.off('end', onEnd);
        req.pause();
        reject(refusal());
      }
    };
    const onEnd = (): void => {
      if (busy || size > MAX_BODY) reject(refusal());
      else resolve(Buffer.concat(chunks));
    };
    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', reject);
  });
}

async function readJson(req: http.IncomingMessage, holding: Holding, numberSource = false): Promise<unknown> {
  const type = req.headers['content-type'] ?? '';
  const base = type.split(';')[0]?.trim().toLowerCase();
  if (base !== 'application/json') {
    await readBody(req, holding).catch(() => undefined);
    throw new HttpError(415, 'the body must be application/json');
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await readBody(req, holding));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(400, 'the body is not valid UTF-8');
  }
  const parsed = parseJsonText(text, REQUEST_LIMITS, { numberSource });
  if (!parsed.ok) {
    const messages = {
      not_json: 'the body is not valid JSON',
      too_deep: 'the body is nested too deeply',
      too_many_tokens: 'the body has too much structure',
      duplicate_key: 'the body repeats a key in one object',
    } as const;
    throw new HttpError(400, messages[parsed.problem]);
  }
  return parsed.value;
}

async function drain(req: http.IncomingMessage, holding: Holding): Promise<void> {
  await readBody(req, holding);
}

export interface ControlDeps extends ServerLimits {
  policy: Policy;
  /** The hash of what decides, from serviceShaFor. The answers of the gate and /healthz carry it. */
  serviceSha256: string;
  schemas: Schemas;
  stop: StopSwitch;
  ledger: Ledger;
  /** The run slots, taken before anything is held (D-152). */
  slots: RunSlots;
  /** The routing table baked into the image, read and checked against its examples at start. */
  routing: RoutingTable;
  log: Logger;
}

/**
 * The read of one ref, GET /ledger/reservations/<ref>. The runner asks it
 * before it starts a run. It is the one route with a value in its path. The
 * request target is matched as it was sent, before anything parses it, and
 * the ref in it must have the form a body's ref has. It is logged by this
 * name, never with the ref.
 */
const RESERVATION_TARGET = /^\/ledger\/reservations\/([A-Za-z0-9][A-Za-z0-9._:-]{0,63})$/;
const RESERVATION_ROUTE = '/ledger/reservations/{ref}';
/**
 * The refs of one execution, GET /ledger/executions/<execution>: the letter of
 * the workflow, e for the loop and p for a probe, and the execution's number
 * (D-143). Matched as it was sent, like the reservation route.
 */
const EXECUTION_TARGET = /^\/ledger\/executions\/([ep][1-9][0-9]{0,19})$/;
const EXECUTION_ROUTE = '/ledger/executions/{execution}';

const ROUTES: Record<string, readonly string[]> = {
  '/healthz': ['GET'],
  '/gate/rules': ['POST'],
  '/gate/combine': ['POST'],
  '/validate/plan': ['POST'],
  '/validate/review-verdict': ['POST'],
  '/diff/check': ['POST'],
  '/route': ['POST'],
  '/ledger': ['GET'],
  '/ledger/reserve': ['POST'],
  '/ledger/settle': ['POST'],
  '/ledger/release': ['POST'],
  '/ledger/notice/ack': ['POST'],
  [RESERVATION_ROUTE]: ['GET'],
  [EXECUTION_ROUTE]: ['GET'],
  '/slots': ['GET'],
  '/slots/take': ['POST'],
  '/slots/release': ['POST'],
  '/stop': ['GET', 'POST', 'DELETE'],
};

// Money already spent is a fact, and refusing a settle while the loop is
// stopped would lose it. Reading the ledger changes nothing, and a stop is
// when the spend most needs to be seen. Neither lets anything start. A
// release stays closed: a stop is when runs are killed in flight, and nobody
// then knows what a run spent. The refs of one execution are read while the
// loop is stopped too, since the workflow that settles what a failed
// execution left held reads them first (D-143).
//
// The run slots are read and given back while the loop is stopped as well. A
// slot given back lets nothing start, since a take is refused while the loop
// is stopped, and the workflow for a failed execution gives back the slot of
// the execution it settles (D-152).
const OPEN_WHILE_STOPPED: ReadonlySet<string> = new Set(['/ledger', '/ledger/settle', EXECUTION_ROUTE, '/slots', '/slots/release']);

interface Target {
  route: string;
  /** The ref of the reservation route. */
  ref?: string;
  /** The execution of the execution route. */
  execution?: string;
  query: boolean;
}

/**
 * The route a request target names, matched on the target as it was sent.
 * Nothing is decoded or resolved: a percent-escape, a dot segment, a doubled
 * or trailing slash, a backslash, a fragment or an absolute URL is no route,
 * so no spelling reaches a route other than the one it reads as. Only a
 * query after the path of a fixed route is told apart, to be refused with its
 * own text. The reservation route takes no query, so one there is no route.
 */
function targetOf(raw: string): Target | undefined {
  const reservation = RESERVATION_TARGET.exec(raw);
  if (reservation?.[1] !== undefined) return { route: RESERVATION_ROUTE, ref: reservation[1], query: false };
  const execution = EXECUTION_TARGET.exec(raw);
  if (execution?.[1] !== undefined) return { route: EXECUTION_ROUTE, execution: execution[1], query: false };
  const mark = raw.indexOf('?');
  const route = mark === -1 ? raw : raw.slice(0, mark);
  if (route === RESERVATION_ROUTE || route === EXECUTION_ROUTE || !Object.hasOwn(ROUTES, route)) return undefined;
  return { route, query: mark !== -1 };
}

export function createControlServer(deps: ControlDeps): http.Server {
  const { policy, schemas, stop, ledger, slots, routing } = deps;
  const service = { service_sha256: deps.serviceSha256 };
  const isProvider = (name: string): boolean => ledger.hasProvider(name);

  const maxHeld = deps.maxBytesInFlight ?? DEFAULT_MAX_BYTES_IN_FLIGHT;
  let held = 0;

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse, holding: Holding): Promise<string> => {
    const target = targetOf(req.url ?? '');
    const methods = target === undefined ? undefined : ROUTES[target.route];
    if (target === undefined || methods === undefined) {
      await drain(req, holding).catch(() => undefined);
      throw new HttpError(404, 'no such route');
    }
    const { route } = target;
    const method = req.method ?? 'GET';
    if (!methods.includes(method)) {
      await drain(req, holding).catch(() => undefined);
      throw new HttpError(405, 'the method is not accepted on this route');
    }
    if (target.query) {
      await drain(req, holding).catch(() => undefined);
      throw new HttpError(400, 'no query is accepted');
    }

    if (route === '/stop') {
      if (method === 'GET') {
        await drain(req, holding);
        send(res, 200, stop.get());
      } else if (method === 'POST') {
        const reason = parseStopRequest(await readJson(req, holding));
        const written = stop.set(reason);
        deps.log('stop_set', { written });
        if (written) send(res, 200, stop.get());
        else send(res, 500, STOP_NOT_WRITTEN_BODY);
      } else {
        await drain(req, holding);
        const cleared = stop.clear();
        deps.log('stop_cleared', { cleared });
        if (!cleared) throw new HttpError(500, 'the stop file could not be removed, so the stop stays set');
        send(res, 200, stop.get());
      }
      return route;
    }

    if (route === '/slots' || route === '/slots/release') {
      let answer: SlotAnswer;
      if (route === '/slots') {
        await drain(req, holding);
        answer = slots.view();
      } else {
        // Parsing, the change and the answer happen in one synchronous step.
        const release = parseSlotReleaseRequest(await readJson(req, holding));
        answer = slots.release(release);
      }
      deps.log('slots', { op: route === '/slots' ? 'view' : 'release', status: answer.status });
      send(res, answer.status, answer.body);
      return route;
    }

    if (OPEN_WHILE_STOPPED.has(route)) {
      let answer: LedgerAnswer;
      if (route === '/ledger') {
        await drain(req, holding);
        answer = ledger.view();
      } else if (route === EXECUTION_ROUTE) {
        await drain(req, holding);
        answer = ledger.execution(target.execution ?? '');
      } else {
        // Parsing, the change and the answer happen in one synchronous step.
        const value = await readJson(req, holding, true);
        answer = ledger.settle(parseSettleRequest(value, isProvider));
      }
      deps.log('ledger', { op: route === '/ledger' ? 'view' : route === EXECUTION_ROUTE ? 'execution' : 'settle', status: answer.status });
      send(res, answer.status, answer.body);
      return route;
    }

    if (stop.stopped) {
      await drain(req, holding).catch(() => undefined);
      send(res, 503, STOPPED_BODY);
      return route;
    }

    // A body can take a while to arrive, and a stop may be set meanwhile. The
    // stop is checked again once the body is read and once more just before a
    // decision is sent, so no decision leaves after a stop.
    const body = async (numberSource = false): Promise<unknown> => {
      const value = await readJson(req, holding, numberSource);
      if (stop.stopped) throw new HttpError(503, STOPPED_BODY.error);
      return value;
    };
    const decide = (value: unknown): string => {
      if (stop.stopped) throw new HttpError(503, STOPPED_BODY.error);
      send(res, 200, value);
      return route;
    };
    // A ledger change is made only when the stop is not set, and it is
    // answered in the same synchronous step, so no change is made that is
    // then answered 503, and no await separates the check at the stop line
    // from the change.
    const ledgerAnswer = (change: () => LedgerAnswer): string => {
      if (stop.stopped) throw new HttpError(503, STOPPED_BODY.error);
      const answer = change();
      deps.log('ledger', { op: route.slice('/ledger/'.length), status: answer.status });
      send(res, answer.status, answer.body);
      return route;
    };

    switch (route) {
      case '/healthz':
        await drain(req, holding);
        return decide({ status: 'ok', policy_sha256: policy.sha256, ...service, policy_version: policy.version, schemas: schemas.versions, ledger: ledger.health, routing_table: routing.version, slots: slots.state, runs_at_once: slots.limit });
      case '/gate/rules':
        return decide({ ...evaluateGate(policy, parseIssue(await body())), ...service });
      case '/gate/combine': {
        const b = parseCombine(await body());
        return decide({ ...combineGate(policy, schemas, b.issue, b.classifier_output, b.classifier_refused), ...service });
      }
      case '/validate/plan': {
        const b = parsePlanRequest(await body());
        return decide(checkPlan(schemas, b.output, b.issue_key, b.criteria));
      }
      case '/validate/review-verdict': {
        const b = parseReviewRequest(await body());
        return decide({ ...checkReviewVerdict(schemas, b.output, { criteria: b.criteria, tests: b.tests, policy, changedPaths: b.changed_paths, treePaths: b.tree_paths }), policy_sha256: policy.sha256 });
      }
      case '/diff/check':
        return decide(evaluateDiff(policy, parseDiffRequest(await body())));
      case '/route': {
        // The attempt is read with its text, so that one written 1.0 is refused as the script refuses it.
        const ask = parseAsk(routing, await body(true));
        // The headroom is read and the answer worked out and sent in one synchronous step after the stop was checked
        // with the body, so the answer is that of the ledger at this moment. Nothing is written: the router only
        // reads the ledger and holds nothing.
        const room = ledger.headroom();
        if (!room.ok) {
          send(res, room.answer.status, room.answer.body);
          return route;
        }
        const answer = routeAsk(routing, ask, room.nano);
        decide(answer);
        // The stage, the rule and the version of the table, and nothing else of the ask or the answer.
        deps.log('route', { stage: ask.stage, rule: answer.rule, table: answer.table });
        return route;
      }
      case '/slots/take': {
        const take = parseTakeRequest(await body());
        // The stop is checked, and the slot taken and answered, in one synchronous step after the body was read, so
        // that of two takes whose bodies finish in the same tick one is decided after the other has changed the slots.
        if (stop.stopped) throw new HttpError(503, STOPPED_BODY.error);
        const answer = slots.take(take);
        deps.log('slots', { op: 'take', status: answer.status, code: typeof answer.body['code'] === 'string' ? answer.body['code'] : '' });
        send(res, answer.status, answer.body);
        return route;
      }
      case '/ledger/reserve': {
        const b = parseReserveRequest(await body(true), isProvider);
        return ledgerAnswer(() => ledger.reserve(b));
      }
      case '/ledger/release': {
        const ref = parseReleaseRequest(await body());
        return ledgerAnswer(() => ledger.release(ref));
      }
      case '/ledger/notice/ack': {
        const provider = parseAckRequest(await body(), isProvider);
        return ledgerAnswer(() => ledger.ack(provider));
      }
      case RESERVATION_ROUTE: {
        // Closed while the loop is stopped, like every route that lets a run
        // start: the runner starts no run it cannot confirm.
        await drain(req, holding);
        const ref = parseRefInPath(target.ref ?? '');
        return ledgerAnswer(() => ledger.reservation(ref));
      }
      default:
        throw new HttpError(404, 'no such route');
    }
  };

  const server = http.createServer((req, res) => {
    const started = Date.now();
    let mine = 0;
    const holding: Holding = {
      take(n) {
        if (held + n > maxHeld) return false;
        held += n;
        mine += n;
        return true;
      },
      release() {
        held -= mine;
        mine = 0;
      },
    };
    // The bytes are held until the answer has gone or the connection has failed.
    res.on('close', () => {
      holding.release();
    });
    handle(req, res, holding)
      .then((route) => {
        deps.log('request', { method: req.method ?? '', route, status: res.statusCode, ms: Date.now() - started });
      })
      .catch((err: unknown) => {
        let status = 500;
        let message = 'internal error';
        if (err instanceof HttpError) {
          status = err.status;
          message = err.message;
        } else if (err instanceof ValidationError) {
          status = 400;
          message = err.message;
        } else {
          deps.log('internal_error', { name: err instanceof Error ? err.name : 'unknown' });
        }
        // After a 413 the connection is not used again.
        if (!res.headersSent) send(res, status, { error: message }, err instanceof HttpError && err.close);
        else res.destroy();
        deps.log('request', { method: req.method ?? '', status, ms: Date.now() - started });
      });
  });
  server.maxConnections = deps.maxConnections ?? DEFAULT_MAX_CONNECTIONS;
  // A peer that sends slowly holds a connection for at most this long.
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  return server;
}
