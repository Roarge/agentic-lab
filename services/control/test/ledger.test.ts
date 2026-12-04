// The budget ledger: the money arithmetic at the stop line, refusals, repeated
// refs, the notice line, the journal across restarts and crashes, requests
// that arrive together, and hostile input over HTTP.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  budgetFromData,
  BudgetError,
  fractionOf,
  Ledger,
  LEDGER_FILE,
  LEDGER_TEXT,
  loadBudget,
  nanoToUsd,
  REAL_LEDGER_FS,
  usdToNano,
  type Budget,
  type LedgerAnswer,
  type LedgerFs,
  type LedgerOptions,
} from '../src/ledger.js';
import { STOPPED_BODY } from '../src/server.js';
import { budget, call, cleanup, REAL_LOOP_CONFIG_PATH, startControl, tempDir } from './helpers.js';

const A = 'anthropic';
const F = 'fireworks';
const MARKER = 'zq7marker';

type Row = Record<string, unknown>;

/** A clock that moves one second on every reading, so times can be told apart. */
function clock(): () => Date {
  let t = Date.parse('2026-12-04T10:00:00.000Z');
  return () => new Date((t += 1000));
}

function open(dir: string, b: Budget = budget, options: LedgerOptions = {}): Ledger {
  return new Ledger(dir, b, { now: clock(), ...options });
}

function providerOf(l: Ledger, provider: string): Row {
  const v = l.view();
  assert.equal(v.status, 200);
  const all = v.body['providers'] as Record<string, Row>;
  const row = all[provider];
  assert.ok(row, provider);
  return row;
}

function within(dir: string, fn: (dir: string) => void): void {
  try {
    fn(dir);
  } finally {
    cleanup(dir);
  }
}

function journal(dir: string): string {
  return readFileSync(path.join(dir, LEDGER_FILE), 'utf8');
}

function budgetOf(usd: number, stop = 1, notice = 1): Budget {
  return budgetFromData({ budget: { stop_fraction: stop, notice_fraction: notice, providers: { [A]: { usd } } } });
}

// ------------------------------------------------------------ arithmetic

describe('money arithmetic', () => {
  it('holds an amount in whole nano-dollars, exact to nine decimals', () => {
    assert.equal(usdToNano(0.056288995, 'up'), 56_288_995n);
    assert.equal(usdToNano(0.056288995, 'down'), 56_288_995n);
    assert.equal(usdToNano(240, 'down'), 240_000_000_000n);
    assert.equal(usdToNano(0, 'up'), 0n);
    assert.equal(usdToNano(-0, 'up'), 0n);
    assert.equal(usdToNano(1.5e-7, 'up'), 150n);
    assert.equal(usdToNano(1e21, 'up'), 10n ** 30n);
  });

  it('rounds an amount with more than nine decimals up, and a budget down', () => {
    // 0.1 + 0.2 is 0.30000000000000004 as a double.
    assert.equal(usdToNano(0.1 + 0.2, 'up'), 300_000_001n);
    assert.equal(usdToNano(0.1 + 0.2, 'down'), 300_000_000n);
    assert.equal(usdToNano(1e-10, 'up'), 1n);
    assert.equal(usdToNano(1e-10, 'down'), 0n);
    assert.equal(usdToNano(5e-324, 'up'), 1n);
    assert.equal(usdToNano(0.0000000011, 'up'), 2n);
  });

  it('refuses an amount that is not a finite number of zero or more', () => {
    for (const bad of [Number.NaN, Infinity, -Infinity, -1, -1e-12]) assert.throws(() => usdToNano(bad, 'up'), RangeError, String(bad));
  });

  it('turns nano-dollars back into dollars for display', () => {
    assert.equal(nanoToUsd(56_288_995n), 0.056288995);
    assert.equal(nanoToUsd(228_000_000_000n), 228);
    assert.equal(nanoToUsd(39_900_000_000n), 39.9);
    assert.equal(nanoToUsd(1n), 0.000000001);
    assert.equal(nanoToUsd(0n), 0);
  });

  it('puts the lines at a fraction of the budget, rounded down', () => {
    assert.equal(fractionOf(240_000_000_000n, 0.95), 228_000_000_000n);
    assert.equal(fractionOf(42_000_000_000n, 0.95), 39_900_000_000n);
    assert.equal(fractionOf(240_000_000_000n, 0.5), 120_000_000_000n);
    assert.equal(fractionOf(42_000_000_000n, 1), 42_000_000_000n);
    assert.equal(fractionOf(3n, 0.5), 1n);
    const l = budget.providers.get(A);
    assert.deepEqual([l?.budgetNano, l?.stopLineNano, l?.noticeLineNano], [240_000_000_000n, 228_000_000_000n, 120_000_000_000n]);
  });
});

// ------------------------------------------------------------ the budget

