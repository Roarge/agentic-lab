// A scripted stand-in for the Messages API, for tests that must not call a
// real model. It answers by the number of assistant turns already in the
// conversation, so a request the SDK sends on the side does not move the
// script along:
//
//   0 earlier turns  a Write tool call that creates a file
//   1                a Bash tool call that commits it with git
//   2 or more        a final text answer
//
// Every request is appended to a JSON lines file with its headers and body,
// and every new connection is logged with the peer address.
//
// Run as a program it reads PORT (default 8080), RECORD_FILE (default
// /records/requests.jsonl) and, for a TLS listener as well, TLS_PORT,
// TLS_CERT and TLS_KEY.

import { appendFileSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import { fileURLToPath } from 'node:url';

export const WRITTEN_FILE = '/workspace/src/greeting.js';
export const WRITTEN_CONTENT = "export function greeting(name) {\n  return `Hello, ${name}.`;\n}\n";
export const COMMIT_MESSAGE = 'Add greeting helper';
export const FINAL_TEXT = 'The greeting helper is in src/greeting.js and is committed.';

export interface RecordedRequest {
  kind: 'request';
  time: string;
  listener: 'http' | 'https';
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
  body_raw?: string;
}

export interface RecordedConnection {
  kind: 'connection';
  time: string;
  listener: 'http' | 'https';
  remote: string;
}

export type Block =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The scripted answer for a conversation that already has `turns` assistant messages. */
export function scriptedBlock(turns: number): Block {
  if (turns === 0) {
    return { type: 'tool_use', id: 'toolu_scripted_write', name: 'Write', input: { file_path: WRITTEN_FILE, content: WRITTEN_CONTENT } };
  }
  if (turns === 1) {
    return {
      type: 'tool_use',
      id: 'toolu_scripted_commit',
      name: 'Bash',
      input: {
        command: `git add src/greeting.js && git commit -q -m "${COMMIT_MESSAGE}" && git log -1 --format=%H`,
        description: 'Commit the new file',
      },
    };
  }
  return { type: 'text', text: FINAL_TEXT };
}

export function assistantTurns(body: unknown): number {
  if (!isRecord(body) || !Array.isArray(body['messages'])) return 0;
  return (body['messages'] as unknown[]).filter((m) => isRecord(m) && m['role'] === 'assistant').length;
}

const USAGE_IN = { input_tokens: 1200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
const OUTPUT_TOKENS = 40;

function event(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** The whole SSE body for one scripted answer. */
export function sseBody(model: string, block: Block, id: string): string {
  const parts: string[] = [];
  parts.push(
    event('message_start', {
      type: 'message_start',
      message: { id, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { ...USAGE_IN, output_tokens: 1 } },
    }),
  );
  if (block.type === 'text') {
    parts.push(event('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }));
    parts.push(event('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: block.text } }));
  } else {
    parts.push(
      event('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} },
      }),
    );
    parts.push(
      event('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
      }),
    );
  }
  parts.push(event('content_block_stop', { type: 'content_block_stop', index: 0 }));
  parts.push(
    event('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: block.type === 'text' ? 'end_turn' : 'tool_use', stop_sequence: null },
      usage: { ...USAGE_IN, output_tokens: OUTPUT_TOKENS },
    }),
  );
  parts.push(event('message_stop', { type: 'message_stop' }));
  return parts.join('');
}

export function jsonBody(model: string, block: Block, id: string): string {
  return JSON.stringify({
    id,
    type: 'message',
    role: 'assistant',
    model,
    content: [block],
    stop_reason: block.type === 'text' ? 'end_turn' : 'tool_use',
    stop_sequence: null,
    usage: { ...USAGE_IN, output_tokens: OUTPUT_TOKENS },
  });
}

export function createHandler(recordFile: string, listener: 'http' | 'https', script: (turns: number) => Block = scriptedBlock): http.RequestListener {
  let counter = 0;
  return (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown = null;
      let parsed = true;
      try {
        body = raw === '' ? null : JSON.parse(raw);
      } catch {
        parsed = false;
      }
      const record: RecordedRequest = {
        kind: 'request',
        time: new Date().toISOString(),
        listener,
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body,
      };
      if (!parsed) record.body_raw = raw;
      appendFileSync(recordFile, `${JSON.stringify(record)}\n`);

      const pathname = (req.url ?? '').split('?')[0];
      counter += 1;
      const id = `msg_scripted_${String(counter)}`;
      if (req.method === 'POST' && pathname === '/v1/messages/count_tokens') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ input_tokens: 1200 }));
        return;
      }
      if (req.method !== 'POST' || pathname !== '/v1/messages' || !isRecord(body)) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'Not found.' } }));
        return;
      }
      const model = typeof body['model'] === 'string' ? body['model'] : 'unknown';
      const block = script(assistantTurns(body));
      if (body['stream'] === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'request-id': `req_${id}` });
        res.end(sseBody(model, block, id));
      } else {
        res.writeHead(200, { 'content-type': 'application/json', 'request-id': `req_${id}` });
        res.end(jsonBody(model, block, id));
      }
    });
  };
}

