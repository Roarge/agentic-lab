import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { performance } from 'node:perf_hooks';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';

import { WRITER_MESSAGES } from '../src/server.js';
import {
  admin,
  armBody,
  fixture,
  messageRequest,
  OPUS_PRICES,
  PLACEHOLDER_KEY,
  rawExchange,
  REAL_KEY,
  send,
  sleep,
  startFakeUpstream,
  startProxy,
  WRITER_HEADERS,
  type FakeUpstream,
  type RunningProxy,
} from './helpers.js';

interface UsageReport {
  state: string;
  cap: {
    cost_usd: string;
    cost_cap_reached: boolean;
    request_cap_reached: boolean;
    overshoot_usd: string;
  };
  totals: { tokens: Record<string, number>; cost_usd: string };
  models: Record<string, { requests: number; tokens: Record<string, number>; cost_usd: string }>;
  requests: {
    forwarded: number;
    in_flight: number;
    refused: Record<string, number>;
    upstream_failures: number;
    non_success_responses: number;
    unmetered_success_responses: number;
    incomplete_streams: number;
    client_closed: number;
    refused_names: Record<string, number>;
  };
  log: {
    path: string;
    priced_as: string | null;
    system_blocks_dropped: number;
    model: string;
    status: number | null;
    streamed: boolean;
    outcome: string;
    metered: boolean;
    tokens: Record<string, number> | null;
    cost_usd: string;
    flags: string[];
  }[];
}

async function usage(running: RunningProxy): Promise<UsageReport> {
  const reply = await admin(running, 'GET', '/usage');
  assert.equal(reply.status, 200);
  return JSON.parse(reply.text) as UsageReport;
}

function sse(res: http.ServerResponse): void {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
}

function postMessage(running: RunningProxy, body = messageRequest(), headers = WRITER_HEADERS): ReturnType<typeof send> {
  return send(running.writerPort, { path: '/v1/messages', headers, body });
}

const BANNED = ['evaluation', 'calibration', 'canary', 'replay', 'demo', 'test', 'experiment', 'measurement'];

describe('writer-facing messages', () => {
  it('contain none of the words the agent must not read', () => {
    for (const message of WRITER_MESSAGES) {
      for (const word of BANNED) assert.ok(!message.toLowerCase().includes(word), `"${message}" contains ${word}`);
    }
  });
});

