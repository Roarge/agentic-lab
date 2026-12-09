// POST /models: a provider's list of models read through the proxy, which puts
// the key on the request (D-144). A fake upstream stands in for both
// providers and answers in the forms their references give.

import assert from 'node:assert/strict';
import http from 'node:http';
import { after, afterEach, before, describe, it } from 'node:test';

import { parseListRequest } from '../src/list.js';
import { admin, armBody, messageRequest, REAL_KEY, send, startFakeUpstream, startProxy, WRITER_HEADERS, type Captured, type FakeUpstream, type RunningProxy } from './helpers.js';

/** The fields of an answer of POST /models that the tests read. */
function answer(text: string): { ids?: string[]; error?: string } {
  return JSON.parse(text) as { ids?: string[]; error?: string };
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

/** Anthropic's form: data[].id, has_more and last_id, after_id for the next page. */
function anthropicPages(pages: string[][]): (req: Captured, res: http.ServerResponse) => void {
  return (req, res) => {
    const url = new URL(req.url, 'http://upstream');
    const after = url.searchParams.get('after_id');
    const index = after === null ? 0 : pages.findIndex((p) => p[p.length - 1] === after) + 1;
    const page = pages[index] ?? [];
    json(res, 200, {
      data: page.map((id) => ({ type: 'model', id, display_name: id, created_at: '2026-11-03T00:00:00Z' })),
      has_more: index < pages.length - 1,
      first_id: page[0] ?? null,
      last_id: page[page.length - 1] ?? null,
    });
  };
}

describe('POST /models', () => {
  let upstream: FakeUpstream;
  let running: RunningProxy;

  before(async () => {
    upstream = await startFakeUpstream();
  });
  after(async () => {
    await upstream.close();
  });
  afterEach(async () => {
    await running.proxy.close();
    upstream.requests.length = 0;
  });

  const body = (format: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    format,
    upstream: `http://${upstream.host}`,
    key: REAL_KEY,
    ...extra,
  });

  it('reads every page of an Anthropic list with the key in x-api-key, and gives the ids alone', async () => {
    running = await startProxy([upstream.host]);
    upstream.setHandler(anthropicPages([['claude-opus-5-5', 'claude-sonnet-5-5'], ['claude-haiku-5-5']]));
    const reply = await admin(running, 'POST', '/models', body('anthropic'));
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(JSON.parse(reply.text), { format: 'anthropic', ids: ['claude-haiku-5-5', 'claude-opus-5-5', 'claude-sonnet-5-5'], pages: 2, dropped: 0 });
    assert.deepEqual(
      upstream.requests.map((r) => `${r.method} ${r.url}`),
      ['GET /v1/models?limit=1000', 'GET /v1/models?limit=1000&after_id=claude-sonnet-5-5'],
    );
    for (const r of upstream.requests) {
      assert.equal(r.headers['x-api-key'], REAL_KEY);
      assert.equal(r.headers['authorization'], undefined);
      assert.equal(r.headers['anthropic-version'], '2023-06-01');
    }
    assert.ok(!reply.text.includes(REAL_KEY));
    assert.ok(!running.logs.join('\n').includes(REAL_KEY));
    assert.equal(running.proxy.keyHeld(), false);
  });

  it('reads a Fireworks list of serverless models with a bearer key, following nextPageToken', async () => {
    running = await startProxy([upstream.host]);
    upstream.setHandler((req, res) => {
      const token = new URL(req.url, 'http://upstream').searchParams.get('pageToken');
      if (token === null) json(res, 200, { models: [{ name: 'accounts/fireworks/models/hy4-flash', supportsServerless: true }], nextPageToken: 'p+2/=', totalSize: 2 });
      // The last page leaves the token out, and a repeated id counts once.
      else json(res, 200, { models: [{ name: 'accounts/fireworks/models/kimi-k3', supportsServerless: true }, { name: 'accounts/fireworks/models/hy4-flash', supportsServerless: true }], totalSize: 2 });
    });
    const reply = await admin(running, 'POST', '/models', body('fireworks'));
    assert.equal(reply.status, 200, reply.text);
    assert.deepEqual(answer(reply.text).ids, ['accounts/fireworks/models/hy4-flash', 'accounts/fireworks/models/kimi-k3']);
    assert.deepEqual(
      upstream.requests.map((r) => r.url),
      ['/v1/accounts/fireworks/models?pageSize=200&filter=supports_serverless%3Dtrue', '/v1/accounts/fireworks/models?pageSize=200&filter=supports_serverless%3Dtrue&pageToken=p%2B2%2F%3D'],
    );
    assert.equal(upstream.requests[0]?.headers['authorization'], `Bearer ${REAL_KEY}`);
    assert.equal(upstream.requests[0]?.headers['x-api-key'], undefined);
  });

  it('leaves out a Fireworks model that does not say it is served without a deployment, whatever the filter did', async () => {
    running = await startProxy([upstream.host]);
    upstream.setHandler((_req, res) => {
      json(res, 200, {
        models: [
          { name: 'accounts/fireworks/models/hy4-flash', supportsServerless: true },
          { name: 'accounts/fireworks/models/dedicated-only', supportsServerless: false },
          { name: 'accounts/fireworks/models/unsaid' },
          { name: 'accounts/fireworks/models/a-string', supportsServerless: 'true' },
        ],
      });
    });
    const reply = await admin(running, 'POST', '/models', body('fireworks'));
    assert.deepEqual(JSON.parse(reply.text), { format: 'fireworks', ids: ['accounts/fireworks/models/hy4-flash'], pages: 1, dropped: 0 });
  });

  it('drops an id that holds the key, or one not in the strict form of the provider\'s ids', async () => {
    running = await startProxy([upstream.host]);
    upstream.setHandler((_req, res) => {
      json(res, 200, {
        data: [{ id: 'claude-haiku-5-5' }, { id: REAL_KEY }, { id: `claude-${REAL_KEY}` }, { id: 'Claude-Upper' }, { id: 'a/b' }, { id: `c${'x'.repeat(100)}` }, { id: 'accounts/fireworks/models/hy4-flash' }],
        has_more: false,
      });
    });
    const reply = await admin(running, 'POST', '/models', body('anthropic'));
    assert.deepEqual(JSON.parse(reply.text), { format: 'anthropic', ids: ['claude-haiku-5-5'], pages: 1, dropped: 6 });
    assert.ok(!reply.text.includes(REAL_KEY));
    await running.proxy.close();

    running = await startProxy([upstream.host]);
    upstream.setHandler((_req, res) => {
      const m = (name: string): Record<string, unknown> => ({ name, supportsServerless: true });
      json(res, 200, { models: [m('accounts/fireworks/models/hy4-flash'), m('hy4-flash'), m('accounts/other/deployments/x'), m(`accounts/fireworks/models/${REAL_KEY.toLowerCase()}`)] });
    });
    const fw = await admin(running, 'POST', '/models', body('fireworks'));
    assert.deepEqual(answer(fw.text).ids, ['accounts/fireworks/models/hy4-flash']);
  });

  it('takes a Fireworks answer without models as an empty list', async () => {
    running = await startProxy([upstream.host]);
    upstream.setHandler((_req, res) => {
      json(res, 200, { totalSize: 0 });
    });
    const reply = await admin(running, 'POST', '/models', body('fireworks'));
    assert.deepEqual(answer(reply.text).ids, []);
  });

  it('drops an id that is not in the form of a model id, and counts it', async () => {
    running = await startProxy([upstream.host]);
    upstream.setHandler((_req, res) => {
      json(res, 200, { data: [{ id: 'claude-haiku-5-5' }, { id: 'a model\nwith a line break' }, { id: 7 }, 'x'], has_more: false });
    });
    const reply = await admin(running, 'POST', '/models', body('anthropic'));
    assert.deepEqual(JSON.parse(reply.text), { format: 'anthropic', ids: ['claude-haiku-5-5'], pages: 1, dropped: 3 });
  });

  it('answers a provider that refuses with its status and none of its words', async () => {
    running = await startProxy([upstream.host]);
    upstream.setHandler((_req, res) => {
      json(res, 401, { type: 'error', error: { type: 'authentication_error', message: 'words of the provider' } });
    });
    const reply = await admin(running, 'POST', '/models', body('anthropic'));
    assert.equal(reply.status, 502);
    assert.deepEqual(JSON.parse(reply.text), { format: 'anthropic', error: 'provider_status', status: 401 });
  });

  it('answers a page in another form, or one that is not JSON, as unreadable', async () => {
    for (const page of ['{"models":"none"}', 'not json', '[1,2]']) {
      running = await startProxy([upstream.host]);
      upstream.setHandler((_req, res) => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(page);
      });
      const reply = await admin(running, 'POST', '/models', body('fireworks'));
      assert.equal(reply.status, 502, page);
      assert.equal(answer(reply.text).error, 'unreadable', page);
      await running.proxy.close();
    }
    running = await startProxy([upstream.host]);
  });

  it('stops at a cursor that does not move, and after twenty pages', async () => {
    running = await startProxy([upstream.host]);
    upstream.setHandler((_req, res) => {
      json(res, 200, { data: [{ id: 'claude-haiku-5-5' }], has_more: true, last_id: 'claude-haiku-5-5' });
    });
    let reply = await admin(running, 'POST', '/models', body('anthropic'));
    assert.equal(answer(reply.text).error, 'unreadable');
    assert.equal(upstream.requests.length, 2);
    await running.proxy.close();

    upstream.requests.length = 0;
    running = await startProxy([upstream.host]);
    let n = 0;
    upstream.setHandler((_req, res) => {
      n += 1;
      json(res, 200, { models: [{ name: `accounts/fireworks/models/m${String(n)}`, supportsServerless: true }], nextPageToken: `t${String(n)}` });
    });
    reply = await admin(running, 'POST', '/models', body('fireworks'));
    assert.equal(answer(reply.text).error, 'too_many_pages');
    assert.equal(upstream.requests.length, 20);
  });

  it('refuses a host that is not allowed, a path prefix, an unknown field and a format it does not know, naming no value', async () => {
    running = await startProxy([upstream.host]);
    const cases: Record<string, unknown>[] = [
      body('anthropic', { upstream: 'http://elsewhere.invalid' }),
      body('anthropic', { upstream: `http://${upstream.host}/inference` }),
      body('anthropic', { path: '/v1/messages' }),
      body('openai'),
      body('anthropic', { key: 'short' }),
    ];
    for (const c of cases) {
      const reply = await admin(running, 'POST', '/models', c);
      assert.equal(reply.status, 400, JSON.stringify(c));
      assert.ok(!reply.text.includes(REAL_KEY));
    }
    assert.equal(upstream.requests.length, 0);
  });

  it('reads one list only, and never on a proxy that was armed', async () => {
    running = await startProxy([upstream.host]);
    upstream.setHandler(anthropicPages([['claude-haiku-5-5']]));
    assert.equal((await admin(running, 'POST', '/models', body('anthropic'))).status, 200);
    assert.equal((await admin(running, 'POST', '/models', body('anthropic'))).status, 409);
    // A proxy that listed cannot be armed, so its writer listener never forwards.
    assert.equal((await admin(running, 'POST', '/arm', armBody(upstream))).status, 409);
    const writer = await send(running.writerPort, { path: '/v1/messages', headers: WRITER_HEADERS, body: messageRequest() });
    assert.equal(writer.status, 503);
    await running.proxy.close();

    running = await startProxy([upstream.host]);
    upstream.requests.length = 0;
    assert.equal((await admin(running, 'POST', '/arm', armBody(upstream))).status, 200);
    assert.equal((await admin(running, 'POST', '/models', body('anthropic'))).status, 409);
    assert.equal(upstream.requests.length, 0);
  });

  it('is behind the admin token', async () => {
    running = await startProxy([upstream.host]);
    const reply = await admin(running, 'POST', '/models', body('anthropic'), 'wrong-token-wrong-token-wrong-token');
    assert.equal(reply.status, 401);
    assert.equal(upstream.requests.length, 0);
  });
});

describe('parseListRequest', () => {
  const options = { allowedUpstreamHosts: new Set(['api.anthropic.com', 'api.fireworks.ai']), allowInsecureUpstream: false };

  it('takes the auth header from the format', () => {
    const a = parseListRequest({ format: 'anthropic', upstream: 'https://api.anthropic.com', key: REAL_KEY }, options);
    const f = parseListRequest({ format: 'fireworks', upstream: 'https://api.fireworks.ai', key: REAL_KEY }, options);
    assert.ok(a.ok && f.ok);
    assert.equal(a.request.auth, 'x-api-key');
    assert.equal(f.request.auth, 'bearer');
  });

  it('refuses plain http outside the tests, and the inference prefix the runs use', () => {
    assert.equal(parseListRequest({ format: 'anthropic', upstream: 'http://api.anthropic.com', key: REAL_KEY }, options).ok, false);
    assert.equal(parseListRequest({ format: 'fireworks', upstream: 'https://api.fireworks.ai/inference', key: REAL_KEY }, options).ok, false);
  });
});
