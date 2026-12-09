// The check of a planning run's answer, and of a review run's verdict, inside
// the run that wrote it (D-074, and the agent reviewer of issue 71).
//
// The harness writes each answer it would hand over to out/answer-<n>.txt.
// The runner reads it as any file a container wrote, asks the control
// service to validate it as the answer will be validated once the run has
// ended, and writes what was found to task/answer-<n>.json. The container
// reads the task directory and cannot write it. When the answer cannot be
// taken, the harness gives the message in that file to the same session and
// asks for the answer again, while tries and turns remain. The control
// service stays the authority: the answer the run hands over is validated
// again after the run, where it was before.
//
// Beside each answer of a plan, the runner type checks the planner's own copy
// as it stands (D-108). A type error in the planner's test files that the
// missing implementation cannot explain is a reason to ask again, and the
// message names it with the compiler's words, which quote the planner's code.

import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { readUntrusted, UnsafeFileError } from './fsutil.js';
import { setFaults, typeErrorLines, type TypecheckOutcome } from './typecheck.js';

/** What a run request asks to have checked, and how often the answer may be asked for again. */
export type AnswerCheckRequest = PlanCheckRequest | ReviewCheckRequest;

interface CheckRequestBase {
  /** The ids of the issue's acceptance criteria, as the plan or the verdict has to name them. */
  criteria: string[];
  /** How many answers are checked in the run, and so how often the session may be asked again. */
  tries: number;
  /** The text that asks again, with {{findings}} where the findings go. */
  again_prompt: string;
}

export interface PlanCheckRequest extends CheckRequestBase {
  kind: 'plan';
  issue_key: string;
}

/**
 * A reviewer's verdict, checked as /validate/review-verdict checks it after
 * the run. The paths the change touches are not in the request: the runner
 * reads them from the review's own copy (ReviewCheck).
 */
export interface ReviewCheckRequest extends CheckRequestBase {
  kind: 'review';
  /** The agreed tests, which a finding may rest on. */
  tests: { file: string; name: string }[];
}

/** A review's check as the runner sends it: the request with the paths the change touches. */
export type ReviewCheck = ReviewCheckRequest & { changed_paths: string[] };
export type AnswerCheckSpec = PlanCheckRequest | ReviewCheck;

export interface CheckFinding {
  pointer: string;
  rule: string;
  message: string;
}

export type AnswerCheck = { kind: 'checked'; valid: boolean; findings: CheckFinding[] } | { kind: 'unavailable'; detail: string };

export interface AnswerChecker {
  check(spec: AnswerCheckSpec, text: string): Promise<AnswerCheck>;
}

/** What the run record keeps of one check: no part of the answer and no finding's text. */
export interface AnswerCheckRecord {
  n: number;
  at: string;
  /** Null when the answer could not be read or the control service gave no answer to trust. */
  valid: boolean | null;
  findings: number;
  /** The rules that failed, each once, in the order found. */
  rules: string[];
  detail?: string;
  /**
   * The type check of the planner's copy made beside the plan (D-108): the errors in files of the set and those the
   * missing implementation cannot explain, or why none was made. Absent for a check that had none.
   */
  typecheck?: { errors: number; own: number; raised: number } | { error: string };
}

/** The rule an answer check records when the planner's test files have type errors of their own (D-108). */
export const TYPE_ERROR_RULE = 'type_error';

/**
 * The most bytes of an answer the runner reads. The harness hands over at
 * most 20,000 bytes of a final message, so a larger file is not its answer.
 */
export const ANSWER_MAX_BYTES = 64 * 1024;
/** The most findings put in the message that asks again. */
export const MAX_FINDINGS_SHOWN = 20;

/**
 * Every rule a finding of the control service's plan check can name. The
 * control service lists the same rules in PLAN_RULES, and
 * scripts/test_plan_rules.py fails when the two lists differ, so a rule the
 * control service gains is a failing test until the runner has a text for it.
 */
export const KNOWN_PLAN_RULES = [
  // The answer as a whole.
  'too_long',
  'not_one_object',
  'not_json',
  'too_deep',
  'too_many_tokens',
  'duplicate_key',
  // The plan schema.
  'additionalProperties',
  'required',
  'type',
  'enum',
  'pattern',
  'uniqueItems',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  // The plan's own rules.
  'issue_key',
  'unknown_criterion',
  'criterion_repeated',
  'path',
  'dot_segment',
  'acceptance_folder',
  'test_file',
  'test_repeated',
  'test_shared',
  'criterion_unmapped',
] as const;
type KnownPlanRule = (typeof KNOWN_PLAN_RULES)[number];

