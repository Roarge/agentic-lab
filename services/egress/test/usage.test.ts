import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FALLBACK_KEY, Meter } from '../src/meter.js';
import { formatPicoUsd, toScaledInteger } from '../src/money.js';
import {
  costOf,
  readJsonUsage,
  StreamMeter,
  UsageAccumulator,
  zeroCounts,
  type ModelPricing,
  type PriceSet,
} from '../src/usage.js';
import { fixture } from './helpers.js';

function meterStream(chunks: Uint8Array[]): StreamMeter {
  const m = new StreamMeter();
  for (const c of chunks) m.push(c);
  m.end();
  return m;
}

function micro(usd: number): bigint {
  const value = toScaledInteger(usd, 6);
  assert.ok(value !== undefined);
  return value;
}

function priceSet(input: number, output: number, cacheRead: number, write5m: number, write1h: number): PriceSet {
  return {
    input: micro(input),
    output: micro(output),
    cache_read: micro(cacheRead),
    cache_write_5m: micro(write5m),
    cache_write_1h: micro(write1h),
  };
}

// Published prices on 3 December 2026, USD per million tokens.
const OPUS_5_5 = priceSet(4, 20, 0.2, 5, 8);
const HAIKU_5_5: ModelPricing = {
  base: priceSet(0.1, 0.5, 0.01, 0.125, 0.2),
  longPrompt: { thresholdTokens: 100_000, prices: priceSet(0.5, 2.5, 0.05, 0.625, 1) },
};

describe('usage from Anthropic streams', () => {
  it('takes input counts from message_start and the highest cumulative output count', () => {
    const m = meterStream([fixture('anthropic-stream.sse')]);
    assert.equal(m.model, 'claude-opus-5-5');
    assert.equal(m.sawMessageStop, true);
    assert.deepEqual(m.result()?.tokens, {
      input: 2679,
      output: 42,
      cache_read: 1200,
      cache_write_5m: 0,
      cache_write_1h: 0,
      thinking: 10,
      web_search_requests: 0,
      web_fetch_requests: 0,
    });
  });

  it('keeps the lifetime split of cache writes, takes the larger input from message_delta and flags server tool use', () => {
    const result = meterStream([fixture('anthropic-stream-cache.sse')]).result();
    assert.deepEqual(result?.tokens, {
      input: 10682,
      output: 510,
      cache_read: 0,
      cache_write_5m: 1000,
      cache_write_1h: 2000,
      thinking: 0,
      web_search_requests: 1,
      web_fetch_requests: 0,
    });
    assert.deepEqual(result.flags, ['server_tool_use_reported']);
  });

  it('records what a cut stream showed and reports it as not stopped', () => {
    const whole = fixture('anthropic-stream.sse');
    const cut = whole.subarray(0, whole.indexOf('event: message_delta'));
    const m = meterStream([cut]);
    assert.equal(m.sawMessageStop, false);
    assert.equal(m.result()?.tokens.input, 2679);
    assert.equal(m.result()?.tokens.output, 3);
  });
});

describe('usage from Fireworks streams', () => {
  it('uses the counts in the final message_delta over the zeros in message_start', () => {
    const m = meterStream([fixture('fireworks-stream.sse')]);
    assert.equal(m.model, 'accounts/fireworks/models/example-open-model');
    assert.deepEqual(m.result()?.tokens, {
      input: 812,
      output: 64,
      cache_read: 4096,
      cache_write_5m: 0,
      cache_write_1h: 0,
      thinking: 0,
      web_search_requests: 0,
      web_fetch_requests: 0,
    });
  });
});

describe('usage at every chunk split', () => {
  for (const name of ['anthropic-stream.sse', 'anthropic-stream-cache.sse', 'fireworks-stream.sse']) {
    it(`gives the same totals for ${name}`, () => {
      const whole = fixture(name);
      const expected = meterStream([whole]).result();
      for (let offset = 0; offset <= whole.length; offset += 1) {
        const got = meterStream([whole.subarray(0, offset), whole.subarray(offset)]).result();
        assert.deepEqual(got, expected, `split at byte ${String(offset)}`);
      }
    });
  }
});

