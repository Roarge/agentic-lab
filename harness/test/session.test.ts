import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { assistantText, buildResult, FINAL_MESSAGE_LIMIT, readInit, readResult } from '../src/result.js';
import { converse, type Step } from '../src/session.js';
import { validateTask } from '../src/task.js';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function setup(): { outDir: string; taskDir: string; root: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'session-'));
  dirs.push(root);
  for (const sub of ['out', 'task']) mkdirSync(path.join(root, sub));
  return { outDir: path.join(root, 'out'), taskDir: path.join(root, 'task'), root };
}

function task(answerTries?: number, maxTurns = 10): ReturnType<typeof validateTask> {
  return validateTask({
    model: 'claude-opus-5-5',
    system_prompt: 'You plan.',
    prompt: 'Plan the issue.',
    max_turns: maxTurns,
    git_author: { name: 'Test Author', email: 'author@example.invalid' },
    effort: 'high',
    max_output_tokens: 16000,
    disable_experimental_betas: false,
    ...(answerTries === undefined ? {} : { answer_tries: answerTries }),
  });
}

const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** The messages of one step of a scripted session. The SDK reports the cost of the whole session so far. */
function step(text: string, turns: number, subtype = 'success', cost = 0.5, more: Record<string, unknown> = {}): unknown[] {
  return [
    { type: 'system', subtype: 'init', session_id: 'session-1', model: 'claude-opus-5-5', tools: ['Read'] },
    { type: 'assistant', message: { content: [{ type: 'text', text }] } },
    { type: 'result', subtype, is_error: subtype !== 'success', num_turns: turns, total_cost_usd: cost, duration_ms: 1000 * turns, ...more },
  ];
}

/** The SDK's usage of one step in the shape SDK 0.3.335 gives it, which counts that step alone. */
function used(input: number, output: number): Record<string, unknown> {
  return {
    input_tokens: input,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: input / 10,
    output_tokens: output,
    output_tokens_details: { thinking_tokens: output / 2 },
    server_tool_use: { web_search_requests: 0, web_fetch_requests: 1 },
    service_tier: 'standard',
    cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
    inference_geo: '',
    iterations: [],
    speed: 'standard',
    fallback_credit: null,
  };
}

/** A stand-in for the SDK's query that plays one step per call and keeps what it was asked. */
function scripted(steps: unknown[][]): { ask: (s: Step) => AsyncIterable<unknown>; asked: Step[] } {
  const asked: Step[] = [];
  return {
    asked,
    ask(s) {
      asked.push(s);
      const messages = steps.shift() ?? [];
      return (async function* () {
        for (const m of messages) {
          await Promise.resolve();
          yield m;
        }
      })();
    },
  };
}

function check(taskDir: string, n: number, body: Record<string, unknown>): void {
  writeFileSync(path.join(taskDir, `answer-${String(n)}.json`), JSON.stringify(body));
}

const quick = { waitMs: 200, pollMs: 10, stopped: () => false, onMessage: () => undefined };

