// Strict validation of every request body. Unknown fields are refused, and an
// error names an accepted field at fault without repeating its value, because
// values hold issue text and model output. An unknown field is not named.

import { isRecord, JsonNumber, MAX_MODEL_OUTPUT } from './json.js';
import { isModelNote, isRef, isSourceNote, LEDGER_TEXT, MAX_AMOUNT_TEXT, MAX_REQUEST_USD, type LedgerRequest } from './ledger.js';
import { changePathProblem, isIssueKey, pathProblem } from './paths.js';
import type { ChangedFile, FileStatus, Issue } from './policy.js';

export class ValidationError extends Error {
  override name = 'ValidationError';
}

// A field that is not accepted is named "(field)" under its parent and never
// by its name, because a name is as much the sender's text as a value is.
function fields(input: unknown, where: string, allowed: readonly string[]): Record<string, unknown> {
  if (!isRecord(input)) throw new ValidationError(`${where} must be a JSON object`);
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new ValidationError(`${where}.(field) is not accepted`);
  }
  return input;
}

function noControl(s: string, allowBreaks: boolean): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x7f) return false;
    if (c < 0x20 && !(allowBreaks && (c === 0x0a || c === 0x0d || c === 0x09))) return false;
  }
  return true;
}

function str(obj: Record<string, unknown>, key: string, where: string, min: number, max: number, opts: { breaks?: boolean; test?: (s: string) => boolean } = {}): string {
  const value = obj[key];
  if (typeof value !== 'string') throw new ValidationError(`${where}.${key} must be a string`);
  if (value.length < min || value.length > max) throw new ValidationError(`${where}.${key} must be ${String(min)} to ${String(max)} characters`);
  if (!noControl(value, opts.breaks ?? false)) throw new ValidationError(`${where}.${key} holds a control character`);
  if (opts.test !== undefined && !opts.test(value)) throw new ValidationError(`${where}.${key} is not in the accepted form`);
  return value;
}

function int(obj: Record<string, unknown>, key: string, where: string, min: number, max: number): number {
  const value = obj[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ValidationError(`${where}.${key} must be a whole number from ${String(min)} to ${String(max)}`);
  }
  return value;
}

function bool(obj: Record<string, unknown>, key: string, where: string): boolean {
  const value = obj[key];
  if (typeof value !== 'boolean') throw new ValidationError(`${where}.${key} must be true or false`);
  return value;
}

function list(obj: Record<string, unknown>, key: string, where: string, min: number, max: number): unknown[] {
  const value = obj[key];
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new ValidationError(`${where}.${key} must be a list of ${String(min)} to ${String(max)} items`);
  }
  return value;
}

function oneOf<T extends string>(obj: Record<string, unknown>, key: string, where: string, values: readonly T[]): T {
  const value = obj[key];
  if (typeof value !== 'string' || !(values as readonly string[]).includes(value)) {
    throw new ValidationError(`${where}.${key} must be one of ${values.join(', ')}`);
  }
  return value as T;
}

/** Model output: an object, or a string up to the size limit. */
function modelOutput(obj: Record<string, unknown>, key: string, where: string): unknown {
  const value = obj[key];
  if (typeof value === 'string') {
    if (value.length > MAX_MODEL_OUTPUT) throw new ValidationError(`${where}.${key} is longer than ${String(MAX_MODEL_OUTPUT)} characters`);
    return value;
  }
  if (isRecord(value)) return value;
  throw new ValidationError(`${where}.${key} must be a string or a JSON object`);
}

const CRITERION_ID = (s: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s);
const MODEL_ID = (s: string): boolean => /^[a-z0-9][a-z0-9.-]*$/.test(s);
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const DIFFICULTIES = ['simple', 'medium', 'hard'] as const;
const STATUSES: readonly FileStatus[] = ['added', 'modified', 'deleted', 'renamed'];

function criterionIds(obj: Record<string, unknown>, key: string, where: string, min: number): string[] {
  const out = list(obj, key, where, min, 50).map((item, i) => {
    if (typeof item !== 'string' || item.length < 1 || item.length > 32 || !CRITERION_ID(item)) {
      throw new ValidationError(`${where}.${key}[${String(i)}] is not a criterion id`);
    }
    return item;
  });
  if (new Set(out).size !== out.length) throw new ValidationError(`${where}.${key} has a duplicate`);
  return out;
}

// ------------------------------------------------------------------ gate

export const MAX_ISSUE_TEXT = 100_000;
export const MAX_DIFF_FILES = 2000;

export function parseIssue(input: unknown, where = 'body'): Issue {
  const obj = fields(input, where, ['key', 'kind', 'requester', 'title', 'text']);
  return {
    key: str(obj, 'key', where, 1, 20, { test: isIssueKey }),
    // Empty when the issue carries no label of that group. The policy decides.
    kind: str(obj, 'kind', where, 0, 40),
    requester: str(obj, 'requester', where, 0, 40),
    title: str(obj, 'title', where, 1, 300),
    text: str(obj, 'text', where, 0, MAX_ISSUE_TEXT, { breaks: true }),
  };
}

