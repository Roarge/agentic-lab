// Incremental parser for server-sent events, following the event stream
// interpretation rules of the WHATWG HTML standard. It works on bytes and
// splits lines on CR, LF or CRLF before decoding. Those bytes never occur
// inside a multi-byte UTF-8 sequence, so a chunk boundary anywhere, including
// inside a character, cannot corrupt a line.

export interface SseEvent {
  /** Value of the last `event:` field, or the empty string when none was given. */
  readonly event: string;
  readonly data: string;
}

const LF = 0x0a;
const CR = 0x0d;
const EMPTY = Buffer.alloc(0);

export class SseParser {
  private pending: Buffer = EMPTY;
  private scanFrom = 0;
  private eventName = '';
  private dataLines: string[] = [];
  private hasData = false;
  private atStart = true;
  private skippingLine = false;
  private readonly decoder = new TextDecoder('utf-8');
  /** True once a line longer than the limit was dropped. */
  overflowed = false;

  constructor(
    private readonly onEvent: (event: SseEvent) => void,
    private readonly maxLineBytes = 8 * 1024 * 1024,
  ) {}

  push(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    const buf = this.pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([this.pending, chunk]);
    let lineStart = 0;
    let i = this.scanFrom;
    while (i < buf.length) {
      const byte = buf[i];
      if (byte !== LF && byte !== CR) {
        i += 1;
        continue;
      }
      if (byte === CR && i === buf.length - 1) {
        // A CR at the very end may be the first half of CRLF. Wait for the next byte.
        break;
      }
      this.takeLine(buf.subarray(lineStart, i));
      i += byte === CR && buf[i + 1] === LF ? 2 : 1;
      lineStart = i;
    }
    this.pending = buf.subarray(lineStart);
    this.scanFrom = i - lineStart;
    if (this.pending.length > this.maxLineBytes) {
      this.overflowed = true;
      this.skippingLine = true;
      // Keep a trailing CR so that a following LF is still read as CRLF.
      const keepCr = this.pending[this.pending.length - 1] === CR;
      this.pending = keepCr ? Buffer.from([CR]) : EMPTY;
      this.scanFrom = 0;
    }
  }

  /**
   * Signals the end of the stream. A lone CR still ends a line, but an event
   * that was not closed by a blank line is discarded, as the standard says.
   */
  end(): void {
    if (this.pending.length > 0 && this.pending[this.pending.length - 1] === CR) {
      this.takeLine(this.pending.subarray(0, this.pending.length - 1));
    }
    this.pending = EMPTY;
    this.scanFrom = 0;
    this.dataLines = [];
    this.hasData = false;
    this.eventName = '';
  }

  private takeLine(bytes: Buffer): void {
    if (this.skippingLine) {
      this.skippingLine = false;
      return;
    }
    let line = this.decoder.decode(bytes);
    if (this.atStart) {
      this.atStart = false;
      if (line.startsWith('﻿')) line = line.slice(1);
    }
    if (line === '') {
      this.dispatch();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') {
      this.eventName = value;
    } else if (field === 'data') {
      this.dataLines.push(value);
      this.hasData = true;
    }
    // The id and retry fields concern reconnection, which this service never does.
  }

  private dispatch(): void {
    if (this.hasData) {
      this.onEvent({ event: this.eventName, data: this.dataLines.join('\n') });
    }
    this.eventName = '';
    this.dataLines = [];
    this.hasData = false;
  }
}