describe('a session whose answer is checked', () => {
  it('asks the same session again with what the check found, with the turns the task has left', async () => {
    const { outDir, taskDir } = setup();
    check(taskDir, 1, { n: 1, sha256: sha('Here is the plan: {}'), valid: false, message: 'The check found a fault. Send the plan again.' });
    check(taskDir, 2, { n: 2, sha256: sha('{}'), valid: true });
    const play = scripted([step('Here is the plan: {}', 7), step('{}', 1, 'success', 0.8)]);
    const again: number[] = [];
    const r = await converse({ ...quick, task: task(2), ask: play.ask, outDir, taskDir, onAskAgain: (n) => again.push(n) });
    assert.deepEqual(play.asked, [
      { prompt: 'Plan the issue.', maxTurns: 10, resume: null },
      { prompt: 'The check found a fault. Send the plan again.', maxTurns: 3, resume: 'session-1' },
    ]);
    assert.deepEqual(again, [1]);
    assert.equal(r.finalMessage, '{}');
    assert.equal(r.turns, 8);
    assert.equal(r.asked, 1);
    assert.equal(r.result?.num_turns, 8);
    // The SDK keeps the session's cost across a resume, so the last step's figure is the run's.
    assert.equal(r.result?.total_cost_usd, 0.8);
    assert.equal(r.result?.duration_ms, 8000);
    assert.equal(readFileSync(path.join(outDir, 'answer-1.txt'), 'utf8'), 'Here is the plan: {}');
    assert.equal(readFileSync(path.join(outDir, 'answer-2.txt'), 'utf8'), '{}');
  });

  it('adds up the use of tokens of every step, and keeps the cost and the use of each model of the last', async () => {
    const bad = (n: number): Record<string, unknown> => ({ n, sha256: sha('x'), valid: false, message: `Again ${String(n)}.` });
    // The use of each model as the SDK gives it after the last step, already the whole session's.
    const models = { 'claude-opus-5-5': { inputTokens: 12000, outputTokens: 1200, costUSD: 0.09 } };
    const cases: { steps: [number, number][]; input: number; output: number }[] = [
      { steps: [[1000, 100], [1000, 100]], input: 2000, output: 200 },
      { steps: [[1000, 100], [1000, 100], [1000, 100]], input: 3000, output: 300 },
      { steps: [[2000, 200], [4000, 400], [6000, 600]], input: 12000, output: 1200 },
    ];
    for (const c of cases) {
      const { outDir, taskDir } = setup();
      for (let n = 1; n <= 3; n++) check(taskDir, n, bad(n));
      const play = scripted(c.steps.map(([i, o], k) => step('x', 1, 'success', 0.03 * (k + 1), { usage: used(i, o), modelUsage: models })));
      const r = await converse({ ...quick, task: task(c.steps.length - 1), ask: play.ask, outDir, taskDir });
      assert.equal(play.asked.length, c.steps.length);
      assert.deepEqual(r.result?.usage, {
        ...used(c.input, c.output),
        server_tool_use: { web_search_requests: 0, web_fetch_requests: c.steps.length },
      });
      assert.equal(r.result?.total_cost_usd, 0.03 * c.steps.length);
      assert.deepEqual(r.result?.model_usage, models);
    }
  });

  it('gives no use of tokens for the session when a step gave none', async () => {
    const { outDir, taskDir } = setup();
    check(taskDir, 1, { n: 1, sha256: sha('x'), valid: false, message: 'Again.' });
    const play = scripted([step('x', 1), step('x', 1, 'success', 0.5, { usage: used(1000, 100) })]);
    const r = await converse({ ...quick, task: task(1), ask: play.ask, outDir, taskDir });
    assert.equal(play.asked.length, 2);
    assert.equal(r.result?.usage, null);
  });

  it('hands over the answer as it is when the check takes it, cannot be made, is about another text or does not come', async () => {
    const replies: (Record<string, unknown> | null)[] = [
      { n: 1, sha256: sha('{}'), valid: true },
      { n: 1, sha256: null, valid: null },
      { n: 1, sha256: sha('another text'), valid: false, message: 'Send it again.' },
      { n: 2, sha256: sha('{}'), valid: false, message: 'Send it again.' },
      { n: 1, sha256: sha('{}'), valid: false, message: '  ' },
      null,
    ];
    for (const reply of replies) {
      const { outDir, taskDir } = setup();
      if (reply !== null) check(taskDir, 1, reply);
      const play = scripted([step('{}', 2), step('{}', 1)]);
      const r = await converse({ ...quick, task: task(2), ask: play.ask, outDir, taskDir });
      assert.equal(play.asked.length, 1, JSON.stringify(reply));
      assert.equal(r.asked, 0);
      assert.equal(r.finalMessage, '{}');
    }
  });

  it('asks no more often than the tries, not once the turns are used, and not after a step that did not succeed', async () => {
    const bad = (n: number): Record<string, unknown> => ({ n, sha256: sha('x'), valid: false, message: `Again ${String(n)}.` });
    const cases: { tries: number; maxTurns: number; steps: unknown[][]; asked: number }[] = [
      { tries: 1, maxTurns: 10, steps: [step('x', 1), step('x', 1), step('x', 1)], asked: 2 },
      { tries: 2, maxTurns: 10, steps: [step('x', 1), step('x', 1), step('x', 1)], asked: 3 },
      { tries: 3, maxTurns: 2, steps: [step('x', 1), step('x', 1), step('x', 1)], asked: 2 },
      { tries: 3, maxTurns: 10, steps: [step('x', 3, 'error_max_turns'), step('x', 1)], asked: 1 },
      { tries: 3, maxTurns: 10, steps: [step('x', 2, 'error_during_execution'), step('x', 1)], asked: 1 },
    ];
    for (const c of cases) {
      const { outDir, taskDir } = setup();
      for (let n = 1; n <= 3; n++) check(taskDir, n, bad(n));
      const play = scripted(c.steps);
      await converse({ ...quick, task: task(c.tries, c.maxTurns), ask: play.ask, outDir, taskDir });
      assert.equal(play.asked.length, c.asked, JSON.stringify(c));
      // Every step is held to the turns the task has left.
      let left = c.maxTurns;
      for (const s of play.asked) {
        assert.equal(s.maxTurns, left);
        left -= 1;
      }
    }
  });

  it('runs once and writes nothing for a task without answer_tries, or once told to stop', async () => {
    for (const stopped of [false, true]) {
      const { outDir, taskDir } = setup();
      check(taskDir, 1, { n: 1, sha256: sha('x'), valid: false, message: 'Again.' });
      const play = scripted([step('x', 1), step('x', 1)]);
      await converse({ ...quick, stopped: () => stopped, task: task(stopped ? 2 : undefined), ask: play.ask, outDir, taskDir });
      assert.equal(play.asked.length, 1);
      assert.equal(existsSync(path.join(outDir, 'answer-1.txt')), false);
    }
  });

  it('writes the answer as result.json carries it, cut to its limit, and never through a link the agent put there', async () => {
    const { outDir, taskDir, root } = setup();
    const outside = path.join(root, 'outside.txt');
    writeFileSync(outside, 'kept');
    symlinkSync(outside, path.join(outDir, 'answer-1.txt'));
    symlinkSync(outside, path.join(outDir, '.answer-1.tmp'));
    const long = `{"steps":["${'é'.repeat(FINAL_MESSAGE_LIMIT)}"]}`;
    const play = scripted([step(long, 1)]);
    await converse({ ...quick, task: task(1), ask: play.ask, outDir, taskDir });
    assert.equal(readFileSync(outside, 'utf8'), 'kept');
    const written = readFileSync(path.join(outDir, 'answer-1.txt'));
    assert.ok(written.length <= FINAL_MESSAGE_LIMIT && written.length > FINAL_MESSAGE_LIMIT - 4);
    assert.ok(long.startsWith(written.toString('utf8')));
  });
});