// The cases below come from the review's sse.mjs script.
describe('usage from streams with awkward or wrong values', () => {
  const start =
    'event: message_start\r\ndata: {"type":"message_start","message":{"model":"m","usage":{"input_tokens":100,"output_tokens":1}}}\r\n\r\n';
  const run = (text: string): { input: number | undefined; output: number | undefined; flags: string[] | undefined; stop: boolean } => {
    const m = meterStream([Buffer.from(text, 'utf8')]);
    const r = m.result();
    return { input: r?.tokens.input, output: r?.tokens.output, flags: r?.flags, stop: m.sawMessageStop };
  };

  it('reads CRLF line endings, a comment and data split over two lines', () => {
    const text =
      start +
      ': comment\r\nevent: message_delta\r\ndata: {"type":"message_delta",\r\ndata: "usage":{"output_tokens":500}}\r\n\r\n' +
      'event: message_stop\r\ndata: {"type":"message_stop"}\r\n\r\n';
    assert.deepEqual(run(text), { input: 100, output: 500, flags: [], stop: true });
  });

  it('keeps the highest count when a later event reports less, and flags it', () => {
    const text =
      start +
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":500}}\n\n' +
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":7}}\n\n';
    assert.deepEqual(run(text), { input: 100, output: 500, flags: ['usage_count_decreased'], stop: false });
  });

  for (const [name, value] of [
    ['a string', '"500"'],
    ['a fraction', '500.5'],
    ['a negative number', '-5'],
    ['a number beyond the accepted range', '1e13'],
    ['a number beyond safe integers', '9007199254740993'],
  ] as const) {
    it(`ignores ${name} without lowering anything, and flags it`, () => {
      const text =
        start +
        'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":500}}\n\n' +
        `event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":${value}}}\n\n`;
      assert.deepEqual(run(text), { input: 100, output: 500, flags: ['usage_field_invalid'], stop: false });
    });
  }
});

describe('usage from non-streaming bodies', () => {
  it('reads the full Anthropic usage object', () => {
    const { model, usage } = readJsonUsage(JSON.parse(fixture('anthropic-message.json').toString('utf8')));
    assert.equal(model, 'claude-opus-5-5');
    assert.deepEqual(usage?.tokens, {
      input: 2095,
      output: 503,
      cache_read: 2051,
      cache_write_5m: 2000,
      cache_write_1h: 51,
      thinking: 100,
      web_search_requests: 0,
      web_fetch_requests: 0,
    });
    assert.deepEqual(usage.flags, []);
  });

  it('reads the Fireworks usage object', () => {
    const { usage } = readJsonUsage(JSON.parse(fixture('fireworks-message.json').toString('utf8')));
    assert.equal(usage?.tokens.input, 812);
    assert.equal(usage?.tokens.output, 64);
    assert.equal(usage?.tokens.cache_read, 4096);
  });

  it('returns nothing when there is no usage', () => {
    assert.equal(readJsonUsage({ type: 'message', model: 'x' }).usage, undefined);
    assert.equal(readJsonUsage({ input_tokens: 12 }).usage, undefined);
    assert.equal(readJsonUsage([]).usage, undefined);
  });

  it('flags a field with a value that is not a count and ignores it', () => {
    const acc = new UsageAccumulator();
    acc.apply({ input_tokens: 10, output_tokens: 2, cache_read_input_tokens: -1 });
    const result = acc.result();
    assert.equal(result?.tokens.cache_read, 0);
    assert.deepEqual(result.flags, ['usage_field_invalid']);
  });

  it('prices cache writes of unstated lifetime at the one-hour rate and flags them', () => {
    const acc = new UsageAccumulator();
    acc.apply({ input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 300 });
    assert.equal(acc.result()?.tokens.cache_write_1h, 300);
    assert.deepEqual(acc.result()?.flags, ['cache_write_lifetime_inferred']);
  });
});

