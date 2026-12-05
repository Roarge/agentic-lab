import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { agentEnv } from '../src/env.js';
import { AGENT_TOOLS, agentOptions, appliedFor, INLINE_SETTINGS } from '../src/main.js';
import { validateTask } from '../src/task.js';

const task = validateTask({
  model: 'accounts/fireworks/models/test-coder',
  system_prompt: 'You contribute to a small open-source package.',
  prompt: 'Add a helper.',
  max_turns: 5,
  git_author: { name: 'Test Author', email: 'author@example.invalid' },
  effort: 'low',
  max_output_tokens: 16000,
  disable_experimental_betas: true,
});
const env = agentEnv(task, { ANTHROPIC_BASE_URL: 'http://proxy:8080', ANTHROPIC_API_KEY: 'placeholder' });

describe('agent options', () => {
  it('apply the task effort and the fixed settings for any model', () => {
    const options = agentOptions(task, env, new AbortController(), () => undefined);
    assert.equal(options.effort, 'low');
    assert.equal(options.model, 'accounts/fireworks/models/test-coder');
    assert.equal(options.systemPrompt, 'You contribute to a small open-source package.');
    assert.deepEqual(options.settingSources, []);
    assert.equal(options.permissionMode, 'dontAsk');
    assert.deepEqual(options.tools, AGENT_TOOLS);
    assert.equal(options.settings, INLINE_SETTINGS);
    assert.equal(options.env?.['CLAUDE_CODE_MAX_OUTPUT_TOKENS'], '16000');
  });

  it('keep no session and take the task\'s turns, unless the answer is checked and a step asks again', () => {
    const plain = agentOptions(task, env, new AbortController(), () => undefined);
    assert.equal(plain.persistSession, false);
    assert.equal(plain.maxTurns, 5);
    assert.equal(plain.resume, undefined);
    const checked = validateTask({ ...task, answer_tries: 2 });
    const first = agentOptions(checked, env, new AbortController(), () => undefined, { prompt: 'p', maxTurns: 5, resume: null });
    assert.equal(first.persistSession, true);
    assert.equal(first.resume, undefined);
    const again = agentOptions(checked, env, new AbortController(), () => undefined, { prompt: 'Again.', maxTurns: 2, resume: 'session-1' });
    assert.equal(again.maxTurns, 2);
    assert.equal(again.resume, 'session-1');
  });

  it('are recorded for result.json without the key', () => {
    const applied = appliedFor(task, env);
    assert.equal(applied.effort, 'low');
    assert.equal(applied.max_output_tokens, 16000);
    assert.equal(applied.disable_experimental_betas, true);
    assert.deepEqual(applied.tools, AGENT_TOOLS);
    assert.equal(applied.inline_settings, INLINE_SETTINGS);
    assert.equal(applied.environment['CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS'], '1');
    assert.equal(applied.environment['CLAUDE_CODE_ATTRIBUTION_HEADER'], '0');
    assert.equal(applied.environment['ANTHROPIC_API_KEY'], '(set, not recorded)');
    assert.ok(!JSON.stringify(applied).includes('placeholder'));
  });
});
