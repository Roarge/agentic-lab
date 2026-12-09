// POST /stream-recordings: one real stream recorded through a proxy, under a
// reservation of the kind run (D-140). Docker, the proxy's admin listener and
// the ledger are stood in for, so the tests see what the runner asks of each.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';

import { loadConfig } from '../src/config.js';
import type { Docker } from '../src/docker.js';
import type { ReservationAnswer, Reservations } from '../src/reservation.js';
import { Runner, RunnerError } from '../src/runner.js';
import { STREAM_CLIENT_SCRIPT, streamClientSpec } from '../src/sandbox.js';
import { Secret } from '../src/secret.js';
import { Store } from '../src/store.js';
import { parseStreamRecordingRequest, ValidationError, type StreamRecordingRequest } from '../src/validate.js';
import { TEST_PRICES, testTable } from './table.js';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const KEY = 'k'.repeat(24);
const HOSTS = new Set(['api.anthropic.com', 'api.fireworks.ai']);
const SSE = Buffer.from('event: message_stop\ndata: {"type":"message_stop"}\n\n');

class FakeDocker implements Docker {
  readonly calls: string[] = [];
  readonly creates: { name: string; spec: Record<string, unknown> }[] = [];
  request(method: string, p: string, body?: unknown): Promise<{ status: number; body: Buffer }> {
    this.calls.push(`${method} ${p}`);
    const answer = (status: number, json: unknown = {}): Promise<{ status: number; body: Buffer }> => Promise.resolve({ status, body: Buffer.from(JSON.stringify(json)) });
    if (method === 'POST' && p === '/networks/create') return answer(201, { Id: 'n' });
    if (method === 'GET' && p === '/networks/lab-out') {
      return answer(200, { Name: 'lab-out', IPAM: { Config: [{ Subnet: '127.0.0.0/24', IPRange: '127.0.0.0/25', Gateway: '127.0.0.1' }] }, Containers: {} });
    }
    if (method === 'GET' && p.startsWith('/networks/')) {
      return answer(200, { Name: p.slice('/networks/'.length), IPAM: { Config: [] }, Containers: null, Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' } });
    }
    if (method === 'POST' && p.startsWith('/containers/create?')) {
      this.creates.push({ name: decodeURIComponent(p.slice(p.indexOf('name=') + 5)), spec: body as Record<string, unknown> });
      return answer(201, { Id: 'c' });
    }
    if (method === 'POST' && p.endsWith('/start')) return answer(204);
    if (method === 'POST' && p.includes('/wait')) return answer(200, { StatusCode: 0 });
    if (method === 'DELETE') return answer(204);
    return answer(500, { message: 'not in this test' });
  }
}

function fakeProxyAdmin(): { asked: { method: string; path: string; body: unknown }[]; restore: () => void } {
  const real = globalThis.fetch;
  const asked: { method: string; path: string; body: unknown }[] = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.port !== '8081') return real(input, init);
    const method = init?.method ?? 'GET';
    asked.push({ method, path: url.pathname, body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null });
    if (url.pathname === '/healthz') return Response.json({ status: 'ok', state: 'unarmed' });
    if (url.pathname === '/arm') return Response.json({ state: 'armed' });
    if (url.pathname === '/recording' && method === 'POST') return Response.json({ state: 'armed', responses: 1 });
    if (url.pathname === '/recording') {
      return Response.json({ responses: [{ path: '/v1/messages', model: 'claude-haiku-5-5', status: 200, content_type: 'text/event-stream', bytes: SSE.length, truncated: false, complete: true, body_base64: SSE.toString('base64') }], left: 0 });
    }
    if (url.pathname === '/usage') return Response.json({ state: 'armed', totals: { cost_usd: '0.000123', tokens: { input: 12, output: 9 } } });
    if (url.pathname === '/disarm') return Response.json({ state: 'disarmed' });
    return Response.json({ error: 'not in this test' }, { status: 404 });
  };
  return {
    asked,
    restore: () => {
      globalThis.fetch = real;
    },
  };
}

