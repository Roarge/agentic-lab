// Reading JSON that someone else wrote: request bodies and model output.
//
// Before JSON.parse sees a text, one linear pass checks its nesting depth,
// counts its structural characters and refuses a key repeated in one object.
// JSON.parse would keep the last of two equal keys silently, and a reader
// that kept the first would then see a different object from the one that
// was checked.

export interface JsonLimits {
  maxDepth: number;
  maxTokens: number;
}

export type JsonProblem = 'not_json' | 'too_deep' | 'too_many_tokens' | 'duplicate_key';

interface Frame {
  keys: Set<string> | null; // null for an array
  expectKey: boolean;
}

/** Checks structure and duplicate keys. Undefined when the text may be parsed. */
export function scanJson(text: string, limits: JsonLimits): JsonProblem | undefined {
  const stack: Frame[] = [];
  let tokens = 0;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 0x22) {
      // A string. Find its end, stepping over escapes.
      let j = i + 1;
      while (j < n) {
        const d = text.charCodeAt(j);
        if (d === 0x5c) j += 2;
        else if (d === 0x22) break;
        else j++;
      }
      if (j >= n) return 'not_json';
      const top = stack[stack.length - 1];
      if (top?.keys && top.expectKey) {
        let key: unknown;
        try {
          key = JSON.parse(text.slice(i, j + 1));
        } catch {
          return 'not_json';
        }
        if (typeof key !== 'string') return 'not_json';
        if (top.keys.has(key)) return 'duplicate_key';
        top.keys.add(key);
        top.expectKey = false;
      }
      if (++tokens > limits.maxTokens) return 'too_many_tokens';
      i = j + 1;
      continue;
    }
    if (c === 0x7b || c === 0x5b) {
      stack.push({ keys: c === 0x7b ? new Set() : null, expectKey: c === 0x7b });
      if (stack.length > limits.maxDepth) return 'too_deep';
      if (++tokens > limits.maxTokens) return 'too_many_tokens';
    } else if (c === 0x7d || c === 0x5d) {
      stack.pop();
      if (++tokens > limits.maxTokens) return 'too_many_tokens';
    } else if (c === 0x2c) {
      const top = stack[stack.length - 1];
      if (top?.keys) top.expectKey = true;
      if (++tokens > limits.maxTokens) return 'too_many_tokens';
    } else if (c === 0x3a) {
      if (++tokens > limits.maxTokens) return 'too_many_tokens';
    }
    i++;
  }
  return undefined;
}

export type ParsedJson = { ok: true; value: unknown } | { ok: false; problem: JsonProblem };

/**
 * A number from a request together with the text it was written as. A double
 * holds about 17 significant digits, so 39.90000000000000001 reads as 39.9.
 * Where money is compared at a line the text is what counts. `source` is
 * undefined on a runtime that does not give JSON.parse's reviver the source
 * text, and a caller that needs it then refuses the number.
 */
export class JsonNumber {
  constructor(
    readonly value: number,
    readonly source: string | undefined,
  ) {}
}

type SourceReviver = (this: unknown, key: string, value: unknown, context?: { source?: unknown }) => unknown;

// Every number below the top level becomes a JsonNumber. The top level stays
// as it is, so that a body that is a bare number is still not an object.
const keepSource: SourceReviver = function (key, value, context) {
  if (typeof value !== 'number' || key === '') return value;
  return new JsonNumber(value, typeof context?.source === 'string' ? context.source : undefined);
};

export function parseJsonText(text: string, limits: JsonLimits, options: { numberSource?: boolean } = {}): ParsedJson {
  const problem = scanJson(text, limits);
  if (problem !== undefined) return { ok: false, problem };
  try {
    const value: unknown = options.numberSource === true ? JSON.parse(text, keepSource) : JSON.parse(text);
    return { ok: true, value };
  } catch {
    return { ok: false, problem: 'not_json' };
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof JsonNumber);
}

// ---------------------------------------------------------- model output

export const MODEL_OUTPUT_LIMITS: JsonLimits = { maxDepth: 16, maxTokens: 20_000 };
export const MAX_MODEL_OUTPUT = 131_072;

export type ModelOutputProblem = 'too_long' | 'not_one_object' | JsonProblem;

/**
 * Model output as the caller received it: an object, or a string that is
 * exactly one JSON object, optionally inside one Markdown code fence whose
 * opening line is three backticks and at most a language name. Prose around
 * the object or the fence makes it invalid.
 */
export function readModelOutput(output: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; problem: ModelOutputProblem } {
  if (isRecord(output)) {
    // Already parsed as part of the request body, whose looser limits have
    // been checked. The limits for model output are checked on it again, as
    // they would be had it come as text.
    const text = JSON.stringify(output);
    if (text.length > MAX_MODEL_OUTPUT) return { ok: false, problem: 'too_long' };
    const problem = scanJson(text, MODEL_OUTPUT_LIMITS);
    if (problem !== undefined) return { ok: false, problem };
    return { ok: true, value: output };
  }
  if (typeof output !== 'string') return { ok: false, problem: 'not_one_object' };
  if (output.length > MAX_MODEL_OUTPUT) return { ok: false, problem: 'too_long' };
  let body = output.trim();
  if (body.startsWith('```')) {
    const firstBreak = body.indexOf('\n');
    if (firstBreak < 0) return { ok: false, problem: 'not_one_object' };
    const info = body.slice(3, firstBreak).trim();
    if (info.length > 20 || !/^[A-Za-z0-9]*$/.test(info)) return { ok: false, problem: 'not_one_object' };
    if (!body.endsWith('```') || body.length < firstBreak + 4) return { ok: false, problem: 'not_one_object' };
    const inner = body.slice(firstBreak + 1, body.length - 3);
    // The closing fence stands on a line of its own.
    if (!inner.endsWith('\n') && inner.trim() !== '') return { ok: false, problem: 'not_one_object' };
    body = inner.trim();
  }
  if (!body.startsWith('{') || !body.endsWith('}')) return { ok: false, problem: 'not_one_object' };
  const parsed = parseJsonText(body, MODEL_OUTPUT_LIMITS);
  if (!parsed.ok) return parsed;
  if (!isRecord(parsed.value)) return { ok: false, problem: 'not_one_object' };
  return { ok: true, value: parsed.value };
}
