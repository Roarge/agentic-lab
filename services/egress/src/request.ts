// Allow list for the top-level fields of a Messages request. The writer has
// a shell and can send any body it likes, so every field that could add a
// charge the proxy does not price, or make the provider contact another host
// on the writer's behalf, is refused. Server tools, the MCP connector and
// containers are in that group. A refusal names the field, never its value.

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

export type BodyCheck = { ok: true } | { ok: false; reason: RefusalReason; name: string };

const SAFE_NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** A name fit for a log line: short and plain, or a marker. */
export function loggableName(name: unknown): string {
  return typeof name === 'string' && SAFE_NAME.test(name) ? name : '(name not shown)';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function checkRequestFields(fields: Record<string, unknown>): BodyCheck {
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
  return { ok: true };
}