describe('a stop while the harness waits for a check', () => {
  it('ends the wait at once and hands over what the session gave', async () => {
    for (const viaSignal of [true, false]) {
      const { outDir, taskDir } = setup();
      const abort = new AbortController();
      let stopped = false;
      setTimeout(() => {
        stopped = true;
        if (viaSignal) abort.abort();
      }, 100);
      const play = scripted([step('{}', 2), step('{}', 1)]);
      const started = Date.now();
      const r = await converse({ ...quick, waitMs: 60_000, pollMs: viaSignal ? 60_000 : 20, signal: abort.signal, stopped: () => stopped, task: task(2), ask: play.ask, outDir, taskDir });
      assert.ok(Date.now() - started < 1000, `${String(Date.now() - started)} ms`);
      assert.equal(play.asked.length, 1);
      assert.equal(r.result?.subtype, 'success');
      assert.equal(r.finalMessage, '{}');
    }
  });
});

/** The loop of the harness on e7e5e26, before D-074, as the reference for a session that is never asked again. */
async function before(stream: AsyncIterable<unknown>): Promise<{ init: unknown; result: unknown; error: string | null; finalMessage: string | null }> {
  let init: ReturnType<typeof readInit> = null;
  let result: ReturnType<typeof readResult> = null;
  let error: string | null = null;
  let finalMessage: string | null = null;
  try {
    for await (const message of stream) {
      const seenInit = readInit(message);
      if (seenInit !== null) {
        init = seenInit;
        continue;
      }
      const seenResult = readResult(message);
      if (seenResult !== null) {
        result = seenResult;
        continue;
      }
      if ((message as { type?: unknown }).type === 'assistant') finalMessage = assistantText(message) ?? finalMessage;
    }
  } catch (err) {
    const echoOfResult = result !== null && result.is_error && error === null;
    if (!echoOfResult) error ??= err instanceof Error ? `${err.name}: ${err.message}` : 'unknown failure';
  }
  return { init, result, error, finalMessage };
}