describe('the budget configuration', () => {
  it('reads the budget section of the fixture and of config/loop.yaml', () => {
    assert.deepEqual([...budget.providers.keys()], [A, F]);
    const real = loadBudget(REAL_LOOP_CONFIG_PATH);
    assert.equal(real.stopFraction, 0.95);
    assert.equal(real.noticeFraction, 0.5);
    assert.equal(real.providers.get(A)?.budgetNano, 240_000_000_000n);
    assert.equal(real.providers.get(F)?.budgetNano, 42_000_000_000n);
    assert.deepEqual([...real.providers.keys()].sort(), [A, F]);
  });

  it('refuses a budget that is missing, not a finite positive number, or has fractions out of range', () => {
    const good = { stop_fraction: 0.95, notice_fraction: 0.5, providers: { [A]: { usd: 240 } } };
    const cases: [unknown, RegExp][] = [
      [{}, /no budget section/],
      [{ budget: null }, /budget must be a mapping/],
      [{ budget: { ...good, providers: {} } }, /budget.providers must name 1 to 16 providers/],
      [{ budget: { ...good, providers: undefined } }, /budget.providers must name 1 to 16 providers/],
      [{ budget: { ...good, extra: 1 } }, /budget.extra is not accepted/],
      [{ budget: { stop_fraction: 0.95, providers: good.providers } }, /budget.notice_fraction must be a number above 0 and at most 1/],
      [{ budget: { ...good, providers: { [A]: {} } } }, /budget.providers.anthropic.usd must be a finite number above 0/],
      [{ budget: { ...good, providers: { [A]: { usd: '240' } } } }, /usd must be a finite number above 0/],
      [{ budget: { ...good, providers: { [A]: { usd: 0 } } } }, /usd must be a finite number above 0/],
      [{ budget: { ...good, providers: { [A]: { usd: -240 } } } }, /usd must be a finite number above 0/],
      [{ budget: { ...good, providers: { [A]: { usd: Infinity } } } }, /usd must be a finite number above 0/],
      [{ budget: { ...good, providers: { [A]: { usd: Number.NaN } } } }, /usd must be a finite number above 0/],
      [{ budget: { ...good, providers: { [A]: { usd: true } } } }, /usd must be a finite number above 0/],
      [{ budget: { ...good, providers: { [A]: { usd: 2_000_000 } } } }, /usd must be a finite number above 0 and at most 1000000/],
      [{ budget: { ...good, providers: { [A]: { usd: 1e-12 } } } }, /too small/],
      [{ budget: { ...good, providers: { [A]: { usd: 240, extra: 1 } } } }, /budget.providers.anthropic.extra is not accepted/],
      [{ budget: { ...good, providers: { Anthropic: { usd: 240 } } } }, /budget.providers has a name that is not accepted/],
      [{ budget: { ...good, stop_fraction: 0 } }, /budget.stop_fraction must be a number above 0 and at most 1/],
      [{ budget: { ...good, stop_fraction: 1.01 } }, /budget.stop_fraction must be a number above 0 and at most 1/],
      [{ budget: { ...good, stop_fraction: -0.5 } }, /budget.stop_fraction must be a number above 0 and at most 1/],
      [{ budget: { ...good, stop_fraction: Number.NaN } }, /budget.stop_fraction must be a number above 0 and at most 1/],
      [{ budget: { ...good, stop_fraction: '0.95' } }, /budget.stop_fraction must be a number above 0 and at most 1/],
      [{ budget: { ...good, notice_fraction: 0.96 } }, /budget.notice_fraction must not be above budget.stop_fraction/],
    ];
    for (const [data, message] of cases) assert.throws(() => budgetFromData(data), (err: unknown) => err instanceof BudgetError && message.test(err.message), message.source);
    assert.equal(budgetFromData({ budget: { ...good, stop_fraction: 1, notice_fraction: 1 } }).providers.get(A)?.stopLineNano, 240_000_000_000n);
  });

  it('refuses a budget file that cannot be read or is not plain YAML', () => {
    within(tempDir(), (dir) => {
      const file = path.join(dir, 'loop.yaml');
      assert.throws(() => loadBudget(file), /cannot be read/);
      const cases: [string, RegExp][] = [
        ['budget: [', /not valid YAML/],
        ['budget:\n  stop_fraction: 0.95\n  stop_fraction: 0.9\n', /not valid YAML/],
        ['x: &a {usd: 1}\nbudget:\n  stop_fraction: 0.95\n  notice_fraction: 0.5\n  providers:\n    anthropic: *a\n', /alias/],
        ['budget:\n  stop_fraction: .inf\n  notice_fraction: 0.5\n  providers:\n    anthropic:\n      usd: 1\n', /stop_fraction must be a number/],
        ['budget:\n  stop_fraction: 0.95\n  notice_fraction: 0.5\n  providers:\n    anthropic:\n      usd: .nan\n', /usd must be a finite number/],
      ];
      for (const [text, message] of cases) {
        writeFileSync(file, text);
        assert.throws(() => loadBudget(file), (err: unknown) => err instanceof BudgetError && message.test(err.message), text);
      }
      writeFileSync(file, Buffer.from([0x62, 0x3a, 0xff]));
      assert.throws(() => loadBudget(file), /not valid UTF-8/);
    });
  });
});

// ------------------------------------------------------------ the stop line

describe('the stop line', () => {
  it('allows a reservation that ends exactly at the line', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      assert.equal(l.settle({ ref: 'before-ledger', provider: A, usd: 200 }).status, 200);
      const r = l.reserve({ ref: 'run-1', provider: A, usd: 28 });
      assert.equal(r.status, 200);
      assert.equal(r.body['allowed'], true);
      const s = providerOf(l, A);
      assert.deepEqual([s['spent_usd'], s['reserved_usd'], s['free_usd'], s['over_stop_line']], [200, 28, 0, false]);
    });
  });

  it('refuses a reservation one nano-dollar above the line, and holds nothing for it', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 'before-ledger', provider: A, usd: 200 });
      const before = journal(dir);
      const r = l.reserve({ ref: 'run-1', provider: A, usd: 28.000000001 });
      assert.equal(r.status, 409);
      assert.equal(r.body['error'], LEDGER_TEXT.refused);
      assert.equal(r.body['allowed'], false);
      assert.equal((r.body['ledger'] as Row)['free_usd'], 28);
      assert.equal(providerOf(l, A)['reserved_usd'], 0);
      assert.equal(journal(dir), before);
    });
  });

  it('allows a reservation one nano-dollar below the line, and then exactly one more nano-dollar', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 'before-ledger', provider: A, usd: 200 });
      assert.equal(l.reserve({ ref: 'run-1', provider: A, usd: 27.999999999 }).status, 200);
      assert.equal(providerOf(l, A)['free_usd'], 0.000000001);
      assert.equal(l.reserve({ ref: 'run-2', provider: A, usd: 0.000000001 }).status, 200);
      assert.equal(l.reserve({ ref: 'run-3', provider: A, usd: 0.000000001 }).status, 409);
    });
  });

  it('counts the line on fireworks, USD 39.90', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      assert.equal(l.reserve({ ref: 'f-1', provider: F, usd: 39.9 }).status, 200);
      assert.equal(l.reserve({ ref: 'f-2', provider: F, usd: 0.000000001 }).status, 409);
      // The other provider's line is its own.
      assert.equal(l.reserve({ ref: 'a-1', provider: A, usd: 228 }).status, 200);
    });
  });

  it('does not let floating point decide: 0.1 and 0.2 fit under a line of 0.3', () => {
    within(tempDir(), (dir) => {
      assert.ok(0.1 + 0.2 > 0.3);
      const l = open(dir, budgetOf(0.3));
      assert.equal(l.reserve({ ref: 'r1', provider: A, usd: 0.1 }).status, 200);
      assert.equal(l.reserve({ ref: 'r2', provider: A, usd: 0.2 }).status, 200);
      assert.equal(l.reserve({ ref: 'r3', provider: A, usd: 0.000000001 }).status, 409);
      assert.equal(providerOf(l, A)['reserved_usd'], 0.3);
    });
  });

  it('rounds a reservation and a spend up, so a sliver past nine decimals is counted', () => {
    within(tempDir(), (dir) => {
      const l = open(dir, budgetOf(1));
      // 1.0000000001 rounds up to 1.000000001, one nano-dollar past the line.
      assert.equal(l.reserve({ ref: 'r1', provider: A, usd: 1.0000000001 }).status, 409);
      // 0.9999999991 rounds up to exactly the line.
      assert.equal(l.reserve({ ref: 'r1', provider: A, usd: 0.9999999991 }).body['reserved_usd'], 1);
      assert.equal(l.release('r1').status, 200);
      assert.equal(l.reserve({ ref: 'r2', provider: A, usd: 0.999999999 }).status, 200);
      const s = l.settle({ ref: 's1', provider: A, usd: 1e-12 });
      assert.equal(s.body['spent_usd'], 0.000000001);
      assert.equal(providerOf(l, A)['free_usd'], 0);
    });
  });

  it('lets a refused ref try again once money is free, since a refusal records nothing', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      assert.equal(l.reserve({ ref: 'big', provider: F, usd: 30 }).status, 200);
      assert.equal(l.reserve({ ref: 'next', provider: F, usd: 10 }).status, 409);
      assert.equal(l.release('big').status, 200);
      assert.equal(l.reserve({ ref: 'next', provider: F, usd: 10 }).status, 200);
    });
  });

  it('records a settle past the line and shows the provider as over, and refuses what follows', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      const s = l.settle({ ref: 'huge', provider: F, usd: 50 });
      assert.equal(s.status, 200);
      const row = providerOf(l, F);
      assert.deepEqual([row['spent_usd'], row['free_usd'], row['over_stop_line']], [50, 0, true]);
      assert.equal(l.reserve({ ref: 'more', provider: F, usd: 0.000000001 }).status, 409);
    });
  });

  it('refuses an unconfigured provider in every operation, by a lookup no prototype can answer', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      for (const p of ['openai', 'Anthropic', 'constructor', '__proto__', 'toString', 'hasOwnProperty', '']) {
        assert.equal(l.hasProvider(p), false, p);
        assert.deepEqual(l.reserve({ ref: 'r', provider: p, usd: 1 }), { status: 400, body: { error: LEDGER_TEXT.unknownProvider } }, p);
        assert.deepEqual(l.settle({ ref: 'r', provider: p, usd: 1 }), { status: 400, body: { error: LEDGER_TEXT.unknownProvider } }, p);
        assert.deepEqual(l.ack(p), { status: 400, body: { error: LEDGER_TEXT.unknownProvider } }, p);
      }
      assert.equal(journal(dir), '');
    });
  });
});

