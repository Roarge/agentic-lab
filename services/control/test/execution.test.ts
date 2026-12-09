// The refs of one execution, which the workflow that n8n starts when an
// execution fails reads to settle what the execution left held (D-143).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Ledger, loadBudget, type Budget } from '../src/ledger.js';
import { call, cleanup, FIXTURE_MONTH_BUDGET_PATH, startControl, tempDir } from './helpers.js';

const A = 'anthropic';
const F = 'fireworks';
const MARKER = 'zq7marker';
const fixture: Budget = loadBudget(FIXTURE_MONTH_BUDGET_PATH);
const at = (): Date => new Date('2026-12-09T10:00:00.000Z');

type Row = Record<string, unknown>;

describe('the refs of one execution', () => {
  it('lists every ref that starts with the execution and a dash, held, settled and released, with the notes it was reserved with', () => {
    const dir = tempDir();
    try {
      const l = new Ledger(dir, fixture, { now: at, createIfMissing: true });
      assert.equal(l.reserve({ ref: 'e64-20261209T095900-anthropic', provider: A, usd: 0.5, model: 'claude-haiku-5-5', issue_key: 'ABC-7', source: 'loop' }).status, 200);
      assert.equal(l.reserve({ ref: 'e64-20261209T095900-run', provider: F, usd: 2, model: 'some-model', issue_key: 'ABC-7', source: 'loop', kind: 'run' }).status, 200);
      assert.equal(l.reserve({ ref: 'e64-20261209T095900-review', provider: A, usd: 1, issue_key: 'ABC-7', source: 'loop', kind: 'run' }).status, 200);
      // Another execution whose number starts with the same digits, and one of a probe.
      assert.equal(l.reserve({ ref: 'e640-20261209T095900-run', provider: A, usd: 1, issue_key: 'ABC-8', source: 'loop', kind: 'run' }).status, 200);
      assert.equal(l.reserve({ ref: 'p64-20261209T095900-run', provider: A, usd: 1, source: 'probe', kind: 'run' }).status, 200);
      assert.equal(l.settle({ ref: 'e64-20261209T095900-anthropic', provider: A, usd: 0.01 }).status, 200);
      assert.equal(l.release('e64-20261209T095900-review').status, 200);
      const answer = l.execution('e64');
      assert.equal(answer.status, 200);
      assert.deepEqual(answer.body, {
        execution: 'e64',
        more: false,
        refs: [
          { ref: 'e64-20261209T095900-anthropic', provider: A, state: 'settled', kind: null, reserved_usd: 0.5, spent_usd: 0.01, model: 'claude-haiku-5-5', issue_key: 'ABC-7', source: 'loop' },
          { ref: 'e64-20261209T095900-run', provider: F, state: 'reserved', kind: 'run', reserved_usd: 2, since: '2026-12-09T10:00:00.000Z', model: 'some-model', issue_key: 'ABC-7', source: 'loop' },
          { ref: 'e64-20261209T095900-review', provider: A, state: 'released', kind: 'run', released_usd: 1, model: null, issue_key: 'ABC-7', source: 'loop' },
        ],
      });
      assert.deepEqual((l.execution('p64').body['refs'] as Row[]).map((r) => r['ref']), ['p64-20261209T095900-run']);
      assert.deepEqual(l.execution('e6').body['refs'], []);
    } finally {
      cleanup(dir);
    }
  });

  it('keeps the notes of a reservation across a restart, and gives a ref settled without one the notes of its settle', () => {
    const dir = tempDir();
    try {
      const l = new Ledger(dir, fixture, { now: at, createIfMissing: true });
      l.reserve({ ref: 'e5-20261209T095900-run', provider: A, usd: 3, issue_key: 'ABC-1', source: 'replay', kind: 'run' });
      l.settle({ ref: 'e5-20261209T095900-run', provider: A, usd: 1.25, issue_key: 'XYZ-9', source: 'other' });
      l.settle({ ref: 'e5-by-hand', provider: F, usd: 0.5, source: 'by_hand' });
      const again = new Ledger(dir, fixture, { now: at });
      assert.deepEqual(again.execution('e5').body['refs'], [
        { ref: 'e5-20261209T095900-run', provider: A, state: 'settled', kind: 'run', reserved_usd: 3, spent_usd: 1.25, model: null, issue_key: 'ABC-1', source: 'replay' },
        { ref: 'e5-by-hand', provider: F, state: 'settled', kind: null, reserved_usd: null, spent_usd: 0.5, model: null, issue_key: null, source: 'by_hand' },
      ]);
      // A correction keeps what the ref was reserved with.
      assert.equal(again.settle({ ref: 'e5-20261209T095900-run', provider: A, usd: 2, correction: true }).status, 200);
      assert.deepEqual((again.execution('e5').body['refs'] as Row[])[0], { ref: 'e5-20261209T095900-run', provider: A, state: 'settled', kind: 'run', reserved_usd: 3, spent_usd: 2, model: null, issue_key: 'ABC-1', source: 'replay' });
    } finally {
      cleanup(dir);
    }
  });

  it('lists at most a hundred refs and says when there are more', () => {
    const dir = tempDir();
    try {
      const l = new Ledger(dir, fixture, { now: at, createIfMissing: true });
      for (let i = 0; i < 101; i++) assert.equal(l.settle({ ref: `e3-${i}`, provider: A, usd: 0.001 }).status, 200);
      const body = l.execution('e3').body;
      assert.equal((body['refs'] as Row[]).length, 100);
      assert.equal(body['more'], true);
    } finally {
      cleanup(dir);
    }
  });
});