export interface CombineRequest {
  issue: Issue;
  classifier_output: string;
  classifier_refused: boolean;
}

/** The issue and the classifier's answer. The rules are applied by the service, so no rule outcome is accepted. */
export function parseCombine(input: unknown): CombineRequest {
  const obj = fields(input, 'body', ['issue', 'classifier_output', 'classifier_refused']);
  const output = obj['classifier_output'];
  if (typeof output !== 'string') throw new ValidationError('body.classifier_output must be a string');
  if (output.length > MAX_MODEL_OUTPUT) throw new ValidationError(`body.classifier_output is longer than ${String(MAX_MODEL_OUTPUT)} characters`);
  return {
    issue: parseIssue(obj['issue'], 'body.issue'),
    classifier_output: output,
    classifier_refused: bool(obj, 'classifier_refused', 'body'),
  };
}

// ------------------------------------------------------------- validate

export interface PlanRequest {
  output: unknown;
  issue_key: string;
  criteria: string[];
}

export function parsePlanRequest(input: unknown): PlanRequest {
  const obj = fields(input, 'body', ['output', 'issue_key', 'criteria']);
  return {
    output: modelOutput(obj, 'output', 'body'),
    issue_key: str(obj, 'issue_key', 'body', 1, 20, { test: isIssueKey }),
    criteria: criterionIds(obj, 'criteria', 'body', 1),
  };
}

export interface RouteRequest {
  output: unknown;
  models: string[];
  plan_difficulty: (typeof DIFFICULTIES)[number];
  router_default: { writer_model: string; effort: string } | undefined;
}

export function parseRouteRequest(input: unknown): RouteRequest {
  const obj = fields(input, 'body', ['output', 'models', 'plan_difficulty', 'router_default']);
  const models = list(obj, 'models', 'body', 1, 64).map((item, i) => {
    if (typeof item !== 'string' || item.length > 64 || !MODEL_ID(item)) throw new ValidationError(`body.models[${String(i)}] is not a model id`);
    return item;
  });
  if (new Set(models).size !== models.length) throw new ValidationError('body.models has a duplicate');
  let routerDefault: RouteRequest['router_default'];
  if (obj['router_default'] !== undefined) {
    const d = fields(obj['router_default'], 'body.router_default', ['writer_model', 'effort']);
    routerDefault = { writer_model: str(d, 'writer_model', 'body.router_default', 1, 64, { test: MODEL_ID }), effort: oneOf(d, 'effort', 'body.router_default', EFFORTS) };
    if (!models.includes(routerDefault.writer_model)) throw new ValidationError('body.router_default.writer_model is not in body.models');
  }
  return {
    output: modelOutput(obj, 'output', 'body'),
    models,
    plan_difficulty: oneOf(obj, 'plan_difficulty', 'body', DIFFICULTIES),
    router_default: routerDefault,
  };
}

export interface ReviewRequest {
  output: unknown;
  criteria: string[];
  tests: { file: string; name: string }[];
  /** Every path the change under review adds, modifies, deletes or renames, previous paths of renames included. */
  changed_paths: string[];
  /** The files of the repository at the reviewed commit, if sent. */
  tree_paths: string[] | undefined;
}

export const MAX_TREE_PATHS = 20_000;

function pathList(obj: Record<string, unknown>, key: string, max: number): string[] {
  return list(obj, key, 'body', 0, max).map((item, i) => {
    // Paths of the change and of the tree, as git gives them: anything the runner lets into a change.
    if (typeof item !== 'string' || changePathProblem(item) !== undefined) throw new ValidationError(`body.${key}[${String(i)}] is not a path the runner lets into a change`);
    return item;
  });
}

export function parseReviewRequest(input: unknown): ReviewRequest {
  const obj = fields(input, 'body', ['output', 'criteria', 'tests', 'changed_paths', 'tree_paths']);
  const tests = list(obj, 'tests', 'body', 0, 500).map((item, i) => {
    const where = `body.tests[${String(i)}]`;
    const t = fields(item, where, ['file', 'name']);
    const file = str(t, 'file', where, 1, 300);
    if (pathProblem(file) !== undefined) throw new ValidationError(`${where}.file is not a plain relative path`);
    return { file, name: str(t, 'name', where, 1, 200) };
  });
  return {
    output: modelOutput(obj, 'output', 'body'),
    criteria: criterionIds(obj, 'criteria', 'body', 0),
    tests,
    changed_paths: pathList(obj, 'changed_paths', 2 * MAX_DIFF_FILES),
    tree_paths: obj['tree_paths'] === undefined ? undefined : pathList(obj, 'tree_paths', MAX_TREE_PATHS),
  };
}

// ------------------------------------------------------------------ diff

