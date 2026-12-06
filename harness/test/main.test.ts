import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { agentEnv } from '../src/env.js';
import { AGENT_TOOLS, agentOptions, appliedFor, DENIED_TOOLS, INLINE_SETTINGS, pluginCommandsDiffer, pluginSkillsDiffer, toolsWider } from '../src/main.js';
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

describe('a task that gives some of the tools', () => {
  const reader = validateTask({ ...task, tools: ['Read', 'Glob', 'Grep', 'Skill'] });

  it('offers and allows only those, and refuses the rest of the agent tools as well as the deny list', () => {
    const options = agentOptions(reader, env, new AbortController(), () => undefined);
    assert.deepEqual(options.tools, ['Read', 'Glob', 'Grep', 'Skill']);
    assert.deepEqual(options.allowedTools, ['Read', 'Glob', 'Grep', 'Skill']);
    for (const name of [...DENIED_TOOLS, 'Edit', 'Write', 'Bash']) assert.ok(options.disallowedTools?.includes(name), name);
    for (const name of ['Read', 'Glob', 'Grep', 'Skill']) assert.ok(!options.disallowedTools?.includes(name), name);
  });

  it('records the same in what was applied', () => {
    const applied = appliedFor(reader, env);
    assert.deepEqual(applied.tools, ['Read', 'Glob', 'Grep', 'Skill']);
    assert.deepEqual(applied.denied_tools, [...DENIED_TOOLS, 'Edit', 'Write', 'Bash']);
  });

  it('counts any offered tool the task does not give as wider, one outside the agent tools included', () => {
    assert.equal(toolsWider(['Read', 'Glob', 'Grep', 'Skill'], reader), false);
    assert.equal(toolsWider(['Read', 'Glob', 'Grep', 'Skill', 'TodoWrite'], reader), true);
    assert.equal(toolsWider([...AGENT_TOOLS, 'TodoWrite'], task), true);
    assert.equal(toolsWider(['Read', 'mcp__other__tool'], reader), true);
    assert.equal(toolsWider(['Read', 'Bash'], reader), true);
    assert.equal(toolsWider(['Edit'], reader), true);
    assert.equal(toolsWider(null, reader), false);
    assert.equal(toolsWider(AGENT_TOOLS, task), false);
  });
});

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

  it('offer the Skill tool and no other way to load something, and refuse subagents, web tools and notebooks', () => {
    const options = agentOptions(task, env, new AbortController(), () => undefined);
    assert.ok(options.tools !== undefined && Array.isArray(options.tools) && options.tools.includes('Skill'));
    assert.deepEqual(options.allowedTools, AGENT_TOOLS);
    assert.ok(!DENIED_TOOLS.includes('Skill'));
    for (const name of ['WebFetch', 'WebSearch', 'Agent', 'NotebookEdit', 'Workflow']) {
      assert.ok(DENIED_TOOLS.includes(name), name);
      assert.ok(!AGENT_TOOLS.includes(name), name);
    }
    assert.deepEqual(options.settingSources, []);
    assert.equal(options.strictMcpConfig, true);
    assert.deepEqual(options.mcpServers, {});
    assert.equal(options.settings, INLINE_SETTINGS);
    assert.equal(INLINE_SETTINGS.disableAllHooks, true);
    assert.equal(INLINE_SETTINGS.disableSkillShellExecution, true);
  });

  it('load no plugin and enable no skill when the workspace has none', () => {
    const options = agentOptions(task, env, new AbortController(), () => undefined);
    assert.deepEqual(options.plugins, []);
    assert.deepEqual(options.skills, []);
  });

  it('take an init message as differing when it reports other skills of the plugin than those copied, in any order', () => {
    assert.equal(pluginSkillsDiffer(['project:tdd', 'project:code-review', 'doctor'], ['code-review', 'tdd']), false);
    assert.equal(pluginSkillsDiffer(['project:tdd', 'project:code-review', 'project:beta'], ['code-review', 'tdd']), true);
    assert.equal(pluginSkillsDiffer(['project:tdd'], ['code-review', 'tdd']), true);
    assert.equal(pluginSkillsDiffer(null, []), false);
    assert.equal(pluginSkillsDiffer(undefined, ['tdd']), true);
  });

  it('take the commands reported at start as differing on another name or another description of a plugin skill', () => {
    const collected = { names: ['tdd'], refused: [], sha256: 'a'.repeat(64), descriptions: { tdd: 'Use for tdd.' }, files: [] };
    assert.equal(pluginCommandsDiffer([{ name: 'project:tdd', description: '(project) Use for tdd.' }, { name: 'doctor', description: 'x' }], collected), false);
    assert.equal(pluginCommandsDiffer([{ name: 'project:tdd', description: 'Use for tdd.' }], collected), false);
    assert.equal(pluginCommandsDiffer([{ name: 'project:tdd', description: '(project) Use for anything.' }], collected), true);
    assert.equal(pluginCommandsDiffer([{ name: 'project:tdd', description: 'Use for tdd.' }, { name: 'project:beta', description: 'b' }], collected), true);
    assert.equal(pluginCommandsDiffer([], collected), true);
  });

  it('load only the harness\'s plugin of skills, without its MCP servers, and enable exactly its skills', () => {
    const skills = { pluginDir: '/tmp/skills-x/plugin', names: ['code-review', 'tdd'], refused: [{ name: 'odd', reason: 'no SKILL.md' }], sha256: 'a'.repeat(64) };
    const options = agentOptions(task, env, new AbortController(), () => undefined, undefined, skills);
    assert.deepEqual(options.plugins, [{ type: 'local', path: '/tmp/skills-x/plugin', skipMcpDiscovery: true }]);
    assert.deepEqual(options.skills, ['project:code-review', 'project:tdd']);
    assert.deepEqual(options.settingSources, []);
    const applied = appliedFor(task, env, skills);
    assert.deepEqual(applied.skills, { plugin: 'project', names: ['code-review', 'tdd'], refused: [{ name: 'odd', reason: 'no SKILL.md' }], sha256: 'a'.repeat(64) });
  });
});
