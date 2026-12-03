// Reads token usage out of Messages API responses and prices it.
//
// Field names follow the Messages API reference: input_tokens, output_tokens,
// cache_read_input_tokens, cache_creation_input_tokens, the cache_creation
// object with ephemeral_5m_input_tokens and ephemeral_1h_input_tokens,
// output_tokens_details.thinking_tokens and server_tool_use with
// web_search_requests and web_fetch_requests. Values in message_delta are
// cumulative, so the highest value seen for a field is the total.

import { SseParser, type SseEvent } from './sse.js';

export interface TokenCounts {
  input: number;
  output: number;
  cache_read: number;
  cache_write_5m: number;
  cache_write_1h: number;
  /** Part of output, reported for information. Not priced separately. */
  thinking: number;
  /** Server tools are refused on the way in. Any count here is flagged. */
  web_search_requests: number;
  web_fetch_requests: number;
}

export const TOKEN_FIELDS = [
  'input',
  'output',
  'cache_read',
  'cache_write_5m',
  'cache_write_1h',
  'thinking',
  'web_search_requests',
  'web_fetch_requests',
] as const satisfies readonly (keyof TokenCounts)[];

export function zeroCounts(): TokenCounts {
  return {
    input: 0,
    output: 0,
    cache_read: 0,
    cache_write_5m: 0,
    cache_write_1h: 0,
    thinking: 0,
    web_search_requests: 0,
    web_fetch_requests: 0,
  };
}

export function addCounts(target: TokenCounts, add: TokenCounts): void {
  for (const field of TOKEN_FIELDS) target[field] += add[field];
}

/** Prices in micro-USD per million tokens. */
export interface PriceSet {
  input: bigint;
  output: bigint;
  cache_read: bigint;
  cache_write_5m: bigint;
  cache_write_1h: bigint;
}

export interface ModelPricing {
  base: PriceSet;
  /**
   * A second price set for a request whose prompt is over the threshold. The
   * whole request, output included, then pays these prices.
   */
  longPrompt?: { thresholdTokens: number; prices: PriceSet };
}

/** Every input token of a request: uncached input, cache reads and cache writes. */
export function promptTokens(tokens: TokenCounts): number {
  return tokens.input + tokens.cache_read + tokens.cache_write_5m + tokens.cache_write_1h;
}

/** Exact cost in pico-USD: tokens x (micro-USD per million tokens). */
export function costOf(tokens: TokenCounts, prices: PriceSet): bigint {
  return (
    BigInt(tokens.input) * prices.input +
    BigInt(tokens.output) * prices.output +
    BigInt(tokens.cache_read) * prices.cache_read +
    BigInt(tokens.cache_write_5m) * prices.cache_write_5m +
    BigInt(tokens.cache_write_1h) * prices.cache_write_1h
  );
}

// Totals of many such counts stay well inside the range where a double is exact.
const MAX_COUNT = 1e12;

type RawField =
  | 'input_tokens'
  | 'output_tokens'
  | 'cache_read_input_tokens'
  | 'cache_creation_input_tokens'
  | 'ephemeral_5m_input_tokens'
  | 'ephemeral_1h_input_tokens'
  | 'thinking_tokens'
  | 'web_search_requests'
  | 'web_fetch_requests';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface UsageResult {
  tokens: TokenCounts;
  flags: string[];
}

/**
 * Collects usage from one response. Each field keeps the highest valid value
 * seen. That is right for Anthropic, where message_start carries the input
 * counts and message_delta may omit them or repeat them larger, and for
 * providers that send zeros in message_start and the counts at the end. A
 * value that is not a count is ignored, and nothing is ever lowered.
 */
export class UsageAccumulator {
  private readonly values = new Map<RawField, number>();
  private invalid = false;
  private decreased = false;

  apply(usage: unknown): void {
    if (usage === undefined || usage === null) return;
    if (!isRecord(usage)) {
      this.invalid = true;
      return;
    }
    this.take('input_tokens', usage['input_tokens']);
    this.take('output_tokens', usage['output_tokens']);
    this.take('cache_read_input_tokens', usage['cache_read_input_tokens']);
    this.take('cache_creation_input_tokens', usage['cache_creation_input_tokens']);
    const cacheCreation = usage['cache_creation'];
    if (isRecord(cacheCreation)) {
      this.take('ephemeral_5m_input_tokens', cacheCreation['ephemeral_5m_input_tokens']);
      this.take('ephemeral_1h_input_tokens', cacheCreation['ephemeral_1h_input_tokens']);
    }
    const details = usage['output_tokens_details'];
    if (isRecord(details)) this.take('thinking_tokens', details['thinking_tokens']);
    const serverTools = usage['server_tool_use'];
    if (isRecord(serverTools)) {
      this.take('web_search_requests', serverTools['web_search_requests']);
      this.take('web_fetch_requests', serverTools['web_fetch_requests']);
    }
  }