// ------------------------------------------------------------ repeated refs

describe('a ref sent twice', () => {
  it('reserve twice with the same amount holds the money once and says it was a repeat', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      const first = l.reserve({ ref: 'run-1', provider: A, usd: 1 });
      const second = l.reserve({ ref: 'run-1', provider: A, usd: 1 });
      assert.deepEqual([first.status, first.body['duplicate'], second.status, second.body['duplicate'], second.body['allowed']], [200, false, 200, true, true]);
      assert.equal(providerOf(l, A)['reserved_usd'], 1);
      assert.equal(journal(dir).split('\n').filter(Boolean).length, 1);
    });
  });

  it('reserve with the same ref and another amount or provider is a conflict', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'run-1', provider: A, usd: 1 });
      assert.deepEqual(l.reserve({ ref: 'run-1', provider: A, usd: 2 }), { status: 409, body: { error: LEDGER_TEXT.reservedOtherwise } });
      assert.deepEqual(l.reserve({ ref: 'run-1', provider: F, usd: 1 }), { status: 409, body: { error: LEDGER_TEXT.reservedOtherwise } });
      assert.equal(providerOf(l, A)['reserved_usd'], 1);
      assert.equal(providerOf(l, F)['reserved_usd'], 0);
    });
  });

  it('reserve on a ref that was settled or released is refused, so a late retry holds nothing', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'done', provider: A, usd: 1 });
      l.settle({ ref: 'done', provider: A, usd: 0.5 });
      l.reserve({ ref: 'dropped', provider: A, usd: 1 });
      l.release('dropped');
      l.release('never-reserved');
      for (const ref of ['done', 'dropped', 'never-reserved']) assert.deepEqual(l.reserve({ ref, provider: A, usd: 1 }), { status: 409, body: { error: LEDGER_TEXT.closed } }, ref);
      assert.equal(providerOf(l, A)['reserved_usd'], 0);
    });
  });

  it('settle releases the reservation and records the spend, more or less than was reserved', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'cheap', provider: A, usd: 1 });
      l.reserve({ ref: 'dear', provider: A, usd: 1 });
      const cheap = l.settle({ ref: 'cheap', provider: A, usd: 0.056288995, model: 'claude-haiku-5-5', issue_key: 'ROA-5', source: 'live' });
      assert.deepEqual([cheap.status, cheap.body['spent_usd'], cheap.body['released_usd'], cheap.body['duplicate']], [200, 0.056288995, 1, false]);
      const dear = l.settle({ ref: 'dear', provider: A, usd: 1.3 });
      assert.equal(dear.body['released_usd'], 1);
      const row = providerOf(l, A);
      assert.deepEqual([row['spent_usd'], row['reserved_usd'], row['open_reservations']], [1.356288995, 0, 0]);
      const line = JSON.parse(journal(dir).split('\n')[2] ?? '') as Row;
      assert.deepEqual([line['model'], line['issue_key'], line['source'], line['nano']], ['claude-haiku-5-5', 'ROA-5', 'live', '56288995']);
    });
  });

  it('settle without a reservation is accepted, for spend from before the ledger', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      const r = l.settle({ ref: 'before-ledger-1', provider: F, usd: 0.15, source: 'backfill' });
      assert.deepEqual([r.status, r.body['released_usd']], [200, 0]);
      assert.equal(providerOf(l, F)['spent_usd'], 0.15);
    });
  });

  it('settle twice with the same amount counts once, and with another amount is a conflict', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'run-1', provider: A, usd: 1 });
      assert.equal(l.settle({ ref: 'run-1', provider: A, usd: 0.4 }).body['duplicate'], false);
      const again = l.settle({ ref: 'run-1', provider: A, usd: 0.4 });
      assert.deepEqual([again.status, again.body['duplicate'], again.body['released_usd']], [200, true, 0]);
      assert.deepEqual(l.settle({ ref: 'run-1', provider: A, usd: 0.5 }), { status: 409, body: { error: LEDGER_TEXT.settledOtherwise } });
      assert.deepEqual(l.settle({ ref: 'run-1', provider: F, usd: 0.4 }), { status: 409, body: { error: LEDGER_TEXT.settledOtherwise } });
      assert.equal(providerOf(l, A)['spent_usd'], 0.4);
      assert.equal(providerOf(l, F)['spent_usd'], 0);
    });
  });

  it('settle for another provider than the reservation is a conflict and changes nothing', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'run-1', provider: A, usd: 1 });
      assert.deepEqual(l.settle({ ref: 'run-1', provider: F, usd: 0.4 }), { status: 409, body: { error: LEDGER_TEXT.otherProvider } });
      assert.deepEqual([providerOf(l, A)['reserved_usd'], providerOf(l, F)['spent_usd']], [1, 0]);
    });
  });

  it('settle after a release is accepted, because the money was spent after all', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'run-1', provider: A, usd: 1 });
      l.release('run-1');
      const s = l.settle({ ref: 'run-1', provider: A, usd: 0.7 });
      assert.deepEqual([s.status, s.body['released_usd']], [200, 0]);
      assert.deepEqual([providerOf(l, A)['spent_usd'], providerOf(l, A)['reserved_usd']], [0.7, 0]);
    });
  });

  it('release frees a reservation once, a repeat says so, and a release after a settle is a conflict', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'run-1', provider: A, usd: 1 });
      const first = l.release('run-1');
      assert.deepEqual([first.status, first.body['released_usd'], first.body['held'], first.body['duplicate']], [200, 1, true, false]);
      const second = l.release('run-1');
      assert.deepEqual([second.status, second.body['released_usd'], second.body['duplicate']], [200, 0, true]);
      assert.equal(providerOf(l, A)['reserved_usd'], 0);
      l.settle({ ref: 'run-2', provider: A, usd: 0.1 });
      assert.deepEqual(l.release('run-2'), { status: 409, body: { error: LEDGER_TEXT.alreadySettled } });
    });
  });

  it('release of a ref never reserved closes it and holds nothing', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      const r = l.release('ghost');
      assert.deepEqual([r.status, r.body['held'], r.body['released_usd'], r.body['provider']], [200, false, 0, null]);
      assert.equal(l.release('ghost').body['duplicate'], true);
    });
  });
});

