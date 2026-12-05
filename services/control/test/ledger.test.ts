// The budget ledger: the money arithmetic at the stop line, refusals, repeated
// refs, the notice line, the journal across restarts and crashes, the file
// under a running ledger, requests that arrive together, and hostile input
// over HTTP.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';

import { parse } from 'yaml';

import {
  budgetFromData,
  BudgetError,
  fractionOf,
  Ledger,
  LEDGER_FILE,
  LEDGER_TEXT,
  loadBudget,
  MAX_LINE_BYTES,
  nanoToUsd,
  REAL_LEDGER_FS,
  usdToNano,
  type Budget,
  type LedgerAnswer,
  type LedgerFs,
  type LedgerOptions,
} from '../src/ledger.js';
import { JsonNumber } from '../src/json.js';
import { STOPPED_BODY } from '../src/server.js';
import { parseReserveRequest, parseSettleRequest, ValidationError } from '../src/validate.js';
import { budget, call, cleanup, monthAsTotal, REAL_LOOP_CONFIG_PATH, REAL_MODELS_PATH, startControl, tempDir } from './helpers.js';

const A = 'anthropic';
const F = 'fireworks';
const MARKER = 'zq7marker';

type Row = Record<string, unknown>;

/** A clock that moves one second on every reading, so times can be told apart. */
function clock(): () => Date {
  let t = Date.parse('2026-12-04T10:00:00.000Z');
  return () => new Date((t += 1000));
}

/** A ledger on a directory. A journal that is not there may be created, unless the options say otherwise. */
function open(dir: string, b: Budget = budget, options: LedgerOptions = {}): Ledger {
  return new Ledger(dir, b, { now: clock(), createIfMissing: true, ...options });
}

function providerOf(l: Ledger, provider: string): Row {
  const v = l.view();
  assert.equal(v.status, 200, JSON.stringify(v.body));
  const all = v.body['providers'] as Record<string, Row>;
  const row = all[provider];
  assert.ok(row, provider);
  return row;
}

function journalOf(l: Ledger): Row {
  return l.view().body['journal'] as Row;
}

function within(dir: string, fn: (dir: string) => void): void {
  try {
    fn(dir);
  } finally {
    cleanup(dir);
  }
}

function file(dir: string): string {
  return path.join(dir, LEDGER_FILE);
}

function journal(dir: string): string {
  return readFileSync(file(dir), 'utf8');
}

/** The entries of the journal, without its first line. */
function lines(dir: string): string[] {
  return journal(dir).split('\n').filter(Boolean).slice(1);
}

/** The journal after its first line. */
function body(dir: string): string {
  const text = journal(dir);
  return text.slice(text.indexOf('\n') + 1);
}

/** The first line of a journal, which says when it was created. */
const FIRST = '{"op":"created","at":"2026-12-04T09:00:00.000Z"}\n';
const FIRST_LINE = /^\{"op":"created","at":"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z"\}\n/;

/** One provider's budget, for a test of the total's lines, with the month lifted onto the total. */
function budgetOf(usd: number, stop = 1, notice = 1): Budget {
  return monthAsTotal(budgetFromData({ budget: { stop_fraction: stop, notice_fraction: notice, providers: { [A]: { usd, monthly_usd: usd / 2 } } } }));
}

/** A run's ref and notes as long as a real run sends them. */
const RUN = 'ROA-123:attempt-2:writer:claude-haiku-5-5';
const LONG = { model: 'accounts/fireworks/models/qwen3-coder-480b-a35b-instruct', issue_key: 'ROA-123', source: 'live' };

/** A journal of a few entries as this ledger writes them. */
function someLines(): string {
  const d = tempDir();
  try {
    const l = open(d);
    l.settle({ ref: 's1', provider: F, usd: 30 });
    l.reserve({ ref: 'r1', provider: F, usd: 9 });
    return journal(d);
  } finally {
    cleanup(d);
  }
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

  it('reads an amount from its text exactly, past the digits a double keeps', () => {
    // Both read as the double 39.9, and 0.100000001 for the second.
    assert.equal(usdToNano('39.90000000000000001', 'up'), 39_900_000_001n);
    assert.equal(usdToNano('39.90000000000000001', 'down'), 39_900_000_000n);
    assert.equal(usdToNano('0.1000000010000000001', 'up'), 100_000_002n);
    assert.equal(usdToNano('1e-400', 'up'), 1n);
    assert.equal(usdToNano('1e-1000000000', 'up'), 1n);
    assert.equal(usdToNano('0.0001e3', 'up'), 100_000_000n);
    assert.equal(usdToNano('0.000e5', 'up'), 0n);
    assert.equal(usdToNano('-0', 'up'), 0n);
    assert.equal(usdToNano('-0.0', 'up'), 0n);
    assert.equal(usdToNano('2.4E1', 'up'), 24_000_000_000n);
  });

  it('refuses an amount that is not a finite number of zero or more, or is written too long', () => {
    for (const bad of [Number.NaN, Infinity, -Infinity, -1, -1e-12]) assert.throws(() => usdToNano(bad, 'up'), RangeError, String(bad));
    for (const bad of ['-1', '-0.000000001', '1e400', 'abc', '', '0x10', '1.', '.5', `0.${'1'.repeat(40)}`]) assert.throws(() => usdToNano(bad, 'up'), RangeError, bad);
  });

  it('refuses an amount whose text the runtime did not give, rather than trust the double', () => {
    const known = (p: string): boolean => p === A;
    assert.equal(parseReserveRequest({ ref: 'r', provider: A, usd: new JsonNumber(39.9, '39.90000000000000001') }, known).usd, '39.90000000000000001');
    assert.throws(() => parseReserveRequest({ ref: 'r', provider: A, usd: new JsonNumber(39.9, undefined) }, known), (err: unknown) => err instanceof ValidationError && err.message === 'body.usd could not be read exactly');
    assert.throws(() => parseSettleRequest({ ref: 'r', provider: A, usd: 39.9 }, known), ValidationError);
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
    assert.equal(fractionOf(42_000_000_000n, '0.95'), 39_900_000_000n);
    assert.equal(fractionOf(3n, 0.5), 1n);
    const l = budget.providers.get(A);
    assert.deepEqual([l?.budgetNano, l?.stopLineNano, l?.noticeLineNano], [240_000_000_000n, 228_000_000_000n, 120_000_000_000n]);
  });
});

// ------------------------------------------------------------ the budget

