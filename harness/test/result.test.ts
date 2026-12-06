import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import {
  assistantText,
  buildResult,
  FINAL_MESSAGE_LIMIT,
  limitFinalMessage,
  exitCodeFor,
  outcomeOf,
  readInit,
  readResult,
  recordedEnvironment,
  sha256,
  writeResult,
  type Applied,
  type ResultInputs,
} from '../src/result.js';

const APPLIED: Applied = {
  model: 'claude-opus-5-5',
  effort: 'high',
  max_output_tokens: 32000,
  max_turns: 30,
  disable_experimental_betas: false,
  permission_mode: 'dontAsk',
  tools: ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash'],
  allowed_tools: ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash'],
  denied_tools: ['WebFetch'],
  setting_sources: [],
  inline_settings: { attribution: false },
  skills: { plugin: 'project', names: [], refused: [], sha256: null },
  environment: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000' },
};

const INIT = {
  type: 'system',
  subtype: 'init',
  claude_code_version: '2.1.335',
  model: 'claude-opus-5-5',
  permissionMode: 'dontAsk',
  cwd: '/workspace',
  tools: ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash'],
  mcp_servers: [],
  slash_commands: [],
  skills: [],
  plugins: [],
  agents: [],
  output_style: 'default',
  apiKeySource: 'ANTHROPIC_API_KEY',
};

function sdkResult(subtype: string, isError = false): Record<string, unknown> {
  return {
    type: 'result',
    subtype,
    is_error: isError,
    num_turns: 3,
    total_cost_usd: 0.0123,
    usage: { input_tokens: 3600, output_tokens: 120 },
    modelUsage: { 'claude-opus-5-5': { inputTokens: 3600, outputTokens: 120, costUSD: 0.0123 } },
    duration_ms: 900,
    duration_api_ms: 400,
    stop_reason: 'end_turn',
    permission_denials: [],
    errors: subtype === 'success' ? [] : ['stopped'],
  };
}

function inputs(overrides: Partial<ResultInputs> = {}): ResultInputs {
  return {
    started: new Date('2026-12-03T10:00:00.000Z'),
    finished: new Date('2026-12-03T10:00:02.500Z'),
    model: 'claude-opus-5-5',
    systemPrompt: 'You contribute to a small open-source package.',
    sdkVersion: '0.3.335',
    settingSources: [],
    applied: APPLIED,
    init: readInit(INIT),
    result: readResult(sdkResult('success')),
    error: null,
    finalMessage: 'Added the helper and a test.',
    ...overrides,
  };
}

