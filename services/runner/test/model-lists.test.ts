// POST /model-lists: a provider's list of models, read through a proxy that
// the runner starts for it alone and never arms (D-144). Docker and the
// proxy's admin listener are stood in for, so the tests see what the runner
// asks of each and what it gives back.

import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';

import { loadConfig } from '../src/config.js';
import type { Docker } from '../src/docker.js';
import type { Reservations } from '../src/reservation.js';
import { Runner, RunnerError } from '../src/runner.js';
import { Secret } from '../src/secret.js';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';
import { parseModelListRequest, ValidationError } from '../src/validate.js';
import { tableJson, testTable } from './table.js';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const KEY = 'k'.repeat(24);

class FakeDocker implements Docker {
  readonly calls: string[] = [];
  readonly creates: Record<string, unknown>[] = [];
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
      this.creates.push(body as Record<string, unknown>);
      return answer(201, { Id: 'c' });
    }
    if (method === 'POST' && p.endsWith('/start')) return answer(204);
    if (method === 'DELETE') return answer(204);
    return answer(500, { message: 'not in this test' });
  }
}

/** Stands in for the admin listener of the proxy: healthy, and an answer to POST /models given by the test. */
function fakeProxyAdmin(models: { status: number; json: unknown }): { asked: { path: string; body: unknown }[]; restore: () => void } {
  const real = globalThis.fetch;
  const asked: { path: string; body: unknown }[] = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.port !== '8081') return real(input, init);
    asked.push({ path: url.pathname, body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null });
    if (url.pathname === '/healthz') return Response.json({ status: 'ok', state: 'unarmed' });
    if (url.pathname === '/models') return Response.json(models.json, { status: models.status });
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

const noLedger: Reservations = { read: () => Promise.reject(new Error('a list asks the ledger nothing')) };

async function setup(table = testTable()): Promise<{ runner: Runner; docker: FakeDocker; logs: unknown[] }> {
  const data = mkdtempSync(path.join(tmpdir(), 'runner-lists-'));
  dirs.push(data);
  const config = loadConfig({
    RUNNER_BIND: '127.0.0.1',
    RUNNER_DATA_DIR: data,
    RUNNER_DATA_VOLUME: 'unused',
    RUNNER_OUT_NETWORK: 'lab-out',
    RUNNER_HARNESS_IMAGE: 'unused',
    RUNNER_EGRESS_IMAGE: 'egress-image',
    RUNNER_NPM_IMAGE: 'unused',
  });
  const store = new Store(data);
  await store.load();
  const docker = new FakeDocker();
  const logs: unknown[] = [];
  return { runner: new Runner(config, docker, store, (event, fields) => logs.push({ event, ...fields }), table, noLedger), docker, logs };
}

