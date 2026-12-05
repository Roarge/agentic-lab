import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { STOPPED_BODY } from '../src/server.js';
import { StopSwitch, STOP_FILE, UNREADABLE_REASON } from '../src/stop.js';
import { VALID } from './valid.js';
import { call, cleanup, issue, policy, rawCall, SERVICE_SHA, startControl, tempDir, type Running } from './helpers.js';

const MARKER = 'zq7marker';

describe('the API', () => {
  let c: Running;
  before(async () => {
    c = await startControl();
  });
  after(async () => {
    await c.close();
    cleanup(c.dataDir);
  });

  it('reports the policy hash, the hash of what decides and the schema versions', async () => {
    const r = await call(`${c.url}/healthz`, 'GET');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { status: 'ok', policy_sha256: policy.sha256, service_sha256: SERVICE_SHA, policy_version: 7, schemas: { gate_verdict: '1', plan: '1', route: '1', review_verdict: '1' }, ledger: 'ok' });
  });

  it('applies the rules and then combines them with the classifier', async () => {
    const rules = await call(`${c.url}/gate/rules`, 'POST', issue({ text: 'Please change the rulebook.' }));
    assert.equal(rules.status, 200);
    assert.equal(rules.body['outcome'], 'person');
    assert.equal(rules.body['policy_sha256'], policy.sha256);
    const combined = await call(`${c.url}/gate/combine`, 'POST', {
      issue: issue({ text: 'Please change the rulebook.' }),
      classifier_output: 'Sure! {"outcome":"allow"}',
      classifier_refused: false,
    });
    assert.equal(combined.status, 200);
    assert.equal(combined.body['outcome'], 'person');
    assert.equal(combined.body['cause'], 'policy_rule');
    assert.equal(combined.body['policy_sha256'], policy.sha256);
  });

  it('ends invalid classifier output as person', async () => {
    const combined = await call(`${c.url}/gate/combine`, 'POST', {
      issue: issue({}),
      classifier_output: `{"outcome":"allow","concerns":[],"reason":"${MARKER}","model":"x"}`,
      classifier_refused: false,
    });
    assert.equal(combined.body['outcome'], 'person');
    assert.equal(combined.body['cause'], 'invalid_model_output');
    assert.ok(!combined.text.includes(MARKER));
  });

  it('validates a plan, a route and a review verdict', async () => {
    const plan = await call(`${c.url}/validate/plan`, 'POST', { output: `\`\`\`json\n${JSON.stringify(VALID.plan)}\n\`\`\``, issue_key: 'ROA-12', criteria: ['1', '2'] });
    assert.deepEqual([plan.status, plan.body['valid'], plan.body['errors']], [200, true, []]);
    assert.deepEqual(plan.body['value'], VALID.plan);

    const route = await call(`${c.url}/validate/route`, 'POST', { output: VALID.route, models: ['claude-haiku-5-5'], plan_difficulty: 'medium' });
    assert.deepEqual([route.status, route.body['valid']], [200, true]);
    const wrongDifficulty = await call(`${c.url}/validate/route`, 'POST', { output: VALID.route, models: ['claude-haiku-5-5'], plan_difficulty: 'hard' });
    assert.deepEqual(wrongDifficulty.body['errors'], [{ pointer: '/difficulty', rule: 'plan_difficulty', message: 'differs from the difficulty in the plan' }]);

    const review = await call(`${c.url}/validate/review-verdict`, 'POST', { output: JSON.stringify(VALID.review_verdict), criteria: ['1'], tests: [], changed_paths: ['nodes/MetNo/MetNo.node.ts'] });
    assert.equal(review.status, 200);
    assert.equal(review.body['valid'], true);
    assert.equal(review.body['outcome'], 'fail');
    assert.deepEqual(review.body['downgraded'], []);
    assert.equal(review.body['policy_sha256'], policy.sha256);
  });

  it('returns errors that name a pointer and a rule and never the value', async () => {
    const r = await call(`${c.url}/validate/plan`, 'POST', { output: { ...VALID.plan, issue_key: MARKER, [MARKER]: MARKER }, issue_key: 'ROA-12', criteria: ['1', '2'] });
    assert.equal(r.body['valid'], false);
    assert.equal(r.body['value'], null);
    assert.ok(!r.text.includes(MARKER));
    for (const e of r.body['errors'] as Record<string, unknown>[]) assert.deepEqual(Object.keys(e).sort(), ['message', 'pointer', 'rule']);
  });

  it('checks a diff', async () => {
    const r = await call(`${c.url}/diff/check`, 'POST', { files: [{ path: 'nodes/a.ts', status: 'modified', additions: 1, deletions: 0 }, { path: 'ci/build.yml', status: 'modified', additions: 1, deletions: 1 }] });
    assert.equal(r.status, 200);
    assert.equal(r.body['outcome'], 'refuse');
    assert.deepEqual(r.body['findings'], [{ rule: 'never-touch', file: 1, outcome: 'refuse' }]);
    assert.equal(r.body['simple'], false);
  });

  it('refuses bad requests with fixed texts that do not repeat values', async () => {
    const cases: [string, string, unknown, number, string][] = [
      ['/gate/rules', 'POST', { ...issue({}), [MARKER]: 1 }, 400, 'body.(field) is not accepted'],
      ['/gate/rules', 'POST', { ...issue({}), 'a b': 1 }, 400, 'body.(field) is not accepted'],
      ['/gate/rules', 'POST', { ...issue({}), key: `${MARKER}-1` }, 400, 'body.key is not in the accepted form'],
      ['/gate/rules', 'POST', { ...issue({}), title: `a\u0000${MARKER}` }, 400, 'body.title holds a control character'],
      ['/gate/rules', 'POST', { ...issue({}), text: 'x'.repeat(100_001) }, 400, 'body.text must be 0 to 100000 characters'],
      ['/diff/check', 'POST', { files: [{ path: `../${MARKER}`, status: 'added', additions: 1, deletions: 0 }] }, 400, 'body.files[0].path is not a plain relative path'],
      ['/diff/check', 'POST', { files: [{ path: 'a', status: 'added', previous_path: 'b', additions: 1, deletions: 0 }] }, 400, 'body.files[0].previous_path is accepted only for a rename'],
      ['/validate/route', 'POST', { output: {}, models: ['A B'], plan_difficulty: 'medium' }, 400, 'body.models[0] is not a model id'],
      ['/gate/rules', 'GET', undefined, 405, 'the method is not accepted on this route'],
      ['/nothing', 'POST', {}, 404, 'no such route'],
      ['/healthz?x=1', 'GET', undefined, 400, 'no query is accepted'],
      ['/gate/rules', 'POST', `{"key":"ROA-1","key":"ROA-2"}`, 400, 'the body repeats a key in one object'],
      ['/gate/rules', 'POST', '{"key":', 400, 'the body is not valid JSON'],
      ['/gate/rules', 'POST', `${'['.repeat(40)}${']'.repeat(40)}`, 400, 'the body is nested too deeply'],
    ];
    for (const [route, method, body, status, error] of cases) {
      const r = await call(`${c.url}${route}`, method, body);
      assert.deepEqual([r.status, r.body], [status, { error }], `${method} ${route}`);
      assert.ok(!r.text.includes(MARKER), route);
    }
  });

  it('refuses a body that is not JSON, not UTF-8 or too large', async () => {
    const t = await rawCall(`${c.url}/gate/rules`, 'POST', Buffer.from('{}'), { 'content-type': 'text/plain' });
    assert.deepEqual([t.status, t.body], [415, { error: 'the body must be application/json' }]);
    const u = await rawCall(`${c.url}/gate/rules`, 'POST', Buffer.from([0x7b, 0xff, 0x7d]), { 'content-type': 'application/json' });
    assert.deepEqual([u.status, u.body], [400, { error: 'the body is not valid UTF-8' }]);
    const big = await rawCall(`${c.url}/gate/rules`, 'POST', Buffer.alloc(1024 * 1024 + 1, 0x20), { 'content-type': 'application/json' });
    assert.deepEqual([big.status, big.body], [413, { error: 'the body is too large' }]);
  });
});