describe('reading SDK messages', () => {
  it('reads the init message and ignores others', () => {
    const init = readInit(INIT);
    assert.equal(init?.claude_code_version, '2.1.335');
    assert.deepEqual(init?.tools, ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash']);
    assert.equal(init?.permission_mode, 'dontAsk');
    assert.equal(readInit({ type: 'system', subtype: 'status' }), null);
    assert.equal(readInit(sdkResult('success')), null);
  });

  it('reads the result message and counts denials', () => {
    const result = readResult({ ...sdkResult('success'), permission_denials: [{ tool_name: 'WebFetch' }] });
    assert.equal(result?.num_turns, 3);
    assert.equal(result?.total_cost_usd, 0.0123);
    assert.equal(result?.permission_denials, 1);
    assert.equal(readResult(INIT), null);
  });

  it('maps result subtypes to outcomes', () => {
    assert.equal(outcomeOf(readResult(sdkResult('success'))), 'completed');
    assert.equal(outcomeOf(readResult(sdkResult('success', true))), 'error');
    assert.equal(outcomeOf(readResult(sdkResult('error_max_turns', true))), 'max_turns');
    assert.equal(outcomeOf(readResult(sdkResult('error_during_execution', true))), 'error');
    assert.equal(outcomeOf(null), 'error');
  });
});

describe('building the result', () => {
  it('records a completed run', () => {
    const r = buildResult(inputs());
    assert.equal(r.outcome, 'completed');
    assert.equal(r.error, null);
    assert.equal(r.claude_code_version, '2.1.335');
    assert.equal(r.sdk_version, '0.3.335');
    assert.equal(r.turns, 3);
    assert.equal(r.cost_usd_estimate, 0.0123);
    assert.equal(r.duration_ms, 2500);
    assert.equal(r.system_prompt_sha256, sha256('You contribute to a small open-source package.'));
    assert.match(r.system_prompt_sha256 ?? '', /^[0-9a-f]{64}$/);
    assert.deepEqual(r.setting_sources_requested, []);
    assert.deepEqual(r.applied, APPLIED);
    assert.deepEqual(r.loaded, { mcp_servers: [], slash_commands: [], skills: [], plugins: [], agents: [], output_style: 'default' });
  });

  it('records a run that ran out of turns', () => {
    const r = buildResult(inputs({ result: readResult(sdkResult('error_max_turns', true)) }));
    assert.equal(r.outcome, 'max_turns');
    assert.equal(r.error, null);
  });

  it('records an SDK error with its messages', () => {
    const r = buildResult(inputs({ result: readResult(sdkResult('error_during_execution', true)) }));
    assert.equal(r.outcome, 'error');
    assert.match(r.error ?? '', /error_during_execution: stopped/);
  });

  it('records a run with no result message as an error', () => {
    const r = buildResult(inputs({ result: null, init: null }));
    assert.equal(r.outcome, 'error');
    assert.match(r.error ?? '', /without a result message/);
    assert.equal(r.claude_code_version, null);
    assert.equal(r.tools, null);
  });

  it('lets a harness failure win over a successful result', () => {
    const r = buildResult(inputs({ error: 'stopped by SIGTERM' }));
    assert.equal(r.outcome, 'error');
    assert.equal(r.error, 'stopped by SIGTERM');
  });

  it('records a failure before the task was read', () => {
    const r = buildResult(inputs({ model: null, systemPrompt: null, applied: null, init: null, result: null, error: 'TaskError: max_turns must be an integer' }));
    assert.equal(r.outcome, 'error');
    assert.equal(r.applied, null);
    assert.equal(r.model, null);
    assert.equal(r.system_prompt_sha256, null);
  });

  it('records the environment without the key or the proxy URL', () => {
    const recorded = recordedEnvironment({
      ANTHROPIC_API_KEY: 'placeholder',
      ANTHROPIC_BASE_URL: 'http://proxy:8080',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000',
      ANTHROPIC_MODEL: 'claude-opus-5-5',
    });
    assert.deepEqual(recorded, {
      ANTHROPIC_API_KEY: '(set, not recorded)',
      ANTHROPIC_BASE_URL: '(set, not recorded)',
      ANTHROPIC_MODEL: 'claude-opus-5-5',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000',
    });
    assert.deepEqual(Object.keys(recorded), ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS']);
  });

  it('maps outcomes to exit codes', () => {
    assert.equal(exitCodeFor('completed'), 0);
    assert.equal(exitCodeFor('error'), 1);
    assert.equal(exitCodeFor('max_turns'), 2);
  });
});

describe('writing the result', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'harness-result-'));
  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes result.json whole and leaves no temporary file', () => {
    writeResult(dir, buildResult(inputs()));
    writeResult(dir, buildResult(inputs({ error: 'second write' })));
    assert.deepEqual(readdirSync(dir), ['result.json']);
    const written = JSON.parse(readFileSync(path.join(dir, 'result.json'), 'utf8')) as { outcome: string; error: string };
    assert.equal(written.outcome, 'error');
    assert.equal(written.error, 'second write');
  });

  it('removes a directory or a link the agent left at the temporary name or at result.json, and follows no link', () => {
    const out = mkdtempSync(path.join(tmpdir(), 'harness-planted-'));
    const elsewhere = mkdtempSync(path.join(tmpdir(), 'harness-elsewhere-'));
    try {
      mkdirSync(path.join(out, '.result.json.tmp'));
      writeFileSync(path.join(out, '.result.json.tmp', 'inside'), 'x');
      writeResult(out, buildResult(inputs()));
      assert.ok(lstatSync(path.join(out, 'result.json')).isFile());

      const target = path.join(elsewhere, 'target');
      writeFileSync(target, 'untouched');
      symlinkSync(target, path.join(out, '.result.json.tmp'));
      writeResult(out, buildResult(inputs({ error: 'after a link' })));
      assert.equal(readFileSync(target, 'utf8'), 'untouched');
      assert.ok(lstatSync(path.join(out, 'result.json')).isFile());
      assert.equal((JSON.parse(readFileSync(path.join(out, 'result.json'), 'utf8')) as { error: string }).error, 'after a link');

      rmSync(path.join(out, 'result.json'));
      mkdirSync(path.join(out, 'result.json'));
      writeResult(out, buildResult(inputs()));
      assert.ok(lstatSync(path.join(out, 'result.json')).isFile());
      assert.deepEqual(readdirSync(out), ['result.json']);
    } finally {
      rmSync(out, { recursive: true, force: true });
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('throws when the directory cannot be written', () => {
    assert.throws(() => {
      writeResult(path.join(dir, 'missing'), buildResult(inputs()));
    });
  });
});

describe('the final message', () => {
  const assistant = (content: unknown[]): unknown => ({ type: 'assistant', message: { role: 'assistant', content } });

  it('reads the text blocks of an assistant message and nothing else', () => {
    assert.equal(assistantText(assistant([{ type: 'text', text: 'First.' }, { type: 'tool_use', id: 't', name: 'Bash', input: {} }, { type: 'text', text: 'Second.' }])), 'First.\n\nSecond.');
    assert.equal(assistantText(assistant([{ type: 'tool_use', id: 't', name: 'Bash', input: {} }])), null);
    assert.equal(assistantText(assistant([{ type: 'text', text: '  ' }, { type: 'thinking', thinking: 'hidden' }])), null);
    assert.equal(assistantText({ type: 'user', message: { content: [{ type: 'text', text: 'x' }] } }), null);
    assert.equal(assistantText(sdkResult('success')), null);
  });

  it('keeps a short message whole', () => {
    assert.deepEqual(limitFinalMessage('Done.'), { text: 'Done.', truncated: false });
    assert.deepEqual(limitFinalMessage(null), { text: null, truncated: false });
    const exact = 'a'.repeat(FINAL_MESSAGE_LIMIT);
    assert.deepEqual(limitFinalMessage(exact), { text: exact, truncated: false });
  });

  it('cuts a long message to the limit in bytes, never inside a character', () => {
    const long = limitFinalMessage('a'.repeat(FINAL_MESSAGE_LIMIT + 10));
    assert.equal(long.truncated, true);
    assert.equal(Buffer.byteLength(long.text ?? '', 'utf8'), FINAL_MESSAGE_LIMIT);
    // 'å' is two bytes, so a limit of 5 falls inside the third one.
    const cut = limitFinalMessage('ååå', 5);
    assert.deepEqual(cut, { text: 'åå', truncated: true });
    const emoji = limitFinalMessage('x😀', 3);
    assert.deepEqual(emoji, { text: 'x', truncated: true });
  });

  it('is recorded in result.json, with the flag', () => {
    const r = buildResult(inputs());
    assert.equal(r.final_message, 'Added the helper and a test.');
    assert.equal(r.final_message_truncated, false);
    const long = buildResult(inputs({ finalMessage: 'b'.repeat(FINAL_MESSAGE_LIMIT * 2) }));
    assert.equal(long.final_message_truncated, true);
    assert.equal(long.final_message?.length, FINAL_MESSAGE_LIMIT);
    const none = buildResult(inputs({ finalMessage: null, result: null, error: 'stopped by SIGTERM' }));
    assert.equal(none.final_message, null);
    assert.equal(none.final_message_truncated, false);
  });
});
