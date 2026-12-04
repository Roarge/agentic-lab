// The month's budget: a line for each calendar month in UTC below the
// provider's total. Spend counts in the month of the journal line that
// records it, and every hold still open counts against the month in which a
// new reservation is asked. The lines here are those of
// test/fixtures/month-budget.yaml: a stop line of USD 57 and a notice line of
// USD 30 on anthropic, and USD 9.50 and USD 5 on fireworks. config/loop.yaml
// is held only to what any valid budget must be, so that its figures can
// change without a test here changing. Also the read of one ref that the
// runner asks before it starts a run.

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, it } from 'node:test';

import { budgetFromData, BudgetError, Ledger, LEDGER_FILE, LEDGER_TEXT, loadBudget, monthOf, type Budget } from '../src/ledger.js';
import { STOPPED_BODY } from '../src/server.js';
import { call, cleanup, FIXTURE_MONTH_BUDGET_PATH, REAL_LOOP_CONFIG_PATH, startControl, tempDir } from './helpers.js';

const A = 'anthropic';
const F = 'fireworks';
const MARKER = 'zq7marker';

type Row = Record<string, unknown>;

/** The tests' own budget, whose month lines these tests cross. */
const fixture: Budget = loadBudget(FIXTURE_MONTH_BUDGET_PATH);

/** A clock a test sets by hand, so that it can stand at the edge of a month. */
function clockAt(iso: string): { now: () => Date; set: (next: string) => void } {
  let t = Date.parse(iso);
  return {
    now: () => new Date(t),
    set: (next) => {
      t = Date.parse(next);
    },
  };
}

function within(fn: (dir: string) => void): void {
  const dir = tempDir();
  try {
    fn(dir);
  } finally {
    cleanup(dir);
  }
}

function open(dir: string, now: () => Date, b: Budget = fixture): Ledger {
  return new Ledger(dir, b, { now, createIfMissing: true });
}

function providerOf(l: Ledger, name: string): Row {
  const v = l.view();
  assert.equal(v.status, 200, JSON.stringify(v.body));
  const row = (v.body['providers'] as Record<string, Row>)[name];
  assert.ok(row, name);
  return row;
}

function monthRow(l: Ledger, name: string): Row {
  return providerOf(l, name)['month'] as Row;
}

function journal(dir: string): string {
  return readFileSync(path.join(dir, LEDGER_FILE), 'utf8');
}

// ------------------------------------------------------------ configuration

describe('the month budget in the configuration', () => {
  it('is read from the budget file, below each total, with lines drawn by the same fractions', () => {
    const a = fixture.providers.get(A);
    const f = fixture.providers.get(F);
    assert.deepEqual([a?.monthNano, a?.monthStopLineNano, a?.monthNoticeLineNano], [60_000_000_000n, 57_000_000_000n, 30_000_000_000n]);
    assert.deepEqual([f?.monthNano, f?.monthStopLineNano, f?.monthNoticeLineNano], [10_000_000_000n, 9_500_000_000n, 5_000_000_000n]);
    // The totals stay as they were.
    assert.deepEqual([a?.budgetNano, a?.stopLineNano, f?.budgetNano, f?.stopLineNano], [240_000_000_000n, 228_000_000_000n, 42_000_000_000n, 39_900_000_000n]);
  });

  it('is read from config/loop.yaml with a month for every provider whose lines lie below the total\'s, whatever the figures', () => {
    const real = loadBudget(REAL_LOOP_CONFIG_PATH);
    assert.ok(real.providers.size >= 1);
    for (const [name, p] of real.providers) {
      assert.ok(p.monthNano > 0n && p.monthNano < p.budgetNano, name);
      assert.ok(p.monthStopLineNano < p.stopLineNano, name);
      assert.ok(p.monthNoticeLineNano < p.noticeLineNano, name);
      // Both lines are drawn inside the month, the notice line at or below the stop line.
      assert.ok(p.monthNoticeLineNano >= 1n && p.monthNoticeLineNano <= p.monthStopLineNano && p.monthStopLineNano <= p.monthNano, name);
    }
  });

  it('refuses a month budget that is missing, not a finite number above 0, above the total, or too small for a line', () => {
    const budget = (entry: unknown): unknown => ({ budget: { stop_fraction: 0.95, notice_fraction: 0.5, providers: { [A]: entry } } });
    const range = /budget\.providers\.anthropic\.monthly_usd must be a finite number above 0 and at most 1000000/;
    const cases: [unknown, RegExp][] = [
      [{ usd: 240 }, range],
      [{ usd: 240, monthly_usd: 0 }, range],
      [{ usd: 240, monthly_usd: -60 }, range],
      [{ usd: 240, monthly_usd: '60' }, range],
      [{ usd: 240, monthly_usd: Infinity }, range],
      [{ usd: 240, monthly_usd: Number.NaN }, range],
      [{ usd: 240, monthly_usd: true }, range],
      [{ usd: 240, monthly_usd: null }, range],
      [{ usd: 1_000_000, monthly_usd: 2_000_000 }, range],
      [{ usd: 240, monthly_usd: 240.000001 }, /budget\.providers\.anthropic\.monthly_usd must be below budget\.providers\.anthropic\.usd/],
      [{ usd: 240, monthly_usd: 1e-12 }, /budget\.providers\.anthropic\.monthly_usd is too small to draw a line in nano-dollars/],
      [{ usd: 240, monthly_usd: 60, weekly_usd: 15 }, /budget\.providers\.anthropic\.weekly_usd is not accepted/],
    ];
    for (const [entry, message] of cases) {
      assert.throws(() => budgetFromData(budget(entry)), (err: unknown) => err instanceof BudgetError && message.test(err.message), JSON.stringify(entry));
    }
    // The largest month below a total of 240, one nano-dollar less, draws its line one nano-dollar below the total's.
    assert.equal(budgetFromData(budget({ usd: 240, monthly_usd: 239.999999999 })).providers.get(A)?.monthStopLineNano, 227_999_999_999n);
  });

  it('refuses a month as large as the total, whose line would never refuse before the total\'s', () => {
    const below = /^BudgetError: budget\.providers\.anthropic\.monthly_usd must be below budget\.providers\.anthropic\.usd by enough to draw its stop and notice lines below the total's$/;
    const budget = (usd: number, monthly: number): unknown => ({ budget: { stop_fraction: 0.95, notice_fraction: 0.5, providers: { [A]: { usd, monthly_usd: monthly } } } });
    for (const [usd, monthly] of [[240, 240], [42, 42], [1_000_000, 1_000_000], [0.3, 0.3]] as const) {
      assert.throws(() => budgetFromData(budget(usd, monthly)), below, `${String(usd)} ${String(monthly)}`);
    }
    within((dir) => {
      const f = path.join(dir, 'loop.yaml');
      const text = (usd: string, monthly: string): string => `budget:\n  stop_fraction: 0.95\n  notice_fraction: 0.5\n  providers:\n    anthropic:\n      usd: ${usd}\n      monthly_usd: ${monthly}\n`;
      // The same figure written another way, and a month below the total in its text and the same in nano-dollars, where the lines are drawn.
      for (const [usd, monthly] of [['240', '240'], ['240', '240.0'], ['240', '240.000000000'], ['240.0000000001', '240'], ['240.0000000009', '240.0000000001']] as const) {
        writeFileSync(f, text(usd, monthly));
        assert.throws(() => loadBudget(f), below, `${usd} ${monthly}`);
      }
      writeFileSync(f, text('240', '239.999999999'));
      assert.equal(loadBudget(f).providers.get(A)?.monthNano, 239_999_999_999n);
    });
  });

  it('refuses a month below the total whose stop or notice line falls on the total\'s', () => {
    const lines = /^BudgetError: budget\.providers\.anthropic\.monthly_usd must be below budget\.providers\.anthropic\.usd by enough to draw its stop and notice lines below the total's$/;
    within((dir) => {
      const f = path.join(dir, 'loop.yaml');
      const text = (usd: string, monthly: string, stop: string, notice: string): string =>
        `budget:\n  stop_fraction: ${stop}\n  notice_fraction: ${notice}\n  providers:\n    anthropic:\n      usd: ${usd}\n      monthly_usd: ${monthly}\n`;
      // A month one nano-dollar below the total, whose lines, rounded down, fall on the same nano-dollar as the total's.
      const cases: [usd: string, monthly: string, stop: string, notice: string][] = [
        ['240.000000001', '240', '0.95', '0.5'], // both lines, at 228000000000 and 120000000000
        ['20.000000001', '20', '0.95', '0.5'], // both lines
        ['240.000000001', '240', '1', '0.5'], // the notice line alone
        ['240.000000003', '240.000000002', '0.5', '0.34'], // the stop line alone
      ];
      for (const [usd, monthly, stop, notice] of cases) {
        writeFileSync(f, text(usd, monthly, stop, notice));
        assert.throws(() => loadBudget(f), lines, `${usd} ${monthly} ${stop} ${notice}`);
      }
      // One nano-dollar more on the total puts both of its lines above the month's.
      writeFileSync(f, text('240.000000002', '240', '0.95', '0.5'));
      const p = loadBudget(f).providers.get(A);
      assert.deepEqual([p?.stopLineNano, p?.monthStopLineNano, p?.noticeLineNano, p?.monthNoticeLineNano], [228_000_000_001n, 228_000_000_000n, 120_000_000_001n, 120_000_000_000n]);
    });
  });

  it('reads monthly_usd from its text as written, as the totals are read', () => {
    within((dir) => {
      const f = path.join(dir, 'loop.yaml');
      const text = (monthly: string, usd = '240'): string => `budget:\n  stop_fraction: 0.95\n  notice_fraction: 0.5\n  providers:\n    anthropic:\n      usd: ${usd}\n      monthly_usd: ${monthly}\n`;
      // A double reads this as 240, the total, and would let it through.
      writeFileSync(f, text('240.0000000000000000001'));
      assert.throws(() => loadBudget(f), /monthly_usd must be below budget\.providers\.anthropic\.usd/);
      writeFileSync(f, text('59.9999999999999999999'));
      assert.equal(loadBudget(f).providers.get(A)?.monthNano, 59_999_999_999n);
      for (const monthly of ['6e1', '060', '0x3c', '+60', '60.', '!!int 60', '!!str 60', '! 60']) {
        writeFileSync(f, text(monthly));
        assert.throws(() => loadBudget(f), /monthly_usd must be (written as a plain decimal|a finite number)/, monthly);
      }
      for (const monthly of ['"60"', '6_0']) {
        writeFileSync(f, text(monthly));
        assert.throws(() => loadBudget(f), /monthly_usd must be a finite number above 0/, monthly);
      }
    });
  });
});