function logConnections(server: http.Server | https.Server, recordFile: string, listener: 'http' | 'https'): void {
  server.on('connection', (socket: Socket) => {
    const entry: RecordedConnection = {
      kind: 'connection',
      time: new Date().toISOString(),
      listener,
      remote: `${socket.remoteAddress ?? '?'}:${String(socket.remotePort ?? '?')}`,
    };
    appendFileSync(recordFile, `${JSON.stringify(entry)}\n`);
  });
}

export async function startFakeUpstream(opts: {
  port: number;
  host?: string;
  recordFile: string;
  tls?: { port: number; cert: string; key: string };
  /** The answers to give, by the number of earlier assistant turns. The default is scriptedBlock. */
  script?: (turns: number) => Block;
}): Promise<{ port: number; tlsPort: number | null; close(): void }> {
  const plain = http.createServer(createHandler(opts.recordFile, 'http', opts.script));
  logConnections(plain, opts.recordFile, 'http');
  await new Promise<void>((resolve) => plain.listen(opts.port, opts.host ?? '0.0.0.0', resolve));
  let secure: https.Server | null = null;
  if (opts.tls !== undefined) {
    const server = https.createServer({ cert: opts.tls.cert, key: opts.tls.key }, createHandler(opts.recordFile, 'https', opts.script));
    secure = server;
    logConnections(server, opts.recordFile, 'https');
    const tlsPort = opts.tls.port;
    await new Promise<void>((resolve) => server.listen(tlsPort, opts.host ?? '0.0.0.0', resolve));
  }
  return {
    port: (plain.address() as AddressInfo).port,
    tlsPort: secure === null ? null : (secure.address() as AddressInfo).port,
    close() {
      plain.close();
      plain.closeAllConnections();
      secure?.close();
      secure?.closeAllConnections();
    },
  };
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  const recordFile = process.env['RECORD_FILE'] ?? '/records/requests.jsonl';
  const port = Number(process.env['PORT'] ?? '8080');
  const tlsPort = process.env['TLS_PORT'];
  const certFile = process.env['TLS_CERT'];
  const keyFile = process.env['TLS_KEY'];
  const tls =
    tlsPort !== undefined && certFile !== undefined && keyFile !== undefined
      ? { port: Number(tlsPort), cert: readFileSync(certFile, 'utf8'), key: readFileSync(keyFile, 'utf8') }
      : undefined;
  startFakeUpstream({ port, recordFile, ...(tls === undefined ? {} : { tls }) })
    .then((s) => {
      process.stdout.write(`${JSON.stringify({ event: 'listening', port: s.port, tls_port: s.tlsPort })}\n`);
    })
    .catch((err: unknown) => {
      process.stderr.write(`${String(err)}\n`);
      process.exit(1);
    });
  process.once('SIGTERM', () => process.exit(0));
}
