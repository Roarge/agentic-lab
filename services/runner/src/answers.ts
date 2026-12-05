// The check of a planning run's answer inside the run that wrote it (D-074).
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

import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

import { readUntrusted, UnsafeFileError } from './fsutil.js';

/** What a run request asks to have checked, and how often the answer may be asked for again. */
export interface AnswerCheckRequest {
  kind: 'plan';
  issue_key: string;
  /** The ids of the issue's acceptance criteria, as the plan has to name them. */
  criteria: string[];
  /** How many answers are checked in the run, and so how often the session may be asked again. */
  tries: number;
  /** The text that asks again, with {{findings}} where the findings go. */
  again_prompt: string;
}

export interface CheckFinding {
  pointer: string;
  rule: string;
  message: string;
}

export type AnswerCheck = { kind: 'checked'; valid: boolean; findings: CheckFinding[] } | { kind: 'unavailable'; detail: string };

export interface AnswerChecker {
  check(spec: AnswerCheckRequest, text: string): Promise<AnswerCheck>;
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
}

/**
 * The most bytes of an answer the runner reads. The harness hands over at
 * most 20,000 bytes of a final message, so a larger file is not its answer.
 */
export const ANSWER_MAX_BYTES = 64 * 1024;
/** The most findings put in the message that asks again. */
export const MAX_FINDINGS_SHOWN = 20;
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
        res = await fetch(`${baseUrl}/validate/plan`, {
          method: 'POST',
          redirect: 'error',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ output: text, issue_key: spec.issue_key, criteria: spec.criteria }),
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

/**
 * The message that asks for the answer again: the prompt with each finding
 * on a line of its own where it says {{findings}}. A pointer is a field name
 * of the schema or a position, never a part of the answer.
 */
export function againMessage(template: string, findings: readonly CheckFinding[]): string {
  const lines = findings.slice(0, MAX_FINDINGS_SHOWN).map((f) => `- ${f.pointer === '' ? 'The answer as a whole' : `\`${f.pointer}\``} ${f.message}.`);
  if (findings.length > MAX_FINDINGS_SHOWN) lines.push(`- And ${String(findings.length - MAX_FINDINGS_SHOWN)} more.`);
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
  spec: AnswerCheckRequest;
  checker: AnswerChecker;
  intervalMs?: number;
  onCheck: (record: AnswerCheckRecord) => void;
}

/** Writes a file whole under its name, read-only, through a temporary name in a directory only the runner writes. */
async function writeCheck(dir: string, n: number, body: Record<string, unknown>): Promise<void> {
  const file = path.join(dir, `answer-${String(n)}.json`);
  const tmp = path.join(dir, `.answer-${String(n)}.json.tmp`);
  await fs.writeFile(tmp, `${JSON.stringify(body)}\n`, { mode: 0o444, flag: 'wx' });
  await fs.rename(tmp, file);
}

/**
 * Checks the answers of a run as the harness writes them, one after the
 * other, at most spec.tries of them. An answer that cannot be read as a
 * regular file of at most ANSWER_MAX_BYTES of UTF-8, and one the control
 * service gives no answer for, is written back with valid null, which the
 * harness takes as no reason to ask again.
 */
export function watchAnswers(o: AnswerWatchOptions): AnswerWatch {
  const interval = o.intervalMs ?? 500;
  let stopped = false;
  let n = 1;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> = Promise.resolve();

  const one = async (): Promise<boolean> => {
    const name = `answer-${String(n)}.txt`;
    let bytes: Buffer | null;
    let detail: string | undefined;
    try {
      bytes = await readUntrusted(path.join(o.outDir, name), ANSWER_MAX_BYTES);
      if (bytes === null) return false;
    } catch (err) {
      bytes = null;
      detail = err instanceof UnsafeFileError ? err.message : `${name} could not be read`;
    }
    let text: string | null = null;
    if (bytes !== null) {
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        detail = `${name} is not UTF-8`;
      }
    }
    const record: AnswerCheckRecord = { n, at: new Date().toISOString(), valid: null, findings: 0, rules: [] };
    const body: Record<string, unknown> = { n, sha256: null, valid: null };
    if (text !== null && bytes !== null) {
      body['sha256'] = createHash('sha256').update(bytes).digest('hex');
      const answer = await o.checker.check(o.spec, text);
      if (answer.kind === 'checked') {
        record.valid = answer.valid;
        record.findings = answer.findings.length;
        record.rules = [...new Set(answer.findings.map((f) => f.rule))];
        body['valid'] = answer.valid;
        if (!answer.valid) body['message'] = againMessage(o.spec.again_prompt, answer.findings);
      } else {
        detail = answer.detail;
      }
    }
    if (detail !== undefined) record.detail = detail;
    await writeCheck(o.taskDir, n, body);
    o.onCheck(record);
    n += 1;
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
