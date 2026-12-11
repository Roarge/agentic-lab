// The HTTP API. JSON in and out. Credentials are read from headers, wrapped
// at once and handed to the one call that needs them.

import http from 'node:http';

import { compileTerms, scanText, scanUnusualLetters } from './identity.js';
import type { Logger } from './log.js';
import { RunnerError, type Runner } from './runner.js';
import { credentialFromAuthorization, modelKeyFromHeaders } from './secret.js';
import {
  parseIdentityScanRequest,
  parseModelListRequest,
  parsePreparedChangeRequest,
  parsePushRequest,
  parseRunRequest,
  parseStreamRecordingRequest,
  parseTagRequest,
  parseTestsBeforeRequest,
  parseVerifyRequest,
  parseWorkspaceRequest,
  RESERVATION_REF,
  RUN_ID,
  ValidationError,
  WORKSPACE_ID,
} from './validate.js';

const MAX_BODY = 4 * 1024 * 1024;

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text), 'cache-control': 'no-store' });
  res.end(text);
}

async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const type = req.headers['content-type'] ?? '';
  if (!/^application\/json(;|$)/i.test(type)) throw new HttpError(415, 'the body must be application/json');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'the body is too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } catch {
    throw new HttpError(400, 'the body is not valid JSON');
  }
}

async function drain(req: http.IncomingMessage): Promise<void> {
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'the body is too large');
  }
}

