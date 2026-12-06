import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseTask, TaskError, validateTask } from '../src/task.js';

const PROMPT_TEXT = 'Add a helper that formats a greeting, with a test.';
const SYSTEM_TEXT = 'You contribute to a small open-source package.';

function valid(): Record<string, unknown> {
  return {
    model: 'claude-opus-5-5',
    system_prompt: SYSTEM_TEXT,
    prompt: PROMPT_TEXT,
    max_turns: 30,
    git_author: { name: 'Test Author', email: 'author@example.invalid' },
    effort: 'high',
    max_output_tokens: 32000,
    disable_experimental_betas: false,
  };
}

function rejects(input: unknown, pattern: RegExp): void {
  assert.throws(
    () => validateTask(input),
    (err: unknown) => {
      assert.ok(err instanceof TaskError);
      assert.match(err.message, pattern);
      // An error names the field and never repeats the task text.
      assert.ok(!err.message.includes(PROMPT_TEXT));
      assert.ok(!err.message.includes(SYSTEM_TEXT));
      return true;
    },
  );
}

describe('task validation', () => {
  it('accepts a complete task', () => {
    const task = validateTask(valid());
    assert.equal(task.model, 'claude-opus-5-5');
    assert.equal(task.max_turns, 30);
    assert.deepEqual(task.git_author, { name: 'Test Author', email: 'author@example.invalid' });
    assert.equal(task.effort, 'high');
    assert.equal(task.max_output_tokens, 32000);
    assert.equal(task.disable_experimental_betas, false);
  });

  it('accepts a Fireworks model id with the betas switched off', () => {
    const task = validateTask({ ...valid(), model: 'accounts/fireworks/models/kimi-k3', effort: 'max', disable_experimental_betas: true });
    assert.equal(task.model, 'accounts/fireworks/models/kimi-k3');
    assert.equal(task.effort, 'max');
    assert.equal(task.disable_experimental_betas, true);
  });

  it('refuses anything that is not an object', () => {
    rejects(null, /JSON object/);
    rejects([], /JSON object/);
    rejects('task', /JSON object/);
  });

  it('refuses an unknown field', () => {
    rejects({ ...valid(), allowed_tools: ['WebFetch'] }, /not accepted: "allowed_tools"/);
    rejects({ ...valid(), git_author: { name: 'Test Author', email: 'author@example.invalid', signing_key: 'x' } }, /git_author has a field/);
  });

  for (const field of ['model', 'system_prompt', 'prompt', 'max_turns', 'git_author', 'effort', 'max_output_tokens', 'disable_experimental_betas']) {
    it(`refuses a task without ${field}`, () => {
      const input = valid();
      delete input[field];
      rejects(input, new RegExp(field));
    });
  }

  it('refuses empty and wrongly typed strings', () => {
    rejects({ ...valid(), prompt: '   ' }, /prompt must not be empty/);
    rejects({ ...valid(), system_prompt: 42 }, /system_prompt must be a string/);
    rejects({ ...valid(), model: '' }, /model must not be empty/);
  });

  it('refuses a model id with spaces or control characters', () => {
    rejects({ ...valid(), model: 'claude opus' }, /model is not a valid model id/);
    rejects({ ...valid(), model: 'claude\nopus' }, /model is not a valid model id/);
    rejects({ ...valid(), model: '-flag' }, /model is not a valid model id/);
  });

  it('takes answer_tries from 0 to 3, and 0 when it is left out', () => {
    assert.equal(validateTask(valid()).answer_tries, 0);
    assert.equal(validateTask({ ...valid(), answer_tries: 2 }).answer_tries, 2);
    rejects({ ...valid(), answer_tries: 4 }, /answer_tries must be between 0 and 3/);
    rejects({ ...valid(), answer_tries: -1 }, /answer_tries must be between 0 and 3/);
    rejects({ ...valid(), answer_tries: 1.5 }, /answer_tries must be an integer/);
  });

  it('gives every tool and the workspace\'s skills when tools and skills_root are left out', () => {
    const t = validateTask(valid());
    assert.deepEqual(t.tools, ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash', 'Skill']);
    assert.equal(t.skills_root, '/workspace');
  });

  it('takes a list of some of the tools, in the fixed order, and a skills folder of the two', () => {
    const t = validateTask({ ...valid(), tools: ['Skill', 'Grep', 'Read', 'Glob'], skills_root: '/skills' });
    assert.deepEqual(t.tools, ['Read', 'Glob', 'Grep', 'Skill']);
    assert.equal(t.skills_root, '/skills');
  });

  it('refuses a tool list that is empty, names a tool twice or names another tool, and any other skills folder', () => {
    rejects({ ...valid(), tools: [] }, /tools must be a list of some of/);
    rejects({ ...valid(), tools: ['Read', 'Read'] }, /names a tool twice/);
    rejects({ ...valid(), tools: ['Read', 'WebFetch'] }, /tools must be a list of some of/);
    rejects({ ...valid(), tools: 'Read' }, /tools must be a list of some of/);
    rejects({ ...valid(), skills_root: '/workspace/.claude' }, /skills_root must be one of/);
    rejects({ ...valid(), skills_root: '/' }, /skills_root must be one of/);
  });

  it('refuses max_turns that is not a whole number in range', () => {
    rejects({ ...valid(), max_turns: 0 }, /between 1 and/);
    rejects({ ...valid(), max_turns: 1001 }, /between 1 and/);
    rejects({ ...valid(), max_turns: 2.5 }, /integer/);
    rejects({ ...valid(), max_turns: '10' }, /integer/);
  });

  it('refuses a git author that git would misread', () => {
    rejects({ ...valid(), git_author: 'Test Author' }, /git_author must be an object/);
    rejects({ ...valid(), git_author: { name: 'Test <Author>', email: 'author@example.invalid' } }, /git_author.name/);
    rejects({ ...valid(), git_author: { name: 'Test\nAuthor', email: 'author@example.invalid' } }, /git_author.name/);
    rejects({ ...valid(), git_author: { name: ' Test Author', email: 'author@example.invalid' } }, /git_author.name/);
    rejects({ ...valid(), git_author: { name: 'Test Author', email: 'no-at-sign' } }, /git_author.email/);
    rejects({ ...valid(), git_author: { name: 'Test Author', email: 'a b@example.invalid' } }, /git_author.email/);
  });

  it('refuses an output limit that is not a whole number in range', () => {
    rejects({ ...valid(), max_output_tokens: 0 }, /max_output_tokens must be between 1 and 128000/);
    rejects({ ...valid(), max_output_tokens: 128001 }, /max_output_tokens must be between/);
    rejects({ ...valid(), max_output_tokens: 1000.5 }, /max_output_tokens must be an integer/);
    rejects({ ...valid(), max_output_tokens: '32000' }, /max_output_tokens must be an integer/);
  });

  it('refuses a betas switch that is not a boolean', () => {
    rejects({ ...valid(), disable_experimental_betas: 'true' }, /disable_experimental_betas must be true or false/);
    rejects({ ...valid(), disable_experimental_betas: 1 }, /disable_experimental_betas must be true or false/);
  });

  it('refuses an effort level the SDK does not know', () => {
    rejects({ ...valid(), effort: 'extreme' }, /effort must be one of/);
    rejects({ ...valid(), effort: 3 }, /effort must be one of/);
  });

  it('parses JSON text and refuses text that is not JSON', () => {
    assert.equal(parseTask(JSON.stringify(valid())).prompt, PROMPT_TEXT);
    assert.throws(() => parseTask('{"model": '), /not valid JSON/);
  });
});