describe('a session that is never asked again', () => {
  const init = (model: string): unknown => ({ type: 'system', subtype: 'init', session_id: 'session-1', model, tools: ['Read', 'Bash'], claude_code_version: '9.9.9', permissionMode: 'dontAsk' });
  const text = (t: string): unknown => ({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } });
  const tool = { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } };
  const result = (over: Record<string, unknown>): unknown => ({
    type: 'result',
    subtype: 'success',
    is_error: false,
    num_turns: 3,
    total_cost_usd: 0.25,
    usage: { input_tokens: 10, output_tokens: 5 },
    modelUsage: { m: { costUSD: 0.25 } },
    duration_ms: 1200,
    duration_api_ms: 900,
    stop_reason: 'end_turn',
    permission_denials: [],
    ...over,
  });
  // The streams a run without a check can give: one that ends, one that runs out of turns and then throws
  // as the SDK does, one that throws with no result, one with two inits and unknown figures.
  const streams: [string, unknown[], Error | null][] = [
    ['ends normally', [init('m'), tool, text('Done.'), result({})], null],
    ['runs out of turns', [init('m'), tool, text('Half way.'), tool, result({ subtype: 'error_max_turns', is_error: true, num_turns: 7, errors: ['Reached maximum number of turns (6)'] })], new Error('Claude Code returned an error result: Reached maximum number of turns (6)')],
    ['breaks off', [init('m'), text('Started.')], new TypeError('fetch failed')],
    ['has two inits and figures not known', [init('m'), init('n'), text('A.'), text('  '), result({ num_turns: null, total_cost_usd: null, duration_ms: null })], null],
  ];
  const play = (messages: unknown[], fault: Error | null): AsyncIterable<unknown> =>
    (async function* () {
      for (const m of messages) {
        await Promise.resolve();
        yield m;
      }
      if (fault !== null) throw fault;
    })();

  for (const tries of [0, 2]) {
    for (const [name, messages, fault] of streams) {
      it(`gives result.json the bytes the harness gave before the check existed, for a run that ${name}, with answer_tries ${String(tries)}`, async () => {
        const { outDir, taskDir } = setup();
        // With tries, the one check there is takes the answer.
        check(taskDir, 1, { n: 1, sha256: null, valid: null });
        const now = await converse({ ...quick, task: task(tries, 6), ask: () => play(messages, fault), outDir, taskDir });
        const then = await before(play(messages, fault));
        const at = new Date('2026-12-05T10:00:00Z');
        const fields = { started: at, finished: at, model: 'm', systemPrompt: 'You plan.', sdkVersion: '0.3.335', settingSources: [], applied: null };
        assert.equal(
          JSON.stringify(buildResult({ ...fields, init: now.init, result: now.result, error: now.error, finalMessage: now.finalMessage })),
          JSON.stringify(buildResult({ ...fields, init: then.init as typeof now.init, result: then.result as typeof now.result, error: then.error, finalMessage: then.finalMessage })),
        );
      });
    }
  }
});