describe('egress proxy end to end', () => {
  let upstream: FakeUpstream;
  let running: RunningProxy;

  before(async () => {
    upstream = await startFakeUpstream();
  });
  after(async () => {
    await upstream.close();
  });
  beforeEach(async () => {
    upstream.requests.length = 0;
    upstream.setHandler((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(fixture('anthropic-message.json'));
    });
    running = await startProxy([upstream.host]);
  });
  afterEach(async () => {
    await running.proxy.close();
    // Every test ends by checking that the key never reached the log.
    assert.ok(!running.logs.join('\n').includes(REAL_KEY), 'the key appeared in the log');
    for (const line of running.logs) JSON.parse(line);
  });

  it('refuses every request before it is armed', async () => {
    const reply = await postMessage(running);
    assert.equal(reply.status, 503);
    const body = JSON.parse(reply.text) as { type: string; error: { type: string } };
    assert.equal(body.type, 'error');
    assert.equal(upstream.requests.length, 0);
  });

  it('requires the admin token on every admin route and compares it fully', async () => {
    for (const [method, route] of [
      ['GET', '/healthz'],
      ['GET', '/usage'],
      ['POST', '/disarm'],
      ['POST', '/arm'],
    ] as const) {
      assert.equal((await admin(running, method, route, undefined, null)).status, 401);
      assert.equal((await admin(running, method, route, undefined, 'x'.repeat(64))).status, 401);
      assert.equal((await admin(running, method, route, undefined, `${running.adminToken}x`)).status, 401);
      assert.equal((await admin(running, method, route, undefined, running.adminToken.slice(0, -1))).status, 401);
      assert.equal((await admin(running, method, route, undefined, '')).status, 401);
    }
    assert.equal((await admin(running, 'GET', '/healthz')).status, 200);
    assert.ok(running.logs.some((l) => l.includes('admin_refused')));
  });

  it('arms once only, and a refused arm body does not use up the one shot', async () => {
    const bad = await admin(running, 'POST', '/arm', { ...armBody(upstream), extra: true });
    assert.equal(bad.status, 400);
    assert.ok(!bad.text.includes(REAL_KEY));
    const first = await admin(running, 'POST', '/arm', armBody(upstream));
    assert.equal(first.status, 200);
    const second = await admin(running, 'POST', '/arm', armBody(upstream));
    assert.equal(second.status, 409);
  });

  it('never repeats the key in the reply to an arm body that is not valid JSON', async () => {
    const reply = await admin(running, 'POST', '/arm', `{"key":"${REAL_KEY}",`);
    assert.equal(reply.status, 400);
    assert.ok(!reply.text.includes(REAL_KEY));
  });

  it('replaces the client credential with the real key and forwards the checked body', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream, { allowed_betas: ['some-beta-2026-01-01'] }));
    const body = messageRequest();
    const reply = await postMessage(running, body, {
      ...WRITER_HEADERS,
      authorization: `Bearer ${PLACEHOLDER_KEY}`,
      'proxy-authorization': `Basic ${PLACEHOLDER_KEY}`,
      cookie: `session=${PLACEHOLDER_KEY}`,
      'x-forwarded-for': '10.0.0.1',
      'anthropic-beta': 'some-beta-2026-01-01',
      'accept-encoding': 'gzip, br',
      'x-stainless-retry-count': '0',
      'x-claude-code-session-id': 'session-1',
    });
    assert.equal(reply.status, 200);
    assert.equal(upstream.requests.length, 1);
    const seen = upstream.requests[0];
    assert.ok(seen);
    assert.equal(seen.url, '/v1/messages');
    assert.equal(seen.headers['x-api-key'], REAL_KEY);
    assert.equal(seen.headers['authorization'], undefined);
    assert.equal(seen.headers['proxy-authorization'], undefined);
    assert.equal(seen.headers['cookie'], undefined);
    assert.equal(seen.headers['x-forwarded-for'], undefined);
    assert.equal(seen.headers['host'], upstream.host);
    assert.equal(seen.headers['accept-encoding'], 'identity');
    assert.equal(seen.headers['anthropic-version'], '2023-06-01');
    assert.equal(seen.headers['anthropic-beta'], 'some-beta-2026-01-01');
    assert.equal(seen.headers['x-stainless-retry-count'], '0');
    assert.equal(seen.headers['x-claude-code-session-id'], 'session-1');
    assert.ok(!JSON.stringify(seen.headers).includes(PLACEHOLDER_KEY));
    assert.ok(seen.body.equals(Buffer.from(body, 'utf8')));
    assert.ok(reply.body.equals(fixture('anthropic-message.json')));
  });

  it('sends a bearer credential and keeps the path prefix for a Fireworks-style upstream', async () => {
    const model = 'accounts/fireworks/models/example-open-model';
    upstream.setHandler((_req, res) => {
      sse(res);
      res.end(fixture('fireworks-stream.sse'));
    });
    await admin(
      running,
      'POST',
      '/arm',
      armBody(upstream, {
        upstream: `http://${upstream.host}/inference`,
        auth_header: 'bearer',
        allowed_paths: ['/v1/messages'],
        models: { [model]: { input: 0.9, output: 0.9, cache_read: 0.45, cache_write_5m: 0.9, cache_write_1h: 0.9 } },
      }),
    );
    const reply = await postMessage(running, messageRequest(model, { stream: true }));
    assert.equal(reply.status, 200);
    const seen = upstream.requests[0];
    assert.ok(seen);
    assert.equal(seen.url, '/inference/v1/messages');
    assert.equal(seen.headers['authorization'], `Bearer ${REAL_KEY}`);
    assert.equal(seen.headers['x-api-key'], undefined);
    const report = await usage(running);
    assert.equal(report.totals.tokens['input'], 812);
    assert.equal(report.totals.tokens['output'], 64);
    assert.equal(report.totals.tokens['cache_read'], 4096);
    // 812 x 0.9 + 64 x 0.9 + 4096 x 0.45 per million tokens.
    assert.equal(report.totals.cost_usd, '0.0026316');
    assert.equal(report.log[0]?.streamed, true);
  });

  it('refuses each kind of request that is not a model call', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream));
    const port = running.writerPort;
    const body = messageRequest();

    assert.equal((await send(port, { method: 'GET', path: '/v1/messages', headers: WRITER_HEADERS })).status, 405);
    assert.equal((await send(port, { method: 'PUT', path: '/v1/messages', headers: WRITER_HEADERS, body })).status, 405);
    assert.equal((await send(port, { path: '/v1/models', headers: WRITER_HEADERS, body })).status, 404);
    assert.equal((await send(port, { path: '/v1/messages/batches', headers: WRITER_HEADERS, body })).status, 404);
    assert.equal((await send(port, { path: '/v1/messages/', headers: WRITER_HEADERS, body })).status, 404);
    assert.equal((await send(port, { path: '/V1/messages', headers: WRITER_HEADERS, body })).status, 404);
    assert.equal((await send(port, { path: '/v1/%6dessages', headers: WRITER_HEADERS, body })).status, 404);
    assert.equal((await send(port, { path: '/v1/messages?x=1', headers: WRITER_HEADERS, body })).status, 400);
    assert.equal((await send(port, { path: '//v1/messages', headers: WRITER_HEADERS, body })).status, 400);

    const len = Buffer.byteLength(body);
    const head = (target: string, method = 'POST'): string =>
      `${method} ${target} HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${String(len)}\r\nconnection: close\r\n\r\n${body}`;

    const traversal = await rawExchange(port, head('/v1/messages/../models'));
    assert.match(traversal, /^HTTP\/1\.1 404/);
    const encodedTraversal = await rawExchange(port, head('/v1/messages/%2e%2e/models'));
    assert.match(encodedTraversal, /^HTTP\/1\.1 404/);
    const absolute = await rawExchange(port, head(`http://${upstream.host}/v1/messages`));
    assert.match(absolute, /^HTTP\/1\.1 400/);
    const absoluteElsewhere = await rawExchange(port, head('http://example.com/v1/messages'));
    assert.match(absoluteElsewhere, /^HTTP\/1\.1 400/);
    const asterisk = await rawExchange(port, head('*', 'OPTIONS'));
    assert.match(asterisk, /^HTTP\/1\.1 400/);

    const connect = await rawExchange(port, 'CONNECT example.com:443 HTTP/1.1\r\nhost: example.com:443\r\n\r\n');
    assert.match(connect, /^HTTP\/1\.1 405/);
    const connectUpstream = await rawExchange(port, `CONNECT ${upstream.host} HTTP/1.1\r\nhost: ${upstream.host}\r\n\r\n`);
    assert.match(connectUpstream, /^HTTP\/1\.1 405/);

    const upgrade = await rawExchange(
      port,
      'GET /v1/messages HTTP/1.1\r\nhost: x\r\nconnection: upgrade\r\nupgrade: websocket\r\n' +
        'sec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nsec-websocket-version: 13\r\n\r\n',
    );
    assert.match(upgrade, /^HTTP\/1\.1 400/);
    const upgradePost = await rawExchange(
      port,
      `POST /v1/messages HTTP/1.1\r\nhost: x\r\nconnection: upgrade\r\nupgrade: h2c\r\ncontent-type: application/json\r\ncontent-length: ${String(len)}\r\n\r\n${body}`,
    );
    assert.match(upgradePost, /^HTTP\/1\.1 400/);

    assert.equal(upstream.requests.length, 0);
    const report = await usage(running);
    assert.ok((report.requests.refused['connect'] ?? 0) >= 2);
    assert.ok((report.requests.refused['upgrade'] ?? 0) >= 2);
    assert.ok((report.requests.refused['absolute_form'] ?? 0) >= 2);
  });

  it('refuses a model that was not armed and bodies that cannot be checked', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream));
    const port = running.writerPort;
    const status = async (body: string, headers = WRITER_HEADERS): Promise<number> =>
      (await send(port, { path: '/v1/messages', headers, body })).status;

    assert.equal(await status(messageRequest('claude-fable-5-2')), 400);
    assert.equal(await status(JSON.stringify({ max_tokens: 5, messages: [] })), 400);
    assert.equal(await status('not json'), 400);
    assert.equal(await status('[1,2]'), 400);
    assert.equal(await status(messageRequest('claude-opus-5-5', { speed: 'fast' })), 400);
    assert.equal(await status(messageRequest('claude-opus-5-5', { inference_geo: 'us' })), 400);
    assert.equal(await status(messageRequest(), { ...WRITER_HEADERS, 'content-type': 'text/plain' }), 400);
    assert.equal(upstream.requests.length, 0);

    const reply = await send(port, { path: '/v1/messages', headers: WRITER_HEADERS, body: messageRequest('claude-fable-5-2') });
    const parsed = JSON.parse(reply.text) as { type: string; error: { type: string; message: string } };
    assert.equal(parsed.type, 'error');
    assert.equal(parsed.error.type, 'invalid_request_error');
    assert.equal(await status(messageRequest('claude-opus-5-5', { speed: 'standard', inference_geo: 'global' })), 200);
  });

  it('refuses an oversized body, declared or streamed', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream, { max_request_bytes: 2048 }));
    const big = messageRequest('claude-opus-5-5', { padding: 'x'.repeat(4096) });
    const declared = await postMessage(running, big);
    assert.equal(declared.status, 413);
    assert.equal((JSON.parse(declared.text) as { error: { type: string } }).error.type, 'request_too_large');

    const chunked = await new Promise<{ status: number; text: string } | 'reset'>((resolve) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: running.writerPort,
          method: 'POST',
          path: '/v1/messages',
          headers: { ...WRITER_HEADERS, 'transfer-encoding': 'chunked' },
          agent: false,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') });
          });
        },
      );
      req.on('error', () => {
        resolve('reset');
      });
      req.write(big.slice(0, 1500));
      setTimeout(() => req.end(big.slice(1500)), 20);
    });
    assert.ok(chunked !== 'reset', 'the connection was reset before the answer arrived');
    assert.equal(chunked.status, 413);
    assert.deepEqual(JSON.parse(chunked.text), {
      type: 'error',
      error: { type: 'request_too_large', message: 'The request body is larger than this endpoint accepts.' },
    });
    assert.equal(upstream.requests.length, 0);
    assert.ok(((await usage(running)).requests.refused['body_too_large'] ?? 0) >= 1);
  });

  it('streams events through as they arrive', async () => {
    const whole = fixture('anthropic-stream.sse');
    const split = whole.indexOf('event: content_block_start');
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let upstreamFinished = false;
    upstream.setHandler((_req, res) => {
      sse(res);
      res.write(whole.subarray(0, split));
      void released.then(() => {
        res.end(whole.subarray(split));
        upstreamFinished = true;
      });
    });
    await admin(running, 'POST', '/arm', armBody(upstream));

    const received = await new Promise<{ first: string; all: Buffer; finishedBeforeFirst: boolean }>(
      (resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port: running.writerPort, method: 'POST', path: '/v1/messages', headers: WRITER_HEADERS, agent: false },
          (res) => {
            const chunks: Buffer[] = [];
            let first: string | undefined;
            let finishedBeforeFirst = false;
            res.on('data', (c: Buffer) => {
              chunks.push(c);
              if (first === undefined) {
                first = c.toString('utf8');
                finishedBeforeFirst = upstreamFinished;
                release();
              }
            });
            res.on('end', () => {
              resolve({ first: first ?? '', all: Buffer.concat(chunks), finishedBeforeFirst });
            });
          },
        );
        req.on('error', reject);
        req.end(messageRequest('claude-opus-5-5', { stream: true }));
      },
    );
    assert.equal(received.finishedBeforeFirst, false);
    assert.match(received.first, /message_start/);
    assert.ok(received.all.equals(whole));
    const report = await usage(running);
    assert.equal(report.log[0]?.outcome, 'completed');
    assert.equal(report.log[0]?.tokens?.['output'], 42);
  });

  it('meters totals over several requests of both kinds', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream));
    await postMessage(running);
    await postMessage(running);
    upstream.setHandler((_req, res) => {
      sse(res);
      res.end(fixture('anthropic-stream-cache.sse'));
    });
    await postMessage(running, messageRequest('claude-opus-5-5', { stream: true }));
    upstream.setHandler((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"input_tokens":1234}');
    });
    const counted = await send(running.writerPort, { path: '/v1/messages/count_tokens', headers: WRITER_HEADERS, body: messageRequest() });
    assert.equal(counted.status, 200);

    const report = await usage(running);
    assert.equal(report.requests.forwarded, 4);
    assert.equal(report.requests.unmetered_success_responses, 0);
    assert.deepEqual(report.totals.tokens, {
      input: 2095 * 2 + 10682,
      output: 503 * 2 + 510,
      cache_read: 2051 * 2,
      cache_write_5m: 2000 * 2 + 1000,
      cache_write_1h: 51 * 2 + 2000,
      thinking: 200,
      web_search_requests: 1,
      web_fetch_requests: 0,
    });
    // Two of 0.0292582, plus 10682 x 4 + 510 x 20 + 1000 x 5 + 2000 x 8 per million.
    assert.equal(report.totals.cost_usd, '0.1324444');
    assert.equal(report.models['claude-opus-5-5']?.cost_usd, '0.1324444');
    assert.deepEqual(
      report.log.map((r) => [r.path, r.streamed, r.metered]),
      [
        ['/v1/messages', false, true],
        ['/v1/messages', false, true],
        ['/v1/messages', true, true],
        ['/v1/messages/count_tokens', false, false],
      ],
    );
    assert.ok(report.log[2]?.flags.includes('server_tool_use_reported'));
  });

  it('counts a successful response without usage as unmetered', async () => {
    upstream.setHandler((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"type":"message","content":[]}');
    });
    await admin(running, 'POST', '/arm', armBody(upstream));
    assert.equal((await postMessage(running)).status, 200);
    const report = await usage(running);
    assert.equal(report.requests.unmetered_success_responses, 1);
    assert.deepEqual(report.log[0]?.flags, ['usage_unreadable']);
  });

  it('records a stream cut before its end with what was seen', async () => {
    const whole = fixture('anthropic-stream.sse');
    upstream.setHandler((_req, res) => {
      sse(res);
      res.write(whole.subarray(0, whole.indexOf('event: message_delta')));
      setTimeout(() => res.socket?.destroy(), 20);
    });
    await admin(running, 'POST', '/arm', armBody(upstream));
    await postMessage(running, messageRequest('claude-opus-5-5', { stream: true })).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 50));
    const report = await usage(running);
    assert.equal(report.requests.incomplete_streams, 1);
    assert.equal(report.log[0]?.outcome, 'incomplete');
    assert.ok(report.log[0]?.flags.includes('stream_incomplete'));
    assert.equal(report.log[0]?.tokens?.['input'], 2679);
    assert.equal(report.log[0]?.tokens?.['output'], 3);
  });

  it('stops forwarding at the cost cap and records the overshoot', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream, { caps: { cost_usd: 0.01, requests: 100, max_in_flight: 4 } }));
    assert.equal((await postMessage(running)).status, 200);
    const refused = await postMessage(running);
    assert.equal(refused.status, 402);
    assert.equal(refused.headers['x-should-retry'], 'false');
    const body = JSON.parse(refused.text) as { type: string; error: { type: string; message: string } };
    assert.equal(body.type, 'error');
    assert.equal(body.error.type, 'billing_error');
    assert.match(body.error.message, /budget for this run is used up/);
    for (const word of BANNED) assert.ok(!body.error.message.toLowerCase().includes(word));
    assert.equal(upstream.requests.length, 1);

    const report = await usage(running);
    assert.equal(report.cap.cost_cap_reached, true);
    assert.equal(report.cap.overshoot_usd, '0.0192582');
    assert.equal(report.requests.refused['cost_cap'], 1);
    assert.ok(running.logs.some((l) => l.includes('cost_cap_reached')));
  });

  it('stops forwarding at the request cap', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream, { caps: { cost_usd: 5, requests: 2, max_in_flight: 4 } }));
    assert.equal((await postMessage(running)).status, 200);
    assert.equal((await postMessage(running)).status, 200);
    const third = await postMessage(running);
    assert.equal(third.status, 402);
    assert.equal(upstream.requests.length, 2);
    assert.equal((await usage(running)).cap.request_cap_reached, true);
  });

  it('forgets the key on disarm, stops a stream in flight and refuses from then on', async () => {
    const whole = fixture('anthropic-stream.sse');
    upstream.setHandler((_req, res) => {
      sse(res);
      res.write(whole.subarray(0, whole.indexOf('event: content_block_start')));
    });
    await admin(running, 'POST', '/arm', armBody(upstream));
    assert.equal(running.proxy.keyHeld(), true);
    const streaming = new Promise<string>((resolve) => {
      const req = http.request(
        { host: '127.0.0.1', port: running.writerPort, method: 'POST', path: '/v1/messages', headers: WRITER_HEADERS, agent: false },
        (res) => {
          res.once('data', () => {
            void admin(running, 'POST', '/disarm');
          });
          res.on('error', () => {
            resolve('cut');
          });
          res.on('end', () => {
            resolve('ended');
          });
          res.on('close', () => {
            resolve('cut');
          });
        },
      );
      req.on('error', () => {
        resolve('cut');
      });
      req.end(messageRequest('claude-opus-5-5', { stream: true }));
    });
    assert.equal(await streaming, 'cut');
    assert.equal(running.proxy.keyHeld(), false);
    const seenBefore = upstream.requests.length;

    const after = await postMessage(running);
    assert.equal(after.status, 403);
    await sleep(50);
    assert.equal(upstream.requests.length, seenBefore);
    assert.equal(after.headers['x-should-retry'], 'false');
    assert.equal((await admin(running, 'POST', '/arm', armBody(upstream))).status, 409);
    const report = await usage(running);
    assert.equal(report.state, 'disarmed');
    assert.equal(report.log[0]?.outcome, 'stopped_by_disarm');
    assert.equal(upstream.requests.length, 1);
  });

  it('answers 502 when the upstream cannot be reached', async () => {
    const closed = await new Promise<number>((resolve) => {
      const s = net.createServer();
      s.listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => {
          resolve(p);
        });
      });
    });
    await running.proxy.close();
    running = await startProxy([`127.0.0.1:${String(closed)}`]);
    const dead = { ...upstream, host: `127.0.0.1:${String(closed)}` };
    await admin(running, 'POST', '/arm', armBody(dead));
    const reply = await postMessage(running);
    assert.equal(reply.status, 502);
    assert.equal((JSON.parse(reply.text) as { error: { type: string } }).error.type, 'api_error');
    const report = await usage(running);
    assert.equal(report.requests.upstream_failures, 1);
    assert.equal(report.log[0]?.outcome, 'upstream_failed');
  });

  it('never shows the key in usage output or in anything it logged', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream, { models: { 'claude-opus-5-5': OPUS_PRICES } }));
    await postMessage(running);
    await postMessage(running, messageRequest('claude-fable-5-2'));
    await admin(running, 'POST', '/disarm');
    const reply = await admin(running, 'GET', '/usage');
    assert.ok(!reply.text.includes(REAL_KEY));
    assert.ok(!reply.text.includes(PLACEHOLDER_KEY));
    const health = await admin(running, 'GET', '/healthz');
    assert.ok(!health.text.includes(REAL_KEY));
    assert.ok(running.logs.length > 3);
    assert.ok(!running.logs.join('\n').includes(REAL_KEY));
    assert.ok(!running.logs.join('\n').includes(PLACEHOLDER_KEY));
  });
  // From the review's abort.mjs: the client hangs up after the first chunk.
  it('meters the whole response when the client hangs up before it ends', async () => {
    const json = JSON.stringify({
      id: 'msg_constructed_06',
      type: 'message',
      role: 'assistant',
      model: 'claude-opus-5-5',
      content: [{ type: 'text', text: 'x'.repeat(100000) }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 50000, output_tokens: 32000 },
    });
    let mode: 'json' | 'sse' = 'json';
    upstream.setHandler((_req, res) => {
      if (mode === 'json') {
        res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(json) });
        res.write(json.slice(0, 1000));
        setTimeout(() => res.end(json.slice(1000)), 300);
        return;
      }
      sse(res);
      res.write(
        'event: message_start\ndata: {"type":"message_start","message":{"model":"claude-opus-5-5","usage":{"input_tokens":50000,"output_tokens":1}}}\n\n',
      );
      res.write(
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lots"}}\n\n',
      );
      setTimeout(() => {
        res.end(
          'event: message_delta\ndata: {"type":"message_delta","delta":{},"usage":{"output_tokens":32000}}\n\n' +
            'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        );
      }, 300);
    });
    await admin(running, 'POST', '/arm', armBody(upstream));
    const hangUp = (): Promise<void> =>
      new Promise((resolve) => {
        const req = http.request(
          { host: '127.0.0.1', port: running.writerPort, method: 'POST', path: '/v1/messages', headers: WRITER_HEADERS, agent: false },
          (res) => {
            res.once('data', () => {
              req.destroy();
              resolve();
            });
          },
        );
        req.on('error', () => {
          resolve();
        });
        req.end(messageRequest());
      });
    await hangUp();
    await sleep(500);
    mode = 'sse';
    await hangUp();
    await sleep(500);

    const report = await usage(running);
    assert.deepEqual(
      report.log.map((r) => [r.streamed, r.outcome, r.metered, r.tokens?.['output'], r.cost_usd, r.flags]),
      [
        [false, 'completed', true, 32000, '0.84', ['client_closed']],
        [true, 'completed', true, 32000, '0.84', ['client_closed']],
      ],
    );
    // 50000 x 4 + 32000 x 20 per million tokens, twice.
    assert.equal(report.totals.cost_usd, '1.68');
    assert.equal(report.requests.unmetered_success_responses, 0);
    assert.equal(report.requests.client_closed, 2);
    assert.equal(report.requests.in_flight, 0);
  });

  // From the review's cap.mjs: a hundred requests at once against a one dollar cap.
  it('bounds the overshoot by the in-flight limit when many requests arrive at once', async () => {
    const json = JSON.stringify({ model: 'claude-opus-5-5', usage: { input_tokens: 50000, output_tokens: 32000 } });
    let open = 0;
    let peak = 0;
    upstream.setHandler((_req, res) => {
      open += 1;
      peak = Math.max(peak, open);
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(json);
        open -= 1;
      }, 300);
    });
    await admin(running, 'POST', '/arm', armBody(upstream, { caps: { cost_usd: 1, requests: 1000, max_in_flight: 4 } }));
    const replies = await Promise.all(Array.from({ length: 100 }, () => postMessage(running)));
    const statuses: Record<number, number> = {};
    for (const r of replies) statuses[r.status] = (statuses[r.status] ?? 0) + 1;
    assert.equal(statuses[200], 4);
    assert.equal(statuses[429], 96);
    const limited = replies.find((r) => r.status === 429);
    assert.ok(limited);
    assert.equal(limited.headers['retry-after'], '1');
    assert.equal((JSON.parse(limited.text) as { error: { type: string } }).error.type, 'rate_limit_error');
    assert.ok(peak <= 4);

    const after = await postMessage(running);
    assert.equal(after.status, 402);
    const report = await usage(running);
    // At most max_in_flight responses of 0.84 each past a cap of 1.
    assert.equal(report.totals.cost_usd, '3.36');
    assert.equal(report.cap.overshoot_usd, '2.36');
    assert.ok(Number(report.totals.cost_usd) <= 1 + 4 * 0.84);
    assert.equal(report.requests.refused['too_many_in_flight'], 96);
  });

  it('refuses top-level fields and tool types outside the allow list, recording names and never values', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream));
    const marker = 'value-that-must-not-be-recorded';
    const status = async (extra: Record<string, unknown>): Promise<number> =>
      (await postMessage(running, messageRequest('claude-opus-5-5', extra))).status;

    assert.equal(await status({ mcp_servers: [{ type: 'url', url: `https://${marker}.example/`, name: marker }] }), 400);
    assert.equal(await status({ container: marker }), 400);
    assert.equal(await status({ some_new_field: marker }), 400);
    assert.equal(await status({ fallbacks: 'default' }), 400);
    assert.equal(await status({ service_tier: 'auto' }), 400);
    assert.equal(await status({ service_tier: null }), 400);
    assert.equal(await status({ tools: [{ type: 'web_search_20260209', name: 'web_search' }] }), 400);
    assert.equal(await status({ tools: [{ type: 'code_execution_20260521', name: 'code_execution' }] }), 400);
    assert.equal(await status({ tools: [{ name: 'a', input_schema: { type: 'object' } }, { type: 'web_fetch_20260209', name: 'f' }] }), 400);
    assert.equal(await status({ tools: 'not a list' }), 400);
    assert.equal(upstream.requests.length, 0);

    assert.equal(await status({ service_tier: 'standard_only' }), 200);
    assert.equal(
      await status({
        system: 'You write code.',
        tools: [
          { name: 'read_file', description: 'Reads a file', input_schema: { type: 'object', properties: {} } },
          { type: 'custom', name: 'edit_file', input_schema: { type: 'object' } },
        ],
        tool_choice: { type: 'auto' },
        thinking: { type: 'adaptive' },
        output_config: { effort: 'medium' },
        context_management: { edits: [] },
        metadata: { user_id: 'x' },
        stop_sequences: ['END'],
        stream: false,
      }),
      200,
    );
    assert.equal(upstream.requests.length, 2);

    const report = await usage(running);
    assert.equal(report.requests.refused['field_not_allowed'], 4);
    assert.equal(report.requests.refused['tool_type_not_allowed'], 4);
    assert.equal(report.requests.refused['unpriced_option'], 2);
    assert.equal(report.requests.refused_names['field_not_allowed:mcp_servers'], 1);
    assert.equal(report.requests.refused_names['field_not_allowed:container'], 1);
    assert.equal(report.requests.refused_names['field_not_allowed:some_new_field'], 1);
    assert.equal(report.requests.refused_names['tool_type_not_allowed:web_search_20260209'], 1);
    assert.equal(report.requests.refused_names['unpriced_option:service_tier'], 2);
    assert.ok(running.logs.some((l) => l.includes('"name":"mcp_servers"')));
    assert.ok(!running.logs.join('\n').includes(marker));
    assert.ok(!JSON.stringify(report).includes(marker));
  });

  it('forwards a normal request with an inline image and tool results', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream));
    const body = JSON.stringify({
      model: 'claude-opus-5-5',
      max_tokens: 1024,
      system: [{ type: 'text', text: 'You write code.' }],
      messages: [
        { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_1', name: 'run', input: { cmd: 'ls' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'a.ts' }] }] },
      ],
    });
    const reply = await postMessage(running, body);
    assert.equal(reply.status, 200);
    assert.equal(upstream.requests[0]?.body.toString('utf8'), body);
  });

  it('refuses content that would make the provider fetch or hold something, naming only types', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream));
    const marker = 'value-that-must-not-be-recorded';
    const withContent = (content: unknown): string =>
      messageRequest('claude-opus-5-5', { messages: [{ role: 'user', content }] });
    const cases: [unknown, string][] = [
      [[{ type: 'image', source: { type: 'url', url: `https://${marker}.invalid/?q=${marker}` } }], 'image:url'],
      [[{ type: 'document', source: { type: 'url', url: `https://${marker}.invalid/a.pdf` } }], 'document:url'],
      [[{ type: 'document', source: { type: 'file', file_id: marker } }], 'document:file'],
      [
        [{ type: 'tool_result', tool_use_id: 't', content: [{ type: 'image', source: { type: 'url', url: `https://${marker}.invalid/` } }] }],
        'image:url',
      ],
      [[{ type: 'block_from_the_future', text: marker }], 'block_from_the_future'],
    ];
    for (const [content, name] of cases) {
      const reply = await postMessage(running, withContent(content));
      assert.equal(reply.status, 400, name);
      assert.equal((JSON.parse(reply.text) as { error: { type: string } }).error.type, 'invalid_request_error');
      assert.ok(running.logs.some((l) => l.includes(`"name":"${name}"`)), name);
    }
    assert.equal(upstream.requests.length, 0);
    const report = await usage(running);
    assert.equal(report.requests.refused['content_not_allowed'], 5);
    assert.equal(report.requests.refused_names['content_not_allowed:image:url'], 2);
    assert.ok(!running.logs.join('\n').includes(marker));
    assert.ok(!JSON.stringify(report).includes(marker));
  });

  it('refuses a deeply nested body before parsing it', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream));
    const depth = 200_000;
    const deep = `{"model":"claude-opus-5-5","max_tokens":1,"messages":[{"role":"assistant","content":[{"type":"tool_use","id":"t","name":"n","input":${'['.repeat(depth)}${']'.repeat(depth)}}]}]}`;
    const reply = await postMessage(running, deep);
    assert.equal(reply.status, 400);
    assert.equal(upstream.requests.length, 0);
    const report = await usage(running);
    assert.equal(report.requests.refused_names['body_too_complex:nesting'], 1);
  });

  it('sends upstream only the value it checked when a nested key is repeated', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream));
    // JSON.parse keeps the last of a repeated key. A parser that kept the first
    // would see a server tool if these bytes were forwarded as they came.
    const body =
      '{"model":"claude-opus-5-5","max_tokens":1,"messages":[{"role":"user","content":"x"}],' +
      '"tools":[{"type":"web_search_20260209","name":"web_search","input_schema":{"type":"object"},"type":"custom"}]}';
    const reply = await postMessage(running, body);
    assert.equal(reply.status, 200);
    const seen = upstream.requests[0];
    assert.ok(seen);
    const text = seen.body.toString('utf8');
    assert.ok(!text.includes('web_search_20260209'));
    assert.equal(text.match(/"type":"custom"/g)?.length, 1);
    assert.deepEqual((JSON.parse(text) as { tools: unknown[] }).tools, [
      { type: 'custom', name: 'web_search', input_schema: { type: 'object' } },
    ]);
    assert.equal(seen.headers['content-length'], String(seen.body.length));

    // The same holds at the top level, escaped key names included.
    const top = await postMessage(running, '{"model":"claude-fable-5-2","mod\\u0065l":"claude-opus-5-5","max_tokens":1,"messages":[]}');
    assert.equal(top.status, 200);
    assert.equal(upstream.requests[1]?.body.toString('utf8'), '{"model":"claude-opus-5-5","max_tokens":1,"messages":[]}');
  });

  it('refuses a beta that is not listed and rebuilds the header from listed ones', async () => {
    await admin(
      running,
      'POST',
      '/arm',
      armBody(upstream, { allowed_betas: ['interleaved-thinking-2025-05-14', 'context-1m-2025-08-07'] }),
    );
    const unlisted = await postMessage(running, messageRequest(), { ...WRITER_HEADERS, 'anthropic-beta': 'interleaved-thinking-2025-05-14,mcp-client-2025-11-20' });
    assert.equal(unlisted.status, 400);
    // A second header line is read with the first, so it cannot slip a value past.
    const hidden = await postMessage(running, messageRequest(), {
      ...WRITER_HEADERS,
      'anthropic-beta': ['interleaved-thinking-2025-05-14', 'files-api-2025-04-14'],
    });
    assert.equal(hidden.status, 400);
    assert.equal(upstream.requests.length, 0);

    const both = await postMessage(running, messageRequest(), {
      ...WRITER_HEADERS,
      'anthropic-beta': ['interleaved-thinking-2025-05-14', ' context-1m-2025-08-07 , interleaved-thinking-2025-05-14'],
    });
    assert.equal(both.status, 200);
    assert.equal(upstream.requests[0]?.headers['anthropic-beta'], 'interleaved-thinking-2025-05-14,context-1m-2025-08-07');

    const report = await usage(running);
    assert.equal(report.requests.refused_names['beta_not_allowed:mcp-client-2025-11-20'], 1);
    assert.equal(report.requests.refused_names['beta_not_allowed:files-api-2025-04-14'], 1);
  });

  it('refuses every beta when none is listed', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream));
    const reply = await postMessage(running, messageRequest(), { ...WRITER_HEADERS, 'anthropic-beta': 'interleaved-thinking-2025-05-14' });
    assert.equal(reply.status, 400);
    assert.equal(upstream.requests.length, 0);
  });

  it('forwards every captured Agent SDK request, with the SDK system line removed', async () => {
    const sdkLine = "You are a Claude agent, built on Anthropic's Claude Agent SDK.";
    const captured = fixture('agent-sdk-requests.jsonl')
      .toString('utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { url: string; headers: Record<string, string>; body: Record<string, unknown> });
    const betas = captured[0]?.headers['anthropic-beta']?.split(',') ?? [];
    await admin(running, 'POST', '/arm', armBody(upstream, { allowed_betas: betas, drop_system_blocks: [sdkLine] }));
    for (const request of captured) {
      const reply = await send(running.writerPort, {
        path: request.url,
        headers: { ...request.headers, 'x-api-key': PLACEHOLDER_KEY },
        body: JSON.stringify(request.body),
      });
      assert.equal(reply.status, 200, reply.text);
    }
    assert.equal(upstream.requests.length, captured.length);
    captured.forEach((request, i) => {
      const seen = upstream.requests[i];
      assert.ok(seen);
      const sent = JSON.parse(seen.body.toString('utf8')) as Record<string, unknown>;
      const system = request.body['system'] as { text: string }[];
      // Everything else reaches upstream as the SDK sent it.
      assert.deepEqual(sent, { ...request.body, system: system.filter((b) => b.text !== sdkLine) });
      assert.equal((sent['system'] as unknown[]).length, system.length - 1);
      assert.ok(!seen.body.toString('utf8').includes(sdkLine));
    });
    const report = await usage(running);
    assert.deepEqual(
      report.log.map((r) => r.system_blocks_dropped),
      captured.map(() => 1),
    );
    assert.ok(!JSON.stringify(report).includes('Claude Agent SDK'));
    assert.ok(!running.logs.join('\n').includes('Claude Agent SDK'));
  });

  it('refuses a body of very many tiny values quickly, before parsing it', async () => {
    await admin(running, 'POST', '/arm', armBody(upstream));
    // About 15 MiB of empty objects inside metadata, under the default size limit.
    const hostile = `{"model":"claude-opus-5-5","max_tokens":1,"messages":[],"metadata":{"x":[${'{},'.repeat(5_000_000)}{}]}}`;
    const started = performance.now();
    const reply = await postMessage(running, hostile);
    const elapsed = performance.now() - started;
    assert.equal(reply.status, 400);
    // Parsing a body of this shape took seconds in review. The scan takes a small part of that.
    assert.ok(elapsed < 3_000, `took ${String(Math.round(elapsed))} ms`);
    assert.equal(upstream.requests.length, 0);
    const report = await usage(running);
    assert.equal(report.requests.refused_names['body_too_complex:structural_tokens'], 1);
  });

  it('passes back only the allowed response headers', async () => {
    upstream.setHandler((_req, res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'request-id': 'req_constructed_01',
        'anthropic-organization-id': 'org-constructed',
        'anthropic-ratelimit-requests-remaining': '49',
        'retry-after': '3',
        'x-should-retry': 'false',
        'set-cookie': 'a=b',
        server: 'upstream-server',
        'cf-ray': 'abc',
      });
      res.end(fixture('anthropic-message.json'));
    });
    await admin(running, 'POST', '/arm', armBody(upstream));
    const reply = await postMessage(running);
    assert.equal(reply.status, 200);
    assert.equal(reply.headers['request-id'], 'req_constructed_01');
    assert.equal(reply.headers['anthropic-ratelimit-requests-remaining'], '49');
    assert.equal(reply.headers['retry-after'], '3');
    assert.equal(reply.headers['x-should-retry'], 'false');
    assert.equal(reply.headers['content-type'], 'application/json');
    assert.equal(reply.headers['anthropic-organization-id'], undefined);
    assert.equal(reply.headers['set-cookie'], undefined);
    assert.equal(reply.headers['server'], undefined);
    assert.equal(reply.headers['cf-ray'], undefined);
  });
});

describe('the factory without the insecure option', () => {
  it('refuses to arm against a plain http upstream', async () => {
    const upstream = await startFakeUpstream();
    const running = await startProxy([upstream.host], false);
    try {
      const reply = await admin(running, 'POST', '/arm', armBody(upstream));
      assert.equal(reply.status, 400);
      assert.match(reply.text, /https/);
    } finally {
      await running.proxy.close();
      await upstream.close();
    }
  });
});