describe('the budget as scripts/build-loop-config.py reads it', () => {
  // Spellings on which the two once disagreed. scripts/test_build_loop_config.py holds the same five.
  const text = (stop: string, notice: string, monthly: string, key = 'monthly_usd'): string =>
    `budget:\n  stop_fraction: ${stop}\n  notice_fraction: ${notice}\n  providers:\n    anthropic:\n      usd: 240\n      ${key}: ${monthly}\n`;

  it('works out the lines exactly however many digits are written', () => {
    within((dir) => {
      const f = path.join(dir, 'loop.yaml');
      const cases: [string, string, string][] = [
        ['0.95', '0.5', '0.0000000019999999999999999999999999999'],
        ['1', '0.99999999999999999999999999999999999999', '0.000000001'],
        ['1', '0.5', '0.0000000019999999999999999999999999999'],
        ['1', '0.33333333333333333333333333333333333333', '0.000000003'],
      ];
      for (const [stop, notice, monthly] of cases) {
        writeFileSync(f, text(stop, notice, monthly));
        assert.throws(() => loadBudget(f), /^BudgetError: budget\.providers\.anthropic\.monthly_usd is too small to draw a line in nano-dollars$/, `${stop} ${notice} ${monthly}`);
      }
    });
  });

  it('refuses a tag on a key, and on a mapping, anywhere in the budget section', () => {
    within((dir) => {
      const f = path.join(dir, 'loop.yaml');
      const sources = [
        text('0.95', '0.5', '60', '!!str monthly_usd'),
        text('0.95', '0.5', '60').replace('    anthropic:\n', '    !!str anthropic:\n'),
        text('0.95', '0.5', '60').replace('  providers:\n', '  providers: !!map\n'),
        text('0.95', '0.5', '60').replace('budget:\n', 'budget: !!map\n'),
        text('0.95', '0.5', '60').replace('  stop_fraction:', '  !!str stop_fraction:'),
      ];
      for (const source of sources) {
        writeFileSync(f, source);
        assert.throws(() => loadBudget(f), /has a YAML tag, which is not accepted/, source);
      }
      // The non-specific tag makes the key a value that is not a string, which the parser refuses on its own.
      writeFileSync(f, text('0.95', '0.5', '60', '! monthly_usd'));
      assert.throws(() => loadBudget(f), /not valid YAML: NON_STRING_KEY/);
      // The same file without the tag is read.
      writeFileSync(f, text('0.95', '0.5', '60'));
      assert.equal(loadBudget(f).providers.get(A)?.monthNano, 60_000_000_000n);
    });
  });

  it('refuses a character that YAML 1.1 reads as a line break, anywhere in the file', () => {
    within((dir) => {
      const f = path.join(dir, 'loop.yaml');
      const plain = text('0.95', '0.5', '60');
      for (const char of ['\u0085', '\u2028', '\u2029']) {
        const name = `U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
        const message = new RegExp(`^BudgetError: the budget file holds ${name.replace('+', '\\+')}, which YAML 1\\.1 reads as a line break and YAML 1\\.2 does not$`);
        const sources: [where: string, source: string][] = [
          // PyYAML reads two keys here, and this parser one value that runs on.
          ['between two keys', plain.replace('\n  notice_fraction', `${char}  notice_fraction`)],
          // This parser reads a comment to its end, and PyYAML reads the rest as YAML.
          ['in a comment', `# the loop${char} and its budget\n${plain}`],
          ['after a value', plain.replace('usd: 240\n', `usd: 240${char}\n`)],
          ['outside the budget', `${plain}note: a${char}b\n`],
        ];
        for (const [where, source] of sources) {
          writeFileSync(f, source);
          assert.throws(() => loadBudget(f), message, `${name} ${where}`);
        }
      }
    });
  });
});

// ------------------------------------------------------------ the month's line