class FakeLedger implements Reservations {
  constructor(readonly answer: ReservationAnswer) {}
  read(): Promise<ReservationAnswer> {
    return Promise.resolve(this.answer);
  }
}

const HELD: ReservationAnswer = { kind: 'reserved', provider: 'anthropic', nano: 50_000_000n, forRun: true };

async function setup(answer: ReservationAnswer = HELD): Promise<{ runner: Runner; docker: FakeDocker }> {
  const data = mkdtempSync(path.join(tmpdir(), 'runner-record-'));
  dirs.push(data);
  const config = loadConfig({
    RUNNER_BIND: '127.0.0.1',
    RUNNER_DATA_DIR: data,
    RUNNER_DATA_VOLUME: 'unused',
    RUNNER_OUT_NETWORK: 'lab-out',
    RUNNER_HARNESS_IMAGE: 'unused',
    RUNNER_EGRESS_IMAGE: 'egress-image',
    RUNNER_NPM_IMAGE: 'unused',
    RUNNER_VERIFY_IMAGE: 'verify-image',
  });
  const store = new Store(data);
  await store.load();
  const docker = new FakeDocker();
  return { runner: new Runner(config, docker, store, () => undefined, testTable(), new FakeLedger(answer)), docker };
}

const request = (over: Record<string, unknown> = {}): StreamRecordingRequest =>
  parseStreamRecordingRequest({ reservation_ref: 'rec-1', upstream: 'https://api.anthropic.com', auth_header: 'x-api-key', model: 'claude-haiku-5-5', prompt: 'Say hello in three words.', max_tokens: 32, ...over }, HOSTS);

