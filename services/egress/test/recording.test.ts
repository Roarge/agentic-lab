// The recording arm (D-140): off until the admin listener asks, then the next
// N responses are kept as their bytes came, with the content type as their
// only header, and read once.

import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';

import { MAX_RECORDED_BYTES, MAX_RECORDED_TOTAL_BYTES } from '../src/server.js';
import { admin, armBody, fixture, messageRequest, REAL_KEY, send, startFakeUpstream, startProxy, WRITER_HEADERS, type FakeUpstream, type RunningProxy } from './helpers.js';

interface Recording {
  responses: { path: string; model: string; status: number | null; content_type: string | null; bytes: number; truncated: boolean; complete: boolean; body_base64: string }[];
  left: number;
}

async function read(running: RunningProxy): Promise<Recording> {
  const reply = await admin(running, 'GET', '/recording');
  assert.equal(reply.status, 200, reply.text);
  return JSON.parse(reply.text) as Recording;
}

describe('the recording arm', () => {
  let upstream: FakeUpstream;
  let running: RunningProxy;
  const stream = fixture('anthropic-stream.sse');

  before(async () => {
    upstream = await startFakeUpstream((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'request-id': 'req_kept_out', 'set-cookie': 'organisation=kept-out' });
      // In two pieces, split inside a multi-byte character, as a stream may come.
      const cut = stream.indexOf(Buffer.from('✓')) + 1;
      res.write(stream.subarray(0, cut));
      setTimeout(() => res.end(stream.subarray(cut)), 5);
    });
  });
  after(async () => {
    await upstream.close();
  });
  afterEach(async () => {
    await running.proxy.close();
  });

  const post = (): ReturnType<typeof send> => send(running.writerPort, { path: '/v1/messages', headers: WRITER_HEADERS, body: messageRequest('claude-opus-5-5', { stream: true }) });

  it('keeps nothing until it is asked', async () => {
    running = await startProxy([upstream.host]);
    assert.equal((await admin(running, 'POST', '/arm', armBody(upstream))).status, 200);
    assert.equal((await post()).status, 200);
    assert.deepEqual(await read(running), { responses: [], left: 0 });
  });

  it('keeps the bytes of the next N responses as they came, with the content type and no other header, and gives them once', async () => {
    running = await startProxy([upstream.host]);
    assert.equal((await admin(running, 'POST', '/arm', armBody(upstream))).status, 200);
    const armed = await admin(running, 'POST', '/recording', { responses: 2 });
    assert.equal(armed.status, 200, armed.text);
    const first = await post();
    await post();
    await post();
    const got = await read(running);
    assert.equal(got.responses.length, 2);
    assert.equal(got.left, 0);
    for (const r of got.responses) {
      assert.deepEqual(Object.keys(r).sort(), ['body_base64', 'bytes', 'complete', 'content_type', 'model', 'path', 'status', 'truncated']);
      assert.equal(r.status, 200);
      assert.equal(r.content_type, 'text/event-stream');
      assert.equal(r.path, '/v1/messages');
      assert.equal(r.model, 'claude-opus-5-5');
      assert.equal(r.complete, true);
      assert.equal(r.truncated, false);
      assert.ok(Buffer.from(r.body_base64, 'base64').equals(stream));
      assert.ok(Buffer.from(r.body_base64, 'base64').equals(first.body));
    }
    const text = JSON.stringify(got);
    for (const kept of ['req_kept_out', 'organisation', REAL_KEY, 'Hei, blåbær']) assert.ok(!text.includes(kept), kept);
    // Read once: the second read is empty.
    assert.deepEqual(await read(running), { responses: [], left: 0 });
    assert.ok(!running.logs.join('\n').includes(REAL_KEY));
  });

  it('may be asked before the proxy is armed, and keeps a response that is not a success with its status', async () => {
    running = await startProxy([upstream.host]);
    assert.equal((await admin(running, 'POST', '/recording', { responses: 1 })).status, 200);
    upstream.setHandler((_req, res) => {
      res.writeHead(529, { 'content-type': 'application/json' });
      res.end('{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}');
    });
    assert.equal((await admin(running, 'POST', '/arm', armBody(upstream))).status, 200);
    await post();
    const got = await read(running);
    assert.equal(got.responses[0]?.status, 529);
    assert.equal(got.responses[0]?.content_type, 'application/json');
  });

  it('cuts a response at its limit and says so', async () => {
    running = await startProxy([upstream.host]);
    upstream.setHandler((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(Buffer.alloc(MAX_RECORDED_BYTES + 10, 0x20));
    });
    assert.equal((await admin(running, 'POST', '/arm', armBody(upstream))).status, 200);
    assert.equal((await admin(running, 'POST', '/recording', { responses: 1 })).status, 200);
    await post();
    const got = await read(running);
    assert.equal(got.responses[0]?.bytes, MAX_RECORDED_BYTES);
    assert.equal(got.responses[0]?.truncated, true);
  });

  it('keeps no more than its total across the responses not yet read', async () => {
    running = await startProxy([upstream.host]);
    upstream.setHandler((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(Buffer.alloc(MAX_RECORDED_BYTES, 0x20));
    });
    assert.equal((await admin(running, 'POST', '/arm', armBody(upstream, { caps: { cost_usd: 1, requests: 10, max_in_flight: 1 } }))).status, 200);
    assert.equal((await admin(running, 'POST', '/recording', { responses: 5 })).status, 200);
    for (let i = 0; i < 5; i++) await post();
    const got = await read(running);
    assert.equal(got.responses.length, 5);
    assert.equal(got.responses.reduce((sum, r) => sum + r.bytes, 0), MAX_RECORDED_TOTAL_BYTES);
    assert.equal(got.responses[4]?.truncated, true);
  });

  it('forgets what it kept on disarm', async () => {
    running = await startProxy([upstream.host]);
    assert.equal((await admin(running, 'POST', '/arm', armBody(upstream))).status, 200);
    assert.equal((await admin(running, 'POST', '/recording', { responses: 2 })).status, 200);
    await post();
    assert.equal((await admin(running, 'POST', '/disarm')).status, 200);
    assert.deepEqual(await read(running), { responses: [], left: 0 });
  });

  it('stops recording when its time is up', async () => {
    running = await startProxy([upstream.host]);
    assert.equal((await admin(running, 'POST', '/arm', armBody(upstream))).status, 200);
    assert.equal((await admin(running, 'POST', '/recording', { responses: 1, seconds: 1 })).status, 200);
    await new Promise((r) => setTimeout(r, 1100));
    await post();
    assert.deepEqual(await read(running), { responses: [], left: 0 });
  });

  it('refuses a count outside 1 to 8, another field, and a disarmed proxy, and is behind the admin token', async () => {
    running = await startProxy([upstream.host]);
    for (const body of [{ responses: 0 }, { responses: 9 }, { responses: 1.5 }, { responses: '1' }, { responses: 1, keep_headers: true }, { responses: 1, seconds: 0 }, { responses: 1, seconds: 601 }, [1]]) {
      assert.equal((await admin(running, 'POST', '/recording', body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await admin(running, 'POST', '/recording', { responses: 1 }, 'wrong-token-wrong-token-wrong-token')).status, 401);
    assert.equal((await admin(running, 'GET', '/recording', undefined, null)).status, 401);
    assert.equal((await admin(running, 'POST', '/disarm')).status, 200);
    assert.equal((await admin(running, 'POST', '/recording', { responses: 1 })).status, 409);
  });

  it('is not reachable from the writer listener', async () => {
    running = await startProxy([upstream.host]);
    assert.equal((await admin(running, 'POST', '/arm', armBody(upstream))).status, 200);
    const asWriter = await send(running.writerPort, { method: 'POST', path: '/recording', headers: WRITER_HEADERS, body: '{"responses":1}' });
    assert.equal(asWriter.status, 404);
    const reading = await send(running.writerPort, { method: 'GET', path: '/recording', headers: WRITER_HEADERS });
    assert.equal(reading.status, 404);
  });
});
