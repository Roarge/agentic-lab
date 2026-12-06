// POST /route: the router's answer over HTTP, on the ledger's headroom at the
// moment of the ask. It reads the ledger and never writes it.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { LEDGER_FILE, LEDGER_TEXT } from '../src/ledger.js';
import type { LogValue } from '../src/log.js';
import { route, tag, type Ask } from '../src/route.js';
import { STOPPED_BODY } from '../src/server.js';
import { call, cleanup, rawCall, routingTable, schemas, startControl, tempDir, type Running } from './helpers.js';

const MARKER = 'zq7marker';

function ask(changes: Partial<Ask> = {}): Ask {
  return { source: 'loop', mode: 'shadow', stage: 'write', difficulty: 'simple', attempt: 1, earlier: null, pull_request_writer: null, ...changes };
}

describe('POST /route', () => {
  let c: Running;
  const logged: { event: string; fields: Record<string, LogValue> }[] = [];
  before(async () => {
    c = await startControl(tempDir(), {}, {}, { log: (event, fields = {}) => logged.push({ event, fields }) });
  });
  after(async () => {
    await c.close();
    cleanup(c.dataDir);
  });

  it("answers with the router's answer on the ledger's headroom, which the route schema accepts", async () => {
    const t = routingTable();
    const writer = t.fixedWriter;
    const asks: Ask[] = [
      ask(),
      ask({ mode: 'on', difficulty: null }),
      ask({ stage: 'plan', difficulty: null }),
      ask({ stage: 'update', pull_request_writer: writer }),
      ask({ attempt: 2, earlier: { ...writer, cause: 'check_failed', review_next_attempt: '' } }),
      ask({ attempt: 2, difficulty: 'hard', earlier: { ...writer, cause: 'review_blocking', review_next_attempt: 'stronger_author' } }),
      ask({ attempt: t.attemptsMax, earlier: { ...writer, cause: 'check_timed_out', review_next_attempt: '' } }),
      ask({ attempt: 2, earlier: { ...writer, cause: 'review_weakened_check', review_next_attempt: '' } }),
      ask({ attempt: 2, earlier: { model: 'no-such-model', effort: 'high', cause: 'check_failed', review_next_attempt: '' } }),
    ];
    for (const a of asks) {
      const r = await call(`${c.url}/route`, 'POST', a);
      assert.equal(r.status, 200, JSON.stringify(a));
      const room = c.ledger.headroom();
      assert.ok(room.ok);
      assert.deepEqual(r.body, route(t, a, room.nano), JSON.stringify(a));
      assert.deepEqual(schemas.validate('route', r.body), []);
    }
  });

  it('passes a provider over once its headroom is below the cap', async () => {
    const t = routingTable();
    const start = t.variants.get(tag(t.difficulties.simple.default));
    assert.ok(start);
    const room = c.ledger.headroom();
    assert.ok(room.ok);
    const free = room.nano.get(start.provider) ?? 0n;
    // Hold all but a nano-dollar less than the cap at the start's provider.
    const keep = start.costCapNano - 1n;
    const holdNano = free - keep;
    const usd = `${(holdNano / 1_000_000_000n).toString()}.${(holdNano % 1_000_000_000n).toString().padStart(9, '0')}`;
    const held = await call(`${c.url}/ledger/reserve`, 'POST', `{"ref":"all-but","provider":"${start.provider}","usd":${usd}}`);
    assert.equal(held.status, 200);
    const r = await call(`${c.url}/route`, 'POST', ask());
    assert.equal(r.status, 200);
    assert.deepEqual((r.body['passed_over'] as unknown[])[0], { model: start.model, effort: start.effort, why: 'budget' });
    assert.equal((await call(`${c.url}/ledger/release`, 'POST', { ref: 'all-but' })).status, 200);
    const again = await call(`${c.url}/route`, 'POST', ask());
    assert.deepEqual([again.body['model'], again.body['passed_over']], [start.model, []]);
  });

  it('logs one line for each answer, with the stage, the rule and the table version and nothing else from the ask', async () => {
    logged.length = 0;
    const r = await call(`${c.url}/route`, 'POST', ask({ mode: 'on', difficulty: 'hard' }));
    assert.equal(r.status, 200);
    const lines = logged.filter((l) => l.event === 'route');
    assert.deepEqual(lines, [{ event: 'route', fields: { stage: 'write', rule: r.body['rule'] as string, table: routingTable().version } }]);
    logged.length = 0;
    assert.equal((await call(`${c.url}/route`, 'POST', { ...ask(), source: 'replay' })).status, 400);
    assert.deepEqual(logged.filter((l) => l.event === 'route'), []);
  });

  it('refuses an ask out of turn with 400 and a fixed text that repeats nothing of it', async () => {
    const t = routingTable();
    const earlier = { ...t.fixedWriter, cause: 'check_failed', review_next_attempt: '' };
    const missing: Record<string, unknown> = { ...ask() };
    delete missing['pull_request_writer'];
    const cases: [unknown, string][] = [
      [{ ...ask(), source: 'replay' }, 'only a live run asks the router'],
      [{ ...ask(), source: 'probe' }, 'only a live run asks the router'],
      [{ ...ask(), mode: 'off' }, 'the mode is shadow or on'],
      [{ ...ask(), stage: 'gate' }, 'the stage is plan, write or update'],
      [{ ...ask(), [MARKER]: 1 }, 'an ask has source, mode, stage, difficulty, attempt, earlier and pull_request_writer, and nothing else'],
      [{ ...ask(), issue_key: 'ROA-1' }, 'an ask has source, mode, stage, difficulty, attempt, earlier and pull_request_writer, and nothing else'],
      [missing, 'an ask has source, mode, stage, difficulty, attempt, earlier and pull_request_writer, and nothing else'],
      [{ ...ask(), attempt: 2 }, 'a later attempt names the attempt before it, and a first one names none'],
      [{ ...ask(), attempt: 2, earlier: { ...earlier, model: `${MARKER} Haiku` } }, 'earlier.model is not a model id'],
      [{ ...ask(), attempt: 2, earlier: { ...earlier, cause: MARKER.toUpperCase() } }, 'earlier.cause is not a cause'],
      [{ ...ask(), stage: 'update' }, 'an update names the variant that wrote its pull request, and nothing else does'],
      ['{"source":"loop","mode":"on","stage":"write","difficulty":"simple","attempt":1.0,"earlier":null,"pull_request_writer":null}', 'the attempt is a whole number from 1 to attempts.max'],
      ['{"source":"loop","mode":"on","stage":"write","difficulty":"simple","attempt":true,"earlier":null,"pull_request_writer":null}', 'the attempt is a whole number from 1 to attempts.max'],
      [[], 'an ask has source, mode, stage, difficulty, attempt, earlier and pull_request_writer, and nothing else'],
    ];
    for (const [body, error] of cases) {
      const r = await call(`${c.url}/route`, 'POST', body);
      assert.deepEqual([r.status, r.body], [400, { error }], JSON.stringify(body));
      assert.ok(!r.text.includes(MARKER) && !r.text.includes(MARKER.toUpperCase()));
    }
    // The same rules for the body as on every route.
    const repeated = await call(`${c.url}/route`, 'POST', '{"source":"loop","source":"loop"}');
    assert.deepEqual([repeated.status, repeated.body], [400, { error: 'the body repeats a key in one object' }]);
    const text = await rawCall(`${c.url}/route`, 'POST', Buffer.from(JSON.stringify(ask())), { 'content-type': 'text/plain' });
    assert.equal(text.status, 415);
  });

  it('takes POST only, and no query', async () => {
    const get = await call(`${c.url}/route`, 'GET');
    assert.deepEqual([get.status, get.body], [405, { error: 'the method is not accepted on this route' }]);
    const query = await call(`${c.url}/route?difficulty=hard`, 'POST', ask());
    assert.deepEqual([query.status, query.body], [400, { error: 'no query is accepted' }]);
    for (const target of ['/route/', '/route/.', '/%72oute', '//route']) {
      assert.equal((await call(`${c.url}${target}`, 'POST', ask())).status, 404, target);
    }
  });

  it('writes nothing to the journal, however often it is asked', async () => {
    const file = path.join(c.dataDir, LEDGER_FILE);
    const before = readFileSync(file);
    const stat = statSync(file, { bigint: true });
    const t = routingTable();
    for (let i = 0; i < 60; i++) {
      const a = [ask(), ask({ stage: 'plan', difficulty: null }), ask({ attempt: 2, earlier: { ...t.fixedWriter, cause: 'check_failed', review_next_attempt: '' } }), { ...ask(), mode: 'off' }][i % 4];
      const r = await call(`${c.url}/route`, 'POST', a);
      assert.ok(r.status === 200 || r.status === 400);
    }
    assert.deepEqual(readFileSync(file), before);
    const after = statSync(file, { bigint: true });
    assert.deepEqual([after.size, after.mtimeNs, after.ino], [stat.size, stat.mtimeNs, stat.ino]);
  });
});

describe('POST /route without a ledger it can read', () => {
  it("answers 503 with the ledger's own text and no answer, and creates no journal", async () => {
    const c = await startControl(tempDir(), {}, { createIfMissing: false });
    try {
      const r = await call(`${c.url}/route`, 'POST', ask());
      assert.deepEqual([r.status, r.body], [503, { error: LEDGER_TEXT.missing }]);
      assert.equal(existsSync(path.join(c.dataDir, LEDGER_FILE)), false);
      // A refused ask is still refused as such.
      assert.equal((await call(`${c.url}/route`, 'POST', { ...ask(), source: 'replay' })).status, 400);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });
});

describe('POST /route while the loop is stopped', () => {
  it('is refused like every route that lets anything start', async () => {
    const c = await startControl();
    try {
      assert.equal((await call(`${c.url}/stop`, 'POST', { reason: 'Looking into a bad run.' })).status, 200);
      const r = await call(`${c.url}/route`, 'POST', ask());
      assert.deepEqual([r.status, r.body], [503, STOPPED_BODY]);
      assert.equal((await call(`${c.url}/stop`, 'DELETE')).status, 200);
      assert.equal((await call(`${c.url}/route`, 'POST', ask())).status, 200);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });
});