describe('recordStream', () => {
  let admin: ReturnType<typeof fakeProxyAdmin> | undefined;
  afterEach(() => {
    admin?.restore();
    admin = undefined;
  });

  it('arms the proxy for one request at the table\'s prices under the amount held, asks it to record, sends one message through a client without the key, and gives the recording', async () => {
    admin = fakeProxyAdmin();
    const s = await setup();
    const key = new Secret(KEY);
    const answer = await s.runner.recordStream(request(), key);
    assert.throws(() => key.reveal(), /forgotten/);
    const arm = admin.asked.find((a) => a.path === '/arm')?.body as Record<string, unknown>;
    assert.deepEqual(arm['models'], { 'claude-haiku-5-5': TEST_PRICES });
    assert.deepEqual(arm['caps'], { cost_usd: 0.05, requests: 1, max_in_flight: 1 });
    assert.deepEqual(arm['allowed_betas'], []);
    // The recording is asked for after arming and before the client is made, and read before disarm.
    const order = admin.asked.map((a) => `${a.method} ${a.path}`);
    assert.ok(order.indexOf('POST /arm') < order.indexOf('POST /recording'));
    assert.ok(order.indexOf('GET /recording') < order.indexOf('POST /disarm'));
    assert.deepEqual(admin.asked.find((a) => a.method === 'POST' && a.path === '/recording')?.body, { responses: 1 });
    // Two containers: the proxy and the client, which runs the fixed script with the body and nothing of the key.
    assert.deepEqual(s.docker.creates.map((c) => c.name.replace(/s[0-9a-f]{16}/, 'ID')), ['sandbox-run-ID-proxy', 'sandbox-run-ID-client']);
    const client = s.docker.creates[1]?.spec as { Image: string; Env: string[]; Cmd: string[]; HostConfig: { NetworkMode: string; ReadonlyRootfs: boolean; CapDrop: string[] } };
    assert.equal(client.Image, 'verify-image');
    assert.ok(client.HostConfig.NetworkMode.endsWith('-net'));
    assert.equal(client.HostConfig.ReadonlyRootfs, true);
    assert.deepEqual(client.HostConfig.CapDrop, ['ALL']);
    assert.ok(!JSON.stringify(client).includes(KEY));
    assert.deepEqual(JSON.parse((client.Env[0] ?? '').slice('BODY='.length)), { model: 'claude-haiku-5-5', max_tokens: 32, stream: true, messages: [{ role: 'user', content: 'Say hello in three words.' }] });
    // What comes back.
    assert.equal(answer['cost_usd'], '0.000123');
    assert.equal(answer['client_exit'], 0);
    assert.equal((answer['recording'] as { body_base64: string }).body_base64, SSE.toString('base64'));
    assert.ok(!JSON.stringify(answer).includes(KEY));
    // Everything made is removed again.
    assert.equal(s.docker.calls.filter((c) => c.startsWith('DELETE /containers/')).length, 2);
    assert.ok(s.docker.calls.some((c) => c.startsWith('DELETE /networks/')));
  });

  it('refuses a reservation that is not a run\'s, one for another provider, and a ref used before, sending nothing', async () => {
    admin = fakeProxyAdmin();
    for (const [answer, code] of [
      [{ ...HELD, forRun: false }, 'reservation_not_for_a_run'],
      [{ ...HELD, provider: 'fireworks' }, 'reservation_other_provider'],
      [{ kind: 'closed', provider: 'anthropic', state: 'settled' }, 'reservation_closed'],
    ] as [ReservationAnswer, string][]) {
      const s = await setup(answer);
      await assert.rejects(s.runner.recordStream(request(), new Secret(KEY)), (err: unknown) => err instanceof RunnerError && err.code === code);
      assert.equal(s.docker.calls.length, 0);
    }
    const s = await setup();
    await s.runner.recordStream(request(), new Secret(KEY));
    await assert.rejects(s.runner.recordStream(request(), new Secret(KEY)), (err: unknown) => err instanceof RunnerError && err.code === 'reservation_used');
  });

  it('refuses a model the table lacks at the host', async () => {
    const s = await setup();
    await assert.rejects(s.runner.recordStream(request({ model: 'claude-opus-5-5' }), new Secret(KEY)), (err: unknown) => err instanceof RunnerError && err.code === 'model_not_in_table');
  });

  it('says nothing was sent when the proxy does not start, and removes what was made', async () => {
    const s = await setup();
    s.docker.request = (method: string, p: string) => {
      s.docker.calls.push(`${method} ${p}`);
      if (method === 'POST' && p === '/networks/create') return Promise.resolve({ status: 201, body: Buffer.from('{"Id":"n"}') });
      if (method === 'GET' && p.startsWith('/networks/n')) return Promise.resolve({ status: 200, body: Buffer.from('{"Name":"n","IPAM":{"Config":[]},"Options":{"com.docker.network.bridge.gateway_mode_ipv4":"isolated"}}') });
      if (method === 'DELETE') return Promise.resolve({ status: 204, body: Buffer.from('') });
      return Promise.resolve({ status: 500, body: Buffer.from('{"message":"no"}') });
    };
    await assert.rejects(s.runner.recordStream(request(), new Secret(KEY)), (err: unknown) => err instanceof RunnerError && err.code === 'recording_not_started');
    assert.ok(s.docker.calls.some((c) => c.startsWith('DELETE /networks/')));
  });
});

describe('the request and the client', () => {
  it('takes a short prompt on one line and at most 64 tokens out, and nothing else', () => {
    assert.throws(() => request({ prompt: 'two\nlines' }), ValidationError);
    assert.throws(() => request({ prompt: 'x'.repeat(201) }), ValidationError);
    assert.throws(() => request({ max_tokens: 65 }), ValidationError);
    assert.throws(() => request({ system: 'more' }), ValidationError);
    assert.throws(() => request({ upstream: 'https://elsewhere.invalid' }), ValidationError);
  });

  it('sends to the proxy on the run network only, with no key header', () => {
    assert.match(STREAM_CLIENT_SCRIPT, /http:\/\/api-proxy:8080\/v1\/messages/);
    assert.ok(!/x-api-key|authorization/i.test(STREAM_CLIENT_SCRIPT));
    const spec = streamClientSpec({ image: 'i', instance: 'x', run: 'r', network: 'n', body: '{}' });
    assert.equal(spec.NetworkingConfig, undefined);
    assert.equal(spec.HostConfig.Mounts, undefined);
  });
});