describe('the budget configuration', () => {
  it('reads the budget section of the fixture and of config/loop.yaml', () => {
    assert.deepEqual([...budget.providers.keys()], [A, F]);
    // The figures are asserted on the fixture. config/loop.yaml is held to what any valid budget must be.
    assert.equal(budget.stopFraction, 0.95);
    assert.equal(budget.noticeFraction, 0.5);
    assert.equal(budget.providers.get(A)?.budgetNano, 240_000_000_000n);
    assert.equal(budget.providers.get(F)?.budgetNano, 42_000_000_000n);
    const real = loadBudget(REAL_LOOP_CONFIG_PATH);
    assert.ok(real.noticeFraction > 0 && real.noticeFraction <= real.stopFraction && real.stopFraction <= 1);
    assert.ok(real.providers.size >= 1);
    for (const [name, p] of real.providers) {
      assert.ok(p.budgetNano > 0n && p.noticeLineNano >= 1n && p.noticeLineNano <= p.stopLineNano && p.stopLineNano <= p.budgetNano, name);
      assert.ok(p.monthNano > 0n && p.monthStopLineNano < p.stopLineNano && p.monthNoticeLineNano < p.noticeLineNano, name);
    }
  });

  // The control image's test stage holds config/loop.yaml and not config/models.yaml, so there this case is skipped.
  it('names in config/loop.yaml every provider of config/models.yaml and no other', { skip: existsSync(REAL_MODELS_PATH) ? false : 'config/models.yaml is not in this tree' }, () => {
    const models: unknown = parse(readFileSync(REAL_MODELS_PATH, 'utf8'));
    const providers = typeof models === 'object' && models !== null ? (models as Record<string, unknown>)['providers'] : undefined;
    assert.ok(typeof providers === 'object' && providers !== null && !Array.isArray(providers), 'config/models.yaml has a providers mapping');
    const names = Object.keys(providers).sort();
    assert.ok(names.length >= 1);
    const real = loadBudget(REAL_LOOP_CONFIG_PATH);
    assert.deepEqual([...real.providers.keys()].sort(), names);
    for (const name of names) {
      const p = real.providers.get(name);
      assert.ok(p !== undefined && p.budgetNano > 0n && p.monthNano > 0n, name);
    }
  });

  it('refuses a budget that is missing, not a finite positive number, or has fractions out of range', () => {
    const good = { stop_fraction: 0.95, notice_fraction: 0.5, providers: { [A]: { usd: 240, monthly_usd: 60 } } };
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
      const f = path.join(dir, 'loop.yaml');
      assert.throws(() => loadBudget(f), /cannot be read/);
      const cases: [string, RegExp][] = [
        ['budget: [', /not valid YAML/],
        ['budget:\n  stop_fraction: 0.95\n  stop_fraction: 0.9\n', /not valid YAML/],
        ['x: &a {usd: 1}\nbudget:\n  stop_fraction: 0.95\n  notice_fraction: 0.5\n  providers:\n    anthropic: *a\n', /alias/],
        ['budget:\n  stop_fraction: .inf\n  notice_fraction: 0.5\n  providers:\n    anthropic:\n      usd: 1\n', /stop_fraction must be a number/],
        ['budget:\n  stop_fraction: 0.95\n  notice_fraction: 0.5\n  providers:\n    anthropic:\n      usd: .nan\n', /usd must be a finite number/],
      ];
      for (const [text, message] of cases) {
        writeFileSync(f, text);
        assert.throws(() => loadBudget(f), (err: unknown) => err instanceof BudgetError && message.test(err.message), text);
      }
      writeFileSync(f, Buffer.from([0x62, 0x3a, 0xff]));
      assert.throws(() => loadBudget(f), /not valid UTF-8/);
      rmSync(f);
      mkdirSync(f);
      assert.throws(() => loadBudget(f), /cannot be read/);
    });
  });

  it('accepts only plain decimal numbers, which YAML 1.1 and 1.2 read alike', () => {
    within(tempDir(), (dir) => {
      const f = path.join(dir, 'loop.yaml');
      const text = (usd: string, stop = '0.95'): string => `budget:\n  stop_fraction: ${stop}\n  notice_fraction: 0.5\n  providers:\n    anthropic:\n      usd: ${usd}\n      monthly_usd: 1\n    fireworks:\n      usd: 42\n      monthly_usd: 1\n`;
      for (const usd of ['017', '0o17', '0x10', '2.4e2', '24e1', '1e-9', '+240', '240.']) {
        writeFileSync(f, text(usd));
        assert.throws(() => loadBudget(f), (err: unknown) => err instanceof BudgetError && /usd must be (written as a plain decimal|a finite number)/.test(err.message), usd);
      }
      for (const usd of ['2_40', '"240"', '4:00']) {
        writeFileSync(f, text(usd));
        assert.throws(() => loadBudget(f), /usd must be a finite number above 0/, usd);
      }
      writeFileSync(f, text('240', '9.5e-1'));
      assert.throws(() => loadBudget(f), /budget.stop_fraction must be written as a plain decimal/);
      // The budget is read from its text, rounded down, not from the double it becomes.
      writeFileSync(f, text('239.9999999999999999999'));
      assert.equal(loadBudget(f).providers.get(A)?.budgetNano, 239_999_999_999n);
      writeFileSync(f, text('240.0', '1.0'));
      assert.equal(loadBudget(f).providers.get(A)?.stopLineNano, 240_000_000_000n);
      // An explicit tag is refused, even one that gives the value it would have had.
      for (const usd of ['!!int 240', '!!float 240', '!!str 240', '!<tag:yaml.org,2002:int> 240', '! 240']) {
        writeFileSync(f, text(usd));
        assert.throws(() => loadBudget(f), BudgetError, usd);
      }
      writeFileSync(f, text('240', '!!float 0.95'));
      assert.throws(() => loadBudget(f), /budget.stop_fraction must be written as a plain decimal/);
      // Ranges are checked on the text, which a double can round into range.
      writeFileSync(f, text('1000000.0000000000000001'));
      assert.throws(() => loadBudget(f), /usd must be a finite number above 0 and at most 1000000/);
      writeFileSync(f, text('240', '1.0000000000000000001'));
      assert.throws(() => loadBudget(f), /budget.stop_fraction must be a number above 0 and at most 1/);
      writeFileSync(f, text('240').replace('notice_fraction: 0.5', 'notice_fraction: 0.95000000000000000001'));
      assert.throws(() => loadBudget(f), /budget.notice_fraction must not be above budget.stop_fraction/);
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

  it('refuses an amount written above the line by less than a double can show', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      assert.equal(l.reserve({ ref: 'over', provider: F, usd: '39.90000000000000001' }).status, 409);
      assert.equal(l.reserve({ ref: 'at', provider: F, usd: '39.90000000000000000' }).status, 200);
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
      assert.equal(body(dir), '');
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
      assert.equal(lines(dir).length, 1);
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
      for (const ref of ['done', 'dropped']) assert.deepEqual(l.reserve({ ref, provider: A, usd: 1 }), { status: 409, body: { error: LEDGER_TEXT.closed } }, ref);
      assert.equal(providerOf(l, A)['reserved_usd'], 0);
    });
  });

  it('settle releases the reservation and records the spend, more or less than was reserved', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'cheap', provider: A, usd: 1 });
      l.reserve({ ref: 'dear', provider: A, usd: 1 });
      const cheap = l.settle({ ref: 'cheap', provider: A, usd: 0.056288995, model: 'claude-haiku-5-5', issue_key: 'ROA-5', source: 'live' });
      assert.deepEqual([cheap.status, cheap.body['spent_usd'], cheap.body['released_usd'], cheap.body['duplicate'], cheap.body['after_release']], [200, 0.056288995, 1, false, false]);
      const dear = l.settle({ ref: 'dear', provider: A, usd: 1.3 });
      assert.equal(dear.body['released_usd'], 1);
      const row = providerOf(l, A);
      assert.deepEqual([row['spent_usd'], row['reserved_usd'], row['open_reservations']], [1.356288995, 0, 0]);
      const line = JSON.parse(lines(dir)[2] ?? '') as Row;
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

  it('settle twice with the same amount counts once and answers what the first answered', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'run-1', provider: A, usd: 1 });
      const first = l.settle({ ref: 'run-1', provider: A, usd: 0.4 });
      assert.deepEqual([first.body['duplicate'], first.body['released_usd']], [false, 1]);
      const again = l.settle({ ref: 'run-1', provider: A, usd: 0.4 });
      assert.deepEqual([again.status, again.body['duplicate'], again.body['superseded'], again.body['released_usd'], again.body['notice_crossed_now']], [200, true, false, 1, false]);
      // Another amount without correction: true is a conflict, higher or lower.
      assert.deepEqual(l.settle({ ref: 'run-1', provider: A, usd: 0.399999999 }), { status: 409, body: { error: LEDGER_TEXT.settledOtherwise } });
      assert.deepEqual(l.settle({ ref: 'run-1', provider: A, usd: 0.5 }), { status: 409, body: { error: LEDGER_TEXT.settledOtherwise } });
      assert.deepEqual(l.settle({ ref: 'run-1', provider: F, usd: 0.4 }), { status: 409, body: { error: LEDGER_TEXT.settledOtherwise } });
      assert.deepEqual(l.settle({ ref: 'run-1', provider: F, usd: 0.5, correction: true }), { status: 409, body: { error: LEDGER_TEXT.settledOtherwise } });
      assert.deepEqual(l.settle({ ref: 'run-1', provider: A, usd: 0.4, correction: true }), { status: 409, body: { error: LEDGER_TEXT.lowerCorrection } });
      assert.equal(providerOf(l, A)['spent_usd'], 0.4);
      assert.equal(providerOf(l, F)['spent_usd'], 0);
      assert.equal(open(dir).settle({ ref: 'run-1', provider: A, usd: 0.4 }).body['released_usd'], 1);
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

  it('settle after a release is recorded, and the ledger counts such settles so the mistake shows', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'run-1', provider: A, usd: 1 });
      l.release('run-1');
      const s = l.settle({ ref: 'run-1', provider: A, usd: 0.7 });
      assert.deepEqual([s.status, s.body['released_usd'], s.body['after_release']], [200, 0, true]);
      const row = providerOf(l, A);
      assert.deepEqual([row['spent_usd'], row['reserved_usd'], row['settled_after_release'], row['settled_after_release_usd']], [0.7, 0, 1, 0.7]);
      const back = providerOf(open(dir), A);
      assert.deepEqual([back['settled_after_release'], back['settled_after_release_usd']], [1, 0.7]);
    });
  });

  it('release frees a reservation once, a repeat answers the same, and a release after a settle is a conflict', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'run-1', provider: A, usd: 1 });
      const first = l.release('run-1');
      assert.deepEqual([first.status, first.body['released_usd'], first.body['duplicate'], first.body['provider']], [200, 1, false, A]);
      const second = l.release('run-1');
      assert.deepEqual([second.status, second.body['released_usd'], second.body['duplicate']], [200, 1, true]);
      assert.equal(providerOf(l, A)['reserved_usd'], 0);
      l.settle({ ref: 'run-2', provider: A, usd: 0.1 });
      assert.deepEqual(l.release('run-2'), { status: 409, body: { error: LEDGER_TEXT.alreadySettled } });
    });
  });

  it('release of a ref never reserved is refused and writes nothing', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      assert.deepEqual(l.release('ghost'), { status: 409, body: { error: LEDGER_TEXT.notReserved } });
      assert.deepEqual(l.release('ghost'), { status: 409, body: { error: LEDGER_TEXT.notReserved } });
      assert.equal(body(dir), '');
      assert.equal(l.reserve({ ref: 'ghost', provider: A, usd: 1 }).status, 200);
    });
  });
});

// ------------------------------------------------------------ corrections