export function parseDiffRequest(input: unknown): ChangedFile[] {
  const obj = fields(input, 'body', ['files']);
  return list(obj, 'files', 'body', 0, MAX_DIFF_FILES).map((item, i): ChangedFile => {
    const where = `body.files[${String(i)}]`;
    const f = fields(item, where, ['path', 'status', 'previous_path', 'additions', 'deletions']);
    const status = oneOf(f, 'status', where, STATUSES);
    const filePath = str(f, 'path', where, 1, 400);
    if (pathProblem(filePath) !== undefined) throw new ValidationError(`${where}.path is not a plain relative path`);
    const file: ChangedFile = { path: filePath, status, additions: int(f, 'additions', where, 0, 10_000_000), deletions: int(f, 'deletions', where, 0, 10_000_000) };
    if (status === 'renamed') {
      const previous = str(f, 'previous_path', where, 1, 400);
      if (pathProblem(previous) !== undefined) throw new ValidationError(`${where}.previous_path is not a plain relative path`);
      file.previous_path = previous;
    } else if (f['previous_path'] !== undefined) {
      throw new ValidationError(`${where}.previous_path is accepted only for a rename`);
    }
    return file;
  });
}

// ------------------------------------------------------------------ stop

export function parseStopRequest(input: unknown): string {
  const obj = fields(input, 'body', ['reason']);
  return str(obj, 'reason', 'body', 1, 500);
}

// ---------------------------------------------------------------- ledger

function provider(obj: Record<string, unknown>, isProvider: (name: string) => boolean): string {
  const value = obj['provider'];
  if (typeof value !== 'string') throw new ValidationError('body.provider must be a string');
  // The configured providers are held in a Map, so a name such as
  // constructor or __proto__ is simply not found.
  if (!isProvider(value)) throw new ValidationError(LEDGER_TEXT.unknownProvider);
  return value;
}

function ref(obj: Record<string, unknown>): string {
  return str(obj, 'ref', 'body', 1, 64, { test: isRef });
}

/**
 * The amount as it was written. A double keeps about 17 significant digits,
 * so 39.90000000000000001 would read as 39.9 and pass a line it is above. The
 * ledger reads the text instead, and rounds it up to the next nano-dollar.
 */
function usd(obj: Record<string, unknown>, zero: boolean): string {
  const value = obj['usd'];
  const range = zero ? `body.usd must be a number from 0 to ${String(MAX_REQUEST_USD)}` : `body.usd must be a number above 0 and at most ${String(MAX_REQUEST_USD)}`;
  if (!(value instanceof JsonNumber)) throw new ValidationError(range);
  // A runtime whose JSON.parse does not give the text is refused, not trusted.
  if (value.source === undefined) throw new ValidationError('body.usd could not be read exactly');
  if (value.source.length > MAX_AMOUNT_TEXT) throw new ValidationError(`body.usd must be written with at most ${String(MAX_AMOUNT_TEXT)} characters`);
  // JSON.parse reads 1e400 as Infinity, so a finite check is needed.
  const n = value.value;
  if (!Number.isFinite(n) || (zero ? n < 0 : n <= 0) || n > MAX_REQUEST_USD) throw new ValidationError(range);
  return value.source;
}

function ledgerRequest(input: unknown, isProvider: (name: string) => boolean, zero: boolean): LedgerRequest {
  // Only a settle may say it corrects an amount already settled, and only a reserve may say it is a run's.
  const obj = fields(input, 'body', zero ? ['ref', 'provider', 'usd', 'model', 'issue_key', 'source', 'correction'] : ['ref', 'provider', 'usd', 'model', 'issue_key', 'source', 'kind']);
  const request: LedgerRequest = { ref: ref(obj), provider: provider(obj, isProvider), usd: usd(obj, zero) };
  if (obj['correction'] !== undefined) request.correction = bool(obj, 'correction', 'body');
  if (Object.hasOwn(obj, 'kind')) {
    if (obj['kind'] !== 'run') throw new ValidationError('body.kind must be "run"');
    request.kind = 'run';
  }
  if (obj['model'] !== undefined) request.model = str(obj, 'model', 'body', 1, 100, { test: isModelNote });
  if (obj['issue_key'] !== undefined) request.issue_key = str(obj, 'issue_key', 'body', 1, 20, { test: isIssueKey });
  if (obj['source'] !== undefined) request.source = str(obj, 'source', 'body', 1, 32, { test: isSourceNote });
  return request;
}

/** A reservation: the run's cost cap, above zero. */
export function parseReserveRequest(input: unknown, isProvider: (name: string) => boolean): LedgerRequest {
  return ledgerRequest(input, isProvider, false);
}

/** A settle: what the run cost, zero or more. */
export function parseSettleRequest(input: unknown, isProvider: (name: string) => boolean): LedgerRequest {
  return ledgerRequest(input, isProvider, true);
}

/** The ref in the path of GET /ledger/reservations/<ref>, in the form a request body takes. */
export function parseRefInPath(value: string): string {
  if (!isRef(value)) throw new ValidationError('the ref in the path is not in the accepted form');
  return value;
}

export function parseReleaseRequest(input: unknown): string {
  return ref(fields(input, 'body', ['ref']));
}

export function parseAckRequest(input: unknown, isProvider: (name: string) => boolean): string {
  return provider(fields(input, 'body', ['provider']), isProvider);
}