describe('cost arithmetic', () => {
  it('converts decimal prices exactly', () => {
    assert.equal(toScaledInteger(0.3, 6), 300_000n);
    assert.equal(toScaledInteger(4, 6), 4_000_000n);
    assert.equal(toScaledInteger(0.000001, 6), 1n);
    assert.equal(toScaledInteger(0, 6), 0n);
    assert.equal(toScaledInteger(1e-7, 6), undefined);
    assert.equal(toScaledInteger(0.1234567, 6), undefined);
    assert.equal(toScaledInteger(-1, 6), undefined);
    assert.equal(toScaledInteger(Number.NaN, 6), undefined);
    assert.equal(toScaledInteger(Number.POSITIVE_INFINITY, 6), undefined);
  });

  it('prices every category of the Anthropic fixture', () => {
    const { usage } = readJsonUsage(JSON.parse(fixture('anthropic-message.json').toString('utf8')));
    assert.ok(usage);
    // 2095 x 4 + 503 x 20 + 2051 x 0.2 + 2000 x 5 + 51 x 8, all per million tokens.
    const pico = costOf(usage.tokens, OPUS_5_5);
    assert.equal(pico, 29_258_200_000n);
    assert.equal(formatPicoUsd(pico), '0.0292582');
  });

  it('does not drift over many small requests', () => {
    const meter = new Meter(new Map([['m', { base: { ...OPUS_5_5, input: micro(0.3) } }]]), micro(100), 1_000_000, 4);
    let float = 0;
    for (let i = 0; i < 100_000; i += 1) {
      meter.addUsage('m', 'm', { ...zeroCounts(), input: 10 });
      float += (10 * 0.3) / 1e6;
    }
    assert.equal(formatPicoUsd(meter.totalPico()), '0.3');
    assert.notEqual(float, 0.3);
  });

  it('prices a served model that was not armed at the highest armed price in each category', () => {
    const meter = new Meter(
      new Map([
        ['a', { base: OPUS_5_5 }],
        ['b', { base: { ...OPUS_5_5, input: micro(1), output: micro(30) } }],
      ]),
      micro(100),
      10,
      4,
    );
    const result = meter.addUsage('unknown', 'a', { ...zeroCounts(), input: 1_000_000, output: 1_000_000 });
    assert.deepEqual(result.flags, ['served_model_not_armed']);
    assert.equal(result.pricedAs, FALLBACK_KEY);
    assert.equal(formatPicoUsd(result.pico), '34');
  });

  it('formats amounts in USD without trailing zeros', () => {
    assert.equal(formatPicoUsd(0n), '0');
    assert.equal(formatPicoUsd(1n), '0.000000000001');
    assert.equal(formatPicoUsd(1_500_000_000_000n), '1.5');
  });
});

describe('long prompt pricing', () => {
  const haikuMeter = (): Meter => new Meter(new Map([['claude-haiku-5-5', HAIKU_5_5]]), micro(100), 100, 4);

  it('keeps a prompt of exactly the threshold at the base prices', () => {
    const meter = haikuMeter();
    // Cache reads count towards the prompt length.
    const result = meter.addUsage('claude-haiku-5-5', 'claude-haiku-5-5', {
      ...zeroCounts(),
      input: 60_000,
      cache_read: 40_000,
      output: 1_000,
    });
    assert.equal(result.pricedAs, 'claude-haiku-5-5');
    // 60000 x 0.1 + 40000 x 0.01 + 1000 x 0.5 per million tokens.
    assert.equal(formatPicoUsd(result.pico), '0.0069');
  });

  it('moves the whole request, output included, to the higher prices once the prompt is over the threshold', () => {
    const meter = haikuMeter();
    const result = meter.addUsage('claude-haiku-5-5', 'claude-haiku-5-5', {
      ...zeroCounts(),
      input: 60_001,
      cache_read: 40_000,
      output: 1_000,
    });
    assert.equal(result.pricedAs, 'claude-haiku-5-5 (prompt over 100000 tokens)');
    // 60001 x 0.5 + 40000 x 0.05 + 1000 x 2.5 per million tokens.
    assert.equal(formatPicoUsd(result.pico), '0.0345005');
  });

  it('counts cache writes towards the threshold and keeps exact totals across both price sets', () => {
    const meter = haikuMeter();
    meter.addUsage('claude-haiku-5-5', 'claude-haiku-5-5', { ...zeroCounts(), input: 60_000, cache_read: 40_000, output: 1_000 });
    meter.addUsage('claude-haiku-5-5', 'claude-haiku-5-5', { ...zeroCounts(), input: 60_001, cache_read: 40_000, output: 1_000 });
    const written = meter.addUsage('claude-haiku-5-5', 'claude-haiku-5-5', {
      ...zeroCounts(),
      input: 50_000,
      cache_write_5m: 50_001,
      output: 0,
    });
    assert.equal(written.pricedAs, 'claude-haiku-5-5 (prompt over 100000 tokens)');
    // 50000 x 0.5 + 50001 x 0.625 per million tokens.
    assert.equal(formatPicoUsd(written.pico), '0.056250625');
    assert.equal(formatPicoUsd(meter.totalPico()), '0.097651125');
  });
});