/**
 * Every rule a finding of the control service's check of a verdict can name:
 * the answer as a whole and the keywords of schemas/review-verdict.schema.json.
 * scripts/test_plan_rules.py holds the keywords to the schema.
 */
export const KNOWN_REVIEW_RULES = [
  'too_long',
  'not_one_object',
  'not_json',
  'too_deep',
  'too_many_tokens',
  'duplicate_key',
  'additionalProperties',
  'required',
  'type',
  'enum',
  'const',
  'pattern',
  'minLength',
  'maxLength',
  'maxItems',
  'minimum',
  'maximum',
  'oneOf',
  'if',
  'discriminator',
] as const;
type KnownReviewRule = (typeof KNOWN_REVIEW_RULES)[number];

/** The fields of schemas/review-verdict.schema.json, the only names a pointer of a verdict may hold. */
export const VERDICT_FIELDS = ['outcome', 'next_attempt', 'findings', 'severity', 'rests_on', 'kind', 'criterion', 'file', 'name', 'rule', 'expected', 'observed', 'does', 'path', 'line', 'message'] as const;

/** The fields of schemas/plan.schema.json, the only names a pointer may hold. scripts/test_plan_rules.py compares them with the schema. */
export const PLAN_FIELDS = ['issue_key', 'difficulty', 'difficulty_reason', 'criteria', 'criterion', 'tests', 'file', 'name', 'files_to_change', 'steps', 'hold', 'kind', 'reason'] as const;
const MAX_ANSWER_TEXT = 1024 * 1024;
const MAX_FINDINGS = 50;
const MAX_POINTER = 256;
const MAX_MESSAGE = 300;
const RULE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
// A pointer of the control service: field names of the schema, array
// positions and "(field)" for a field it does not repeat.
const POINTER = /^(\/[A-Za-z0-9_()-]*)*$/;
const ONE_LINE = /^[^\p{Cc}]+$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads an answer of POST /validate/plan strictly. Anything else counts as no answer. Exported for tests. */
export function readCheckAnswer(status: number, text: string | undefined): AnswerCheck {
  if (status !== 200) return { kind: 'unavailable', detail: `the control service answered ${String(status)}` };
  let body: unknown;
  try {
    body = text === undefined ? undefined : JSON.parse(text);
  } catch {
    body = undefined;
  }
  const odd: AnswerCheck = { kind: 'unavailable', detail: 'the control service gave an answer that is not in the expected form' };
  if (!isRecord(body) || typeof body['valid'] !== 'boolean' || !Array.isArray(body['errors'])) return odd;
  const errors = body['errors'] as unknown[];
  if (errors.length > MAX_FINDINGS || (body['valid'] ? errors.length !== 0 : errors.length === 0)) return odd;
  const findings: CheckFinding[] = [];
  for (const e of errors) {
    if (!isRecord(e)) return odd;
    const { pointer, rule, message } = e;
    if (typeof pointer !== 'string' || pointer.length > MAX_POINTER || !POINTER.test(pointer)) return odd;
    if (typeof rule !== 'string' || !RULE.test(rule)) return odd;
    if (typeof message !== 'string' || message.length > MAX_MESSAGE || !ONE_LINE.test(message)) return odd;
    findings.push({ pointer, rule, message });
  }
  return { kind: 'checked', valid: body['valid'], findings };
}