describe("the month's line", () => {
  it('allows a reservation that ends exactly at the line and refuses one nano-dollar more, saying the month refused it', () => {
    within((dir) => {
      const l = open(dir, clockAt('2026-12-04T10:00:00.000Z').now);
      assert.equal(l.settle({ ref: 'spent', provider: F, usd: 9 }).status, 200);
      assert.equal(l.reserve({ ref: 'at-line', provider: F, usd: 0.5 }).status, 200);
      const before = journal(dir);
      const r = l.reserve({ ref: 'past', provider: F, usd: 0.000000001 });
      assert.equal(r.status, 409);
      assert.deepEqual([r.body['error'], r.body['allowed'], r.body['line'], r.body['ref'], r.body['provider']], [LEDGER_TEXT.refusedMonth, false, 'month', 'past', F]);
      const ledger = r.body['ledger'] as Row;
      // free_usd is what any reservation may still hold, here nothing. The total alone would allow USD 30.40.
      assert.deepEqual([ledger['free_usd'], ledger['total_free_usd'], (ledger['month'] as Row)['free_usd']], [0, 30.4, 0]);
      assert.equal(journal(dir), before);
      assert.equal(providerOf(l, F)['reserved_usd'], 0.5);
    });
  });

  it('allows one nano-dollar below the line and then exactly one more', () => {
    within((dir) => {
      const l = open(dir, clockAt('2026-12-04T10:00:00.000Z').now);
      l.settle({ ref: 'spent', provider: A, usd: 50 });
      assert.equal(l.reserve({ ref: 'r1', provider: A, usd: 6.999999999 }).status, 200);
      assert.equal(providerOf(l, A)['free_usd'], 0.000000001);
      assert.equal(l.reserve({ ref: 'r2', provider: A, usd: 0.000000001 }).status, 200);
      assert.equal(l.reserve({ ref: 'r3', provider: A, usd: 0.000000001 }).body['line'], 'month');
    });
  });

  it('names the total when the total would be passed, also when the month has room or would be passed as well', () => {
    within((dir) => {
      const clock = clockAt('2026-11-10T10:00:00.000Z');
      const l = open(dir, clock.now);
      // November's spend is far past November's line. A settle is never refused.
      assert.equal(l.settle({ ref: 'november', provider: F, usd: 35 }).status, 200);
      clock.set('2026-12-04T10:00:00.000Z');
      // December has spent nothing, so only the total limits this.
      assert.equal(l.reserve({ ref: 'to-total', provider: F, usd: 4.9 }).status, 200);
      const r = l.reserve({ ref: 'past-total', provider: F, usd: 0.000000001 });
      assert.deepEqual([r.status, r.body['error'], r.body['line']], [409, LEDGER_TEXT.refused, 'total']);
      assert.deepEqual([(r.body['ledger'] as Row)['free_usd'], ((r.body['ledger'] as Row)['month'] as Row)['free_usd']], [0, 4.6]);
      // Past both lines, the total is named, since a new month does not mend it.
      l.settle({ ref: 'december', provider: F, usd: 9 });
      const both = l.reserve({ ref: 'past-both', provider: F, usd: 1 });
      assert.deepEqual([both.status, both.body['line']], [409, 'total']);
    });
  });

  it('keeps each provider to its own month', () => {
    within((dir) => {
      const l = open(dir, clockAt('2026-12-04T10:00:00.000Z').now);
      assert.equal(l.reserve({ ref: 'f', provider: F, usd: 9.5 }).status, 200);
      assert.equal(l.reserve({ ref: 'a', provider: A, usd: 57 }).status, 200);
      assert.equal(l.reserve({ ref: 'a2', provider: A, usd: 0.000000001 }).body['line'], 'month');
    });
  });

  it('answers the shape the workflow reads over HTTP: 409, allowed false, ledger.free_usd, and which line', async () => {
    const clock = clockAt('2026-12-04T10:00:00.000Z');
    const c = await startControl(tempDir(), {}, { budget: fixture, now: clock.now });
    try {
      assert.equal((await call(`${c.url}/ledger/settle`, 'POST', { ref: 'spent', provider: F, usd: 9 })).status, 200);
      const r = await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'e7-20261204T100000-fireworks', provider: F, usd: 1 });
      assert.equal(r.status, 409);
      assert.equal(r.body['allowed'], false);
      assert.equal(r.body['line'], 'month');
      assert.equal(r.body['error'], LEDGER_TEXT.refusedMonth);
      assert.equal((r.body['ledger'] as Row)['free_usd'], 0.5);
      // GET /ledger shows the month beside the totals.
      const v = await call(`${c.url}/ledger`, 'GET');
      const row = (v.body['providers'] as Record<string, Row>)[F] ?? {};
      assert.deepEqual([row['spent_usd'], row['stop_line_usd'], row['total_free_usd'], row['free_usd']], [9, 39.9, 30.9, 0.5]);
      assert.deepEqual(row['month'], {
        month: '2026-12',
        budget_usd: 10,
        stop_line_usd: 9.5,
        notice_line_usd: 5,
        spent_usd: 9,
        reserved_usd: 0,
        free_usd: 0.5,
        over_stop_line: false,
        notice_line_reached: true,
      });
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });
});

// ------------------------------------------------------------ which month