describe('GET /ledger/executions/{execution}', () => {
  it('answers with the refs of the execution, and stays open while the loop is stopped', async () => {
    const c = await startControl(tempDir(), {}, { budget: fixture, now: at });
    try {
      assert.equal((await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'e12-20261209T095900-run', provider: A, usd: 1, issue_key: 'ABC-3', source: 'loop', kind: 'run' })).status, 200);
      const r = await call(`${c.url}/ledger/executions/e12`, 'GET');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        execution: 'e12',
        more: false,
        refs: [{ ref: 'e12-20261209T095900-run', provider: A, state: 'reserved', kind: 'run', reserved_usd: 1, since: '2026-12-09T10:00:00.000Z', model: null, issue_key: 'ABC-3', source: 'loop' }],
      });
      assert.equal((await call(`${c.url}/stop`, 'POST', { reason: 'test' })).status, 200);
      assert.equal((await call(`${c.url}/ledger/executions/e12`, 'GET')).status, 200);
      // So does the settle it leads to.
      const settled = await call(`${c.url}/ledger/settle`, 'POST', { ref: 'e12-20261209T095900-run', provider: A, usd: 0.4 });
      assert.equal(settled.status, 200);
      assert.equal(((await call(`${c.url}/ledger/executions/e12`, 'GET')).body['refs'] as Row[])[0]?.['state'], 'settled');
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('takes GET only, no query, and only a letter of a workflow and a number, without repeating what was sent', async () => {
    const c = await startControl(tempDir(), {}, { budget: fixture, now: at });
    try {
      assert.equal((await call(`${c.url}/ledger/executions/e12`, 'POST', {})).status, 405);
      for (const bad of ['e12?x=1', 'e0', 'e012', 'x12', 'e', `e1${MARKER}`, 'e12-', 'E12', `e${'1'.repeat(21)}`, 'e12/', '%6512']) {
        const r = await call(`${c.url}/ledger/executions/${bad}`, 'GET');
        assert.equal(r.status, 404, bad);
        assert.ok(!r.text.includes(MARKER), bad);
      }
      // The route's name is no route.
      assert.equal((await call(`${c.url}/ledger/executions/{execution}`, 'GET')).status, 404);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });
});