// ------------------------------------------------------------ notice line

describe('the notice line', () => {
  it('is crossed exactly once, by spent money, at the line itself', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      // Reservations do not count towards the notice.
      assert.equal(l.reserve({ ref: 'held', provider: A, usd: 200 }).status, 200);
      assert.equal(providerOf(l, A)['notice_crossed'], false);
      l.release('held');
      const below = l.settle({ ref: 's1', provider: A, usd: 119.999999999 });
      assert.equal(below.body['notice_crossed_now'], false);
      assert.equal(providerOf(l, A)['notice_crossed'], false);
      const at = l.settle({ ref: 's2', provider: A, usd: 0.000000001 });
      assert.equal(at.body['notice_crossed_now'], true);
      const row = providerOf(l, A);
      assert.equal(row['notice_crossed'], true);
      const crossedAt = row['notice_crossed_at'];
      assert.equal(typeof crossedAt, 'string');
      assert.equal(l.settle({ ref: 's2', provider: A, usd: 0.000000001 }).body['notice_crossed_now'], false);
      assert.equal(l.settle({ ref: 's3', provider: A, usd: 5 }).body['notice_crossed_now'], false);
      assert.equal(providerOf(l, A)['notice_crossed_at'], crossedAt);
      assert.equal(providerOf(l, F)['notice_crossed'], false);

      const again = open(dir);
      assert.equal(providerOf(again, A)['notice_crossed_at'], crossedAt);
      assert.equal(again.settle({ ref: 's4', provider: A, usd: 1 }).body['notice_crossed_now'], false);
    });
  });

  it('is crossed by one settle that jumps past it', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      assert.equal(l.settle({ ref: 'backfill', provider: F, usd: 30 }).body['notice_crossed_now'], true);
    });
  });

  it('is acknowledged once it is crossed, and the acknowledgement survives a restart', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      assert.deepEqual(l.ack(A), { status: 409, body: { error: LEDGER_TEXT.notCrossed } });
      l.settle({ ref: 's1', provider: A, usd: 121 });
      assert.equal(providerOf(l, A)['notice_acknowledged'], false);
      const ack = l.ack(A);
      assert.deepEqual([ack.status, ack.body['duplicate']], [200, false]);
      const at = providerOf(l, A)['notice_acknowledged_at'];
      assert.equal(typeof at, 'string');
      const again = l.ack(A);
      assert.deepEqual([again.status, again.body['duplicate']], [200, true]);
      assert.equal(providerOf(l, A)['notice_acknowledged_at'], at);
      const reopened = open(dir);
      assert.deepEqual([providerOf(reopened, A)['notice_acknowledged'], providerOf(reopened, A)['notice_acknowledged_at']], [true, at]);
    });
  });

  it('an acknowledgement given for another notice line does not silence the current one', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 's1', provider: A, usd: 121 });
      l.ack(A);
      // The owner raises the budget, so the notice line moves to USD 150.
      const raised = budgetFromData({ budget: { stop_fraction: 0.95, notice_fraction: 0.5, providers: { [A]: { usd: 300 }, [F]: { usd: 42 } } } });
      const after = open(dir, raised);
      assert.equal(after.problem, undefined);
      assert.deepEqual([providerOf(after, A)['notice_crossed'], providerOf(after, A)['notice_acknowledged']], [false, false]);
      assert.equal(after.settle({ ref: 's2', provider: A, usd: 30 }).body['notice_crossed_now'], true);
      assert.equal(providerOf(after, A)['notice_acknowledged'], false);
    });
  });
});

// ------------------------------------------------------------ persistence