describe('a settled amount corrected upwards', () => {
  it('raises the spend by the difference, says what it corrected, and is journalled as a line of its own', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'run-1', provider: F, usd: 39 });
      const wrong = l.settle({ ref: 'run-1', provider: F, usd: 0 });
      assert.deepEqual([wrong.body['corrected'], wrong.body['corrected_from_usd'], wrong.body['released_usd']], [false, null, 39]);
      const right = l.settle({ ref: 'run-1', provider: F, usd: 25, source: 'console', correction: true });
      assert.equal(right.status, 200);
      assert.deepEqual(
        [right.body['duplicate'], right.body['corrected'], right.body['corrected_from_usd'], right.body['spent_usd'], right.body['released_usd'], right.body['notice_crossed_now']],
        [false, true, 0, 25, 39, true],
      );
      const row = providerOf(l, F);
      assert.deepEqual([row['spent_usd'], row['reserved_usd'], row['corrections'], row['corrections_usd']], [25, 0, 1, 25]);
      assert.deepEqual(JSON.parse(lines(dir).at(-1) ?? '') as Row, { op: 'correct', ref: 'run-1', provider: F, at: (JSON.parse(lines(dir).at(-1) ?? '') as Row)['at'], source: 'console', nano: '25000000000' });
      // A repeat of the correction answers what it answered. A lower amount is refused.
      const again = l.settle({ ref: 'run-1', provider: F, usd: 25, correction: true });
      assert.deepEqual([again.body['duplicate'], again.body['superseded'], again.body['corrected'], again.body['corrected_from_usd'], again.body['notice_crossed_now']], [true, false, true, 0, true]);
      assert.deepEqual(l.settle({ ref: 'run-1', provider: F, usd: 24, correction: true }), { status: 409, body: { error: LEDGER_TEXT.lowerCorrection } });
      assert.equal(l.settle({ ref: 'run-1', provider: F, usd: 30, correction: true }).body['corrected_from_usd'], 25);
      const back = open(dir);
      assert.deepEqual([providerOf(back, F)['spent_usd'], providerOf(back, F)['corrections'], providerOf(back, F)['corrections_usd']], [30, 2, 30]);
      assert.equal(back.settle({ ref: 'run-1', provider: F, usd: 30, correction: true }).body['corrected_from_usd'], 25);
    });
  });

  it('counts a correction of a settle after a release with the settles after a release', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'r', provider: A, usd: 5 });
      l.release('r');
      l.settle({ ref: 'r', provider: A, usd: 1 });
      const c = l.settle({ ref: 'r', provider: A, usd: 3, correction: true });
      assert.deepEqual([c.body['after_release'], c.body['corrected']], [true, true]);
      assert.deepEqual([providerOf(l, A)['settled_after_release'], providerOf(l, A)['settled_after_release_usd']], [1, 3]);
      assert.equal(providerOf(open(dir), A)['settled_after_release_usd'], 3);
    });
  });

  it('takes a higher amount for a settled ref as a conflict unless it says it is a correction, so a reused ref is not under-counted', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      // A probe settled twice under one fixed ref, by mistake: USD 3, then USD 5.
      assert.equal(l.settle({ ref: 'probe:qwen3-coder', provider: F, usd: 3, source: 'probe' }).status, 200);
      assert.deepEqual(l.settle({ ref: 'probe:qwen3-coder', provider: F, usd: 5, source: 'probe' }), { status: 409, body: { error: LEDGER_TEXT.settledOtherwise } });
      assert.equal(providerOf(l, F)['spent_usd'], 3);
      assert.equal(lines(dir).length, 1);
      const c = l.settle({ ref: 'probe:qwen3-coder', provider: F, usd: 5, correction: true });
      assert.deepEqual([c.status, c.body['corrected'], c.body['corrected_from_usd'], c.body['spent_usd']], [200, true, 3, 5]);
    });
  });

  it('refuses a correction of a ref that holds no settled amount, and writes nothing', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'held', provider: F, usd: 2 });
      l.reserve({ ref: 'freed', provider: F, usd: 2 });
      l.release('freed');
      const before = journal(dir);
      for (const ref of ['never', 'held', 'freed']) {
        assert.deepEqual(l.settle({ ref, provider: F, usd: 1, correction: true }), { status: 409, body: { error: LEDGER_TEXT.nothingToCorrect } }, ref);
      }
      assert.equal(journal(dir), before);
      assert.equal(providerOf(l, F)['reserved_usd'], 2);
    });
  });

  it('answers a repeat of an amount a correction replaced as a superseded duplicate, and any other lower amount with 409', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 'run', provider: F, usd: 10 });
      l.settle({ ref: 'run', provider: F, usd: 15, correction: true });
      l.settle({ ref: 'run', provider: F, usd: 20, correction: true });
      const size = journal(dir);
      for (const ledger of [l, open(dir)]) {
        // The first settle, sent again after its answer was lost.
        const first = ledger.settle({ ref: 'run', provider: F, usd: 10 });
        assert.deepEqual([first.status, first.body['duplicate'], first.body['superseded'], first.body['spent_usd'], first.body['corrected_from_usd']], [200, true, true, 20, 15]);
        // The first correction, sent again with or without its flag.
        for (const correction of [true, false]) {
          const mid = ledger.settle({ ref: 'run', provider: F, usd: 15, correction });
          assert.deepEqual([mid.status, mid.body['duplicate'], mid.body['superseded'], mid.body['spent_usd']], [200, true, true, 20], String(correction));
        }
        assert.deepEqual(ledger.settle({ ref: 'run', provider: F, usd: 12 }), { status: 409, body: { error: LEDGER_TEXT.settledOtherwise } });
        assert.deepEqual(ledger.settle({ ref: 'run', provider: F, usd: 12, correction: true }), { status: 409, body: { error: LEDGER_TEXT.lowerCorrection } });
        // The original settle is not a correction, so sending its amount as one is refused.
        assert.deepEqual(ledger.settle({ ref: 'run', provider: F, usd: 10, correction: true }), { status: 409, body: { error: LEDGER_TEXT.lowerCorrection } });
        assert.equal(providerOf(ledger, F)['spent_usd'], 20);
      }
      assert.equal(journal(dir), size);
    });
  });

  it('refuses a journal whose correction lowers, repeats or has nothing to correct', () => {
    const settle = '{"op":"settle","ref":"a","provider":"fireworks","at":"2026-12-04T10:00:00.000Z","nano":"5"}\n';
    const correct = (nano: string, provider = F, ref = 'a'): string => `{"op":"correct","ref":"${ref}","provider":"${provider}","at":"2026-12-04T10:00:01.000Z","nano":"${nano}"}\n`;
    for (const [name, text] of [
      ['lower', settle + correct('4')],
      ['the same', settle + correct('5')],
      ['nothing settled', correct('6')],
      ['another provider', settle + correct('6', A)],
      ['a reservation', '{"op":"reserve","ref":"a","provider":"fireworks","at":"2026-12-04T10:00:00.000Z","nano":"5"}\n' + correct('6')],
    ] as const) {
      within(tempDir(), (dir) => {
        writeFileSync(file(dir), FIRST + text);
        assert.equal(open(dir).problem, 'unreadable', name);
      });
    }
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
      assert.equal(l.settle({ ref: 's3', provider: A, usd: 5 }).body['notice_crossed_now'], false);
      assert.equal(providerOf(l, A)['notice_crossed_at'], crossedAt);
      assert.equal(providerOf(l, F)['notice_crossed'], false);

      const again = open(dir);
      assert.equal(providerOf(again, A)['notice_crossed_at'], crossedAt);
      assert.equal(again.settle({ ref: 's4', provider: A, usd: 1 }).body['notice_crossed_now'], false);
    });
  });

  it('a retried settle that crossed the line says so again, before and after a restart, so a lost answer does not lose the notice', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      assert.equal(l.settle({ ref: 'x', provider: F, usd: 22 }).body['notice_crossed_now'], true);
      const retry = l.settle({ ref: 'x', provider: F, usd: 22 });
      assert.deepEqual([retry.body['duplicate'], retry.body['notice_crossed_now']], [true, true]);
      assert.equal(open(dir).settle({ ref: 'x', provider: F, usd: 22 }).body['notice_crossed_now'], true);
      assert.equal(lines(dir).length, 1);
    });
  });

  it('a retried settle reports the crossing only while the notice for the current line is not acknowledged', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 'x', provider: F, usd: 22 });
      assert.equal(l.ack(F).status, 200);
      assert.equal(l.settle({ ref: 'x', provider: F, usd: 22 }).body['notice_crossed_now'], false);
      assert.equal(open(dir).settle({ ref: 'x', provider: F, usd: 22 }).body['notice_crossed_now'], false);
    });
    within(tempDir(), (dir) => {
      open(dir).settle({ ref: 'x', provider: F, usd: 22 });
      // The fireworks budget is raised to USD 50, so the line moves to USD 25, which x did not reach.
      const raised = monthAsTotal(budgetFromData({ budget: { stop_fraction: 0.95, notice_fraction: 0.5, providers: { [A]: { usd: 240, monthly_usd: 60 }, [F]: { usd: 50, monthly_usd: 10 } } } }));
      assert.equal(open(dir, raised).settle({ ref: 'x', provider: F, usd: 22 }).body['notice_crossed_now'], false);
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
      assert.equal(body(dir), '');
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
      // The budget is raised, so the notice line moves to USD 150.
      const raised = monthAsTotal(budgetFromData({ budget: { stop_fraction: 0.95, notice_fraction: 0.5, providers: { [A]: { usd: 300, monthly_usd: 60 }, [F]: { usd: 42, monthly_usd: 10 } } } }));
      const after = open(dir, raised);
      assert.equal(after.problem, undefined);
      assert.deepEqual([providerOf(after, A)['notice_crossed'], providerOf(after, A)['notice_acknowledged']], [false, false]);
      assert.equal(after.settle({ ref: 's2', provider: A, usd: 30 }).body['notice_crossed_now'], true);
      assert.equal(providerOf(after, A)['notice_acknowledged'], false);
    });
  });

  it('a journal whose acknowledgement comes before the crossing cannot be read', () => {
    within(tempDir(), (dir) => {
      // The notice line on fireworks is USD 21.
      writeFileSync(file(dir), `${FIRST}{"op":"ack","provider":"fireworks","line":"21000000000","at":"2026-12-04T10:00:00.000Z"}\n`);
      assert.equal(open(dir).problem, 'unreadable');
      writeFileSync(
        file(dir),
        `${FIRST}{"op":"settle","ref":"a","provider":"fireworks","at":"2026-12-04T10:00:00.000Z","nano":"20999999999"}\n{"op":"ack","provider":"fireworks","line":"21000000000","at":"2026-12-04T10:00:01.000Z"}\n`,
      );
      assert.equal(open(dir).problem, 'unreadable');
      writeFileSync(
        file(dir),
        `${FIRST}{"op":"settle","ref":"a","provider":"fireworks","at":"2026-12-04T10:00:00.000Z","nano":"21000000000"}\n{"op":"ack","provider":"fireworks","line":"21000000000","at":"2026-12-04T10:00:01.000Z"}\n`,
      );
      const l = open(dir);
      assert.equal(l.problem, undefined);
      assert.equal(providerOf(l, F)['notice_acknowledged'], true);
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
        () => l.settle({ ref: 'backfill', provider: A, usd: 119, source: 'backfill' }),
        () => l.reserve({ ref: 'r2', provider: F, usd: 2, issue_key: 'ROA-12' }),
        () => l.settle({ ref: 'r1', provider: A, usd: 1.25, model: 'accounts/fireworks/models/x' }),
        () => l.ack(A),
        () => l.release('r2'),
        () => l.settle({ ref: 'r2', provider: F, usd: 0 }),
        () => l.reserve({ ref: 'r3', provider: A, usd: 0.056288995 }),
      ];
      const snapshot = (x: Ledger): string => JSON.stringify({ p: x.view().body['providers'], r: x.view().body['reservations'] });
      const ends = [Buffer.byteLength(journal(work))];
      const views = [snapshot(l)];
      for (const op of ops) {
        assert.equal(op().status, 200);
        ends.push(Buffer.byteLength(journal(work)));
        views.push(snapshot(l));
      }
      const bytes = readFileSync(file(work));
      const first = ends[0] ?? 0;
      for (let cut = 0; cut <= bytes.length; cut++) {
        rmSync(file(scratch), { force: true });
        writeFileSync(file(scratch), bytes.subarray(0, cut));
        if (cut < first - 1) {
          // A crash while the journal was being created: nothing was ever
          // recorded, and only CONTROL_LEDGER_NEW=yes starts it again.
          assert.equal(open(scratch, budget, { createIfMissing: false }).problem, 'unreadable', `cut ${String(cut)}`);
          assert.deepEqual(readFileSync(file(scratch)), bytes.subarray(0, cut), `cut ${String(cut)}`);
          const again = open(scratch);
          assert.deepEqual([again.problem, again.created], [undefined, true], `cut ${String(cut)}`);
          assert.match(journal(scratch), FIRST_LINE);
          assert.equal(Buffer.byteLength(journal(scratch)), first);
          continue;
        }
        if (cut === first - 1) {
          const mended = open(scratch, budget, { createIfMissing: false });
          assert.deepEqual([mended.problem, mended.lineBreakAdded, journalOf(mended)['entries']], [undefined, true, 0]);
          continue;
        }
        // Entries whose line break made it, and whether the next one is whole without its break.
        let full = 0;
        while (full + 1 < ends.length && (ends[full + 1] ?? Infinity) <= cut) full++;
        const wholeButBreak = cut === (ends[full + 1] ?? -1) - 1;
        const kept = wholeButBreak ? full + 1 : full;
        const back = open(scratch, budget, { createIfMissing: false });
        const where = `cut ${String(cut)}`;
        assert.equal(back.problem, undefined, where);
        assert.equal(snapshot(back), views[kept], where);
        const j = journalOf(back);
        assert.deepEqual([j['entries'], j['torn_bytes_dropped'], j['line_break_added']], [kept, wholeButBreak ? 0 : cut - (ends[full] ?? 0), wholeButBreak], where);
        assert.equal(back.settle({ ref: 'after-crash', provider: F, usd: 0.1 }).status, 200, where);
        const next = open(scratch, budget, { createIfMissing: false });
        assert.equal(next.problem, undefined, where);
        assert.equal(journalOf(next)['entries'], kept + 1, where);
      }
    } finally {
      cleanup(work);
      cleanup(scratch);
    }
  });

  it('drops the unfinished start of a line, keeps earlier entries and cuts the file back to them', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 's1', provider: A, usd: 3 });
      const whole = journal(dir);
      const torn = '{"op":"settle","ref":"s2","provider":"anthropic","at":"2026-12-04T10:00:09.000Z","nano":"50';
      writeFileSync(file(dir), whole + torn);
      const back = open(dir);
      assert.equal(back.problem, undefined);
      assert.equal(back.tornBytesDropped, Buffer.byteLength(torn));
      assert.equal(providerOf(back, A)['spent_usd'], 3);
      assert.equal(journal(dir), whole);
    });
  });

  it('keeps a whole last entry that lacks its line break, and adds the break', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 'a', provider: F, usd: 5 });
      l.settle({ ref: 'b', provider: F, usd: 30 });
      const whole = journal(dir);
      // A person repairs the journal in an editor that saves without a final line break.
      writeFileSync(file(dir), whole.replace(/\n$/, ''));
      const back = open(dir);
      assert.equal(back.problem, undefined);
      assert.equal(back.lineBreakAdded, true);
      assert.equal(back.tornBytesDropped, 0);
      assert.equal(providerOf(back, F)['spent_usd'], 35);
      assert.equal(journal(dir), whole);
      assert.equal(back.reserve({ ref: 'n', provider: F, usd: 34 }).status, 409);
    });
  });

  it('writes no line longer than the longest it can recognise as unfinished', () => {
    within(tempDir(), (dir) => {
      const name = `p${'x'.repeat(31)}`;
      const wide = monthAsTotal(budgetFromData({ budget: { stop_fraction: 1, notice_fraction: 1, providers: { [name]: { usd: 1_000_000, monthly_usd: 500_000 } } } }));
      const l = open(dir, wide);
      const notes = { model: `m${'/'.repeat(99)}`, issue_key: `ABCDEFGHIJKLMNOPQ-12`, source: `s${'_'.repeat(31)}` };
      const ref = `R${'r'.repeat(63)}`;
      // The longest amount a request can carry, rounded up past USD 100,000.
      const most = '100000.00000000000000001';
      assert.equal(l.reserve({ ref: `Q${'q'.repeat(63)}`, provider: name, usd: most, ...notes, kind: 'run' }).status, 200);
      assert.equal(l.settle({ ref, provider: name, usd: 0, ...notes }).status, 200);
      assert.equal(l.settle({ ref, provider: name, usd: most, ...notes, correction: true }).body['corrected'], true);
      const [head = '', ...written] = journal(dir).split('\n').filter(Boolean);
      assert.deepEqual(written.map((w) => (JSON.parse(w) as Row)['op']), ['reserve', 'settle', 'correct']);
      for (const w of written) {
        const line = `${w}\n`;
        assert.ok(Buffer.byteLength(line) < MAX_LINE_BYTES, String(Buffer.byteLength(line)));
        // Every proper start of it is recognised as unfinished, and the whole of it without the break is kept.
        for (let cut = 1; cut < line.length - 1; cut++) {
          writeFileSync(file(dir), `${head}\n${line.slice(0, cut)}`);
          const back = open(dir, wide);
          assert.deepEqual([back.problem, back.tornBytesDropped], [undefined, cut], `cut ${String(cut)} of ${w.slice(0, 20)}`);
        }
      }
      const last = written.at(-1) ?? '';
      writeFileSync(file(dir), `${head}\n${written.join('\n')}`);
      const back = open(dir, wide);
      assert.deepEqual([back.problem, back.lineBreakAdded], [undefined, true]);
      assert.ok(last.includes('"nano":"100000000000001"'));
    });
  });

  it('refuses a last line that is not the unfinished start of one of its own lines, and leaves the file as it was', () => {
    const good = someLines();
    const cases: [string, Buffer][] = [
      ['a file of garbage with no line break', Buffer.from('this is not a journal at all')],
      ['a file of NUL bytes', Buffer.alloc(4096)],
      ['valid entries separated by CR only', Buffer.from(good.replaceAll('\n', '\r'))],
      ['valid entries followed by 1 MiB without a line break', Buffer.concat([Buffer.from(good), Buffer.alloc(1024 * 1024, 0x41)])],
      ['valid entries followed by a few NUL bytes', Buffer.concat([Buffer.from(good), Buffer.alloc(16)])],
      ['valid entries followed by a CR', Buffer.from(`${good}\r`)],
      ['a start that goes wrong', Buffer.from(`${good}{"op":"settle","ref":"a","prov!`)],
      ['a start with a ref too long', Buffer.from(`${good}{"op":"release","ref":"${'a'.repeat(65)}`)],
      ['a start naming a provider that is not configured', Buffer.from(`${good}{"op":"ack","provider":"openai"`)],
      ['a start of a line in another key order', Buffer.from(`${good}{"ref":"a","op":"settle"`)],
      ['a complete entry this ledger would not accept', Buffer.from(`${good}{"op":"release","ref":"never-reserved","at":"2026-12-04T10:00:00.000Z"}`)],
      ['a start that is not UTF-8', Buffer.concat([Buffer.from(`${good}{"op":"settle","ref":"`), Buffer.from([0xc3])])],
    ];
    for (const [name, content] of cases) {
      within(tempDir(), (dir) => {
        writeFileSync(file(dir), content);
        const l = open(dir);
        assert.equal(l.problem, 'unreadable', name);
        assert.equal(l.tornBytesDropped, 0, name);
        assert.deepEqual(readFileSync(file(dir)), content, name);
      });
    }
  });

  it('refuses everything when a whole line cannot be read, and leaves the file as it was', () => {
    const bad: [string, string | Buffer][] = [
      ['a line that is not JSON', 'not json\n'],
      ['a line with a repeated key', '{"op":"release","ref":"a","ref":"b","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['an unknown operation', '{"op":"refund","ref":"a","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['an unknown field', '{"op":"settle","ref":"a","provider":"anthropic","nano":"5","at":"2026-12-04T10:00:00.000Z","x":1}\n'],
      ['an amount that is a number', '{"op":"settle","ref":"a","provider":"anthropic","nano":5,"at":"2026-12-04T10:00:00.000Z"}\n'],
      ['an amount with a sign', '{"op":"settle","ref":"a","provider":"anthropic","nano":"-5","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['a reservation of nothing', '{"op":"reserve","ref":"a","provider":"anthropic","nano":"0","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['a provider that is not configured', '{"op":"settle","ref":"a","provider":"openai","nano":"5","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['a time that is not a time', '{"op":"settle","ref":"a","provider":"anthropic","nano":"5","at":"yesterday"}\n'],
      ['a release of a ref never reserved', '{"op":"release","ref":"a","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['a ref reserved twice', '{"op":"reserve","ref":"a","provider":"anthropic","nano":"5","at":"2026-12-04T10:00:00.000Z"}\n{"op":"reserve","ref":"a","provider":"anthropic","nano":"5","at":"2026-12-04T10:00:01.000Z"}\n'],
      ['a ref settled twice', '{"op":"settle","ref":"a","provider":"anthropic","nano":"5","at":"2026-12-04T10:00:00.000Z"}\n{"op":"settle","ref":"a","provider":"anthropic","nano":"5","at":"2026-12-04T10:00:01.000Z"}\n'],
      ['an empty line', '\n'],
      ['a broken line before a good one', '{"op":\n{"op":"settle","ref":"a","provider":"anthropic","nano":"5","at":"2026-12-04T10:00:00.000Z"}\n'],
      ['bytes that are not UTF-8', Buffer.concat([Buffer.from('{"op":"settle","ref":"'), Buffer.from([0xff]), Buffer.from('","provider":"anthropic","nano":"5","at":"2026-12-04T10:00:00.000Z"}\n')])],
    ];
    for (const [name, raw] of bad) {
      const content = Buffer.concat([Buffer.from(FIRST), Buffer.from(raw)]);
      within(tempDir(), (dir) => {
        writeFileSync(file(dir), content);
        const l = open(dir);
        assert.equal(l.problem, 'unreadable', name);
        const refused = { status: 503, body: { error: LEDGER_TEXT.unreadable } };
        assert.deepEqual(l.reserve({ ref: 'r', provider: A, usd: 1 }), refused, name);
        assert.deepEqual(l.settle({ ref: 'r', provider: A, usd: 1 }), refused, name);
        assert.deepEqual(l.release('r'), refused, name);
        assert.deepEqual(l.ack(A), refused, name);
        assert.deepEqual(l.view(), refused, name);
        assert.deepEqual(readFileSync(file(dir)), content, name);
      });
    }
  });

  it('refuses a journal that is a directory, a link or a FIFO, without waiting, for root as well', () => {
    within(tempDir(), (dir) => {
      mkdirSync(file(dir));
      assert.equal(open(dir).problem, 'unreadable');
    });
    within(tempDir(), (dir) => {
      writeFileSync(path.join(dir, 'real.jsonl'), '');
      symlinkSync(path.join(dir, 'real.jsonl'), file(dir));
      assert.equal(open(dir).problem, 'unreadable');
    });
    within(tempDir(), (dir) => {
      execFileSync('mkfifo', [file(dir)]);
      const started = Date.now();
      assert.equal(open(dir).problem, 'unreadable');
      assert.ok(Date.now() - started < 2000);
    });
  });

  it('refuses a journal over its size before reading any of it', () => {
    within(tempDir(), (dir) => {
      const fd = openSync(file(dir), 'w');
      ftruncateSync(fd, 1024 * 1024 * 1024);
      closeSync(fd);
      const before = process.memoryUsage().rss;
      const l = open(dir);
      assert.equal(l.problem, 'unreadable');
      assert.ok(process.memoryUsage().rss - before < 64 * 1024 * 1024);
      assert.equal(statSync(file(dir)).size, 1024 * 1024 * 1024);
    });
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 's1', provider: A, usd: 1 });
      const size = Buffer.byteLength(journal(dir));
      assert.equal(open(dir, budget, { maxJournalBytes: size }).problem, undefined);
      assert.equal(open(dir, budget, { maxJournalBytes: size - 1 }).problem, 'unreadable');
    });
  });

  it('past the reservation limit takes only what closes a reservation, so settles without one cannot strand it', () => {
    within(tempDir(), (dir) => {
      const o = { maxJournalBytes: 4096, reserveHeadroomBytes: 1024 };
      const l = open(dir, budget, o);
      assert.equal(l.reserve({ ref: 'run-1', provider: F, usd: 30 }).status, 200);
      assert.equal(l.reserve({ ref: 'run-2', provider: F, usd: 1 }).status, 200);
      // Settles without a reservation, as a backfill sends them, until they are refused.
      let i = 0;
      while (l.settle({ ref: `b${String(i)}`, provider: A, usd: 0.01 }).status === 200) i++;
      assert.ok(i > 10);
      assert.deepEqual(l.settle({ ref: 'one-more', provider: A, usd: 0.01 }), { status: 503, body: { error: LEDGER_TEXT.nearlyFull } });
      assert.ok(Buffer.byteLength(journal(dir)) <= 3072);
      const j = journalOf(l);
      assert.deepEqual([j['nearly_full'], j['reserve_limit_bytes'], j['open_reservations'], j['max_open_reservations']], [true, 3072, 2, 2]);
      assert.equal(l.health, 'nearly_full');
      // No correction and no settle after a release.
      assert.deepEqual(l.settle({ ref: 'b0', provider: A, usd: 0.02, correction: true }), { status: 503, body: { error: LEDGER_TEXT.nearlyFull } });
      // Every open reservation can still be closed, and the notice can still be passed on.
      assert.equal(l.settle({ ref: 'run-1', provider: F, usd: 30, model: 'claude-haiku-5-5', issue_key: 'ROA-5', source: 'live' }).status, 200);
      // A new reservation is refused for want of room, now that one is free under the bound.
      assert.deepEqual(l.reserve({ ref: 'run-3', provider: F, usd: 1 }), { status: 503, body: { error: LEDGER_TEXT.nearlyFull } });
      assert.equal(l.ack(F).status, 200);
      assert.equal(l.release('run-2').status, 200);
      assert.deepEqual(l.settle({ ref: 'run-2', provider: F, usd: 1 }), { status: 503, body: { error: LEDGER_TEXT.nearlyFull } });
      assert.equal(providerOf(l, F)['reserved_usd'], 0);
      assert.ok(Buffer.byteLength(journal(dir)) <= 4096);
      const back = open(dir, budget, { ...o, createIfMissing: false });
      assert.equal(back.problem, undefined);
      assert.deepEqual([providerOf(back, F)['spent_usd'], providerOf(back, F)['reserved_usd']], [30, 0]);
    });
  });

  for (const [name, setUp, spend] of [
    [
      'a correction',
      (l: Ledger): void => {
        l.settle({ ref: RUN, provider: F, usd: 1, ...LONG });
      },
      (l: Ledger): LedgerAnswer => l.settle({ ref: RUN, provider: F, usd: 38, ...LONG, correction: true }),
    ],
    [
      'a settle after a release',
      (l: Ledger): void => {
        l.reserve({ ref: RUN, provider: F, usd: 38 });
        l.release(RUN);
      },
      (l: Ledger): LedgerAnswer => l.settle({ ref: RUN, provider: F, usd: 38, ...LONG }),
    ],
    ['a settle without a reservation', (): void => undefined, (l: Ledger): LedgerAnswer => l.settle({ ref: RUN, provider: F, usd: 38, ...LONG })],
  ] as const) {
    it(`allows no reservation after ${name} was refused for want of room`, () => {
      within(tempDir(), (dir) => {
        const l = open(dir, budget, { maxJournalBytes: 4096, reserveHeadroomBytes: 1024 });
        setUp(l);
        // Fill until the long spend line no longer fits under the limit of 3072, but a short reservation would.
        let i = 0;
        while (Buffer.byteLength(journal(dir)) + 248 <= 3072) assert.equal(l.settle({ ref: `p${String(i++)}`, provider: A, usd: 0.01 }).status, 200);
        assert.ok(Buffer.byteLength(journal(dir)) + 120 <= 3072);
        assert.deepEqual(spend(l), { status: 503, body: { error: LEDGER_TEXT.nearlyFull } });
        assert.deepEqual(l.reserve({ ref: 'r', provider: F, usd: 38 }), { status: 503, body: { error: LEDGER_TEXT.nearlyFull } });
        assert.equal(journalOf(l)['nearly_full'], true);
      });
    });
  }

  it('holds no more reservations at once than the room past the limit can close', () => {
    within(tempDir(), (dir) => {
      const l = open(dir, budget, { maxJournalBytes: 8192, reserveHeadroomBytes: 1024 });
      const held: string[] = [];
      for (let i = 0; i < 10; i++) {
        const r = l.reserve({ ref: `r${String(i)}`, provider: A, usd: 0.000000001 });
        if (r.status !== 200) {
          assert.deepEqual(r, { status: 503, body: { error: LEDGER_TEXT.tooManyOpen } });
          break;
        }
        held.push(`r${String(i)}`);
      }
      assert.equal(held.length, 2);
      assert.equal(l.settle({ ref: 'r0', provider: A, usd: 0 }).status, 200);
      assert.equal(l.reserve({ ref: 'r9', provider: A, usd: 0.000000001 }).status, 200);
      // A journal holding more open reservations than that was not written by this ledger.
      const text = journal(dir);
      writeFileSync(file(dir), `${text}{"op":"reserve","ref":"extra","provider":"anthropic","at":"2026-12-04T11:00:00.000Z","nano":"1"}\n`);
      assert.equal(open(dir, budget, { maxJournalBytes: 8192, reserveHeadroomBytes: 1024 }).problem, 'unreadable');
    });
  });

  it('never strands an open reservation, whatever order the writes come in', () => {
    let seed = 11;
    // The high bits of a linear congruential generator, since its low bits repeat quickly.
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return Math.floor(seed / 2 ** 16) % n;
    };
    let closedPast = 0;
    for (let round = 0; round < 30; round++) {
      within(tempDir(), (dir) => {
        const o = { maxJournalBytes: 4096 + rnd(4096), reserveHeadroomBytes: 512 * (1 + rnd(4)) };
        const l = open(dir, budget, o);
        const reserved = new Set<string>();
        const released: string[] = [];
        const settled = new Map<string, number>();
        // Once a line recording spend is refused for want of room, no reservation may follow.
        let spendRefused = false;
        const spending = (a: LedgerAnswer): LedgerAnswer => {
          if (a.status === 503) spendRefused = true;
          return a;
        };
        const past = (): boolean => Buffer.byteLength(journal(dir)) > o.maxJournalBytes - o.reserveHeadroomBytes;
        const keyOf = (key: string): [string, string] => {
          const [p = A, r = ''] = key.split(' ');
          return [p, r];
        };
        for (let k = 0; k < 400; k++) {
          const ref = `x${String(k)}`;
          const provider = rnd(2) === 0 ? A : F;
          const pick = rnd(20);
          const notes = rnd(2) === 0 ? { model: 'm'.repeat(1 + rnd(100)), source: 's'.repeat(1 + rnd(32)) } : {};
          if (pick < 7) {
            const answer = l.reserve({ ref, provider, usd: 0.000000001, ...notes });
            if (answer.status === 200) {
              assert.equal(spendRefused, false, `round ${String(round)}: a reservation was allowed after a line recording spend was refused`);
              reserved.add(`${provider} ${ref}`);
            }
          } else if (pick < 12) {
            if (spending(l.settle({ ref, provider, usd: 0.000000001, ...notes })).status === 200) settled.set(`${provider} ${ref}`, 1);
          } else if (pick < 15 && settled.size > 0) {
            const [key = '', n = 1] = [...settled][rnd(settled.size)] ?? [];
            const [p, r] = keyOf(key);
            if (spending(l.settle({ ref: r, provider: p, usd: (n + 1) / 1e9, ...LONG, correction: true })).status === 200) settled.set(key, n + 1);
          } else if (pick < 16 && released.length > 0) {
            // A late settle of a run released by mistake, with the longest notes a run sends.
            const key = released.splice(rnd(released.length), 1)[0] ?? '';
            const [p, r] = keyOf(key);
            if (spending(l.settle({ ref: r, provider: p, usd: 0.000000001, ...LONG })).status === 200) settled.set(key, 1);
          } else if (pick < 17) {
            l.ack(provider);
          } else if (reserved.size > 0 && (past() || rnd(4) === 0)) {
            // Below the limit reservations are mostly left open, so that many are open when it is reached.
            const key = [...reserved][rnd(reserved.size)] ?? '';
            const [p, r] = keyOf(key);
            if (past()) closedPast += 1;
            const settleIt = rnd(2) === 0;
            const closed = settleIt ? l.settle({ ref: r, provider: p, usd: 0.000000001, ...notes }) : l.release(r);
            assert.equal(closed.status, 200, `round ${String(round)}: closing ${key}`);
            reserved.delete(key);
            if (settleIt) settled.set(key, 1);
            else released.push(key);
          }
        }
        assert.equal(journalOf(l)['nearly_full'], true, `round ${String(round)} did not reach its reservation limit`);
        for (const key of reserved) {
          const [p, r] = keyOf(key);
          if (past()) closedPast += 1;
          const closed = rnd(2) === 0 ? l.settle({ ref: r, provider: p, usd: 0.000000001, model: 'm'.repeat(100), issue_key: 'ABCDEFGHIJKLMNOPQ-12', source: 's'.repeat(32) }) : l.release(r);
          assert.equal(closed.status, 200, `round ${String(round)}: closing ${key} at ${String(Buffer.byteLength(journal(dir)))} bytes`);
        }
        assert.ok(Buffer.byteLength(journal(dir)) <= o.maxJournalBytes);
        assert.equal(open(dir, budget, { ...o, createIfMissing: false }).problem, undefined);
      });
    }
    // Reservations closed past the limit are the case that matters, so the rounds must hold many.
    assert.ok(closedPast >= 30, String(closedPast));
  });

  it('answers that the journal is full rather than pass its size', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.reserve({ ref: 'r1', provider: A, usd: 1 });
      const size = Buffer.byteLength(journal(dir));
      // Only a journal read with a smaller size than it was written with can be this close to full.
      const tight = open(dir, budget, { maxJournalBytes: size + 10, reserveHeadroomBytes: 512 });
      assert.equal(tight.problem, undefined);
      assert.deepEqual(tight.settle({ ref: 'r1', provider: A, usd: 1 }), { status: 503, body: { error: LEDGER_TEXT.full } });
      assert.equal(Buffer.byteLength(journal(dir)), size);
    });
  });

  it('refuses everything when there is no journal and a new one was not allowed, and creates nothing', () => {
    within(tempDir(), (dir) => {
      const l = open(dir, budget, { createIfMissing: false });
      assert.equal(l.problem, 'missing');
      const refused = { status: 503, body: { error: LEDGER_TEXT.missing } };
      assert.deepEqual(l.reserve({ ref: 'r', provider: A, usd: 1 }), refused);
      assert.deepEqual(l.settle({ ref: 'r', provider: A, usd: 1 }), refused);
      assert.deepEqual(l.view(), refused);
      assert.throws(() => statSync(file(dir)));
    });
  });

  it('takes a journal emptied by hand for a lost history, and starts it again only when allowed', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 'spent', provider: F, usd: 39 });
      writeFileSync(file(dir), '');
      const back = open(dir, budget, { createIfMissing: false });
      assert.equal(back.problem, 'unreadable');
      assert.deepEqual(back.reserve({ ref: 'fresh', provider: F, usd: 39.9 }), { status: 503, body: { error: LEDGER_TEXT.unreadable } });
      assert.equal(journal(dir), '');
      const again = open(dir);
      assert.deepEqual([again.problem, again.created], [undefined, true]);
      assert.match(journal(dir), FIRST_LINE);
      assert.equal(again.reserve({ ref: 'fresh', provider: F, usd: 39.9 }).status, 200);
    });
  });

  it('refuses a journal that does not begin with the line that says it was created, whatever it is allowed', () => {
    const settle = '{"op":"settle","ref":"a","provider":"fireworks","at":"2026-12-04T10:00:00.000Z","nano":"5"}';
    const cases: [string, string][] = [
      ['entries without the first line', `${settle}\n`],
      ['one entry without the first line or a line break', settle],
      ['the first line twice', `${FIRST}${FIRST}`],
      ['the first line after an entry', `${settle}\n${FIRST}`],
      ['the first line with another field', '{"op":"created","at":"2026-12-04T09:00:00.000Z","by":"x"}\n'],
      ['a start that is not the first line', '{"op":"settle","ref":"a'],
    ];
    for (const [name, content] of cases) {
      for (const createIfMissing of [false, true]) {
        within(tempDir(), (dir) => {
          writeFileSync(file(dir), content);
          assert.equal(open(dir, budget, { createIfMissing }).problem, 'unreadable', `${name}, ${String(createIfMissing)}`);
          assert.equal(journal(dir), content, name);
        });
      }
    }
  });

  it('keeps a first line without its line break, and starts again a journal cut inside its first line only when allowed', () => {
    within(tempDir(), (dir) => {
      writeFileSync(file(dir), FIRST.slice(0, -1));
      const l = open(dir, budget, { createIfMissing: false });
      assert.deepEqual([l.problem, l.lineBreakAdded, l.created], [undefined, true, false]);
      assert.equal(journal(dir), FIRST);
    });
    within(tempDir(), (dir) => {
      writeFileSync(file(dir), FIRST.slice(0, 20));
      assert.equal(open(dir, budget, { createIfMissing: false }).problem, 'unreadable');
      assert.equal(journal(dir), FIRST.slice(0, 20));
      assert.equal(open(dir).created, true);
      assert.match(journal(dir), FIRST_LINE);
    });
  });

  it('creates an empty journal when allowed, and uses an existing one when there is one', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      assert.deepEqual([l.problem, l.created, body(dir)], [undefined, true, '']);
      assert.match(journal(dir), FIRST_LINE);
      l.settle({ ref: 's', provider: A, usd: 2 });
      const again = open(dir);
      assert.deepEqual([again.problem, again.created, providerOf(again, A)['spent_usd']], [undefined, false, 2]);
    });
  });
});