  private take(field: RawField, value: unknown): void {
    if (value === undefined || value === null) return;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MAX_COUNT) {
      this.invalid = true;
      return;
    }
    const previous = this.values.get(field);
    if (previous !== undefined && value < previous) {
      this.decreased = true;
      return;
    }
    this.values.set(field, value);
  }

  /** Undefined when the input and output counts were never both seen. */
  result(): UsageResult | undefined {
    const v = (field: RawField): number | undefined => this.values.get(field);
    const input = v('input_tokens');
    const output = v('output_tokens');
    if (input === undefined || output === undefined) return undefined;
    const flags: string[] = [];
    if (this.invalid) flags.push('usage_field_invalid');
    if (this.decreased) flags.push('usage_count_decreased');

    const split5m = v('ephemeral_5m_input_tokens') ?? 0;
    const split1h = v('ephemeral_1h_input_tokens') ?? 0;
    const splitSum = split5m + split1h;
    const total = v('cache_creation_input_tokens') ?? splitSum;
    let write1h = split1h;
    if (total > splitSum) {
      // Cache writes whose lifetime the response does not state are priced at
      // the dearer one-hour rate, so the cap errs towards stopping early.
      write1h += total - splitSum;
      flags.push('cache_write_lifetime_inferred');
    } else if (total < splitSum) {
      flags.push('cache_write_total_mismatch');
    }

    const tokens: TokenCounts = {
      input,
      output,
      cache_read: v('cache_read_input_tokens') ?? 0,
      cache_write_5m: split5m,
      cache_write_1h: write1h,
      thinking: v('thinking_tokens') ?? 0,
      web_search_requests: v('web_search_requests') ?? 0,
      web_fetch_requests: v('web_fetch_requests') ?? 0,
    };
    if (tokens.web_search_requests > 0 || tokens.web_fetch_requests > 0) flags.push('server_tool_use_reported');
    return { tokens, flags };
  }
}

/** Usage from a complete non-streaming JSON body. */
export function readJsonUsage(body: unknown): { model: string | undefined; usage: UsageResult | undefined } {
  if (!isRecord(body)) return { model: undefined, usage: undefined };
  const acc = new UsageAccumulator();
  acc.apply(body['usage']);
  const model = typeof body['model'] === 'string' ? body['model'] : undefined;
  return { model, usage: acc.result() };
}

const EVENTS_OF_INTEREST = new Set(['message_start', 'message_delta', 'message_stop', 'error']);

/** Reads usage from an event stream as its bytes pass through. */
export class StreamMeter {
  private readonly parser: SseParser;
  private readonly usage = new UsageAccumulator();
  model: string | undefined;
  sawMessageStop = false;
  sawErrorEvent = false;
  unparseableEvents = 0;

  constructor(maxLineBytes?: number) {
    this.parser = new SseParser((event) => {
      this.onEvent(event);
    }, maxLineBytes);
  }

  push(chunk: Uint8Array): void {
    this.parser.push(chunk);
  }

  end(): void {
    this.parser.end();
  }

  get overflowed(): boolean {
    return this.parser.overflowed;
  }

  result(): UsageResult | undefined {
    const result = this.usage.result();
    if (result === undefined) return undefined;
    if (this.unparseableEvents > 0) result.flags.push('stream_event_unparseable');
    if (this.overflowed) result.flags.push('stream_line_too_long');
    return result;
  }

  private onEvent(event: SseEvent): void {
    // Content deltas make up most of a stream and carry no usage. Skipping
    // them by name avoids parsing their JSON.
    if (event.event !== '' && !EVENTS_OF_INTEREST.has(event.event)) return;
    let data: unknown;
    try {
      data = JSON.parse(event.data);
    } catch {
      this.unparseableEvents += 1;
      return;
    }
    if (!isRecord(data)) return;
    switch (data['type']) {
      case 'message_start': {
        const message = data['message'];
        if (isRecord(message)) {
          if (typeof message['model'] === 'string') this.model = message['model'];
          this.usage.apply(message['usage']);
        }
        break;
      }
      case 'message_delta':
        this.usage.apply(data['usage']);
        break;
      case 'message_stop':
        this.sawMessageStop = true;
        break;
      case 'error':
        this.sawErrorEvent = true;
        break;
      default:
        break;
    }
  }
}