describe('the month a spend counts in', () => {
  it('reads the month in UTC from the time a ledger line carries', () => {
    assert.equal(monthOf('2026-11-30T23:59:59.999Z'), '2026-11');
    assert.equal(monthOf('2026-12-01T00:00:00.000Z'), '2026-12');
    assert.equal(monthOf('2028-02-29T23:59:59.999Z'), '2028-02');
    assert.equal(monthOf('2028-03-01T00:00:00.000Z'), '2028-03');
    assert.equal(monthOf('2026-12-31T23:59:59.999Z'), '2026-12');
    assert.equal(monthOf('2027-01-01T00:00:00.000Z'), '2027-01');
  });

  it('counts a settle in the month it was settled, so a new month starts with nothing spent', () => {
    within((dir) => {
      const clock = clockAt('2026-11-30T23:59:59.999Z');
      const l = open(dir, clock.now);
      l.settle({ ref: 'late', provider: F, usd: 9.5 });
      assert.deepEqual([monthRow(l, F)['month'], monthRow(l, F)['spent_usd'], providerOf(l, F)['free_usd']], ['2026-11', 9.5, 0]);
      clock.set('2026-12-01T00:00:00.000Z');
      assert.deepEqual([monthRow(l, F)['month'], monthRow(l, F)['spent_usd'], providerOf(l, F)['free_usd']], ['2026-12', 0, 9.5]);
      assert.equal(l.reserve({ ref: 'first', provider: F, usd: 9.5 }).status, 200);
      // The total keeps all of it.
      assert.equal(providerOf(l, F)['spent_usd'], 9.5);
    });
  });

  it('checks a reservation at 23:59:59 on the last day against that month, and counts its settle just after midnight in the next', () => {
    within((dir) => {
      const clock = clockAt('2026-11-30T23:59:59.000Z');
      const l = open(dir, clock.now);
      l.settle({ ref: 'november', provider: F, usd: 5 });
      assert.equal(l.reserve({ ref: 'edge', provider: F, usd: 4.5 }).status, 200);
      assert.equal(l.reserve({ ref: 'one-more', provider: F, usd: 0.000000001 }).body['line'], 'month');
      clock.set('2026-12-01T00:00:01.000Z');
      // The hold made in November is still open and counts against December too.
      assert.deepEqual([monthRow(l, F)['spent_usd'], monthRow(l, F)['reserved_usd'], monthRow(l, F)['free_usd']], [0, 4.5, 5]);
      assert.equal(l.settle({ ref: 'edge', provider: F, usd: 4 }).status, 200);
      assert.deepEqual([monthRow(l, F)['month'], monthRow(l, F)['spent_usd'], monthRow(l, F)['reserved_usd'], monthRow(l, F)['free_usd']], ['2026-12', 4, 0, 5.5]);
      assert.equal(l.reserve({ ref: 'over', provider: F, usd: 5.500000001 }).body['line'], 'month');
      assert.equal(l.reserve({ ref: 'fits', provider: F, usd: 5.5 }).status, 200);
      // After a restart December still holds the settle after midnight and nothing settled in November.
      const again = open(dir, clock.now);
      assert.deepEqual([monthRow(again, F)['month'], monthRow(again, F)['spent_usd']], ['2026-12', 4]);
    });
  });

  it('counts a hold still open from an earlier month against the month in which a reservation is asked', () => {
    within((dir) => {
      const clock = clockAt('2026-11-30T23:59:59.000Z');
      const l = open(dir, clock.now);
      assert.equal(l.reserve({ ref: 'carried', provider: F, usd: 9 }).status, 200);
      clock.set('2026-12-01T00:00:00.000Z');
      assert.equal(l.reserve({ ref: 'fits', provider: F, usd: 0.5 }).status, 200);
      assert.equal(l.reserve({ ref: 'past', provider: F, usd: 0.000000001 }).body['line'], 'month');
      assert.equal(l.release('carried').status, 200);
      assert.equal(l.reserve({ ref: 'past', provider: F, usd: 9 }).status, 200);
    });
  });

  it('counts a leap day in February and starts March at midnight after it', () => {
    within((dir) => {
      const clock = clockAt('2028-02-29T23:59:59.999Z');
      const l = open(dir, clock.now);
      l.settle({ ref: 'leap-day', provider: F, usd: 9.5 });
      assert.equal(monthRow(l, F)['month'], '2028-02');
      assert.equal(l.reserve({ ref: 'still-february', provider: F, usd: 0.000000001 }).body['line'], 'month');
      clock.set('2028-03-01T00:00:00.000Z');
      assert.equal(l.reserve({ ref: 'march', provider: F, usd: 9.5 }).status, 200);
      assert.equal(monthRow(l, F)['month'], '2028-03');
    });
  });

  it('starts a new year at midnight UTC', () => {
    within((dir) => {
      const clock = clockAt('2026-12-31T23:59:59.999Z');
      const l = open(dir, clock.now);
      l.settle({ ref: 'old-year', provider: A, usd: 57 });
      assert.equal(l.reserve({ ref: 'too-soon', provider: A, usd: 0.000000001 }).body['line'], 'month');
      clock.set('2027-01-01T00:00:00.000Z');
      assert.equal(l.reserve({ ref: 'new-year', provider: A, usd: 57 }).status, 200);
    });
  });

  it('is the month in UTC, whatever the local time: half past midnight on 1 December in Oslo is still November', () => {
    within((dir) => {
      const clock = clockAt('2026-11-30T23:30:00.000Z');
      const l = open(dir, clock.now);
      l.settle({ ref: 'oslo', provider: F, usd: 9.5 });
      assert.equal(monthRow(l, F)['month'], '2026-11');
      clock.set('2026-12-01T00:00:00.000Z');
      assert.equal(l.reserve({ ref: 'december', provider: F, usd: 9.5 }).status, 200);
    });
  });

  it('counts what a correction adds in the month the correction was made', () => {
    within((dir) => {
      const clock = clockAt('2026-11-30T12:00:00.000Z');
      const l = open(dir, clock.now);
      l.settle({ ref: 'run', provider: F, usd: 2 });
      clock.set('2026-12-01T12:00:00.000Z');
      assert.equal(l.settle({ ref: 'run', provider: F, usd: 5, correction: true }).status, 200);
      assert.deepEqual([monthRow(l, F)['spent_usd'], providerOf(l, F)['spent_usd']], [3, 5]);
    });
  });

  it('counts a settle after a release in the month of the settle', () => {
    within((dir) => {
      const clock = clockAt('2026-11-30T12:00:00.000Z');
      const l = open(dir, clock.now);
      l.reserve({ ref: 'run', provider: F, usd: 1 });
      l.release('run');
      clock.set('2026-12-01T12:00:00.000Z');
      const s = l.settle({ ref: 'run', provider: F, usd: 1 });
      assert.equal(s.body['after_release'], true);
      assert.equal(monthRow(l, F)['spent_usd'], 1);
    });
  });

  it('counts a settle without a reservation, as the opening figures were entered, in the month it was entered', () => {
    within((dir) => {
      const l = open(dir, clockAt('2026-12-04T09:30:00.000Z').now);
      l.settle({ ref: 'run-log-rows-1-221-fireworks', provider: F, usd: 4.053273544, source: 'by_hand' });
      assert.deepEqual([monthRow(l, F)['spent_usd'], monthRow(l, F)['free_usd']], [4.053273544, 5.446726456]);
      const again = open(dir, clockAt('2026-12-31T23:59:59.999Z').now);
      assert.deepEqual([monthRow(again, F)['spent_usd'], monthRow(again, F)['free_usd']], [4.053273544, 5.446726456]);
      assert.equal(monthRow(open(dir, clockAt('2027-01-01T00:00:00.000Z').now), F)['spent_usd'], 0);
    });
  });
});

// ------------------------------------------------------------ a wrong clock

