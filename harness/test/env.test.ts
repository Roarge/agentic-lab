import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { agentEnv, EnvError, MODEL_VARIABLES, QUIET_SWITCHES } from '../src/env.js';
import { validateTask } from '../src/task.js';

const task = validateTask({
  model: 'claude-opus-5-5',
  system_prompt: 'You contribute to a small open-source package.',
  prompt: 'Add a helper.',
  max_turns: 5,
  git_author: { name: 'Test Author', email: 'author@example.invalid' },
  effort: 'high',
  max_output_tokens: 32000,
  disable_experimental_betas: false,
});

const SOURCE = {
  ANTHROPIC_BASE_URL: 'http://proxy:8080',
  ANTHROPIC_API_KEY: 'placeholder',
  SECRET_FROM_HOST: 'must not pass',
  NODE_OPTIONS: '--require /tmp/x.js',
  HOME: '/root',
};

describe('agent environment', () => {
  it('holds exactly the listed variables', () => {
    const env = agentEnv(task, SOURCE);
    const expected = new Set([
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_API_KEY',
      'HOME',
      'PATH',
      'GIT_AUTHOR_NAME',
      'GIT_AUTHOR_EMAIL',
      'GIT_COMMITTER_NAME',
      'GIT_COMMITTER_EMAIL',
      ...Object.keys(QUIET_SWITCHES),
      ...MODEL_VARIABLES,
      'CLAUDE_CODE_MAX_OUTPUT_TOKENS',
    ]);
    assert.deepEqual(new Set(Object.keys(env)), expected);
  });

  it('passes the proxy URL and placeholder and nothing else from the source', () => {
    const env = agentEnv(task, SOURCE);
    assert.equal(env['ANTHROPIC_BASE_URL'], 'http://proxy:8080');
    assert.equal(env['ANTHROPIC_API_KEY'], 'placeholder');
    assert.equal(env['HOME'], '/home/agent');
    assert.ok(!('SECRET_FROM_HOST' in env));
    assert.ok(!('NODE_OPTIONS' in env));
  });

  it('sets author and committer from the task', () => {
    const env = agentEnv(task, SOURCE);
    assert.equal(env['GIT_AUTHOR_NAME'], 'Test Author');
    assert.equal(env['GIT_COMMITTER_NAME'], 'Test Author');
    assert.equal(env['GIT_AUTHOR_EMAIL'], 'author@example.invalid');
    assert.equal(env['GIT_COMMITTER_EMAIL'], 'author@example.invalid');
  });

  it('points every model variable at the one model', () => {
    const env = agentEnv(task, SOURCE);
    for (const name of MODEL_VARIABLES) assert.equal(env[name], 'claude-opus-5-5');
  });

  it('switches off non-essential traffic', () => {
    const env = agentEnv(task, SOURCE);
    assert.equal(env['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'], '1');
    assert.equal(env['DISABLE_TELEMETRY'], '1');
  });

  it('sets the output limit and leaves out the attribution block', () => {
    const env = agentEnv(task, SOURCE);
    assert.equal(env['CLAUDE_CODE_MAX_OUTPUT_TOKENS'], '32000');
    assert.equal(env['CLAUDE_CODE_ATTRIBUTION_HEADER'], '0');
  });

  it('switches the experimental betas off only when the task asks', () => {
    assert.ok(!('CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS' in agentEnv(task, SOURCE)));
    const off = agentEnv({ ...task, disable_experimental_betas: true }, SOURCE);
    assert.equal(off['CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS'], '1');
  });

  it('refuses to start without a proxy URL or placeholder', () => {
    assert.throws(() => agentEnv(task, { ANTHROPIC_API_KEY: 'placeholder' }), EnvError);
    assert.throws(() => agentEnv(task, { ANTHROPIC_BASE_URL: 'not a url', ANTHROPIC_API_KEY: 'p' }), /not a URL/);
    assert.throws(() => agentEnv(task, { ANTHROPIC_BASE_URL: 'file:///etc', ANTHROPIC_API_KEY: 'p' }), /http or https/);
    assert.throws(() => agentEnv(task, { ANTHROPIC_BASE_URL: 'http://proxy:8080' }), /ANTHROPIC_API_KEY/);
  });
});