describe('listModels', () => {
  let admin: ReturnType<typeof fakeProxyAdmin> | undefined;
  afterEach(() => {
    admin?.restore();
    admin = undefined;
  });

  it('starts a proxy for the provider\'s host, asks it for the list with the key, and removes it again', async () => {
    admin = fakeProxyAdmin({ status: 200, json: { format: 'fireworks', ids: ['accounts/fireworks/models/kimi-k3'], pages: 1, dropped: 0 } });
    const s = await setup();
    const key = new Secret(KEY);
    const answer = await s.runner.listModels({ provider: 'fireworks' }, key);
    assert.deepEqual(answer, { provider: 'fireworks', ids: ['accounts/fireworks/models/kimi-k3'], pages: 1, dropped: 0 });
    // The proxy's origin is the provider's host, without the path the runs use.
    const models = admin.asked.find((a) => a.path === '/models');
    assert.deepEqual(models?.body, { format: 'fireworks', upstream: 'https://api.fireworks.ai', key: KEY });
    assert.ok(!admin.asked.some((a) => a.path === '/arm'));
    assert.throws(() => key.reveal(), /forgotten/);
    // Only the proxy is created, allowed the provider's host alone, and it and its network are removed.
    assert.equal(s.docker.creates.length, 1);
    const env = (s.docker.creates[0] as { Env: string[] }).Env;
    assert.ok(env.includes('ALLOWED_UPSTREAM_HOSTS=api.fireworks.ai'), JSON.stringify(env));
    assert.ok(s.docker.calls.some((c) => /^DELETE \/containers\/sandbox-run-m[0-9a-f]{16}-proxy\?/.test(c)));
    assert.ok(s.docker.calls.some((c) => /^DELETE \/networks\//.test(c)));
    assert.ok(admin.asked.some((a) => a.path === '/disarm'));
    assert.ok(!JSON.stringify(s.logs).includes(KEY));
  });

  it('gives the proxy\'s reason and the provider\'s status when the list could not be read', async () => {
    admin = fakeProxyAdmin({ status: 502, json: { format: 'anthropic', error: 'provider_status', status: 401 } });
    const s = await setup();
    await assert.rejects(s.runner.listModels({ provider: 'anthropic' }, new Secret(KEY)), (err: unknown) => {
      assert.ok(err instanceof RunnerError);
      assert.equal(err.status, 502);
      assert.equal(err.code, 'list_not_read');
      assert.match(err.message, /provider_status \(the provider answered 401\)/);
      return true;
    });
    assert.ok(s.docker.calls.some((c) => /^DELETE \/containers\/sandbox-run-m[0-9a-f]{16}-proxy\?/.test(c)));
  });

  it('does not pass on an answer whose ids are not model ids, or a reason in other words', async () => {
    admin = fakeProxyAdmin({ status: 200, json: { ids: ['a model\nwith a line break'] } });
    let s = await setup();
    await assert.rejects(s.runner.listModels({ provider: 'anthropic' }, new Secret(KEY)), /answer_200/);
    admin.restore();
    admin = fakeProxyAdmin({ status: 502, json: { error: 'Some words a provider wrote' } });
    s = await setup();
    await assert.rejects(s.runner.listModels({ provider: 'anthropic' }, new Secret(KEY)), (err: unknown) => err instanceof RunnerError && !err.message.includes('Some words'));
  });

  it('refuses a provider the table serves from no allowed host, and forgets the key', async () => {
    const json = tableJson();
    delete json.models['kimi-k3'];
    const s = await setup(testTable(json, new Map([['api.anthropic.com', 'anthropic']])));
    const key = new Secret(KEY);
    await assert.rejects(s.runner.listModels({ provider: 'fireworks' }, key), (err: unknown) => err instanceof RunnerError && err.code === 'provider_not_served');
    assert.throws(() => key.reveal(), /forgotten/);
    assert.equal(s.docker.calls.length, 0);
  });

  it('answers 503 when the proxy does not start, and still removes what was made', async () => {
    const s = await setup();
    s.docker.request = (method: string, p: string) => {
      s.docker.calls.push(`${method} ${p}`);
      if (method === 'POST' && p === '/networks/create') return Promise.resolve({ status: 201, body: Buffer.from('{"Id":"n"}') });
      if (method === 'GET' && p.startsWith('/networks/n')) return Promise.resolve({ status: 200, body: Buffer.from('{"Name":"n","IPAM":{"Config":[]},"Options":{"com.docker.network.bridge.gateway_mode_ipv4":"isolated"}}') });
      if (method === 'DELETE') return Promise.resolve({ status: 204, body: Buffer.from('') });
      return Promise.resolve({ status: 500, body: Buffer.from('{"message":"no"}') });
    };
    await assert.rejects(s.runner.listModels({ provider: 'anthropic' }, new Secret(KEY)), (err: unknown) => err instanceof RunnerError && err.status === 503 && err.code === 'list_proxy_failed');
    assert.ok(s.docker.calls.some((c) => /^DELETE \/networks\//.test(c)));
  });
});

describe('POST /model-lists', () => {
  it('takes the key from the headers and the provider from the body, and nothing else', async () => {
    assert.deepEqual(parseModelListRequest({ provider: 'anthropic' }), { provider: 'anthropic' });
    assert.throws(() => parseModelListRequest({ provider: 'openai' }), ValidationError);
    assert.throws(() => parseModelListRequest({ provider: 'anthropic', upstream: 'https://elsewhere.invalid' }), ValidationError);

    const s = await setup();
    const server = createServer(s.runner, new Set(['api.anthropic.com']), () => undefined);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      const post = (headers: Record<string, string>): Promise<number> =>
        new Promise((resolve, reject) => {
          const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/model-lists', headers: { 'content-type': 'application/json', ...headers } }, (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          });
          req.on('error', reject);
          req.end(JSON.stringify({ provider: 'anthropic' }));
        });
      assert.equal(await post({}), 401);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
