import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SseParser, type SseEvent } from '../src/sse.js';
import { fixture } from './helpers.js';

function parseChunks(chunks: Uint8Array[], maxLine?: number): { events: SseEvent[]; overflowed: boolean } {
  const events: SseEvent[] = [];
  const parser = new SseParser((e) => events.push(e), maxLine);
  for (const chunk of chunks) parser.push(chunk);
  parser.end();
  return { events, overflowed: parser.overflowed };
}

function withEndings(buf: Buffer, ending: '\r\n' | '\r'): Buffer {
  return Buffer.from(buf.toString('utf8').replace(/\n/g, ending), 'utf8');
}

const STREAMS = ['anthropic-stream.sse', 'anthropic-stream-cache.sse', 'fireworks-stream.sse'];

describe('SSE parser', () => {
  it('reads every event of a fixture in order', () => {
    const { events } = parseChunks([fixture('anthropic-stream.sse')]);
    assert.deepEqual(
      events.map((e) => e.event),
      [
        'message_start',
        'content_block_start',
        'ping',
        'content_block_delta',
        'content_block_delta',
        'content_block_stop',
        'message_delta',
        'message_delta',
        'message_stop',
      ],
    );
    const delta = JSON.parse(events[4]?.data ?? '') as { delta: { text: string } };
    assert.equal(delta.delta.text, '– ✓ 🙂 ∑ 日本語');
  });

  for (const name of STREAMS) {
    for (const ending of ['\n', '\r\n', '\r'] as const) {
      it(`gives the same events for ${name} with ${JSON.stringify(ending)} line endings split at every byte offset`, () => {
        const base = fixture(name);
        const whole = ending === '\n' ? base : withEndings(base, ending);
        const expected = parseChunks([whole]).events;
        assert.ok(expected.length >= 6);
        for (let offset = 0; offset <= whole.length; offset += 1) {
          const { events } = parseChunks([whole.subarray(0, offset), whole.subarray(offset)]);
          assert.deepEqual(events, expected, `split at byte ${String(offset)}`);
        }
      });
    }
  }

  it('gives the same events when fed one byte at a time', () => {
    const whole = fixture('anthropic-stream.sse');
    const expected = parseChunks([whole]).events;
    const bytes = [...whole].map((b) => Uint8Array.of(b));
    assert.deepEqual(parseChunks(bytes).events, expected);
  });

  it('decodes a character split across chunks inside its bytes', () => {
    const whole = Buffer.from('data: 🙂✓\n\n', 'utf8');
    for (let offset = 0; offset <= whole.length; offset += 1) {
      const { events } = parseChunks([whole.subarray(0, offset), whole.subarray(offset)]);
      assert.deepEqual(events, [{ event: '', data: '🙂✓' }]);
    }
  });

  it('joins several data lines, ignores comments and strips a leading byte order mark', () => {
    const input = '﻿: comment\nevent: x\ndata: one\ndata:two\nid: 7\nretry: 10\n\n';
    assert.deepEqual(parseChunks([Buffer.from(input, 'utf8')]).events, [{ event: 'x', data: 'one\ntwo' }]);
  });

  it('discards an event that the stream ends before closing', () => {
    const input = 'event: a\ndata: 1\n\nevent: b\ndata: 2\n';
    assert.deepEqual(parseChunks([Buffer.from(input)]).events, [{ event: 'a', data: '1' }]);
  });

  it('drops a line longer than the limit and keeps parsing after it', () => {
    const long = 'x'.repeat(200);
    const input = `event: a\ndata: ${long}\n\nevent: b\ndata: short\n\n`;
    const bytes = Buffer.from(input);
    const { events, overflowed } = parseChunks([bytes.subarray(0, 50), bytes.subarray(50, 150), bytes.subarray(150)], 64);
    assert.equal(overflowed, true);
    assert.deepEqual(events, [{ event: 'b', data: 'short' }]);
  });
});
