import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';

import { createEgressProxy, type EgressProxy } from '../src/server.js';

// Compiled tests run from dist/test, and the fixtures stay in test/fixtures.
const FIXTURES = path.resolve(import.meta.dirname, '../../test/fixtures');

export function fixture(name: string): Buffer {
  return readFileSync(path.join(FIXTURES, name));
}

export const REAL_KEY = 'sk-test-not-a-real-key-upstream-0123456789';
export const PLACEHOLDER_KEY = 'sk-placeholder-held-by-the-writer';

export interface Captured {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export type UpstreamHandler = (req: Captured, res: http.ServerResponse) => void;

export interface FakeUpstream {
  port: number;
  host: string;
  requests: Captured[];
  setHandler(handler: UpstreamHandler): void;
  close(): Promise<void>;
}

export async function startFakeUpstream(initial?: UpstreamHandler): Promise<FakeUpstream> {
  let handler: UpstreamHandler =
    initial ??
    ((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(fixture('anthropic-message.json'));
    });
  const requests: Captured[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const captured: Captured = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks),
      };
      requests.push(captured);
      handler(captured, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    host: `127.0.0.1:${String(port)}`,
    requests,
    setHandler(next) {
      handler = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}

export interface RunningProxy {
  proxy: EgressProxy;
  writerPort: number;
  adminPort: number;
  adminToken: string;
  logs: string[];
}

export async function startProxy(allowedHosts: string[], insecure = true): Promise<RunningProxy> {
  const logs: string[] = [];
  const adminToken = randomBytes(32).toString('hex');
  const proxy = createEgressProxy({
    adminToken,
    adminHost: '127.0.0.1',
    adminPort: 0,
    writerHost: '127.0.0.1',
    writerPort: 0,
    allowedUpstreamHosts: new Set(allowedHosts),
    allowInsecureUpstream: insecure,
    logSink: (line) => logs.push(line),
  });
  const { writerPort, adminPort } = await proxy.listen();
  return { proxy, writerPort, adminPort, adminToken, logs };
}

export interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  text: string;
}

export function send(
  port: number,
  opts: { method?: string; path: string; headers?: http.OutgoingHttpHeaders; body?: string | Buffer },
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: opts.method ?? 'POST', path: opts.path, headers: opts.headers ?? {}, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body, text: body.toString('utf8') });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(opts.body);
  });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function admin(
  running: RunningProxy,
  method: string,
  route: string,
  body?: unknown,
  token: string | null = running.adminToken,
): Promise<Reply> {
  const headers: http.OutgoingHttpHeaders = {};
  if (token !== null) headers['authorization'] = `Bearer ${token}`;
  let payload: string | undefined;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return send(running.adminPort, { method, path: route, headers, ...(payload === undefined ? {} : { body: payload }) });
}

/** Sends raw bytes and collects whatever comes back until the socket closes. */
export function rawExchange(port: number, request: string, waitMs = 1000): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => socket.destroy(), waitMs);
    socket.on('data', (c: Buffer) => chunks.push(c));
    socket.on('close', () => {
      clearTimeout(timer);
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    socket.on('error', () => undefined);
    socket.write(request);
  });
}

// Published prices for Claude Opus 5.5 on 3 December 2026, USD per million tokens.
export const OPUS_PRICES = { input: 4, output: 20, cache_read: 0.2, cache_write_5m: 5, cache_write_1h: 8 };

export function armBody(upstream: FakeUpstream, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    upstream: `http://${upstream.host}`,
    auth_header: 'x-api-key',
    key: REAL_KEY,
    models: { 'claude-opus-5-5': OPUS_PRICES },
    caps: { cost_usd: 5, requests: 100, max_in_flight: 4 },
    allowed_betas: [],
    upstream_timeout_ms: 5000,
    ...overrides,
  };
}

export function messageRequest(model = 'claude-opus-5-5', extra: Record<string, unknown> = {}): string {
  return JSON.stringify({
    model,
    max_tokens: 1024,
    messages: [{ role: 'user', content: 'Hei, blåbær ✓' }],
    ...extra,
  });
}

export const WRITER_HEADERS: http.OutgoingHttpHeaders = {
  'content-type': 'application/json',
  'x-api-key': PLACEHOLDER_KEY,
  'anthropic-version': '2023-06-01',
};
