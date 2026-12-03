// Checks on a Messages request before it is forwarded. The writer has a shell
// and can send any body and headers it likes, so every field, content block
// and beta flag that could add a charge the proxy does not price, or make the
// provider fetch or hold something on the writer's behalf, is refused. The
// checks are allow lists. A refusal names a field, block type, source type or
// beta, never a value.

import type { RefusalReason } from './meter.js';

const ALLOWED_FIELDS = new Set([
  'model',
  'messages',
  'system',
  'max_tokens',
  'stream',
  'stop_sequences',
  'temperature',
  'top_p',
  'top_k',
  'metadata',
  'tools',
  'tool_choice',
  'thinking',
  'output_config',
  'output_format',
  'context_management',
  // The three below are allowed only with the values checked further down.
  'service_tier',
  'speed',
  'inference_geo',
]);

// Block types a coding agent sends in a message. Each needs nothing fetched
// or stored on the provider's side. URL and file sources, container uploads,
// search results, MCP blocks and server tool blocks are left out.
const MESSAGE_BLOCKS = new Set(['text', 'image', 'document', 'tool_use', 'tool_result', 'thinking', 'redacted_thinking']);
const SYSTEM_BLOCKS = new Set(['text']);
const TOOL_RESULT_BLOCKS = new Set(['text', 'image', 'document']);
const DOCUMENT_CONTENT_BLOCKS = new Set(['text', 'image']);

// Keys each block and source may carry, from the Messages API reference. A
// key outside these lists is refused, so a field added to a source cannot ask
// the provider for something the checks above did not see.
const BLOCK_KEYS: Readonly<Record<string, ReadonlySet<string>>> = {
  text: new Set(['type', 'text', 'cache_control', 'citations']),
  // transformations only chooses between downsizing an oversized image and an error.
  image: new Set(['type', 'source', 'cache_control', 'transformations']),
  document: new Set(['type', 'source', 'cache_control', 'citations', 'context', 'title']),
  tool_use: new Set(['type', 'id', 'name', 'input', 'cache_control', 'caller', 'toolset_name']),
  tool_result: new Set(['type', 'tool_use_id', 'content', 'is_error', 'cache_control', 'toolset_name']),
  thinking: new Set(['type', 'thinking', 'signature']),
  redacted_thinking: new Set(['type', 'data']),
};
const IMAGE_SOURCES: Readonly<Record<string, ReadonlySet<string>>> = {
  base64: new Set(['type', 'media_type', 'data']),
};
const DOCUMENT_SOURCES: Readonly<Record<string, ReadonlySet<string>>> = {
  base64: new Set(['type', 'media_type', 'data']),
  text: new Set(['type', 'media_type', 'data']),
  content: new Set(['type', 'content']),
};

/** Bracket depth allowed anywhere in a body. Tool schemas are the deepest part a harness sends. */
export const MAX_NESTING_DEPTH = 128;
/** Content blocks allowed in one request, nested ones included. */
export const MAX_CONTENT_BLOCKS = 100_000;
/** Default limit on structural characters, the brackets, commas and colons outside strings. */
export const DEFAULT_MAX_STRUCTURAL_TOKENS = 250_000;

export type Check = { ok: true } | { ok: false; reason: RefusalReason; name: string };

const SAFE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** A name fit for a log line: short and plain, or a marker. */
export function loggableName(name: unknown): string {
  return typeof name === 'string' && SAFE_NAME.test(name) ? name : '(name not shown)';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * One pass over the JSON text before it is parsed. It refuses nesting deeper
 * than the limit, which the serialiser would recurse into until it ran out of
 * stack, and more structural characters than the limit. A body of millions
 * of tiny values costs the parser seconds and hundreds of MiB, enough to stall
 * the admin routes. Counting them costs one cheap pass.
 */
export function scanJson(
  text: string,
  maxTokens = DEFAULT_MAX_STRUCTURAL_TOKENS,
  maxDepth = MAX_NESTING_DEPTH,
): 'nesting' | 'structural_tokens' | undefined {
  let depth = 0;
  let tokens = 0;
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (inString) {
      if (c === 0x5c) i += 1;
      else if (c === 0x22) inString = false;
      continue;
    }
    if (c === 0x22) {
      inString = true;
      continue;
    }
    if (c === 0x7b || c === 0x5b) {
      depth += 1;
      if (depth > maxDepth) return 'nesting';
    } else if (c === 0x7d || c === 0x5d) {
      depth -= 1;
    } else if (c !== 0x2c && c !== 0x3a) {
      continue;
    }
    tokens += 1;
    if (tokens > maxTokens) return 'structural_tokens';
  }
  return undefined;
}

