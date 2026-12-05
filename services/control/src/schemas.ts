// JSON Schemas for the three model decisions and the router's answer, compiled once at start.
//
// Errors name a JSON pointer and the rule that failed, with a fixed text for
// each rule. Neither ajv's own messages nor any part of the offending value
// is passed on, because the value is model output and can hold anything.

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';

export const SCHEMA_FILES = {
  gate_verdict: 'gate-verdict.schema.json',
  plan: 'plan.schema.json',
  route: 'route.schema.json',
  review_verdict: 'review-verdict.schema.json',
} as const;

export type SchemaName = keyof typeof SCHEMA_FILES;

export interface ValidationIssue {
  /** JSON pointer into the checked value. */
  pointer: string;
  /** The rule that failed, such as additionalProperties or plan_mapping. */
  rule: string;
  message: string;
}

export const MAX_ISSUES = 50;

const MESSAGES: Record<string, string> = {
  additionalProperties: 'has a field that is not accepted',
  required: 'is missing a required field',
  type: 'has the wrong type',
  enum: 'is not one of the accepted values',
  const: 'is not the accepted value',
  minLength: 'is too short',
  maxLength: 'is too long',
  pattern: 'is not in the accepted form',
  minItems: 'has too few items',
  maxItems: 'has too many items',
  uniqueItems: 'repeats an item',
  minimum: 'is too small',
  maximum: 'is too large',
  minProperties: 'has too few fields',
  discriminator: 'has a missing or unknown kind',
  oneOf: 'matches none of the accepted forms',
  anyOf: 'matches none of the accepted forms',
  not: 'has fields that are not accepted together',
};

// The name of a field that is not accepted is model output too, and could
// itself carry a model's name, so it is never repeated. The pointer ends in
// "(field)" instead. ajv builds instancePath from fields the schema accepts
// and from array positions only, so the rest of a pointer is safe.
export const UNKNOWN_FIELD = '(field)';

function pointerFor(err: ErrorObject): string {
  const params = err.params as Record<string, unknown>;
  if (err.keyword === 'additionalProperties') return `${err.instancePath}/${UNKNOWN_FIELD}`;
  if (err.keyword === 'required') {
    // The missing name comes from the schema, not from the value.
    const key = params['missingProperty'];
    return `${err.instancePath}/${typeof key === 'string' ? key : '(field)'}`;
  }
  return err.instancePath;
}

/**
 * The text for a rule that sets a limit, with the limit, which comes from
 * the schema and never from the value. A model told only that a text is too
 * long cannot tell how far to shorten it.
 */
function limitMessage(err: ErrorObject): string | undefined {
  const limit = (err.params as Record<string, unknown>)['limit'];
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return undefined;
  const n = String(limit);
  switch (err.keyword) {
    case 'maxLength':
      return `is longer than ${n} characters`;
    case 'minLength':
      return limit === 1 ? 'is empty' : `is shorter than ${n} characters`;
    case 'maxItems':
      return `has more than ${n} items`;
    case 'minItems':
      return limit === 1 ? 'has no items' : `has fewer than ${n} items`;
    case 'maximum':
      return `is larger than ${n}`;
    case 'minimum':
      return `is smaller than ${n}`;
    default:
      return undefined;
  }
}

/** Turns ajv errors into issues with fixed texts, without duplicates. */
export function toIssues(errors: readonly ErrorObject[] | null | undefined): ValidationIssue[] {
  const out: ValidationIssue[] = [];
  const seen = new Set<string>();
  for (const err of errors ?? []) {
    // "if" only says that "then" or "else" failed, which has its own error.
    if (err.keyword === 'if') continue;
    const pointer = pointerFor(err);
    const key = `${pointer}\u0000${err.keyword}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ pointer, rule: err.keyword, message: limitMessage(err) ?? MESSAGES[err.keyword] ?? 'is not valid' });
    if (out.length >= MAX_ISSUES) break;
  }
  return out;
}

export function createAjv(): Ajv2020 {
  return new Ajv2020({ strict: true, strictRequired: false, allErrors: true, discriminator: true, allowUnionTypes: false });
}

/** The version at the end of a schema's $id, as in urn:schema:plan:1. */
export function schemaVersion(schema: unknown): string {
  const id = (schema as { $id?: unknown }).$id;
  if (typeof id !== 'string') throw new Error('a schema has no $id');
  const version = id.slice(id.lastIndexOf(':') + 1);
  if (!/^[0-9]{1,6}$/.test(version)) throw new Error('a schema $id does not end in a version number');
  return version;
}

export interface Schemas {
  versions: Record<SchemaName, string>;
  validate(name: SchemaName, value: unknown): ValidationIssue[];
}

export function loadSchemas(dir: string): Schemas {
  const ajv = createAjv();
  const compiled = {} as Record<SchemaName, ValidateFunction>;
  const versions = {} as Record<SchemaName, string>;
  for (const [name, file] of Object.entries(SCHEMA_FILES) as [SchemaName, string][]) {
    const schema = JSON.parse(readFileSync(path.join(dir, file), 'utf8')) as Record<string, unknown>;
    versions[name] = schemaVersion(schema);
    compiled[name] = ajv.compile(schema);
  }
  return {
    versions,
    validate(name, value) {
      const fn = compiled[name];
      return fn(value) ? [] : toIssues(fn.errors);
    },
  };
}