// ------------------------------------------------------------ the file under it

describe('the journal file under a running ledger', () => {
  it('two ledgers on one directory cannot both spend the line, and both stop', () => {
    within(tempDir(), (dir) => {
      const one = open(dir);
      const two = open(dir);
      assert.equal(one.reserve({ ref: 'a', provider: F, usd: 39.9 }).status, 200);
      assert.deepEqual(two.reserve({ ref: 'b', provider: F, usd: 39.9 }), { status: 503, body: { error: LEDGER_TEXT.changed } });
      assert.equal(two.problem, 'changed');
      // The first carries on until the second writes. Here the second wrote nothing.
      assert.equal(one.view().status, 200);
      const after = open(dir);
      assert.equal(providerOf(after, F)['reserved_usd'], 39.9);
    });
  });

  it('a second writer stops the first as well', () => {
    within(tempDir(), (dir) => {
      const one = open(dir);
      one.settle({ ref: 'x', provider: F, usd: 1 });
      const two = open(dir);
      assert.equal(two.settle({ ref: 'y', provider: F, usd: 1 }).status, 200);
      assert.deepEqual(one.reserve({ ref: 'z', provider: F, usd: 1 }), { status: 503, body: { error: LEDGER_TEXT.changed } });
    });
  });

  it('a journal renamed away and replaced by a copy stops the ledger, so no settle goes to the old file', () => {
    within(tempDir(), (dir) => {
      const seen: string[] = [];
      const l = open(dir, budget, { onProblem: (p) => seen.push(p) });
      l.settle({ ref: 'before', provider: F, usd: 10 });
      renameSync(file(dir), path.join(dir, 'ledger.jsonl.bak'));
      writeFileSync(file(dir), readFileSync(path.join(dir, 'ledger.jsonl.bak')));
      assert.deepEqual(l.settle({ ref: 'after', provider: F, usd: 20 }), { status: 503, body: { error: LEDGER_TEXT.changed } });
      assert.deepEqual(seen, ['changed']);
      assert.equal(providerOf(open(dir), F)['spent_usd'], 10);
    });
  });

  it('a journal deleted under the ledger stops it, and the start after refuses an empty ledger', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 'spent', provider: F, usd: 39 });
      unlinkSync(file(dir));
      assert.equal(l.settle({ ref: 'more', provider: F, usd: 0.5 }).status, 503);
      assert.equal(l.view().status, 503);
      assert.equal(open(dir, budget, { createIfMissing: false }).problem, 'missing');
    });
  });

  it('an edit in place that keeps the size stops the ledger', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 'a', provider: F, usd: 5 });
      const text = journal(dir);
      const edited = text.replace('"nano":"5000000000"', '"nano":"9000000000"');
      assert.equal(edited.length, text.length);
      // Straight after the ledger's own write, through another descriptor.
      const fd = openSync(file(dir), 'r+');
      writeSync(fd, edited, 0);
      closeSync(fd);
      assert.equal(statSync(file(dir)).size, Buffer.byteLength(text));
      assert.deepEqual(l.settle({ ref: 'b', provider: F, usd: 1 }), { status: 503, body: { error: LEDGER_TEXT.changed } });
    });
  });

  it('never takes its own writes, cut-backs or mended line for another writer', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      // Many writes within the same millisecond, each checked before the next.
      for (let i = 0; i < 300; i++) assert.equal(l.settle({ ref: `s${String(i)}`, provider: A, usd: 0 }).status, 200, String(i));
      assert.equal(l.view().status, 200);
      writeFileSync(file(dir), `${journal(dir)}{"op":"sett`);
      const torn = open(dir);
      assert.ok(torn.tornBytesDropped > 0);
      assert.equal(torn.settle({ ref: 'after-cut', provider: A, usd: 0 }).status, 200);
      writeFileSync(file(dir), journal(dir).replace(/\n$/, ''));
      const mended = open(dir);
      assert.equal(mended.lineBreakAdded, true);
      assert.equal(mended.settle({ ref: 'after-mend', provider: A, usd: 0 }).status, 200);
      assert.equal(mended.view().status, 200);
    });
    within(tempDir(), (dir) => {
      const f = failing({ write: true });
      const l = open(dir, budget, { fs: f.fs });
      l.settle({ ref: 'a', provider: A, usd: 1 });
      f.arm();
      assert.equal(l.settle({ ref: 'b', provider: A, usd: 1 }).status, 500);
      assert.equal(l.settle({ ref: 'b', provider: A, usd: 1 }).status, 200);
      assert.equal(l.view().status, 200);
    });
  });

  it('does not cut away a line another writer appended between a failed write and its cut-back', () => {
    within(tempDir(), (dir) => {
      const peer: { other?: Ledger } = {};
      let theirs: LedgerAnswer | undefined;
      let armed = false;
      const fs: LedgerFs = {
        ...REAL_LEDGER_FS,
        write: (fd, data) => {
          if (armed) {
            armed = false;
            theirs = peer.other?.settle({ ref: 'theirs', provider: F, usd: 30 });
            REAL_LEDGER_FS.write(fd, data.subarray(0, 10));
            throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
          }
          REAL_LEDGER_FS.write(fd, data);
        },
      };
      const seen: string[] = [];
      const one = open(dir, budget, { fs, onProblem: (p) => seen.push(p) });
      peer.other = open(dir);
      armed = true;
      assert.deepEqual(one.settle({ ref: 'mine', provider: F, usd: 1 }), { status: 503, body: { error: LEDGER_TEXT.outcomeUnknown, code: 'outcome_unknown' } });
      assert.equal(theirs?.status, 200);
      assert.deepEqual(seen, ['changed']);
      assert.equal(one.health, 'changed');
      assert.ok(journal(dir).includes('"ref":"theirs"'));
    });
  });

  it('does not cut away a short line another writer appended when nothing of its own reached the file', () => {
    within(tempDir(), (dir) => {
      const peer: { other?: Ledger } = {};
      let armed = false;
      const fs: LedgerFs = {
        ...REAL_LEDGER_FS,
        write: (fd, data) => {
          if (armed) {
            armed = false;
            assert.equal(peer.other?.release('t').status, 200);
            throw Object.assign(new Error('EIO'), { code: 'EIO' });
          }
          REAL_LEDGER_FS.write(fd, data);
        },
      };
      const one = open(dir, budget, { fs });
      one.reserve({ ref: 't', provider: F, usd: 1 });
      peer.other = open(dir);
      armed = true;
      // This line is longer than the other writer's release, so the size alone would pass.
      const mine = one.settle({ ref: `m${'m'.repeat(63)}`, provider: F, usd: 1, model: 'm'.repeat(100), source: 's'.repeat(32) });
      // Nothing of this line reached the file, but the ledger cannot tell that from what it finds.
      assert.deepEqual(mine, { status: 503, body: { error: LEDGER_TEXT.outcomeUnknown, code: 'outcome_unknown' } });
      assert.ok(lines(dir).at(-1)?.startsWith('{"op":"release","ref":"t"'));
    });
  });

  it('says the outcome is unknown when its line is whole, another writer appends a line, and then its sync fails', () => {
    within(tempDir(), (dir) => {
      // The other writer is a raw append, because a second Ledger checks the
      // file before it writes and would stop at this ledger's new line.
      let armed = false;
      const fs: LedgerFs = {
        ...REAL_LEDGER_FS,
        fsync: (fd) => {
          if (armed) {
            armed = false;
            appendFileSync(file(dir), '{"op":"settle","ref":"theirs","provider":"fireworks","at":"2026-12-04T10:00:00.000Z","nano":"1000000000"}\n');
            throw Object.assign(new Error('EIO'), { code: 'EIO' });
          }
          REAL_LEDGER_FS.fsync(fd);
        },
      };
      const seen: string[] = [];
      const one = open(dir, budget, { fs, onProblem: (p) => seen.push(p) });
      armed = true;
      assert.deepEqual(one.reserve({ ref: 'mine', provider: F, usd: 30 }), { status: 503, body: { error: LEDGER_TEXT.outcomeUnknown, code: 'outcome_unknown' } });
      // The ledger stops as changed, since memory lacks the other writer's line too.
      assert.deepEqual([one.problem, one.health, seen], ['changed', 'changed', ['changed']]);
      assert.deepEqual(one.reserve({ ref: 'next', provider: F, usd: 1 }), { status: 503, body: { error: LEDGER_TEXT.changed } });
      assert.equal(one.view().status, 503);
      // Both lines are whole, so the next start counts both, as the answer warned it might.
      const back = open(dir, budget, { createIfMissing: false });
      assert.equal(back.problem, undefined);
      assert.equal(providerOf(back, F)['reserved_usd'], 30);
      assert.equal(providerOf(back, F)['spent_usd'], 1);
    });
  });

  it('a journal written to by something else stops the ledger', () => {
    within(tempDir(), (dir) => {
      const l = open(dir);
      l.settle({ ref: 's', provider: F, usd: 1 });
      writeFileSync(file(dir), `${journal(dir)}{"op":"settle","ref":"t","provider":"fireworks","at":"2026-12-04T10:00:00.000Z","nano":"1"}\n`);
      assert.equal(l.view().status, 503);
      assert.equal(l.problem, 'changed');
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

  it('says the outcome is unknown when the file cannot be taken back either, and refuses every change until restart', () => {
    within(tempDir(), (dir) => {
      const f = failing({ write: true, truncate: true });
      const seen: string[] = [];
      const l = open(dir, budget, { fs: f.fs, onProblem: (p) => seen.push(p) });
      l.reserve({ ref: 'r1', provider: A, usd: 1 });
      f.arm();
      const unknown = { status: 503, body: { error: LEDGER_TEXT.outcomeUnknown, code: 'outcome_unknown' } };
      assert.deepEqual(l.reserve({ ref: 'r2', provider: A, usd: 2 }), unknown);
      assert.deepEqual([l.problem, l.health, seen], ['outcome_unknown', 'outcome_unknown', ['outcome_unknown']]);
      assert.deepEqual(l.settle({ ref: 'r1', provider: A, usd: 1 }), unknown);
      assert.deepEqual(l.release('r1'), unknown);
      assert.deepEqual(l.ack(A), unknown);
      // Reads answer from memory, marked as possibly stale.
      const v = l.view();
      assert.deepEqual([v.status, v.body['stale'], providerOf(l, A)['reserved_usd']], [200, true, 1]);
      // At the next start the half-written line is the unfinished start of a line, and is dropped.
      const back = open(dir);
      assert.equal(back.problem, undefined);
      assert.ok(back.tornBytesDropped > 0);
      assert.equal(providerOf(back, A)['reserved_usd'], 1);
      assert.equal(back.view().body['stale'], false);
    });
  });

  for (const [name, keep, syncFails] of [
    ['the write stops just before its line break', (data: Buffer): Buffer => data.subarray(0, data.length - 1), false],
    ['the write completes and only the sync fails', (data: Buffer): Buffer => data, true],
  ] as const) {
    it(`does not answer refused when ${name} and the cut-back fails, since the next start counts the line`, () => {
      within(tempDir(), (dir) => {
        let armed = false;
        const fs: LedgerFs = {
          ...REAL_LEDGER_FS,
          write: (fd, data) => {
            if (!armed) return REAL_LEDGER_FS.write(fd, data);
            REAL_LEDGER_FS.write(fd, keep(data));
            if (!syncFails) throw Object.assign(new Error('EIO'), { code: 'EIO' });
          },
          fsync: (fd) => {
            if (armed && syncFails) throw Object.assign(new Error('EIO'), { code: 'EIO' });
            REAL_LEDGER_FS.fsync(fd);
          },
          truncate: (fd, length) => {
            if (armed) throw Object.assign(new Error('EIO'), { code: 'EIO' });
            REAL_LEDGER_FS.truncate(fd, length);
          },
        };
        const l = open(dir, budget, { fs });
        armed = true;
        const r = l.reserve({ ref: 'unknown-run', provider: F, usd: 30 });
        armed = false;
        assert.deepEqual(r, { status: 503, body: { error: LEDGER_TEXT.outcomeUnknown, code: 'outcome_unknown' } });
        assert.equal(l.reserve({ ref: 'next', provider: F, usd: 1 }).body['code'], 'outcome_unknown');
        // The line is whole on disk, so the next start counts it, as the answer warned it might.
        const back = open(dir, budget, { createIfMissing: false });
        assert.equal(back.problem, undefined);
        assert.equal(providerOf(back, F)['reserved_usd'], 30);
      });
    });
  }

  it('accepts nothing when the journal cannot be opened for writing', () => {
    within(tempDir(), (dir) => {
      writeFileSync(file(dir), FIRST);
      const l = open(dir, budget, {
        fs: {
          ...REAL_LEDGER_FS,
          openAppend: () => {
            throw Object.assign(new Error('EROFS'), { code: 'EROFS' });
          },
        },
      });
      assert.equal(l.problem, 'unwritable');
      assert.deepEqual(l.reserve({ ref: 'r', provider: A, usd: 1 }), { status: 503, body: { error: LEDGER_TEXT.unwritable } });
      assert.match(LEDGER_TEXT.unwritable, /until the journal can be written and the service has restarted/);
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
    const c = await startControl(tempDir(), {}, { now: () => new Date('2026-12-04T10:00:00.000Z') });
    try {
      const r = await call(`${c.url}/ledger`, 'GET');
      assert.equal(r.status, 200);
      const row = (budgetUsd: number, stop: number, notice: number): Row => ({
        budget_usd: budgetUsd,
        stop_fraction: 0.95,
        notice_fraction: 0.5,
        stop_line_usd: stop,
        notice_line_usd: notice,
        spent_usd: 0,
        reserved_usd: 0,
        free_usd: stop,
        total_free_usd: stop,
        // The fixture's month is lifted onto the total (monthAsTotal). test/month.test.ts reads the month's own lines.
        month: { month: '2026-12', budget_usd: budgetUsd, stop_line_usd: stop, notice_line_usd: notice, spent_usd: 0, reserved_usd: 0, free_usd: stop, over_stop_line: false, notice_line_reached: false },
        open_reservations: 0,
        over_stop_line: false,
        settled_after_release: 0,
        settled_after_release_usd: 0,
        corrections: 0,
        corrections_usd: 0,
        notice_crossed: false,
        notice_crossed_at: null,
        notice_acknowledged: false,
        notice_acknowledged_at: null,
      });
      assert.deepEqual(r.body, {
        stale: false,
        providers: { anthropic: row(240, 228, 120), fireworks: row(42, 39.9, 21) },
        reservations: [],
        journal: {
          entries: 0,
          bytes: Buffer.byteLength(journal(c.dataDir)),
          max_bytes: 8 * 1024 * 1024,
          reserve_limit_bytes: 8 * 1024 * 1024 - 512 * 1024,
          nearly_full: false,
          open_reservations: 0,
          max_open_reservations: 1024,
          torn_bytes_dropped: 0,
          line_break_added: false,
          // The time of the line that began the journal, and the clock is not behind it.
          latest_at: '2026-12-04T10:00:00.000Z',
          clock_behind: false,
        },
      });
      assert.match(journal(c.dataDir), FIRST_LINE);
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
      await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'not-started', provider: A, usd: 1 });
      const release = await call(`${c.url}/ledger/release`, 'POST', { ref: 'not-started' });
      assert.deepEqual([release.status, release.body['released_usd']], [200, 1]);
      const ghost = await call(`${c.url}/ledger/release`, 'POST', { ref: 'never-reserved' });
      assert.deepEqual([ghost.status, ghost.body], [409, { error: LEDGER_TEXT.notReserved }]);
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

  it('reads an amount from its text: above the line by less than a double shows is refused, and a spend is never journalled low', async () => {
    const c = await startControl();
    try {
      const over = await call(`${c.url}/ledger/reserve`, 'POST', `{"ref":"over","provider":"${F}","usd":39.90000000000000001}`);
      assert.equal(over.status, 409);
      const spend = await call(`${c.url}/ledger/settle`, 'POST', `{"ref":"s","provider":"${F}","usd":0.1000000010000000001}`);
      assert.equal(spend.status, 200);
      const tiny = await call(`${c.url}/ledger/settle`, 'POST', `{"ref":"t","provider":"${F}","usd":1e-400}`);
      assert.equal(tiny.status, 200);
      const written = lines(c.dataDir).map((l) => (JSON.parse(l) as Row)['nano']);
      assert.deepEqual(written, ['100000002', '1']);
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
        ['/ledger/reserve', '{"ref":"run-1","provider":"anthropic","usd":1e-400}', 'body.usd must be a number above 0 and at most 100000'],
        ['/ledger/reserve', `{"ref":"run-1","provider":"anthropic","usd":0.${'1'.repeat(40)}}`, 'body.usd must be written with at most 40 characters'],
        ['/ledger/reserve', { ...ok, usd: null }, 'body.usd must be a number above 0 and at most 100000'],
        ['/ledger/reserve', { ...ok, usd: [1] }, 'body.usd must be a number above 0 and at most 100000'],
        ['/ledger/reserve', { ...ok, usd: { value: 1, source: '1' } }, 'body.usd must be a number above 0 and at most 100000'],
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
        ['/ledger/reserve', '5', 'body must be a JSON object'],
        ['/ledger/reserve', { ...ok, model: { a: { b: { c: MARKER } } } }, 'body.model must be a string'],
        ['/ledger/reserve', { ...ok, model: 7 }, 'body.model must be a string'],
        ['/ledger/reserve', { ...ok, model: `${MARKER} ${MARKER}` }, 'body.model is not in the accepted form'],
        ['/ledger/reserve', { ...ok, model: 'm'.repeat(101) }, 'body.model must be 1 to 100 characters'],
        ['/ledger/reserve', { ...ok, issue_key: MARKER }, 'body.issue_key is not in the accepted form'],
        ['/ledger/settle', { ...ok, source: 'Live!' }, 'body.source is not in the accepted form'],
        ['/ledger/settle', { ...ok, correction: 'yes' }, 'body.correction must be true or false'],
        ['/ledger/settle', { ...ok, correction: 1 }, 'body.correction must be true or false'],
        ['/ledger/reserve', { ...ok, correction: true }, 'body.(field) is not accepted'],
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
      assert.equal((v.body['journal'] as Row)['entries'], 0);
      assert.deepEqual([(await call(`${c.url}/ledger`, 'POST', {})).status, (await call(`${c.url}/ledger/reserve`, 'GET')).status, (await call(`${c.url}/ledger?x=1`, 'GET')).status], [405, 405, 400]);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('answer 503 on every route when the journal cannot be read, and the health check says so', async () => {
    const dir = tempDir();
    writeFileSync(file(dir), 'garbage\n');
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

  it('answer 503 when there is no journal and a new one was not allowed', async () => {
    const c = await startControl(tempDir(), {}, { createIfMissing: false });
    try {
      const r = await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'r', provider: A, usd: 1 });
      assert.deepEqual([r.status, r.body], [503, { error: LEDGER_TEXT.missing }]);
      assert.equal((await call(`${c.url}/healthz`, 'GET')).body['ledger'], 'missing');
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });
});

describe('the ledger and the stop switch', () => {
  it('refuses reserve, release and acknowledge while stopped, and lets settle and reading through', async () => {
    const c = await startControl();
    try {
      await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'run-1', provider: A, usd: 1 });
      await call(`${c.url}/ledger/reserve`, 'POST', { ref: 'run-2', provider: A, usd: 1 });
      await call(`${c.url}/ledger/settle`, 'POST', { ref: 'big', provider: A, usd: 125 });
      c.stop.set('Looking into a bad run.');
      for (const [route, body] of [
        ['/ledger/reserve', { ref: 'run-3', provider: A, usd: 1 }],
        ['/ledger/release', { ref: 'run-2' }],
        ['/ledger/notice/ack', { provider: A }],
      ] as const) {
        const r = await call(`${c.url}${route}`, 'POST', body);
        assert.deepEqual([r.status, r.body], [503, STOPPED_BODY], route);
      }
      const settle = await call(`${c.url}/ledger/settle`, 'POST', { ref: 'run-1', provider: A, usd: 0.5 });
      assert.deepEqual([settle.status, settle.body['spent_usd']], [200, 0.5]);
      // Bad input is still refused while stopped.
      assert.equal((await call(`${c.url}/ledger/settle`, 'POST', { ref: 'x', provider: MARKER, usd: 1 })).status, 400);
      const read = await call(`${c.url}/ledger`, 'GET');
      assert.equal(read.status, 200);
      const row = (read.body['providers'] as Record<string, Row>)[A] ?? {};
      assert.deepEqual([row['spent_usd'], row['reserved_usd']], [125.5, 1]);
      assert.equal((await call(`${c.url}/healthz`, 'GET')).status, 503);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('a run killed during a stop cannot have its money freed and spent twice', async () => {
    const c = await startControl();
    try {
      const s = (route: string, method: string, body?: unknown): Promise<{ status: number; body: Row }> => call(`${c.url}${route}`, method, body);
      assert.equal((await s('/ledger/reserve', 'POST', { ref: 'run-1', provider: F, usd: 39 })).status, 200);
      assert.equal((await s('/stop', 'POST', { reason: 'halt' })).status, 200);
      assert.equal((await s('/ledger/release', 'POST', { ref: 'run-1' })).status, 503);
      assert.equal((await s('/stop', 'DELETE')).status, 200);
      assert.equal((await s('/ledger/reserve', 'POST', { ref: 'run-2', provider: F, usd: 39 })).status, 409);
      assert.equal((await s('/ledger/settle', 'POST', { ref: 'run-1', provider: F, usd: 39 })).status, 200);
      const p = ((await s('/ledger', 'GET')).body['providers'] as Record<string, Row>)[F] ?? {};
      assert.ok(Number(p['spent_usd']) + Number(p['reserved_usd']) <= Number(p['stop_line_usd']));
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('a settle of 0 sent while stopped can be corrected by the true cost, which then counts', async () => {
    const c = await startControl();
    try {
      const s = (route: string, method: string, body?: unknown): Promise<{ status: number; body: Row }> => call(`${c.url}${route}`, method, body);
      assert.equal((await s('/ledger/reserve', 'POST', { ref: 'run-1', provider: F, usd: 39 })).status, 200);
      await s('/stop', 'POST', { reason: 'halt' });
      assert.equal((await s('/ledger/settle', 'POST', { ref: 'run-1', provider: F, usd: 0 })).status, 200);
      // Without the flag the true cost is a conflict, so a reused ref is never taken for a correction.
      assert.equal((await s('/ledger/settle', 'POST', { ref: 'run-1', provider: F, usd: 39 })).status, 409);
      const truth = await s('/ledger/settle', 'POST', { ref: 'run-1', provider: F, usd: 39, correction: true });
      assert.deepEqual([truth.status, truth.body['corrected'], truth.body['corrected_from_usd']], [200, true, 0]);
      await s('/stop', 'DELETE');
      assert.equal((await s('/ledger/reserve', 'POST', { ref: 'run-2', provider: F, usd: 1 })).status, 409);
      const p = ((await s('/ledger', 'GET')).body['providers'] as Record<string, Row>)[F] ?? {};
      assert.deepEqual([p['spent_usd'], p['corrections']], [39, 1]);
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