function refusedBlock(type: unknown, sourceName?: string): Check {
  const name = sourceName === undefined ? loggableName(type) : `${loggableName(type)}:${sourceName}`;
  return { ok: false, reason: 'content_not_allowed', name };
}

/**
 * Walks content blocks. Only tool_result and a document with a content source
 * hold further blocks, and the allowed sets below them hold neither, so the
 * walk is at most three blocks deep. The counter bounds its length.
 */
class ContentWalk {
  private blocks = 0;

  list(value: unknown, allowed: ReadonlySet<string>, where: string): Check {
    if (typeof value === 'string') return { ok: true };
    if (!Array.isArray(value)) return { ok: false, reason: 'content_not_allowed', name: `(${where} is not text or a list)` };
    for (const block of value) {
      const result = this.block(block, allowed);
      if (!result.ok) return result;
    }
    return { ok: true };
  }

  private block(block: unknown, allowed: ReadonlySet<string>): Check {
    this.blocks += 1;
    if (this.blocks > MAX_CONTENT_BLOCKS) return { ok: false, reason: 'body_too_complex', name: 'content_blocks' };
    if (!isRecord(block)) return { ok: false, reason: 'content_not_allowed', name: '(block is not an object)' };
    const type = block['type'];
    if (typeof type !== 'string' || !allowed.has(type)) return refusedBlock(type);
    const keys = BLOCK_KEYS[type];
    const extra = keys === undefined ? undefined : Object.keys(block).find((key) => !keys.has(key));
    if (extra !== undefined) return { ok: false, reason: 'content_not_allowed', name: `${type}.${loggableName(extra)}` };
    // A caller other than the model itself means a server tool made the call.
    if (type === 'tool_use' && block['caller'] !== undefined) {
      const caller = block['caller'];
      if (!isRecord(caller) || caller['type'] !== 'direct' || Object.keys(caller).length !== 1) {
        return { ok: false, reason: 'content_not_allowed', name: 'tool_use.caller' };
      }
    }
    switch (type) {
      case 'image':
        return this.source(block, IMAGE_SOURCES);
      case 'document': {
        const checked = this.source(block, DOCUMENT_SOURCES);
        if (!checked.ok) return checked;
        const source = block['source'] as Record<string, unknown>;
        return source['type'] === 'content' ? this.list(source['content'], DOCUMENT_CONTENT_BLOCKS, 'document content') : checked;
      }
      case 'tool_result':
        return block['content'] === undefined ? { ok: true } : this.list(block['content'], TOOL_RESULT_BLOCKS, 'tool result content');
      default:
        return { ok: true };
    }
  }

  private source(block: Record<string, unknown>, allowed: Readonly<Record<string, ReadonlySet<string>>>): Check {
    const source = block['source'];
    const sourceType = isRecord(source) ? source['type'] : undefined;
    const keys = typeof sourceType === 'string' && Object.hasOwn(allowed, sourceType) ? allowed[sourceType] : undefined;
    if (!isRecord(source) || keys === undefined) {
      return refusedBlock(block['type'], sourceType === undefined ? '(no source type)' : loggableName(sourceType));
    }
    const extra = Object.keys(source).find((key) => !keys.has(key));
    if (extra !== undefined) return refusedBlock(block['type'], `${loggableName(sourceType)}.${loggableName(extra)}`);
    return { ok: true };
  }
}