/** The client of the control service at baseUrl, which has no path and no trailing slash. */
export function httpAnswerChecker(baseUrl: string, timeoutMs = 10_000): AnswerChecker {
  return {
    async check(spec, text) {
      let res: Response;
      try {
        const [route, body] =
          spec.kind === 'plan'
            ? ['/validate/plan', { output: text, issue_key: spec.issue_key, criteria: spec.criteria }]
            : ['/validate/review-verdict', { output: text, criteria: spec.criteria, tests: spec.tests, changed_paths: spec.changed_paths }];
        res = await fetch(`${baseUrl}${route}`, {
          method: 'POST',
          redirect: 'error',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        return { kind: 'unavailable', detail: 'the control service did not answer' };
      }
      let body: string | undefined;
      try {
        body = await capped(res, MAX_ANSWER_TEXT);
      } catch {
        return { kind: 'unavailable', detail: 'the control service did not answer' };
      }
      return readCheckAnswer(res.status, body);
    },
  };
}

/** The body as text, or undefined when it is longer than limit. */
async function capped(res: Response, limit: number): Promise<string | undefined> {
  if (res.body === null) return '';
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += (chunk as Uint8Array).byteLength;
    if (size > limit) {
      await res.body.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks).toString('utf8');
}

// The reasons the control service gives for a path that is not plain, in services/control/src/paths.ts.
const PATH_PROBLEMS = [
  'must be 1 to 400 characters',
  'must be relative',
  'holds a control character',
  'holds a backslash',
  'has an empty segment',
  'has a . or .. segment',
];
const INDEX = /^(0|[1-9][0-9]{0,2})$/;
const UNKNOWN_FIELD = '(field)';

/** A number of one to six digits that makes up the whole of what the expression captures, or null. */
function limitIn(message: string, form: RegExp): string | null {
  const m = form.exec(message);
  return m?.[1] ?? null;
}

/** The text that follows the pointer, for each rule. It takes from the control service's message only a number in an exact form. */
const TEXTS: Record<KnownPlanRule, (message: string, pointer: string, criteria: readonly string[]) => string> = {
  too_long: () => 'is longer than accepted',
  not_one_object: () => 'is not exactly one JSON object, bare or in one code fence',
  not_json: () => 'is not valid JSON',
  too_deep: () => 'is nested more deeply than accepted',
  too_many_tokens: () => 'has more structure than accepted',
  duplicate_key: () => 'repeats a key in one object',
  additionalProperties: () => 'has a field that is not accepted',
  required: () => 'is missing a required field',
  type: () => 'has the wrong type',
  enum: () => 'is not one of the accepted values',
  pattern: () => 'is not in the accepted form',
  uniqueItems: () => 'repeats an item',
  minLength: (m) => {
    if (m === 'is empty') return 'is empty';
    const k = limitIn(m, /^is shorter than ([1-9][0-9]{0,5}) characters$/);
    return k === null ? 'is too short' : `is shorter than ${k} characters`;
  },
  maxLength: (m) => {
    const k = limitIn(m, /^is longer than ([1-9][0-9]{0,5}) characters$/);
    return k === null ? 'is too long' : `is longer than ${k} characters`;
  },
  minItems: (m) => {
    if (m === 'has no items') return 'has no items';
    const k = limitIn(m, /^has fewer than ([1-9][0-9]{0,5}) items$/);
    return k === null ? 'has too few items' : `has fewer than ${k} items`;
  },
  maxItems: (m) => {
    const k = limitIn(m, /^has more than ([1-9][0-9]{0,5}) items$/);
    return k === null ? 'has too many items' : `has more than ${k} items`;
  },
  issue_key: () => 'is not the key of the issue being planned',
  unknown_criterion: () => 'is not an acceptance criterion of the issue',
  criterion_repeated: () => 'is listed more than once',
  path: (m) => {
    const problem = PATH_PROBLEMS.find((p) => m === `is not a plain relative path: it ${p}`);
    return problem === undefined ? 'is not a plain relative path' : `is not a plain relative path: it ${problem}`;
  },
  dot_segment: () => 'has a path segment that starts with a dot',
  acceptance_folder: (_m, pointer) =>
    pointer.startsWith('/files_to_change/') ? 'is under the agreed acceptance tests, which a change does not touch' : "is not under the issue's acceptance test folder",
  test_file: () => 'is not a test file: it must end in .test.mts or .feature',
  test_repeated: () => 'names the same test twice for one criterion',
  test_shared: () => 'names a test that is already named for another criterion',
  // The control service counts the criteria of the request from 1. The id comes from the request, which the runner checked.
  criterion_unmapped: (m, _pointer, criteria) => {
    const k = limitIn(m, /^leaves acceptance criterion number ([1-9][0-9]{0,1}) of the request without a test$/);
    const id = k === null ? undefined : criteria[Number(k) - 1];
    return id === undefined ? 'leaves an acceptance criterion without a test' : `leaves acceptance criterion ${id} without a test`;
  },
};

/** The texts for a verdict's findings. The rules both checks share read as they do for a plan. */
const REVIEW_TEXTS: Record<KnownReviewRule, (message: string) => string> = {
  too_long: () => TEXTS.too_long('', '', []),
  not_one_object: () => TEXTS.not_one_object('', '', []),
  not_json: () => TEXTS.not_json('', '', []),
  too_deep: () => TEXTS.too_deep('', '', []),
  too_many_tokens: () => TEXTS.too_many_tokens('', '', []),
  duplicate_key: () => TEXTS.duplicate_key('', '', []),
  additionalProperties: () => TEXTS.additionalProperties('', '', []),
  required: () => TEXTS.required('', '', []),
  type: () => TEXTS.type('', '', []),
  enum: () => TEXTS.enum('', '', []),
  const: () => 'is not the accepted value',
  pattern: () => TEXTS.pattern('', '', []),
  minLength: (m) => TEXTS.minLength(m, '', []),
  maxLength: (m) => TEXTS.maxLength(m, '', []),
  maxItems: (m) => TEXTS.maxItems(m, '', []),
  minimum: () => 'is smaller than accepted',
  maximum: () => 'is larger than accepted',
  oneOf: () => 'is in none of the accepted forms',
  if: () => 'does not fit the rest of its object',
  discriminator: () => 'names a kind that is not accepted',
};

function isKnownRule(rule: string, kind: 'plan' | 'review'): boolean {
  return ((kind === 'plan' ? KNOWN_PLAN_RULES : KNOWN_REVIEW_RULES) as readonly string[]).includes(rule);
}

/** True for a pointer made of the answer's field names, positions and "(field)", at most eight deep. */
function plainPointer(pointer: string, kind: 'plan' | 'review'): boolean {
  if (pointer.length > MAX_POINTER || !pointer.startsWith('/')) return false;
  const names: readonly string[] = kind === 'plan' ? PLAN_FIELDS : VERDICT_FIELDS;
  const segments = pointer.slice(1).split('/');
  return segments.length <= 8 && segments.every((s) => names.includes(s) || INDEX.test(s) || s === UNKNOWN_FIELD);
}

/**
 * The message that asks for the answer again: the prompt with each finding
 * on a line of its own where it says {{findings}}. The runner writes every
 * line itself, from a text it holds for the rule, a pointer it has checked
 * against the plan's fields and a number or criterion id it has checked. A
 * rule it does not know gives one line that names nothing, however many
 * such findings there are. No text of the control service's answer reaches
 * the container.
 */
export function againMessage(template: string, findings: readonly CheckFinding[], criteria: readonly string[], kind: 'plan' | 'review' = 'plan', more: readonly string[] = []): string {
  const known = findings.filter((f) => isKnownRule(f.rule, kind));
  const lines = known.slice(0, MAX_FINDINGS_SHOWN).map((f) => {
    const subject = f.pointer === '' ? 'The answer as a whole' : plainPointer(f.pointer, kind) ? `\`${f.pointer}\`` : 'A part of the answer';
    const text = kind === 'plan' ? TEXTS[f.rule as KnownPlanRule](f.message, f.pointer, criteria) : REVIEW_TEXTS[f.rule as KnownReviewRule](f.message);
    return `- ${subject} ${text}.`;
  });
  if (known.length > MAX_FINDINGS_SHOWN) lines.push(`- And ${String(known.length - MAX_FINDINGS_SHOWN)} more.`);
  if (known.length < findings.length) lines.push('- And a fault of another kind, which cannot be described here.');
  // Lines the runner wrote itself from another check, such as the type check of a planner's tests (D-108).
  lines.push(...more);
  return template.replace('{{findings}}', () => lines.join('\n'));
}

export interface AnswerWatch {
  /** Ends the watch, once a check under way has been written. */
  stop(): Promise<void>;
}

export interface AnswerWatchOptions {
  /** The run's out directory, which the container writes. */
  outDir: string;
  /** The run's task directory, which the container reads and cannot write. */
  taskDir: string;
  spec: AnswerCheckSpec;
  checker: AnswerChecker;
  /**
   * The type check of the planner's copy, made beside the check of each answer of a plan (D-108). Its errors in the
   * planner's test files that the missing implementation cannot explain are a reason to ask again, with the plan's
   * findings or alone.
   */
  typecheck?: () => Promise<TypecheckOutcome>;
  intervalMs?: number;
  onCheck: (record: AnswerCheckRecord) => void;
}

/**
 * Writes a file whole under its name, read-only, through a temporary name in
 * a directory only the runner writes. The temporary name is new for every
 * write, so what a failed write left is never taken over, and it is removed
 * when the write fails.
 */
async function writeCheck(dir: string, n: number, body: Record<string, unknown>): Promise<void> {
  const file = path.join(dir, `answer-${String(n)}.json`);
  const tmp = path.join(dir, `.answer-${String(n)}.${randomBytes(8).toString('hex')}.tmp`);
  try {
    await fs.writeFile(tmp, `${JSON.stringify(body)}\n`, { mode: 0o444, flag: 'wx' });
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.unlink(tmp).catch(() => undefined);
    throw err;
  }
}

/**
 * Checks the answers of a run as the harness writes them, one after the
 * other, at most spec.tries of them. An answer that cannot be read as a
 * regular file of at most ANSWER_MAX_BYTES of UTF-8, and one the control
 * service gives no answer for, is written back with valid null, which the
 * harness takes as no reason to ask again. An answer is taken once its file
 * is there, and it is never read or validated again, whatever becomes of
 * the check or of the write of its verdict. A verdict that could not be
 * written is recorded once, with valid null, and the harness waits out its
 * own time and hands the answer over as it is.
 */
export function watchAnswers(o: AnswerWatchOptions): AnswerWatch {
  const interval = o.intervalMs ?? 500;
  let stopped = false;
  let n = 1;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();

  const one = async (): Promise<boolean> => {
    const k = n;
    const name = `answer-${String(k)}.txt`;
    let bytes: Buffer | null;
    let detail: string | undefined;
    try {
      bytes = await readUntrusted(path.join(o.outDir, name), ANSWER_MAX_BYTES);
      if (bytes === null) return false;
    } catch (err) {
      bytes = null;
      detail = err instanceof UnsafeFileError ? err.message : `${name} could not be read`;
    }
    // The answer is taken. Nothing below can bring it round again.
    n += 1;
    let text: string | null = null;
    if (bytes !== null) {
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        detail = `${name} is not UTF-8`;
      }
    }
    const record: AnswerCheckRecord = { n: k, at: new Date().toISOString(), valid: null, findings: 0, rules: [] };
    const body: Record<string, unknown> = { n: k, sha256: null, valid: null };
    if (text !== null && bytes !== null) {
      body['sha256'] = createHash('sha256').update(bytes).digest('hex');
      const spec = o.spec;
      const asked = (async (): Promise<AnswerCheck> => {
        try {
          return await o.checker.check(spec, text);
        } catch {
          return { kind: 'unavailable', detail: 'the check could not be made' };
        }
      })();
      const typed = (async (): Promise<TypecheckOutcome | null> => {
        if (o.typecheck === undefined || spec.kind !== 'plan') return null;
        try {
          return await o.typecheck();
        } catch {
          return { kind: 'unavailable', error: 'failed' };
        }
      })();
      const [answer, types] = await Promise.all([asked, typed]);
      const typeLines = types?.kind === 'checked' ? typeErrorLines(types.report) : [];
      const typeOwn = types?.kind === 'checked' ? setFaults(types.report) : 0;
      if (types !== null) record.typecheck = types.kind === 'checked' ? { errors: types.report.errors, own: types.report.own, raised: types.report.raised } : { error: types.error };
      if (answer.kind === 'checked') {
        const valid = answer.valid && typeOwn === 0;
        record.valid = valid;
        record.findings = answer.findings.length + typeOwn;
        record.rules = [...new Set(answer.findings.map((f) => f.rule)), ...(typeOwn > 0 ? [TYPE_ERROR_RULE] : [])];
        body['valid'] = valid;
        if (!valid) body['message'] = againMessage(spec.again_prompt, answer.findings, spec.criteria, spec.kind, typeLines);
      } else {
        detail = answer.detail;
        // The plan could not be checked, and the tests have type errors of their own: that alone is reason to ask again.
        if (typeOwn > 0) {
          record.valid = false;
          record.findings = typeOwn;
          record.rules = [TYPE_ERROR_RULE];
          body['valid'] = false;
          body['message'] = againMessage(spec.again_prompt, [], spec.criteria, spec.kind, typeLines);
        }
      }
    }
    if (detail !== undefined) record.detail = detail;
    try {
      await writeCheck(o.taskDir, k, body);
    } catch {
      // The harness gets no verdict, so the record says none was given.
      record.valid = null;
      record.findings = 0;
      record.rules = [];
      record.detail = 'the verdict could not be written';
    }
    o.onCheck(record);
    return true;
  };

  const tick = async (): Promise<void> => {
    try {
      while (!stopped && n <= o.spec.tries && (await one()));
    } catch {
      // A check that could not be written leaves the harness to wait out its
      // own time and hand over the answer as it is. The watch goes on.
    }
    if (!stopped && n <= o.spec.tries) {
      timer = setTimeout(() => {
        running = tick();
      }, interval);
    }
  };
  running = tick();
  return {
    async stop() {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      await running;
    },
  };
}