export function createServer(runner: Runner, allowedHosts: ReadonlySet<string>, log: Logger): http.Server {
  const handle = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://runner');
    const parts = url.pathname.split('/').filter((p) => p !== '');
    const method = req.method ?? 'GET';
    const route = `${method} /${parts.map((p, i) => (i % 2 === 1 && parts.length > 1 ? ':id' : p)).join('/')}`;
    const wsId = parts[0] === 'workspaces' ? parts[1] : undefined;
    const runId = parts[0] === 'agent-runs' ? parts[1] : undefined;
    if (wsId !== undefined && !WORKSPACE_ID.test(wsId)) throw new HttpError(404, 'no such workspace');
    if (runId !== undefined && !RUN_ID.test(runId)) throw new HttpError(404, 'no such run');
    // A ledger ref is matched on the path as it was split, which decodes nothing, so a ref in another spelling is no ref.
    const reservationRef = parts[0] === 'reservations' ? parts[1] : undefined;
    if (reservationRef !== undefined && !RESERVATION_REF.test(reservationRef)) throw new HttpError(404, 'no such reservation');

    switch (route) {
      case 'GET /healthz': {
        await drain(req);
        send(res, 200, { status: 'ok', ...runner.status() });
        return;
      }
      case 'POST /identity-scan': {
        // Pure: touches no workspace and needs no token. The response names
        // the text and the line and gives the index of the term, never the term.
        const body = parseIdentityScanRequest(await readJson(req));
        const matcher = compileTerms(body.terms);
        const findings = Object.entries(body.texts).flatMap(([name, text]) => scanText(matcher, text).map((h) => ({ name, line: h.line, term_index: h.term_index })));
        // Lines with a letter outside the allow list (unusual_letter), never
        // the letter. The field keeps its first name, mixed_script, so that
        // the answer's shape does not change.
        const unusual = Object.entries(body.texts).flatMap(([name, text]) => scanUnusualLetters(text).map((line) => ({ name, line })));
        send(res, 200, { findings, mixed_script: unusual });
        return;
      }
      case 'POST /stream-recordings': {
        // One real stream recorded through a proxy, under a reservation of the kind run (D-140).
        const key = modelKeyFromHeaders(req.headers);
        if (key === undefined) throw new HttpError(401, 'a model key is required in x-api-key or Authorization: Bearer');
        try {
          const body = parseStreamRecordingRequest(await readJson(req), allowedHosts);
          send(res, 200, await runner.recordStream(body, key));
        } finally {
          key.forget();
        }
        return;
      }
      case 'POST /model-lists': {
        // A provider's list of models, read through a proxy that puts the key on the request (D-144).
        const key = modelKeyFromHeaders(req.headers);
        if (key === undefined) throw new HttpError(401, 'a model key is required in x-api-key or Authorization: Bearer');
        try {
          const body = parseModelListRequest(await readJson(req));
          send(res, 200, await runner.listModels(body, key));
        } finally {
          key.forget();
        }
        return;
      }
      case 'POST /stop-all': {
        await drain(req);
        send(res, 200, await runner.stopAll());
        return;
      }
      case 'POST /workspaces': {
        const token = credentialFromAuthorization(req.headers['authorization']);
        if (token === undefined) throw new HttpError(401, 'a GitHub token is required in the Authorization header');
        try {
          const body = parseWorkspaceRequest(await readJson(req));
          send(res, 201, await runner.createWorkspace(body, token));
        } finally {
          token.forget();
        }
        return;
      }
      case 'DELETE /workspaces/:id': {
        await drain(req);
        await runner.deleteWorkspace(wsId ?? '');
        send(res, 200, { deleted: wsId });
        return;
      }
      case 'GET /workspaces/:id': {
        await drain(req);
        // The identity terms stay inside the runner, and so does the digest of the settling run's.
        const ws = runner.workspace(wsId ?? '');
        const visible: Record<string, unknown> = { ...ws };
        delete visible['identity_terms'];
        if (ws.merge !== undefined) {
          const merge: Record<string, unknown> = { ...ws.merge };
          delete merge['terms_digest'];
          visible['merge'] = merge;
        }
        send(res, 200, visible);
        return;
      }
      case 'GET /workspaces/:id/diff': {
        await drain(req);
        const base = url.searchParams.get('base') ?? undefined;
        const purpose = url.searchParams.get('for');
        if (purpose !== null && purpose !== 'review') throw new HttpError(400, 'for may only be review');
        send(res, 200, await runner.diff(wsId ?? '', base, purpose === 'review'));
        return;
      }
      case 'POST /workspaces/:id/agent-runs': {
        const key = modelKeyFromHeaders(req.headers);
        if (key === undefined) throw new HttpError(401, 'a model key is required in x-api-key or Authorization: Bearer');
        try {
          const body = parseRunRequest(await readJson(req), allowedHosts);
          const runIdNew = await runner.startRun(wsId ?? '', body, key);
          send(res, 202, { run_id: runIdNew });
        } catch (err) {
          key.forget();
          throw err;
        }
        return;
      }
      case 'POST /workspaces/:id/prepared-changes': {
        // No key: nothing is sent to a model (D-157).
        const body = parsePreparedChangeRequest(await readJson(req));
        send(res, 202, { run_id: await runner.applyPrepared(wsId ?? '', body) });
        return;
      }
      case 'POST /workspaces/:id/verify': {
        const body = parseVerifyRequest(await readJson(req));
        send(res, 200, await runner.verify(wsId ?? '', body));
        return;
      }
      case 'POST /workspaces/:id/tests-before': {
        const body = parseTestsBeforeRequest(await readJson(req));
        send(res, 200, await runner.testsBefore(wsId ?? '', body));
        return;
      }
      case 'POST /workspaces/:id/push': {
        const token = credentialFromAuthorization(req.headers['authorization']);
        if (token === undefined) throw new HttpError(401, 'a GitHub token is required in the Authorization header');
        try {
          const body = parsePushRequest(await readJson(req));
          send(res, 200, await runner.push(wsId ?? '', body, token));
        } finally {
          token.forget();
        }
        return;
      }
      case 'POST /workspaces/:id/tag': {
        const token = credentialFromAuthorization(req.headers['authorization']);
        if (token === undefined) throw new HttpError(401, 'a GitHub token is required in the Authorization header');
        try {
          const body = parseTagRequest(await readJson(req));
          send(res, 200, await runner.tag(wsId ?? '', body, token));
        } finally {
          token.forget();
        }
        return;
      }
      case 'GET /agent-runs/:id': {
        await drain(req);
        send(res, 200, { ...runner.run(runId ?? ''), transcript: `/agent-runs/${runId ?? ''}/transcript` });
        return;
      }
      case 'GET /reservations/:id': {
        // The run started under a ledger ref and what its proxy metered, for the settle of a failed execution (D-143).
        await drain(req);
        send(res, 200, runner.reservationRun(reservationRef ?? ''));
        return;
      }
      case 'GET /agent-runs/:id/transcript': {
        await drain(req);
        const data = await runner.transcript(runId ?? '');
        if (data === null) throw new HttpError(404, 'no transcript was written');
        res.writeHead(200, { 'content-type': 'application/x-ndjson', 'content-length': data.length, 'cache-control': 'no-store' });
        res.end(data);
        return;
      }
      default:
        await drain(req).catch(() => undefined);
        throw new HttpError(404, 'no such route');
    }
  };

  return http.createServer((req, res) => {
    const started = Date.now();
    handle(req, res)
      .catch((err: unknown) => {
        let status = 500;
        let message = 'internal error';
        let code: string | undefined;
        let paths: string[] | undefined;
        if (err instanceof HttpError || err instanceof RunnerError) {
          status = err.status;
          message = err.message;
          if (err instanceof RunnerError) {
            code = err.code;
            paths = err.paths;
          }
        } else if (err instanceof ValidationError) {
          status = 400;
          message = err.message;
        }
        // A code is given where the caller acts on which refusal it is, as for a run's reservation,
        // and the paths where the refusal concerns files of the repository, as for a merge.
        if (!res.headersSent) send(res, status, { error: message, ...(code === undefined ? {} : { code }), ...(paths === undefined ? {} : { paths }) });
        else res.destroy();
        if (status === 500) log('internal_error', { message: err instanceof Error ? err.message.slice(0, 300) : 'unknown' });
      })
      .finally(() => {
        // Paths hold only ids. No header, query value or body is logged.
        const pathname = (req.url ?? '').split('?')[0] ?? '';
        log('request', { method: req.method ?? '', path: pathname.slice(0, 200), status: res.statusCode, duration_ms: Date.now() - started });
      });
  });
}