function checkContent(fields: Record<string, unknown>): Check {
  const walk = new ContentWalk();
  const system = fields['system'];
  if (system !== undefined) {
    const result = walk.list(system, SYSTEM_BLOCKS, 'system');
    if (!result.ok) return result;
  }
  const messages = fields['messages'];
  if (messages === undefined) return { ok: true };
  if (!Array.isArray(messages)) return { ok: false, reason: 'content_not_allowed', name: '(messages is not a list)' };
  for (const message of messages) {
    if (!isRecord(message)) return { ok: false, reason: 'content_not_allowed', name: '(message is not an object)' };
    const result = walk.list(message['content'], MESSAGE_BLOCKS, 'message content');
    if (!result.ok) return result;
  }
  return { ok: true };
}

export function checkRequestFields(fields: Record<string, unknown>): Check {
  for (const name of Object.keys(fields)) {
    if (!ALLOWED_FIELDS.has(name)) return { ok: false, reason: 'field_not_allowed', name: loggableName(name) };
  }
  // Priority capacity, fast mode and US-only inference carry prices that the
  // armed price sets do not cover.
  const tier = fields['service_tier'];
  if (tier !== undefined && tier !== 'standard_only') return { ok: false, reason: 'unpriced_option', name: 'service_tier' };
  const speed = fields['speed'];
  if (speed !== undefined && speed !== null && speed !== 'standard') {
    return { ok: false, reason: 'unpriced_option', name: 'speed' };
  }
  const geo = fields['inference_geo'];
  if (geo !== undefined && geo !== null && geo !== 'global') {
    return { ok: false, reason: 'unpriced_option', name: 'inference_geo' };
  }
  const tools = fields['tools'];
  if (tools !== undefined) {
    if (!Array.isArray(tools)) return { ok: false, reason: 'tool_type_not_allowed', name: '(tools is not a list)' };
    for (const tool of tools) {
      if (!isRecord(tool)) return { ok: false, reason: 'tool_type_not_allowed', name: '(entry is not an object)' };
      const type = tool['type'];
      // A tool the client defines and runs itself has no type, or the type custom.
      if (type !== undefined && type !== 'custom') {
        return { ok: false, reason: 'tool_type_not_allowed', name: loggableName(type) };
      }
    }
  }
  return checkContent(fields);
}

export type BetaCheck = { ok: true; header: string | undefined } | { ok: false; name: string };

/**
 * Parses anthropic-beta as a comma-separated list. Node joins repeated
 * headers with a comma, so two headers read the same as one with both values.
 * Returns the header to forward, rebuilt from the values that were checked.
 */
export function checkBetas(header: string | string[] | undefined, allowed: ReadonlySet<string>): BetaCheck {
  if (header === undefined) return { ok: true, header: undefined };
  const joined = Array.isArray(header) ? header.join(',') : header;
  const values = new Set<string>();
  for (const part of joined.split(',')) {
    const value = part.trim();
    if (value === '') continue;
    if (!allowed.has(value)) return { ok: false, name: loggableName(value) };
    values.add(value);
  }
  return { ok: true, header: values.size === 0 ? undefined : [...values].join(',') };
}

function matchesDropped(text: unknown, drop: ReadonlySet<string>): boolean {
  return typeof text === 'string' && drop.has(text.trim());
}

/**
 * Removes system text blocks that the run asked to drop, matched on the whole
 * text after trimming. Runs after the checks, on the object that is then
 * written out and sent. Returns how many blocks were removed.
 */
export function dropSystemBlocks(fields: Record<string, unknown>, drop: ReadonlySet<string>): number {
  if (drop.size === 0) return 0;
  const system = fields['system'];
  if (typeof system === 'string') {
    if (!matchesDropped(system, drop)) return 0;
    delete fields['system'];
    return 1;
  }
  if (!Array.isArray(system)) return 0;
  const kept = system.filter((block) => !(isRecord(block) && block['type'] === 'text' && matchesDropped(block['text'], drop)));
  const removed = system.length - kept.length;
  if (removed === 0) return 0;
  if (kept.length === 0) delete fields['system'];
  else fields['system'] = kept;
  return removed;
}