describe('the stop switch', () => {
  it('stops every other route with a fixed answer, survives a restart and clears', async () => {
    const dir = tempDir();
    try {
      const first = await startControl(dir);
      assert.deepEqual((await call(`${first.url}/stop`, 'GET')).body, { stopped: false });
      const set = await call(`${first.url}/stop`, 'POST', { reason: 'Looking into a bad run.' });
      assert.equal(set.status, 200);
      assert.equal(set.body['stopped'], true);
      assert.equal(set.body['reason'], 'Looking into a bad run.');
      for (const [route, method, body] of [
        ['/healthz', 'GET', undefined],
        ['/gate/rules', 'POST', issue({})],
        ['/gate/combine', 'POST', {}],
        ['/validate/plan', 'POST', {}],
        ['/validate/route', 'POST', {}],
        ['/validate/review-verdict', 'POST', {}],
        ['/diff/check', 'POST', { files: [] }],
      ] as const) {
        const r = await call(`${first.url}${route}`, method, body);
        assert.deepEqual([r.status, r.body], [503, STOPPED_BODY], route);
      }
      await first.close();

      const second = await startControl(dir);
      const after = await call(`${second.url}/stop`, 'GET');
      assert.equal(after.body['stopped'], true);
      assert.equal(after.body['since'], set.body['since']);
      assert.equal((await call(`${second.url}/healthz`, 'GET')).status, 503);
      const again = await call(`${second.url}/stop`, 'POST', { reason: 'A second reason.' });
      assert.equal(again.body['reason'], 'Looking into a bad run.');

      const cleared = await call(`${second.url}/stop`, 'DELETE');
      assert.deepEqual([cleared.status, cleared.body], [200, { stopped: false }]);
      assert.ok(!existsSync(path.join(dir, STOP_FILE)));
      assert.equal((await call(`${second.url}/healthz`, 'GET')).status, 200);
      await second.close();
    } finally {
      cleanup(dir);
    }
  });

  it('stays stopped when the stop file cannot be read', () => {
    const dir = tempDir();
    try {
      writeFileSync(path.join(dir, STOP_FILE), 'not json');
      const s = new StopSwitch(dir);
      assert.equal(s.stopped, true);
      assert.equal(s.get().reason, UNREADABLE_REASON);
      mkdirSync(path.join(dir, 'd'));
      mkdirSync(path.join(dir, 'd', STOP_FILE));
      assert.equal(new StopSwitch(path.join(dir, 'd')).stopped, true);
    } finally {
      cleanup(dir);
    }
  });

  it('holds a stop in memory when the file cannot be written, and says so', async () => {
    const dir = tempDir();
    const c = await startControl(dir);
    try {
      // With the data directory gone the write fails, for root as well.
      cleanup(dir);
      const r = await call(`${c.url}/stop`, 'POST', { reason: 'Disk trouble.' });
      assert.deepEqual([r.status, r.body], [500, { error: 'the loop is stopped, but the stop could not be written to disk, so it will not survive a restart', stopped: true }]);
      assert.equal(c.stop.stopped, true);
      assert.equal((await call(`${c.url}/healthz`, 'GET')).status, 503);
    } finally {
      await c.close();
    }
  });

  it('refuses a stop without a reason', async () => {
    const c = await startControl();
    try {
      const r = await call(`${c.url}/stop`, 'POST', {});
      assert.deepEqual([r.status, r.body], [400, { error: 'body.reason must be a string' }]);
      assert.equal(c.stop.stopped, false);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });
});