describe('the journal', () => {
  it('carries a reservation across a restart, and the settle after it', () => {
    within(tempDir(), (dir) => {
      const first = open(dir);
      first.reserve({ ref: 'run-1', provider: A, usd: 1 });
      const second = open(dir);
      assert.equal(second.problem, undefined);
      assert.equal(providerOf(second, A)['reserved_usd'], 1);
      assert.equal(second.reserve({ ref: 'run-1', provider: A, usd: 1 }).body['duplicate'], true);
      assert.equal(second.settle({ ref: 'run-1', provider: A, usd: 0.6 }).body['released_usd'], 1);
      const third = open(dir);
      assert.deepEqual([providerOf(third, A)['spent_usd'], providerOf(third, A)['reserved_usd']], [0.6, 0]);
      assert.equal(third.settle({ ref: 'run-1', provider: A, usd: 0.6 }).body['duplicate'], true);
      assert.deepEqual(third.reserve({ ref: 'run-1', provider: A, usd: 1 }).body, { error: LEDGER_TEXT.closed });
      assert.equal(providerOf(third, A)['spent_usd'], 0.6);
    });
  });

  it('after a crash at any byte, keeps every whole entry, counts none twice and accepts the next', () => {
    const work = tempDir();
    const scratch = tempDir();
    try {
      const l = open(work);
      const ops: (() => LedgerAnswer)[] = [
        () => l.reserve({ ref: 'r1', provider: A, usd: 1.5, model: 'claude-haiku-5-5', issue_key: 'ROA-5', source: 'live' }),
        () => l.settle({ ref: 'backfill', provider: A, usd: 119 }),
        () => l.reserve({ ref: 'r2', provider: F, usd: 2 }),
        () => l.settle({ ref: 'r1', provider: A, usd: 1.25 }),
        () => l.ack(A),
        () => l.release('r2'),
        () => l.release('ghost'),
        () => l.reserve({ ref: 'r3', provider: A, usd: 0.056288995 }),
      ];
      const ends = [0];
      const views = [JSON.stringify({ p: l.view().body['providers'], r: l.view().body['reservations'] })];
      for (const op of ops) {
        assert.equal(op().status, 200);
        ends.push(Buffer.byteLength(journal(work)));
        views.push(JSON.stringify({ p: l.view().body['providers'], r: l.view().body['reservations'] }));
      }
      const bytes = readFileSync(path.join(work, LEDGER_FILE));
      for (let cut = 0; cut <= bytes.length; cut++) {
        rmSync(path.join(scratch, LEDGER_FILE), { force: true });
        writeFileSync(path.join(scratch, LEDGER_FILE), bytes.subarray(0, cut));
        let whole = 0;
        while (whole + 1 < ends.length && (ends[whole + 1] ?? Infinity) <= cut) whole++;
        const back = open(scratch);
        assert.equal(back.problem, undefined, `cut ${String(cut)}`);
        const v = back.view();
        assert.equal(JSON.stringify({ p: v.body['providers'], r: v.body['reservations'] }), views[whole], `cut ${String(cut)}`);
        assert.deepEqual(v.body['journal'], { entries: whole, torn_bytes_dropped: cut - (ends[whole] ?? 0) }, `cut ${String(cut)}`);
        assert.equal(back.settle({ ref: 'after-crash', provider: F, usd: 0.1 }).status, 200, `cut ${String(cut)}`);
        const next = open(scratch);
        assert.equal(next.problem, undefined, `cut ${String(cut)}`);
        assert.equal((next.view().body['journal'] as Row)['entries'], whole + 1, `cut ${String(cut)}`);
      }
    } finally {
      cleanup(work);
      cleanup(scratch);
    }
  });

  it('drops a torn last line, says so, keeps earlier entries and cuts the file back to them', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 's1', provider: A, usd: 3 });
      const whole = journal(dir);
      const torn = '{"op":"settle","ref":"s2","provider":"anthropic","nano":"5000000000","at":"2026-12-04T10:00:09.000Z"}';
      writeFileSync(path.join(dir, LEDGER_FILE), whole + torn);
      const back = open(dir);
      assert.equal(back.problem, undefined);
      assert.equal(back.tornBytesDropped, Buffer.byteLength(torn));
      assert.equal(providerOf(back, A)['spent_usd'], 3);
      assert.equal(journal(dir), whole);
      // A complete entry without its line break was never confirmed to anyone, and is dropped too.
      assert.equal(back.settle({ ref: 's2', provider: A, usd: 5 }).status, 200);
      assert.equal(providerOf(open(dir), A)['spent_usd'], 8);
    });
  });

  it('refuses everything when the journal cannot be read, and leaves the file as it was', () => {
    const bad: [string, string | Buffer][] = [
      ['a line that is not JSON', 'not json\n'],
      ['a line with a repeated key', '{"op":"release","ref":"a","ref":"b","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['an unknown operation', '{"op":"refund","ref":"a","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['an unknown field', '{"op":"release","ref":"a","at":"2026-12-04T10:00:00.000Z","x":1}\n'],
      ['an amount that is a number', '{"op":"settle","ref":"a","provider":"anthropic","nano":5,"at":"2026-12-04T10:00:00.000Z"}\n'],
      ['an amount with a sign', '{"op":"settle","ref":"a","provider":"anthropic","nano":"-5","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['a reservation of nothing', '{"op":"reserve","ref":"a","provider":"anthropic","nano":"0","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['a provider that is not configured', '{"op":"settle","ref":"a","provider":"openai","nano":"5","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['a time that is not a time', '{"op":"release","ref":"a","at":"yesterday"}\n'],
      ['a ref reserved twice', '{"op":"reserve","ref":"a","provider":"anthropic","nano":"5","at":"2026-12-04T10:00:00.000Z"}\n{"op":"reserve","ref":"a","provider":"anthropic","nano":"5","at":"2026-12-04T10:00:01.000Z"}\n'],
      ['a ref settled twice', '{"op":"settle","ref":"a","provider":"anthropic","nano":"5","at":"2026-12-04T10:00:00.000Z"}\n{"op":"settle","ref":"a","provider":"anthropic","nano":"5","at":"2026-12-04T10:00:01.000Z"}\n'],
      ['an empty line', '\n'],
      ['a broken line before a good one', '{"op":\n{"op":"release","ref":"a","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['bytes that are not UTF-8', Buffer.concat([Buffer.from('{"op":"release","ref":"'), Buffer.from([0xff]), Buffer.from('","at":"2026-12-04T10:00:00.000Z"}\n')])],
    ];
    for (const [name, content] of bad) {
      within(tempDir(), (dir) => {
        writeFileSync(path.join(dir, LEDGER_FILE), content);
        const l = open(dir);
        assert.equal(l.problem, 'unreadable', name);
        const refused = { status: 503, body: { error: LEDGER_TEXT.unreadable } };
        assert.deepEqual(l.reserve({ ref: 'r', provider: A, usd: 1 }), refused, name);
        assert.deepEqual(l.settle({ ref: 'r', provider: A, usd: 1 }), refused, name);
        assert.deepEqual(l.release('r'), refused, name);
        assert.deepEqual(l.ack(A), refused, name);
        assert.deepEqual(l.view(), refused, name);
        assert.deepEqual(readFileSync(path.join(dir, LEDGER_FILE)), Buffer.from(content), name);
      });
    }
  });

  it('refuses everything when the journal is larger than the ledger reads', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 's1', provider: A, usd: 1 });
      const size = Buffer.byteLength(journal(dir));
      assert.equal(open(dir, budget, { maxJournalBytes: size }).problem, undefined);
      const over = open(dir, budget, { maxJournalBytes: size - 1 });
      assert.equal(over.problem, 'unreadable');
      assert.equal(over.view().status, 503);
    });
  });

  it('refuses a change that would take the journal past the size it reads at start', () => {
    within(tempDir(), (dir) => {
      const l = open(dir, budget, { maxJournalBytes: 200 });
      assert.equal(l.settle({ ref: 's1', provider: A, usd: 1 }).status, 200);
      const before = journal(dir);
      assert.deepEqual(l.settle({ ref: 's2', provider: A, usd: 1, model: 'claude-haiku-5-5', issue_key: 'ROA-5', source: 'live' }), { status: 503, body: { error: LEDGER_TEXT.full } });
      assert.equal(journal(dir), before);
      assert.equal(providerOf(l, A)['spent_usd'], 1);
      const back = open(dir, budget, { maxJournalBytes: 200 });
      assert.equal(back.problem, undefined);
      assert.equal(providerOf(back, A)['spent_usd'], 1);
    });
  });

  it('refuses everything when the journal is a directory, for root as well', () => {
    within(tempDir(), (dir) => {
      mkdirSync(path.join(dir, LEDGER_FILE));
      const l = open(dir);
      assert.equal(l.problem, 'unreadable');
      assert.equal(l.reserve({ ref: 'r', provider: A, usd: 1 }).status, 503);
    });
  });

  it('starts empty only when there is no journal at all', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      assert.equal(l.problem, undefined);
      assert.deepEqual(l.view().body['journal'], { entries: 0, torn_bytes_dropped: 0 });
      assert.equal(journal(dir), '');
    });
  });
});