describe('a clock that is wrong for a while', () => {
  it('counts a line in the latest month of the journal when the clock reads an earlier one, so the month never goes back', () => {
    within((dir) => {
      const clock = clockAt('2026-12-20T12:00:00.000Z');
      const l = open(dir, clock.now);
      assert.equal(l.reserve({ ref: 'r1', provider: A, usd: 50 }).status, 200);
      assert.equal(l.settle({ ref: 'r1', provider: A, usd: 50 }).status, 200);
      // The clock reads November for a while. What is settled meanwhile counts in December.
      clock.set('2026-11-30T12:00:00.000Z');
      assert.equal(l.settle({ ref: 'by-hand', provider: A, usd: 5, source: 'by_hand' }).status, 200);
      assert.deepEqual([monthRow(l, A)['month'], monthRow(l, A)['spent_usd'], monthRow(l, A)['free_usd']], ['2026-12', 55, 2]);
      // The line keeps the time the clock gave.
      assert.match(journal(dir), /"ref":"by-hand","provider":"anthropic","at":"2026-11-30T12:00:00.000Z"/);
      // The same after a restart with the clock still wrong.
      const again = open(dir, clock.now);
      assert.deepEqual([monthRow(again, A)['month'], monthRow(again, A)['spent_usd']], ['2026-12', 55]);
      // With the clock right again, December has USD 2 left below its line.
      clock.set('2026-12-20T13:00:00.000Z');
      assert.equal(l.reserve({ ref: 'r3', provider: A, usd: 7 }).body['line'], 'month');
      assert.equal(l.reserve({ ref: 'r4', provider: A, usd: 2 }).status, 200);
    });
  });

  it('refuses a reservation with 503 and its own text while the clock is more than an hour behind the journal, and settles, releases and reads go on', () => {
    within((dir) => {
      const clock = clockAt('2026-12-20T12:00:00.000Z');
      const l = open(dir, clock.now);
      assert.equal(l.reserve({ ref: 'held', provider: F, usd: 1 }).status, 200);
      assert.equal(l.reserve({ ref: 'other', provider: F, usd: 1 }).status, 200);
      clock.set('2026-12-20T10:59:59.999Z');
      assert.deepEqual(l.reserve({ ref: 'new', provider: F, usd: 1 }), { status: 503, body: { error: LEDGER_TEXT.clockBehind, code: 'clock_behind' } });
      // A repeat of a reservation already held is still answered as one, and holds nothing more.
      const repeat = l.reserve({ ref: 'held', provider: F, usd: 1 });
      assert.deepEqual([repeat.status, repeat.body['duplicate']], [200, true]);
      assert.equal(l.settle({ ref: 'held', provider: F, usd: 0.5 }).status, 200);
      assert.equal(l.release('other').status, 200);
      assert.equal(l.reservation('held').status, 200);
      const j = l.view().body['journal'] as Row;
      assert.deepEqual([j['latest_at'], j['clock_behind']], ['2026-12-20T12:00:00.000Z', true]);
      // The latest time is read from the journal, so a restart does not lift it.
      assert.equal(open(dir, clock.now).reserve({ ref: 'new', provider: F, usd: 1 }).status, 503);
      // It lifts by itself once the clock is no more than an hour behind.
      clock.set('2026-12-20T11:00:00.000Z');
      assert.equal(l.reserve({ ref: 'new', provider: F, usd: 1 }).status, 200);
      assert.equal((l.view().body['journal'] as Row)['clock_behind'], false);
    });
  });

  it('refuses reservations after a clock that ran ahead until the clock has caught up, and counts meanwhile in the later month', () => {
    within((dir) => {
      const clock = clockAt('2026-12-20T12:00:00.000Z');
      const l = open(dir, clock.now);
      l.settle({ ref: 'december', provider: A, usd: 50 });
      clock.set('2027-01-02T12:00:00.000Z');
      l.settle({ ref: 'ahead', provider: A, usd: 50 });
      // Back to the real date: two weeks behind the journal.
      clock.set('2026-12-20T13:00:00.000Z');
      assert.equal(l.reserve({ ref: 'r', provider: A, usd: 1 }).status, 503);
      l.settle({ ref: 'late', provider: A, usd: 1 });
      assert.deepEqual([monthRow(l, A)['month'], monthRow(l, A)['spent_usd']], ['2027-01', 51]);
      clock.set('2027-01-02T11:00:00.000Z');
      assert.equal(l.reserve({ ref: 'r', provider: A, usd: 6 }).status, 200);
      assert.equal(l.reserve({ ref: 'r2', provider: A, usd: 0.000000001 }).body['line'], 'month');
    });
  });

  it('counts each line of a journal at start in the later of its own month and the latest month before it, as when it was written', () => {
    within((dir) => {
      writeFileSync(
        path.join(dir, LEDGER_FILE),
        [
          '{"op":"created","at":"2026-12-01T09:00:00.000Z"}',
          '{"op":"settle","ref":"a","provider":"fireworks","at":"2026-12-20T12:00:00.000Z","nano":"5000000000"}',
          '{"op":"settle","ref":"b","provider":"fireworks","at":"2026-11-30T12:00:00.000Z","nano":"4000000000"}',
          '',
        ].join('\n'),
      );
      const l = new Ledger(dir, fixture, { now: clockAt('2026-12-20T12:30:00.000Z').now });
      assert.equal(l.problem, undefined, l.detail);
      assert.deepEqual([monthRow(l, F)['month'], monthRow(l, F)['spent_usd'], monthRow(l, F)['free_usd']], ['2026-12', 9, 0.5]);
    });
  });

  it('answers the refusal over HTTP with 503, its text and the code clock_behind, and says nothing of a line', async () => {
    const clock = clockAt('2026-12-20T12:00:00.000Z');
    const c = await startControl(tempDir(), {}, { budget: fixture, now: clock.now });
    try {
      assert.equal((await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'first', provider: F, usd: 1 })).status, 200);
      clock.set('2026-12-19T12:00:00.000Z');
      const r = await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'second', provider: F, usd: 1 });
      assert.deepEqual([r.status, r.body], [503, { error: LEDGER_TEXT.clockBehind, code: 'clock_behind' }]);
      assert.equal((await call(`${c.url}/ledger/settle`, 'POST', { ref: 'first', provider: F, usd: 1 })).status, 200);
      assert.equal((await call(`${c.url}/ledger`, 'GET')).status, 200);
      assert.equal((await call(`${c.url}/ledger/reservations/first`, 'GET')).status, 200);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });
});

// ------------------------------------------------------------ the journal

describe('the journal and the month', () => {
  // A journal as the ledger wrote it before the month existed: every kind of
  // line, notes included, across the turn of a month.
  const OLD = [
    '{"op":"created","at":"2026-11-20T09:00:00.000Z"}',
    '{"op":"settle","ref":"opening-fireworks","provider":"fireworks","at":"2026-11-20T09:00:01.000Z","source":"by_hand","nano":"20000000000"}',
    '{"op":"reserve","ref":"e1-held","provider":"fireworks","at":"2026-11-30T23:59:59.000Z","model":"kimi-k3","issue_key":"ROA-5","source":"loop","nano":"1000000000"}',
    '{"op":"settle","ref":"e2","provider":"fireworks","at":"2026-12-01T00:00:01.000Z","nano":"1500000000"}',
    '{"op":"correct","ref":"e2","provider":"fireworks","at":"2026-12-02T10:00:00.000Z","nano":"2000000000"}',
    '{"op":"ack","provider":"fireworks","line":"21000000000","at":"2026-12-02T11:00:00.000Z"}',
    '{"op":"reserve","ref":"e3","provider":"anthropic","at":"2026-12-03T10:00:00.000Z","nano":"1848000000"}',
    '{"op":"release","ref":"e3","at":"2026-12-03T10:00:05.000Z"}',
  ].join('\n');

  it('loads a journal written before the month existed without loss, and takes the month of each line from its time', () => {
    within((dir) => {
      const file = path.join(dir, LEDGER_FILE);
      writeFileSync(file, `${OLD}\n`);
      const l = new Ledger(dir, fixture, { now: clockAt('2026-12-04T10:00:00.000Z').now });
      assert.equal(l.problem, undefined, l.detail);
      const f = providerOf(l, F);
      assert.deepEqual([f['spent_usd'], f['reserved_usd'], f['open_reservations'], f['corrections_usd'], f['notice_crossed'], f['notice_acknowledged']], [22, 1, 1, 0.5, true, true]);
      // December holds the settle after midnight and the correction, and the hold carried over from November.
      assert.deepEqual(f['month'], { month: '2026-12', budget_usd: 10, stop_line_usd: 9.5, notice_line_usd: 5, spent_usd: 2, reserved_usd: 1, free_usd: 6.5, over_stop_line: false, notice_line_reached: false });
      assert.deepEqual([f['free_usd'], f['total_free_usd']], [6.5, 16.9]);
      assert.deepEqual([providerOf(l, A)['spent_usd'], providerOf(l, A)['reserved_usd']], [0, 0]);
      // Reading it changed nothing in the file.
      assert.equal(journal(dir), `${OLD}\n`);
      assert.equal(l.reserve({ ref: 'e4', provider: F, usd: 6.5 }).status, 200);
      assert.equal(l.reserve({ ref: 'e5', provider: F, usd: 0.000000001 }).body['line'], 'month');
    });
  });

  it('writes lines in the form the earlier version wrote and reads, with no field added', () => {
    within((dir) => {
      const l = open(dir, clockAt('2026-12-04T10:00:00.000Z').now);
      l.reserve({ ref: 'r', provider: F, usd: 1, model: 'kimi-k3', issue_key: 'ROA-5', source: 'loop' });
      l.settle({ ref: 'r', provider: F, usd: 0.5 });
      l.settle({ ref: 'r', provider: F, usd: 0.75, correction: true });
      l.reserve({ ref: 'q', provider: A, usd: 1 });
      l.release('q');
      const lines = journal(dir).split('\n').filter(Boolean).slice(1);
      assert.deepEqual(lines, [
        '{"op":"reserve","ref":"r","provider":"fireworks","at":"2026-12-04T10:00:00.000Z","model":"kimi-k3","issue_key":"ROA-5","source":"loop","nano":"1000000000"}',
        '{"op":"settle","ref":"r","provider":"fireworks","at":"2026-12-04T10:00:00.000Z","nano":"500000000"}',
        '{"op":"correct","ref":"r","provider":"fireworks","at":"2026-12-04T10:00:00.000Z","nano":"750000000"}',
        '{"op":"reserve","ref":"q","provider":"anthropic","at":"2026-12-04T10:00:00.000Z","nano":"1000000000"}',
        '{"op":"release","ref":"q","at":"2026-12-04T10:00:00.000Z"}',
      ]);
    });
  });

  it('gives the same month figures after a restart, worked out again from the journal', () => {
    within((dir) => {
      const clock = clockAt('2026-11-30T23:59:59.000Z');
      const l = open(dir, clock.now);
      l.settle({ ref: 'n', provider: A, usd: 30 });
      l.reserve({ ref: 'held', provider: A, usd: 10 });
      clock.set('2026-12-01T00:00:01.000Z');
      l.settle({ ref: 'd', provider: A, usd: 7 });
      const before = providerOf(l, A);
      const after = providerOf(open(dir, clock.now), A);
      assert.deepEqual(after, before);
      assert.deepEqual((after['month'] as Row)['free_usd'], 40);
    });
  });
});

