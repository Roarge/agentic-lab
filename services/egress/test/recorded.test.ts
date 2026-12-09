// Metering held against what the provider itself reported in the stream
// (issue 5, D-140). The usage a stream reports is read here on its own terms,
// with no code of the meter: each count is the one in the last message_delta
// that gives it, or else the one in message_start. The meter then reads the
// same bytes whole, one byte at a time and in uneven pieces, and must reach
// the same counts.
//
// The streams written by hand from the documentation stand in until real
// ones are recorded. scripts/record-streams.py writes those to
// fixtures/recorded/, each with a .meta.json, and every one found there is
// held to the same test and to what the proxy metered when it was recorded.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { StreamMeter, type TokenCounts } from '../src/usage.js';
import { fixture } from './helpers.js';

const RECORDED = path.resolve(import.meta.dirname, '../../test/fixtures/recorded');

interface Reported {
  input: number;
  output: number;
  cache_read: number;
  cache_creation: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The usage the stream reports, read from its events without the meter. */
export function reportedUsage(bytes: Buffer): Reported & { events: number; stopped: boolean } {
  const fields = { input: 'input_tokens', output: 'output_tokens', cache_read: 'cache_read_input_tokens', cache_creation: 'cache_creation_input_tokens' } as const;
  const fromStart: Partial<Reported> = {};
  const fromDelta: Partial<Reported> = {};
  let events = 0;
  let stopped = false;
  for (const block of bytes.toString('utf8').split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    if (data === '') continue;
    const event = JSON.parse(data) as unknown;
    if (!isRecord(event)) continue;
    events += 1;
    if (event['type'] === 'message_stop') stopped = true;
    const usage = event['type'] === 'message_start' && isRecord(event['message']) ? event['message']['usage'] : event['type'] === 'message_delta' ? event['usage'] : undefined;
    if (!isRecord(usage)) continue;
    const into = event['type'] === 'message_start' ? fromStart : fromDelta;
    for (const [key, name] of Object.entries(fields) as [keyof Reported, string][]) {
      const value = usage[name];
      if (typeof value === 'number') into[key] = value;
    }
  }
  const pick = (key: keyof Reported): number => fromDelta[key] ?? fromStart[key] ?? 0;
  return { input: pick('input'), output: pick('output'), cache_read: pick('cache_read'), cache_creation: pick('cache_creation'), events, stopped };
}

function meter(pieces: Buffer[]): { tokens: TokenCounts; flags: string[]; stopped: boolean } {
  const m = new StreamMeter();
  for (const piece of pieces) m.push(piece);
  m.end();
  const result = m.result();
  assert.ok(result !== undefined, 'the meter read no usage');
  return { tokens: result.tokens, flags: result.flags, stopped: m.sawMessageStop };
}

function asReported(tokens: TokenCounts): Reported {
  return { input: tokens.input, output: tokens.output, cache_read: tokens.cache_read, cache_creation: tokens.cache_write_5m + tokens.cache_write_1h };
}

/** The bytes whole, one byte at a time, and in pieces of 1 to 17 bytes. */
function splits(bytes: Buffer): [string, Buffer[]][] {
  const singles = [...bytes].map((b) => Buffer.from([b]));
  const uneven: Buffer[] = [];
  for (let at = 0, n = 1; at < bytes.length; at += n, n = (n % 17) + 1) uneven.push(bytes.subarray(at, at + n));
  return [
    ['whole', [bytes]],
    ['one byte at a time', singles],
    ['in uneven pieces', uneven],
  ];
}

function holdsAgainstReport(bytes: Buffer): void {
  const reported = reportedUsage(bytes);
  assert.ok(reported.events > 0, 'the stream has no events');
  for (const [how, pieces] of splits(bytes)) {
    const metered = meter(pieces);
    assert.deepEqual(asReported(metered.tokens), { input: reported.input, output: reported.output, cache_read: reported.cache_read, cache_creation: reported.cache_creation }, how);
    assert.equal(metered.stopped, reported.stopped, how);
    assert.ok(!metered.flags.includes('stream_event_unparseable'), how);
  }
}

describe('metering against the usage a stream reports', () => {
  for (const name of ['anthropic-stream.sse', 'anthropic-stream-cache.sse', 'fireworks-stream.sse']) {
    it(`agrees on ${name}, a stream written by hand`, () => {
      holdsAgainstReport(fixture(name));
    });
  }

  it('reads the report of a stream on its own: the last count given, input from message_start when a delta leaves it out', () => {
    const sse = Buffer.from(
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12,"output_tokens":1,"cache_read_input_tokens":0}}}\n\n' +
        'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":5}}\n\n' +
        'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":9}}\n\n' +
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    );
    const reported = reportedUsage(sse);
    assert.deepEqual({ ...reported }, { input: 12, output: 9, cache_read: 0, cache_creation: 0, events: 4, stopped: true });
    holdsAgainstReport(sse);
  });

  it('would see a meter that read less than the report', () => {
    // The report's last output count is below an earlier one, which the meter keeps, so the two differ.
    const sse = Buffer.from(
      'data: {"type":"message_start","message":{"usage":{"input_tokens":3,"output_tokens":0}}}\n\n' +
        'data: {"type":"message_delta","usage":{"output_tokens":8}}\n\n' +
        'data: {"type":"message_delta","usage":{"output_tokens":4}}\n\n' +
        'data: {"type":"message_stop"}\n\n',
    );
    assert.throws(() => holdsAgainstReport(sse), assert.AssertionError);
  });
});

interface Meta {
  fixture: string;
  recorded: boolean;
  provider: string;
  body_file: string;
  sha256: string;
  response: { status: number; headers: Record<string, string> };
  metered_by_proxy: { input: number; output: number; cache_read: number; cache_write_5m: number; cache_write_1h: number } | null;
}

const recordings = existsSync(RECORDED) ? readdirSync(RECORDED).filter((f) => f.endsWith('.meta.json')).sort() : [];

describe('metering against the usage of recorded streams', () => {
  if (recordings.length === 0) {
    it('has no recorded stream yet', { skip: 'scripts/record-streams.py has not been run. See docs/runbook.md' }, () => undefined);
  }
  for (const metaFile of recordings) {
    it(`agrees on ${metaFile.replace(/\.meta\.json$/, '')}, recorded from ${metaFile.split('-')[0] ?? 'a provider'}`, () => {
      const meta = JSON.parse(readFileSync(path.join(RECORDED, metaFile), 'utf8')) as Meta;
      assert.equal(meta.recorded, true);
      assert.equal(meta.response.status, 200);
      // The one header kept.
      assert.deepEqual(Object.keys(meta.response.headers), ['content-type']);
      assert.match(meta.response.headers['content-type'] ?? '', /^text\/event-stream/);
      const bytes = readFileSync(path.join(RECORDED, meta.body_file));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), meta.sha256, 'the body file is not the one recorded');
      holdsAgainstReport(bytes);
      assert.equal(reportedUsage(bytes).stopped, true, 'the recorded stream did not end with message_stop');
      // What the proxy metered on the way through, when the stream was recorded.
      if (meta.metered_by_proxy !== null) {
        const t = meter([bytes]).tokens;
        assert.deepEqual(
          { input: t.input, output: t.output, cache_read: t.cache_read, cache_write_5m: t.cache_write_5m, cache_write_1h: t.cache_write_1h },
          meta.metered_by_proxy,
        );
      }
    });
  }
});