// ------------------------------------------------------------ write failures

function failing(plan: { write?: boolean; fsync?: boolean; truncate?: boolean }): { fs: LedgerFs; arm(): void } {
  let armed = false;
  return {
    arm: () => {
      armed = true;
    },
    fs: {
      ...REAL_LEDGER_FS,
      write: (fd, data) => {
        if (armed && plan.write === true) {
          armed = plan.truncate === true;
          // Half the line reaches the file before the failure.
          REAL_LEDGER_FS.write(fd, data.subarray(0, Math.floor(data.length / 2)));
          throw new Error('EIO');
        }
        REAL_LEDGER_FS.write(fd, data);
      },
      fsync: (fd) => {
        if (armed && plan.fsync === true) {
          armed = false;
          throw new Error('EIO');
        }
        REAL_LEDGER_FS.fsync(fd);
      },
      truncate: (fd, length) => {
        if (armed && plan.truncate === true) throw new Error('EIO');
        REAL_LEDGER_FS.truncate(fd, length);
      },
    },
  };
}

describe('a journal that cannot be written', () => {
  for (const [name, plan] of [
    ['a write', { write: true }],
    ['an fsync', { fsync: true }],
  ] as const) {
    it(`records nothing when ${name} fails, takes the file back to its last whole entry and goes on`, () => {
      within(tempDir(), (dir) => {
        const f = failing(plan);
        const l = open(dir, budget, { fs: f.fs });
        l.reserve({ ref: 'r1', provider: A, usd: 1 });
        const before = journal(dir);
        f.arm();
        assert.deepEqual(l.reserve({ ref: 'r2', provider: A, usd: 2 }), { status: 500, body: { error: LEDGER_TEXT.notWritten } });
        assert.equal(journal(dir), before);
        assert.equal(providerOf(l, A)['reserved_usd'], 1);
        assert.equal(l.reserve({ ref: 'r2', provider: A, usd: 2 }).body['duplicate'], false);
        const back = open(dir);
        assert.equal(back.problem, undefined);
        assert.equal(providerOf(back, A)['reserved_usd'], 3);
      });
    });
  }

  it('stops accepting anything when the file cannot be taken back either', () => {
    within(tempDir(), (dir) => {
      const f = failing({ write: true, truncate: true });
      const l = open(dir, budget, { fs: f.fs });
      l.reserve({ ref: 'r1', provider: A, usd: 1 });
      f.arm();
      assert.deepEqual(l.reserve({ ref: 'r2', provider: A, usd: 2 }), { status: 503, body: { error: LEDGER_TEXT.unwritable } });
      assert.equal(l.problem, 'unwritable');
      assert.deepEqual(l.settle({ ref: 'r1', provider: A, usd: 1 }), { status: 503, body: { error: LEDGER_TEXT.unwritable } });
      // At the next start the half-written line is a torn tail and is dropped.
      const back = open(dir);
      assert.equal(back.problem, undefined);
      assert.ok(back.tornBytesDropped > 0);
      assert.equal(providerOf(back, A)['reserved_usd'], 1);
    });
  });
});

// ------------------------------------------------------------ over HTTP

