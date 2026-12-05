// The agent's session, and for a task with answer_tries the check of its
// answer (D-074). The harness writes the answer it would hand over to
// /out/answer-<n>.txt and waits for /task/answer-<n>.json, which the runner
// writes after it has asked the control service. When the answer cannot be
// taken, the same session is resumed with the message in that file, with
// only the turns the task has left. The answer of the last step is the one
// handed over, whatever the checks found.

import { createHash } from 'node:crypto';
import { closeSync, constants, lstatSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { assistantText, limitFinalMessage, readInit, readResult, type InitReport, type ResultReport } from './result.js';
import type { Task } from './task.js';

/** How long the harness waits for the check of one answer. */
export const ANSWER_WAIT_MS = 60_000;
const ANSWER_POLL_MS = 250;
/** The most bytes of a check file read. */
const MAX_CHECK_BYTES = 64 * 1024;

/** One query of the session: the first with the task's prompt, a later one resuming it with the message that asks again. */
export interface Step {
  prompt: string;
  maxTurns: number;
  /** The session to resume, null for the first step. */
  resume: string | null;
}

export interface SessionResult {
  init: InitReport | null;
  /**
   * The SDK's result. For a session of one step it is the SDK's own, as the
   * harness kept it before D-074. For more steps it is the last step's, with
   * the turns, the durations, the permission denials and the use of tokens of
   * every step added up (see addedUp for the last). The SDK keeps the cost and
   * the use of each model across a resume, so the last step's figures for
   * those are already the whole session's.
   */
  result: ResultReport | null;
  finalMessage: string | null;
  /** The turns the steps took, each counted at most up to its own cap, which is what the task has left. */
  turns: number;
  /** How often the session was asked again. */
  asked: number;
  error: string | null;
}

export interface SessionOptions {
  task: Task;
  ask: (step: Step) => AsyncIterable<unknown>;
  /** Every message of the SDK, in order, for the transcript and the progress lines. */
  onMessage: (message: unknown) => void;
  /** Called before a step that asks again, with its number. */
  onAskAgain?: (n: number) => void;
  outDir: string;
  taskDir: string;
  /** True once the harness has been told to stop. */
  stopped: () => boolean;
  /** Aborted when the harness is told to stop, which ends a wait for a check at once. */
  signal?: AbortSignal;
  waitMs?: number;
  pollMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Writes the answer whole under its name. The agent can write the same
 * directory, so whatever stands at either name is removed first, and the
 * file is created only while the name is free, which never follows a link.
 */
export function writeAnswer(outDir: string, n: number, text: string): void {
  const target = path.join(outDir, `answer-${String(n)}.txt`);
  const temporary = path.join(outDir, `.answer-${String(n)}.tmp`);
  for (const file of [temporary, target]) {
    try {
      if (lstatSync(file).isDirectory()) rmSync(file, { recursive: true, force: true });
      else unlinkSync(file);
    } catch {
      // Nothing there.
    }
  }
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  try {
    writeFileSync(fd, text);
  } finally {
    closeSync(fd);
  }
  // A rename replaces a link at the target and never writes through it.
  renameSync(temporary, target);
}

/** Waits ms, or less once the signal is aborted. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, ms));
    signal?.addEventListener('abort', done, { once: true });
  });
}

/**
 * The message to ask again with, from the runner's check of answer n, or
 * null when there is no reason to ask: the answer was taken, the check could
 * not be made, the check is about another text, none came in time, or the
 * harness was told to stop, which ends the wait at once.
 */
export async function checkOf(
  taskDir: string,
  n: number,
  text: string,
  waitMs: number,
  pollMs: number,
  stopped: () => boolean = () => false,
  signal?: AbortSignal,
): Promise<string | null> {
  const file = path.join(taskDir, `answer-${String(n)}.json`);
  const end = Date.now() + waitMs;
  for (;;) {
    if (stopped() || signal?.aborted === true) return null;
    let raw: string | null;
    try {
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        raw = readFileSync(fd, { encoding: 'utf8' }).slice(0, MAX_CHECK_BYTES + 1);
      } finally {
        closeSync(fd);
      }
    } catch {
      raw = null;
    }
    if (raw !== null) {
      let body: unknown;
      try {
        body = raw.length > MAX_CHECK_BYTES ? null : JSON.parse(raw);
      } catch {
        body = null;
      }
      if (!isRecord(body) || body['n'] !== n || body['sha256'] !== sha256(text) || body['valid'] !== false) return null;
      const message = body['message'];
      return typeof message === 'string' && message.trim() !== '' ? message : null;
    }
    if (Date.now() >= end) return null;
    await pause(Math.min(pollMs, end - Date.now()), signal);
  }
}

/** The sum of a figure over the steps, or null when a step did not give it. */
function total(results: readonly ResultReport[], pick: (r: ResultReport) => number | null): number | null {
  let sum = 0;
  for (const r of results) {
    const value = pick(r);
    if (value === null) return null;
    sum += value;
  }
  return sum;
}

/**
 * The SDK's usage added up over the steps, in the last step's shape. A count is
 * summed, a part that holds counts is added up the same way, and any other entry
 * (the service tier, for one) is the last step's. A count or a part that a step
 * did not give makes that entry null, and so does a step without usage.
 */
function addedUp(values: readonly unknown[]): unknown {
  const last = values[values.length - 1];
  if (values.every((v): v is number => typeof v === 'number')) return values.reduce((sum, v) => sum + v, 0);
  if (values.every(isRecord) && isRecord(last)) {
    return Object.fromEntries(Object.keys(last).map((key) => [key, addedUp(values.map((v) => v[key]))]));
  }
  return typeof last === 'number' || isRecord(last) ? null : last;
}

/** One result for the session, as SessionResult.result describes it. */
function merged(results: readonly ResultReport[]): ResultReport | null {
  const last = results[results.length - 1];
  if (last === undefined || results.length === 1) return last ?? null;
  return {
    ...last,
    num_turns: total(results, (r) => r.num_turns),
    usage: addedUp(results.map((r) => r.usage)),
    duration_ms: total(results, (r) => r.duration_ms),
    duration_api_ms: total(results, (r) => r.duration_api_ms),
    permission_denials: total(results, (r) => r.permission_denials),
  };
}

function sessionIdOf(message: unknown): string | null {
  if (!isRecord(message) || message['type'] !== 'system' || message['subtype'] !== 'init') return null;
  return typeof message['session_id'] === 'string' ? message['session_id'] : null;
}

/** Runs the session, and for a task with answer_tries asks it again while the checks find a fault and tries and turns remain. */
export async function converse(o: SessionOptions): Promise<SessionResult> {
  const out: SessionResult = { init: null, result: null, finalMessage: null, turns: 0, asked: 0, error: null };
  let step: Step = { prompt: o.task.prompt, maxTurns: o.task.max_turns, resume: null };
  let session: string | null = null;
  const results: ResultReport[] = [];
  for (;;) {
    let result: ResultReport | null = null;
    try {
      for await (const message of o.ask(step)) {
        o.onMessage(message);
        session = sessionIdOf(message) ?? session;
        const init = readInit(message);
        if (init !== null) {
          out.init = init;
          continue;
        }
        const seen = readResult(message);
        if (seen !== null) {
          result = seen;
          continue;
        }
        out.finalMessage = assistantText(message) ?? out.finalMessage;
      }
    } catch (err) {
      // After an error result (out of turns, for one) the SDK also throws,
      // with that result's message. The result message is then the outcome.
      const echoOfResult = result !== null && result.is_error;
      if (!echoOfResult) out.error ??= err instanceof Error ? `${err.name}: ${err.message}` : 'unknown failure';
    }
    if (result !== null) {
      // An SDK that stops at its cap counts the turn it did not take, so a
      // step is counted at most up to its cap for what the next may take.
      out.turns += Math.min(result.num_turns ?? step.maxTurns, step.maxTurns);
      results.push(result);
      out.result = merged(results);
    }
    const n = out.asked + 1;
    const left = o.task.max_turns - out.turns;
    if (out.error !== null || result?.subtype !== 'success' || result.is_error || n > o.task.answer_tries || left < 1 || session === null || o.stopped()) return out;
    const answer = limitFinalMessage(out.finalMessage).text ?? '';
    try {
      writeAnswer(o.outDir, n, answer);
    } catch {
      return out;
    }
    const again = await checkOf(o.taskDir, n, answer, o.waitMs ?? ANSWER_WAIT_MS, o.pollMs ?? ANSWER_POLL_MS, o.stopped, o.signal);
    if (again === null || o.stopped()) return out;
    o.onAskAgain?.(n);
    out.asked = n;
    step = { prompt: again, maxTurns: left, resume: session };
  }
}