// ------------------------------------------------------------ one ref

describe('GET /ledger/reservations/{ref}', () => {
  it('answers a held reservation with its provider and the exact amount held', async () => {
    const c = await startControl(tempDir(), {}, { budget: fixture, now: clockAt('2026-12-04T10:00:00.000Z').now });
    try {
      assert.equal((await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'e9-20261204T100000-run', provider: F, usd: 1.000000001 })).status, 200);
      const r = await call(`${c.url}/ledger/reservations/e9-20261204T100000-run`, 'GET');
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { ref: 'e9-20261204T100000-run', provider: F, state: 'reserved', kind: null, reserved_usd: 1.000000001, reserved_nano: '1000000001', since: '2026-12-04T10:00:00.000Z' });
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('answers a settled and a released ref with their state, and an unknown ref with 404 and the code unknown_ref', async () => {
    const c = await startControl(tempDir(), {}, { budget: fixture });
    try {
      await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'done', provider: A, usd: 2 });
      await call(`${c.url}/ledger/settle`, 'POST', { ref: 'done', provider: A, usd: 0.25 });
      await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'dropped', provider: F, usd: 1 });
      await call(`${c.url}/ledger/release`, 'POST', { ref: 'dropped' });
      assert.deepEqual((await call(`${c.url}/ledger/reservations/done`, 'GET')).body, { ref: 'done', provider: A, state: 'settled', kind: null, spent_usd: 0.25 });
      assert.deepEqual((await call(`${c.url}/ledger/reservations/dropped`, 'GET')).body, { ref: 'dropped', provider: F, state: 'released', kind: null, released_usd: 1 });
      const before = journal(c.dataDir);
      const unknown = await call(`${c.url}/ledger/reservations/never`, 'GET');
      assert.deepEqual([unknown.status, unknown.body], [404, { error: LEDGER_TEXT.unknownRef, code: 'unknown_ref' }]);
      assert.equal(journal(c.dataDir), before);
      // A path that is not a route at all is a plain 404 without the code.
      const route = await call(`${c.url}/ledger/reservation/done`, 'GET');
      assert.deepEqual([route.status, route.body['code']], [404, undefined]);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('answers a ref that is not in the form a body takes as no route, without repeating it', async () => {
    const c = await startControl(tempDir(), {}, { budget: fixture });
    try {
      for (const bad of ['', '-x', `.${MARKER}`, `${MARKER}%41`, `${MARKER}/x`, `${MARKER}${'x'.repeat(60)}`, `${MARKER}%2Fx`, `${MARKER} x`]) {
        const r = await call(`${c.url}/ledger/reservations/${bad}`, 'GET');
        assert.equal(r.status, 404, bad);
        assert.deepEqual(r.body, { error: 'no such route' }, bad);
        assert.ok(!r.text.includes(MARKER), bad);
      }
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('takes GET only and no query, and is closed while the loop is stopped', async () => {
    const c = await startControl(tempDir(), {}, { budget: fixture });
    try {
      await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'held', provider: A, usd: 1 });
      assert.equal((await call(`${c.url}/ledger/reservations/held`, 'POST', {})).status, 405);
      // A query is another spelling of the target, and no route.
      assert.equal((await call(`${c.url}/ledger/reservations/held?x=1`, 'GET')).status, 404);
      assert.equal((await call(`${c.url}/stop`, 'POST', { reason: 'test' })).status, 200);
      const stopped = await call(`${c.url}/ledger/reservations/held`, 'GET');
      assert.deepEqual([stopped.status, stopped.body], [503, STOPPED_BODY]);
      // GET /ledger stays open, as before.
      assert.equal((await call(`${c.url}/ledger`, 'GET')).status, 200);
      assert.equal((await call(`${c.url}/stop`, 'DELETE')).status, 200);
      assert.equal((await call(`${c.url}/ledger/reservations/held`, 'GET')).status, 200);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('matches the request target as it was sent, so every other spelling is 404 and reaches no other route', async () => {
    const c = await startControl(tempDir(), {}, { budget: fixture });
    const raw = (method: string, target: string, body?: string): Promise<{ status: number; body: unknown }> =>
      new Promise((resolve, reject) => {
        const req = http.request(c.url, { method, path: target, headers: body === undefined ? {} : { 'content-type': 'application/json' } }, (res) => {
          let text = '';
          res.on('data', (chunk: Buffer) => (text += chunk.toString('utf8')));
          res.on('end', () => {
            try {
              // Node's own parser answers a target it cannot read with no body.
              resolve({ status: res.statusCode ?? 0, body: text === '' ? undefined : (JSON.parse(text) as unknown) });
            } catch (err) {
              reject(err instanceof Error ? err : new Error('the answer is not JSON'));
            }
          });
        });
        req.on('error', reject);
        req.end(body);
      });
    try {
      assert.equal((await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'Ab1', provider: A, usd: 1 })).status, 200);
      assert.equal((await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'ab1', provider: A, usd: 2 })).status, 200);
      // The route, with each ref as it is written.
      assert.deepEqual([(await raw('GET', '/ledger/reservations/Ab1')).status, ((await raw('GET', '/ledger/reservations/Ab1')).body as Row)['reserved_usd']], [200, 1]);
      assert.deepEqual(((await raw('GET', '/ledger/reservations/ab1')).body as Row)['reserved_usd'], 2);
      assert.deepEqual(await raw('GET', '/ledger/reservations/AB1'), { status: 404, body: { error: LEDGER_TEXT.unknownRef, code: 'unknown_ref' } });
      const others = [
        '/ledger/reservations/%41b1',
        '/ledger/reservations/A%62%31',
        '/ledger/reservations/Ab1/',
        '/ledger/reservations//Ab1',
        '/ledger/reservations/./Ab1',
        '/ledger/reservations/x/../Ab1',
        '/ledger/./reservations/Ab1',
        '/ledger/x/../reservations/Ab1',
        '/ledger/reservations/Ab1%00',
        '/ledger/reservations/Ab1%2F',
        '/ledger/reservations/Ab1%20',
        '/ledger/reservations/%E2%80%8BAb1',
        '/ledger/reservations\\Ab1',
        '/ledger\\reservations\\Ab1',
        '/ledger/reservations/Ab1#frag',
        '/ledger/reservations/Ab1?',
        '/ledger/reservations/Ab1?x=1',
        '/ledger/reservations/',
        '/ledger/reservations',
        '/ledger/reservations/{ref}',
        '//ledger/reservations/Ab1',
        'http://control/ledger/reservations/Ab1',
        '/ledger/reservations/../../stop',
        '/ledger/reservations/%2e%2e/%2e%2e/stop',
        '/ledger/reservations/..%2f..%2fstop',
        '/ledger/reservations/../../healthz',
        '/ledger/reservations/../../ledger',
      ];
      for (const target of others) assert.deepEqual(await raw('GET', target), { status: 404, body: { error: 'no such route' } }, target);
      // A stop sent by way of the reservation route sets nothing.
      assert.deepEqual(await raw('POST', '/ledger/reservations/../../stop', JSON.stringify({ reason: 'test' })), { status: 404, body: { error: 'no such route' } });
      assert.equal(((await call(`${c.url}/stop`, 'GET')).body)['stopped'], false);
      // The fixed routes are matched as sent too, so no spelling of one reaches it or another.
      const hold = JSON.stringify({ ref: 'other-spelling', provider: A, usd: 1 });
      for (const target of ['/ledger/./reserve', '/ledger//reserve', '/ledger\\reserve', '/ledger/x/../reserve', '/ledger/%72eserve', 'http://control/ledger/reserve', '/ledger/reserve/', '/ledger/reserve#x']) {
        assert.deepEqual(await raw('POST', target, hold), { status: 404, body: { error: 'no such route' } }, target);
      }
      assert.equal((await call(`${c.url}/ledger/reservations/other-spelling`, 'GET')).status, 404);
      for (const target of ['/./stop', '/ledger/../stop', '/ledger\\..\\stop', 'http://control/stop', '/%73top']) {
        assert.deepEqual(await raw('POST', target, JSON.stringify({ reason: 'test' })), { status: 404, body: { error: 'no such route' } }, target);
      }
      assert.equal(((await call(`${c.url}/stop`, 'GET')).body)['stopped'], false);
      // A query after a fixed route is still refused with its own text.
      assert.deepEqual(await raw('GET', '/healthz?x=1'), { status: 400, body: { error: 'no query is accepted' } });
      assert.deepEqual(await raw('GET', '/healthz?'), { status: 400, body: { error: 'no query is accepted' } });
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('says whether a reservation was made for a run, from reserve through settle, release and a restart', async () => {
    const c = await startControl(tempDir(), {}, { budget: fixture, now: clockAt('2026-12-04T10:00:00.000Z').now });
    try {
      const notes = { model: 'kimi-k3', issue_key: 'ROA-5', source: 'loop' };
      assert.equal((await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'e9-run', provider: F, usd: 1, ...notes, kind: 'run' })).status, 200);
      assert.equal((await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'e9-gate', provider: F, usd: 1, ...notes })).status, 200);
      assert.equal((await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'e9-done', provider: A, usd: 2, kind: 'run' })).status, 200);
      assert.equal((await call(`${c.url}/ledger/settle`, 'POST', { ref: 'e9-done', provider: A, usd: 0.5 })).status, 200);
      assert.equal((await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'e9-dropped', provider: A, usd: 2, kind: 'run' })).status, 200);
      assert.equal((await call(`${c.url}/ledger/release`, 'POST', { ref: 'e9-dropped' })).status, 200);
      const kinds = async (): Promise<unknown[]> => {
        const out: unknown[] = [];
        for (const ref of ['e9-run', 'e9-gate', 'e9-done', 'e9-dropped']) out.push((await call(`${c.url}/ledger/reservations/${ref}`, 'GET')).body['kind']);
        return out;
      };
      assert.deepEqual(await kinds(), ['run', null, 'run', 'run']);
      assert.deepEqual((await call(`${c.url}/ledger/reservations/e9-run`, 'GET')).body, { ref: 'e9-run', provider: F, state: 'reserved', kind: 'run', reserved_usd: 1, reserved_nano: '1000000000', since: '2026-12-04T10:00:00.000Z' });
      // Beside the notes, and before the amount, in the order the grammar of an unfinished line knows.
      assert.ok(journal(c.dataDir).includes('{"op":"reserve","ref":"e9-run","provider":"fireworks","at":"2026-12-04T10:00:00.000Z","model":"kimi-k3","issue_key":"ROA-5","source":"loop","kind":"run","nano":"1000000000"}\n'));
      assert.ok(journal(c.dataDir).includes('{"op":"reserve","ref":"e9-gate","provider":"fireworks","at":"2026-12-04T10:00:00.000Z","model":"kimi-k3","issue_key":"ROA-5","source":"loop","nano":"1000000000"}\n'));
      // Only a reserve line carries it.
      assert.ok(!journal(c.dataDir).split('\n').some((l) => l.includes('"kind"') && !l.startsWith('{"op":"reserve"')));
      const again = new Ledger(c.dataDir, fixture, { now: clockAt('2026-12-04T11:00:00.000Z').now });
      assert.equal(again.problem, undefined, again.detail);
      assert.deepEqual(['e9-run', 'e9-gate', 'e9-done', 'e9-dropped'].map((ref) => again.reservation(ref).body['kind']), ['run', null, 'run', 'run']);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('refuses a kind other than run on a reserve, and any kind on a settle', async () => {
    const c = await startControl(tempDir(), {}, { budget: fixture });
    try {
      for (const kind of ['writer', 'Run', '', null, true, 1, ['run']]) {
        const r = await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'k', provider: A, usd: 1, kind });
        assert.deepEqual([r.status, r.body], [400, { error: 'body.kind must be "run"' }], JSON.stringify(kind));
      }
      const settle = await call(`${c.url}/ledger/settle`, 'POST', { ref: 'k', provider: A, usd: 1, kind: 'run' });
      assert.deepEqual([settle.status, settle.body], [400, { error: 'body.(field) is not accepted' }]);
      assert.equal((await call(`${c.url}/ledger/reservations/k`, 'GET')).status, 404);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('takes a repeat with another kind for a conflict, and one with the same kind for a repeat', () => {
    within((dir) => {
      const l = open(dir, clockAt('2026-12-04T10:00:00.000Z').now);
      assert.equal(l.reserve({ ref: 'run', provider: A, usd: 1, kind: 'run' }).status, 200);
      assert.equal(l.reserve({ ref: 'gate', provider: A, usd: 1 }).status, 200);
      assert.deepEqual(l.reserve({ ref: 'run', provider: A, usd: 1 }), { status: 409, body: { error: LEDGER_TEXT.reservedOtherwise } });
      assert.deepEqual(l.reserve({ ref: 'gate', provider: A, usd: 1, kind: 'run' }), { status: 409, body: { error: LEDGER_TEXT.reservedOtherwise } });
      assert.equal(l.reserve({ ref: 'run', provider: A, usd: 1, kind: 'run' }).body['duplicate'], true);
      assert.equal(l.reserve({ ref: 'gate', provider: A, usd: 1 }).body['duplicate'], true);
      assert.equal(providerOf(l, A)['reserved_usd'], 2);
    });
  });

  it('reads a journal from before the mark as holding no reservation made for a run', () => {
    within((dir) => {
      writeFileSync(path.join(dir, LEDGER_FILE), [
        '{"op":"created","at":"2026-12-04T09:00:00.000Z"}',
        '{"op":"reserve","ref":"old","provider":"fireworks","at":"2026-12-04T09:00:01.000Z","model":"kimi-k3","issue_key":"ROA-5","source":"loop","nano":"1000000000"}',
        '',
      ].join('\n'));
      const l = new Ledger(dir, fixture, { now: clockAt('2026-12-04T10:00:00.000Z').now });
      assert.equal(l.problem, undefined, l.detail);
      assert.equal(l.reservation('old').body['kind'], null);
    });
  });

  it('refuses a journal line with a kind the ledger never writes', () => {
    const head = '{"op":"created","at":"2026-12-04T09:00:00.000Z"}';
    const reserved = '{"op":"reserve","ref":"a","provider":"fireworks","at":"2026-12-04T09:00:01.000Z","nano":"1000000000"}';
    const settled = '{"op":"settle","ref":"a","provider":"fireworks","at":"2026-12-04T09:00:01.000Z","nano":"1000000000"}';
    // Each line follows what makes it valid, and is read without the kind to show that the kind is what is refused.
    const cases: [before: string[], line: string, without: string][] = [
      [[], '{"op":"reserve","ref":"a","provider":"fireworks","at":"2026-12-04T09:00:01.000Z","kind":"plan","nano":"1000000000"}', reserved],
      [[], '{"op":"reserve","ref":"a","provider":"fireworks","at":"2026-12-04T09:00:01.000Z","kind":null,"nano":"1000000000"}', reserved],
      [[], '{"op":"settle","ref":"a","provider":"fireworks","at":"2026-12-04T09:00:01.000Z","kind":"run","nano":"1000000000"}', settled],
      [[settled], '{"op":"correct","ref":"a","provider":"fireworks","at":"2026-12-04T09:00:02.000Z","kind":"run","nano":"2000000000"}', '{"op":"correct","ref":"a","provider":"fireworks","at":"2026-12-04T09:00:02.000Z","nano":"2000000000"}'],
      [[reserved], '{"op":"release","ref":"a","at":"2026-12-04T09:00:02.000Z","kind":"run"}', '{"op":"release","ref":"a","at":"2026-12-04T09:00:02.000Z"}'],
    ];
    const read = (lines: string[]): Ledger | undefined => {
      let l: Ledger | undefined;
      within((dir) => {
        writeFileSync(path.join(dir, LEDGER_FILE), `${[head, ...lines].join('\n')}\n`);
        l = new Ledger(dir, fixture, { now: clockAt('2026-12-04T10:00:00.000Z').now });
      });
      return l;
    };
    for (const [before, line, without] of cases) {
      assert.equal(read([...before, without])?.problem, undefined, without);
      assert.equal(read([...before, line])?.problem, 'unreadable', line);
    }
  });

  it('refuses a journal line at a time that does not exist, as any other line it cannot read', () => {
    const head = (at: string): string => `{"op":"created","at":"${at}"}`;
    const settle = (at: string): string => `{"op":"settle","ref":"opening","provider":"anthropic","at":"${at}","nano":"50000000000"}`;
    const reserve = (at: string): string => `{"op":"reserve","ref":"a","provider":"anthropic","at":"${at}","nano":"1000000000"}`;
    const release = (at: string): string => `{"op":"release","ref":"a","at":"${at}"}`;
    const ack = (at: string): string => `{"op":"ack","provider":"anthropic","line":"120000000000","at":"${at}"}`;
    // An acknowledgement follows a spend past its notice line.
    const past = (at: string): string => `{"op":"settle","ref":"past","provider":"anthropic","at":"${at}","nano":"130000000000"}`;
    const read = (text: string): Ledger | undefined => {
      let l: Ledger | undefined;
      within((dir) => {
        writeFileSync(path.join(dir, LEDGER_FILE), text);
        l = new Ledger(dir, fixture, { now: clockAt('2026-12-01T12:00:00.000Z').now });
      });
      return l;
    };
    const created = head('2026-11-01T00:00:00.000Z');
    // Each time is read by Date.parse, most of them as another day or hour, and none is a time toISOString writes.
    const absent = ['2026-11-31T10:00:00.000Z', '2026-02-29T10:00:00.000Z', '2026-04-31T10:00:00.000Z', '2026-11-30T24:00:00.000Z', '2026-11-30T23:59:60.000Z', '2026-11-00T10:00:00.000Z', '2026-13-01T10:00:00.000Z'];
    for (const at of absent) {
      for (const lines of [[head(at)], [created, settle(at)], [created, reserve(at)], [created, reserve('2026-11-02T00:00:00.000Z'), release(at)], [created, past('2026-11-02T00:00:00.000Z'), ack(at)]]) {
        const l = read(`${lines.join('\n')}\n`);
        assert.equal(l?.problem, 'unreadable', lines.join(' '));
        // A last line without its line break is not taken for the unfinished start of one, and is not cut off.
        assert.equal(read(lines.join('\n'))?.problem, 'unreadable', lines.join(' '));
      }
    }
    // The same lines at times that exist are read, the last day of a month and a leap day among them.
    for (const at of ['2026-11-30T10:00:00.000Z', '2026-11-30T23:59:59.999Z', '2024-02-29T10:00:00.000Z']) {
      for (const lines of [[head(at)], [created, settle(at)], [created, reserve(at)], [created, reserve('2024-02-01T00:00:00.000Z'), release(at)], [created, past('2024-02-01T00:00:00.000Z'), ack(at)]]) {
        assert.equal(read(`${lines.join('\n')}\n`)?.problem, undefined, lines.join(' '));
      }
    }
    // The case that was counted in the wrong month: nothing of it reaches December or November.
    const l = read(`${[created, settle('2026-11-31T10:00:00.000Z')].join('\n')}\n`);
    assert.equal(l?.problem, 'unreadable');
    assert.equal(l?.view().status, 503);
  });

  it('is refused with 503 when the ledger cannot be trusted', async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, LEDGER_FILE), '{"op":"created","at":"2026-12-04T09:00:00.000Z"}\nnot a line\n');
    const c = await startControl(dir, {}, { budget: fixture, createIfMissing: false });
    try {
      const r = await call(`${c.url}/ledger/reservations/held`, 'GET');
      assert.deepEqual([r.status, r.body], [503, { error: LEDGER_TEXT.unreadable }]);
    } finally {
      await c.close();
      cleanup(dir);
    }
  });
});