/** Sends the headers and part of the body, and the rest only when asked. */
function heldRequest(url: string, route: string, body: string): { started: Promise<void>; finish(): void; reply: Promise<{ status: number; text: string }> } {
  const { port } = new URL(url);
  const sock = net.connect(Number(port), '127.0.0.1');
  let reply = '';
  const started = new Promise<void>((resolve) => {
    sock.on('connect', () => {
      sock.write(`POST ${route} HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${String(Buffer.byteLength(body))}\r\nconnection: close\r\n\r\n`);
      sock.write(body.slice(0, 5), () => resolve());
    });
  });
  const done = new Promise<{ status: number; text: string }>((resolve, reject) => {
    sock.on('data', (d: Buffer) => (reply += d.toString('utf8')));
    sock.on('error', reject);
    sock.on('close', () => resolve({ status: Number(reply.split(' ')[1] ?? 0), text: reply.slice(reply.indexOf('\r\n\r\n') + 4) }));
  });
  return {
    started,
    finish: () => sock.write(body.slice(5)),
    reply: done,
  };
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('reservations that arrive together', () => {
  it('two that each fit alone and not together: exactly one is allowed', async () => {
    const c = await startControl();
    try {
      await call(`${c.url}/ledger/settle`, 'POST', { ref: 'before', provider: F, usd: 30 });
      // 9.90 is free below the line. Each asks for 6.
      const one = heldRequest(c.url, '/ledger/reserve', JSON.stringify({ ref: 'run-1', provider: F, usd: 6 }));
      const two = heldRequest(c.url, '/ledger/reserve', JSON.stringify({ ref: 'run-2', provider: F, usd: 6 }));
      await Promise.all([one.started, two.started]);
      await pause(100);
      one.finish();
      two.finish();
      const answers = await Promise.all([one.reply, two.reply]);
      assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
      const state = await call(`${c.url}/ledger`, 'GET');
      assert.equal(((state.body['providers'] as Record<string, Row>)[F] ?? {})['reserved_usd'], 6);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('fifty at once against a line that holds thirty-nine: thirty-nine are allowed', async () => {
    const c = await startControl();
    try {
      const answers = await Promise.all(Array.from({ length: 50 }, (_, i) => call(`${c.url}/ledger/reserve`, 'POST', { ref: `run-${String(i)}`, provider: F, usd: 1 })));
      assert.equal(answers.filter((a) => a.status === 200).length, 39);
      assert.equal(answers.filter((a) => a.status === 409).length, 11);
      const state = await call(`${c.url}/ledger`, 'GET');
      assert.equal(((state.body['providers'] as Record<string, Row>)[F] ?? {})['reserved_usd'], 39);
      const back = open(c.dataDir);
      assert.equal(providerOf(back, F)['reserved_usd'], 39);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });
});

describe('the ledger routes', () => {
  it('answer the state of every provider', async () => {
    const c = await startControl();
    try {
      const r = await call(`${c.url}/ledger`, 'GET');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        providers: {
          anthropic: {
            budget_usd: 240,
            stop_fraction: 0.95,
            notice_fraction: 0.5,
            stop_line_usd: 228,
            notice_line_usd: 120,
            spent_usd: 0,
            reserved_usd: 0,
            free_usd: 228,
            open_reservations: 0,
            over_stop_line: false,
            notice_crossed: false,
            notice_crossed_at: null,
            notice_acknowledged: false,
            notice_acknowledged_at: null,
          },
          fireworks: {
            budget_usd: 42,
            stop_fraction: 0.95,
            notice_fraction: 0.5,
            stop_line_usd: 39.9,
            notice_line_usd: 21,
            spent_usd: 0,
            reserved_usd: 0,
            free_usd: 39.9,
            open_reservations: 0,
            over_stop_line: false,
            notice_crossed: false,
            notice_crossed_at: null,
            notice_acknowledged: false,
            notice_acknowledged_at: null,
          },
        },
        reservations: [],
        journal: { entries: 0, torn_bytes_dropped: 0 },
      });
      assert.equal((await call(`${c.url}/healthz`, 'GET')).body['ledger'], 'ok');
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('reserve, settle, release and acknowledge over HTTP', async () => {
    const c = await startControl();
    try {
      const reserve = await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'ROA-5.1', provider: A, usd: 1, model: 'claude-haiku-5-5', issue_key: 'ROA-5', source: 'live' });
      assert.equal(reserve.status, 200);
      assert.deepEqual([reserve.body['allowed'], reserve.body['duplicate'], reserve.body['ref'], reserve.body['provider'], reserve.body['reserved_usd']], [true, false, 'ROA-5.1', A, 1]);
      assert.equal((reserve.body['ledger'] as Row)['free_usd'], 227);
      const listed = await call(`${c.url}/ledger`, 'GET');
      const open1 = listed.body['reservations'] as Row[];
      assert.equal(open1.length, 1);
      assert.deepEqual([open1[0]?.['ref'], open1[0]?.['provider'], open1[0]?.['usd']], ['ROA-5.1', A, 1]);
      const settle = await call(`${c.url}/ledger/settle`, 'POST', { ref: 'ROA-5.1', provider: A, usd: 0.056288995 });
      assert.deepEqual([settle.status, settle.body['spent_usd'], settle.body['released_usd'], settle.body['notice_crossed_now']], [200, 0.056288995, 1, false]);
      const release = await call(`${c.url}/ledger/release`, 'POST', { ref: 'never-started' });
      assert.deepEqual([release.status, release.body['held']], [200, false]);
      assert.deepEqual(await call(`${c.url}/ledger/notice/ack`, 'POST', { provider: A }).then((a) => [a.status, a.body]), [409, { error: LEDGER_TEXT.notCrossed }]);
      await call(`${c.url}/ledger/settle`, 'POST', { ref: 'big', provider: A, usd: 130 });
      const ack = await call(`${c.url}/ledger/notice/ack`, 'POST', { provider: A });
      assert.equal(ack.status, 200);
      assert.equal((ack.body['ledger'] as Row)['notice_acknowledged'], true);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('refuses hostile input with fixed texts that do not repeat it', async () => {
    const c = await startControl();
    try {
      const ok = { ref: 'run-1', provider: A, usd: 1 };
      const cases: [string, unknown, string][] = [
        ['/ledger/reserve', { ...ok, usd: '1' }, 'body.usd must be a number above 0 and at most 100000'],
        ['/ledger/reserve', { ...ok, usd: -1 }, 'body.usd must be a number above 0 and at most 100000'],
        ['/ledger/reserve', { ...ok, usd: 0 }, 'body.usd must be a number above 0 and at most 100000'],
        ['/ledger/reserve', { ...ok, usd: 1e300 }, 'body.usd must be a number above 0 and at most 100000'],
        ['/ledger/reserve', { ...ok, usd: 100_000.000001 }, 'body.usd must be a number above 0 and at most 100000'],
        ['/ledger/reserve', '{"ref":"run-1","provider":"anthropic","usd":1e400}', 'body.usd must be a number above 0 and at most 100000'],
        ['/ledger/reserve', '{"ref":"run-1","provider":"anthropic","usd":-1e400}', 'body.usd must be a number above 0 and at most 100000'],
        ['/ledger/reserve', { ...ok, usd: null }, 'body.usd must be a number above 0 and at most 100000'],
        ['/ledger/reserve', { ...ok, usd: [1] }, 'body.usd must be a number above 0 and at most 100000'],
        ['/ledger/settle', { ...ok, usd: -0.000001 }, 'body.usd must be a number from 0 to 100000'],
        ['/ledger/settle', '{"ref":"run-1","provider":"anthropic","usd":1e400}', 'body.usd must be a number from 0 to 100000'],
        ['/ledger/settle', { ...ok, usd: { [MARKER]: 1 } }, 'body.usd must be a number from 0 to 100000'],
        ['/ledger/reserve', { ...ok, ref: 'x'.repeat(65) }, 'body.ref must be 1 to 64 characters'],
        ['/ledger/reserve', { ...ok, ref: '' }, 'body.ref must be 1 to 64 characters'],
        ['/ledger/reserve', { ...ok, ref: `${MARKER} x` }, 'body.ref is not in the accepted form'],
        ['/ledger/reserve', { ...ok, ref: `../${MARKER}` }, 'body.ref is not in the accepted form'],
        ['/ledger/reserve', { ...ok, ref: `${MARKER}é` }, 'body.ref is not in the accepted form'],
        ['/ledger/reserve', { ...ok, ref: `${MARKER}\n` }, 'body.ref holds a control character'],
        ['/ledger/reserve', { ...ok, ref: '__proto__' }, 'body.ref is not in the accepted form'],
        ['/ledger/reserve', { ...ok, ref: 7 }, 'body.ref must be a string'],
        ['/ledger/reserve', { ...ok, provider: MARKER }, LEDGER_TEXT.unknownProvider],
        ['/ledger/reserve', { ...ok, provider: '__proto__' }, LEDGER_TEXT.unknownProvider],
        ['/ledger/reserve', { ...ok, provider: 'constructor' }, LEDGER_TEXT.unknownProvider],
        ['/ledger/reserve', { ...ok, provider: 1 }, 'body.provider must be a string'],
        ['/ledger/settle', { ...ok, provider: 'Anthropic' }, LEDGER_TEXT.unknownProvider],
        ['/ledger/notice/ack', { provider: MARKER }, LEDGER_TEXT.unknownProvider],
        ['/ledger/notice/ack', { provider: A, ref: 'x' }, 'body.(field) is not accepted'],
        ['/ledger/reserve', { ...ok, [MARKER]: 1 }, 'body.(field) is not accepted'],
        ['/ledger/reserve', '{"ref":"run-1","provider":"anthropic","usd":1,"__proto__":{"x":1}}', 'body.(field) is not accepted'],
        ['/ledger/reserve', { provider: A, usd: 1 }, 'body.ref must be a string'],
        ['/ledger/reserve', [ok], 'body must be a JSON object'],
        ['/ledger/reserve', 'null', 'body must be a JSON object'],
        ['/ledger/reserve', { ...ok, model: { a: { b: { c: MARKER } } } }, 'body.model must be a string'],
        ['/ledger/reserve', { ...ok, model: `${MARKER} ${MARKER}` }, 'body.model is not in the accepted form'],
        ['/ledger/reserve', { ...ok, model: 'm'.repeat(101) }, 'body.model must be 1 to 100 characters'],
        ['/ledger/reserve', { ...ok, issue_key: MARKER }, 'body.issue_key is not in the accepted form'],
        ['/ledger/settle', { ...ok, source: 'Live!' }, 'body.source is not in the accepted form'],
        ['/ledger/release', { ref: 'r', provider: A }, 'body.(field) is not accepted'],
        ['/ledger/release', { ref: [MARKER] }, 'body.ref must be a string'],
        ['/ledger/reserve', `{"ref":"run-1","provider":"anthropic","usd":1,"model":${'['.repeat(40)}${']'.repeat(40)}}`, 'the body is nested too deeply'],
        ['/ledger/reserve', '{"ref":"run-1","ref":"run-2","provider":"anthropic","usd":1}', 'the body repeats a key in one object'],
      ];
      for (const [route, body, error] of cases) {
        const r = await call(`${c.url}${route}`, 'POST', body);
        assert.deepEqual([r.status, r.body], [400, { error }], `${route} ${typeof body === 'string' ? body.slice(0, 80) : JSON.stringify(body).slice(0, 80)}`);
        assert.ok(!r.text.includes(MARKER), route);
      }
      const v = await call(`${c.url}/ledger`, 'GET');
      assert.deepEqual(v.body['journal'], { entries: 0, torn_bytes_dropped: 0 });
      assert.deepEqual([(await call(`${c.url}/ledger`, 'POST', {})).status, (await call(`${c.url}/ledger/reserve`, 'GET')).status, (await call(`${c.url}/ledger?x=1`, 'GET')).status], [405, 405, 400]);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('answer 503 on every route when the journal cannot be read, and the health check says so', async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, LEDGER_FILE), 'garbage\n');
    const c = await startControl(dir);
    try {
      for (const [route, method, body] of [
        ['/ledger', 'GET', undefined],
        ['/ledger/reserve', 'POST', { ref: 'r', provider: A, usd: 1 }],
        ['/ledger/settle', 'POST', { ref: 'r', provider: A, usd: 1 }],
        ['/ledger/release', 'POST', { ref: 'r' }],
        ['/ledger/notice/ack', 'POST', { provider: A }],
      ] as const) {
        const r = await call(`${c.url}${route}`, method, body);
        assert.deepEqual([r.status, r.body], [503, { error: LEDGER_TEXT.unreadable }], route);
      }
      const health = await call(`${c.url}/healthz`, 'GET');
      assert.deepEqual([health.status, health.body['ledger']], [200, 'unreadable']);
    } finally {
      await c.close();
      cleanup(dir);
    }
  });
});

describe('the ledger and the stop switch', () => {
  it('refuses reserve, acknowledge and reading while stopped, and lets settle and release through', async () => {
    const c = await startControl();
    try {
      await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'run-1', provider: A, usd: 1 });
      await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'run-2', provider: A, usd: 1 });
      await call(`${c.url}/ledger/settle`, 'POST', { ref: 'big', provider: A, usd: 125 });
      c.stop.set('Looking into a bad run.');
      for (const [route, method, body] of [
        ['/ledger', 'GET', undefined],
        ['/ledger/reserve', 'POST', { ref: 'run-3', provider: A, usd: 1 }],
        ['/ledger/notice/ack', 'POST', { provider: A }],
      ] as const) {
        const r = await call(`${c.url}${route}`, method, body);
        assert.deepEqual([r.status, r.body], [503, STOPPED_BODY], route);
      }
      const settle = await call(`${c.url}/ledger/settle`, 'POST', { ref: 'run-1', provider: A, usd: 0.5 });
      assert.deepEqual([settle.status, settle.body['spent_usd']], [200, 0.5]);
      const release = await call(`${c.url}/ledger/release`, 'POST', { ref: 'run-2' });
      assert.deepEqual([release.status, release.body['released_usd']], [200, 1]);
      // Bad input is still refused while stopped.
      assert.equal((await call(`${c.url}/ledger/settle`, 'POST', { ref: 'x', provider: MARKER, usd: 1 })).status, 400);
      const row = providerOf(c.ledger, A);
      assert.deepEqual([row['spent_usd'], row['reserved_usd']], [125.5, 0]);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('holds nothing for a reservation whose body was arriving when the stop was set', async () => {
    const c = await startControl();
    try {
      const r = heldRequest(c.url, '/ledger/reserve', JSON.stringify({ ref: 'run-1', provider: A, usd: 1 }));
      await r.started;
      await pause(100);
      c.stop.set('stopped mid request');
      r.finish();
      const answer = await r.reply;
      assert.equal(answer.status, 503);
      assert.ok(!answer.text.includes('allowed'));
      assert.equal(providerOf(c.ledger, A)['reserved_usd'], 0);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });
});
