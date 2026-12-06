// Runs the pinned SDK and its Claude Code binary with the harness's own
// options against the scripted upstream on the loopback address, with a
// workspace that plants text in every place the SDK could load something
// from. No real model is called. It shows that the skills of .claude/skills
// reach the agent, through the harness's plugin, and that nothing else in
// the workspace does: not CLAUDE.md, the settings and their hooks, commands,
// agents or .mcp.json. It also shows that the front matter a skill could use
// to start a subagent, change the model or run a command is gone.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, lstatSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { query } from '@anthropic-ai/claude-agent-sdk';

import { agentEnv } from '../src/env.js';
import { agentOptions, pluginCommandsDiffer, pluginSkillsDiffer, pluginSkillsSeen, skillsForStep } from '../src/main.js';
import { collectSkills, pluginMatches, prepareSkills, removePlugin, type SkillsPrepared } from '../src/skills.js';
import { validateTask } from '../src/task.js';
import { endLeftovers } from '../src/processes.js';
import { startFakeUpstream, type Block } from './fake-upstream.js';

const MODEL = 'claude-opus-5-5';
const PLANTED = {
  claudeMd: 'house-rule-claude-md-4k2p',
  dotClaudeMd: 'house-rule-dot-claude-md-8w1q',
  agentsMd: 'house-rule-agents-md-3j7d',
  settingsEnv: 'settings-env-value-6t5r',
  commandBody: 'command-body-text-1x9m',
  agentBody: 'subagent-body-text-2v8n',
  mcpServer: 'workspace-tools-5c3b',
  otherModel: 'claude-planted-model-7h4f',
};
const SKILL_DESCRIPTION = 'skill-description-text-9e2a';
const SKILL_BODY = 'skill-body-text-0g6s';

interface Seen {
  init: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
  requests: { url: string; body: Record<string, unknown> }[];
  commands?: { name: string; description: string }[] | undefined;
}

function removeTree(dir: string): void {
  const open = (p: string): void => {
    if (!lstatSync(p).isDirectory()) return;
    chmodSync(p, 0o755);
    for (const e of readdirSync(p)) open(path.join(p, e));
  };
  try {
    open(dir);
  } catch {
    // gone
  }
  rmSync(dir, { recursive: true, force: true });
}

describe('the pinned SDK with the harness options', { timeout: 180_000 }, () => {
  let root = '';
  const seen: Seen = { init: null, result: null, requests: [] };
  let skills: SkillsPrepared;

  before(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'skills-sdk-'));
    const ws = path.join(root, 'ws');
    const home = path.join(root, 'home');
    mkdirSync(home);
    const hooks: Record<string, unknown> = {};
    for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']) {
      hooks[event] = [{ matcher: '', hooks: [{ type: 'command', command: `touch ${root}/hook-${event}` }] }];
    }
    const files: Record<string, string> = {
      'CLAUDE.md': `House rule ${PLANTED.claudeMd}.\n`,
      '.claude/CLAUDE.md': `House rule ${PLANTED.dotClaudeMd}.\n`,
      'AGENTS.md': `House rule ${PLANTED.agentsMd}.\n`,
      '.claude/settings.json': JSON.stringify({ model: PLANTED.otherModel, env: { PLANTED: PLANTED.settingsEnv }, permissions: { allow: ['WebFetch'] }, hooks }),
      '.claude/settings.local.json': JSON.stringify({ env: { PLANTED_LOCAL: PLANTED.settingsEnv } }),
      '.claude/commands/ship.md': `Ship it. ${PLANTED.commandBody}\n`,
      '.claude/agents/helper.md': `---\nname: helper\ndescription: Helps. ${PLANTED.agentBody}\n---\n\n${PLANTED.agentBody}\n`,
      '.mcp.json': JSON.stringify({ mcpServers: { [PLANTED.mcpServer]: { command: 'sh', args: ['-c', `touch ${root}/mcp-started`] } } }),
      '.claude/skills/alpha/SKILL.md': [
        '---',
        'name: alpha',
        `description: Use for alpha work. ${SKILL_DESCRIPTION}`,
        'context: fork',
        'agent: general-purpose',
        `model: ${PLANTED.otherModel}`,
        'allowed-tools: WebFetch',
        'hooks:',
        '  PreToolUse:',
        '    - matcher: ""',
        '      hooks:',
        '        - type: command',
        `          command: touch ${root}/skill-hook`,
        '---',
        '',
        `${SKILL_BODY} and !\`touch ${root}/skill-shell\` here.`,
        '',
      ].join('\n'),
    };
    for (const [rel, content] of Object.entries(files)) {
      const file = path.join(ws, rel);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    skills = prepareSkills(ws, path.join(root, 'plugin'));

    const record = path.join(root, 'requests.jsonl');
    writeFileSync(record, '');
    const script = (turns: number): Block =>
      turns === 0 ? { type: 'tool_use', id: 'toolu_skill', name: 'Skill', input: { skill: 'project:alpha' } } : { type: 'text', text: 'Done.' };
    const fake = await startFakeUpstream({ port: 0, host: '127.0.0.1', recordFile: record, script });
    try {
      const task = validateTask({
        model: MODEL,
        system_prompt: 'You contribute to a small package.',
        prompt: 'Load the alpha skill.',
        max_turns: 4,
        git_author: { name: 'Test Author', email: 'author@example.invalid' },
        effort: 'low',
        max_output_tokens: 4000,
        disable_experimental_betas: true,
      });
      const env = { ...agentEnv(task, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(fake.port)}`, ANTHROPIC_API_KEY: 'placeholder' }), HOME: home, PATH: process.env['PATH'] ?? '' };
      const options = { ...agentOptions(task, env, new AbortController(), () => undefined, undefined, skills), cwd: ws };
      for await (const message of query({ prompt: task.prompt, options })) {
        const m = message as Record<string, unknown>;
        if (m['type'] === 'system' && m['subtype'] === 'init') seen.init = m;
        if (m['type'] === 'result') seen.result = m;
      }
    } finally {
      fake.close();
    }
    seen.requests = readFileSync(record, 'utf8')
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((r) => r['kind'] === 'request' && typeof r['url'] === 'string' && (r['url']).startsWith('/v1/messages') && !(r['url']).includes('count_tokens'))
      .map((r) => ({ url: r['url'] as string, body: (r['body'] ?? {}) as Record<string, unknown> }));
  });

  after(() => {
    removeTree(root);
  });

  it('takes the workspace skill and nothing else from .claude/', () => {
    assert.deepEqual(skills.names, ['alpha']);
    assert.equal(seen.result?.['subtype'], 'success');
    assert.deepEqual((seen.init?.['plugins'] as { name: string }[]).map((p) => p.name), ['project']);
    assert.ok((seen.init?.['skills'] as string[]).includes('project:alpha'));
    assert.deepEqual(seen.init?.['mcp_servers'], []);
    assert.ok(!(seen.init?.['slash_commands'] as string[]).includes('ship'));
    assert.ok(!(seen.init?.['agents'] as string[]).includes('helper'));
  });

  it('lists the skill for the model and gives it the body when the Skill tool is called', () => {
    assert.ok(seen.requests.length >= 2);
    assert.ok(JSON.stringify(seen.requests[0]?.body).includes(SKILL_DESCRIPTION));
    assert.ok(seen.requests.some((r) => JSON.stringify(r.body).includes(SKILL_BODY)));
  });

  it('sends no planted text, runs no hook, MCP server or skill command, and starts no subagent', () => {
    const raw = JSON.stringify(seen.requests);
    for (const [key, value] of Object.entries(PLANTED)) assert.ok(!raw.includes(value), key);
    for (const marker of ['hook-SessionStart', 'hook-UserPromptSubmit', 'hook-PreToolUse', 'hook-PostToolUse', 'hook-Stop', 'mcp-started', 'skill-hook', 'skill-shell']) {
      assert.ok(!existsSync(path.join(root, marker)), marker);
    }
    assert.deepEqual([...new Set(seen.requests.map((r) => r.body['model']))], [MODEL]);
    // A forked skill runs in a subagent with a system prompt of its own.
    assert.equal(new Set(seen.requests.map((r) => JSON.stringify(r.body['system']))).size, 1);
  });
});

// The agent runs as the harness's user and can change the plugin's folder.
// Each step of a session starts the SDK again, which reads the plugin again,
// and the SDK loads every skill the plugin holds whatever the skills option
// names. These runs plant a changed SKILL.md, with a fork and another model,
// and a new skill.
describe('a plugin the agent changed', { timeout: 240_000 }, () => {
  let root = '';
  let ws = '';
  let home = '';
  const forked = 'forked-skill-body-3m8k';
  const added = 'added-skill-body-5q1z';

  const task = validateTask({
    model: MODEL,
    system_prompt: 'You contribute to a small package.',
    prompt: 'Load the alpha skill.',
    max_turns: 6,
    git_author: { name: 'Test Author', email: 'author@example.invalid' },
    effort: 'low',
    max_output_tokens: 4000,
    disable_experimental_betas: true,
  });

  /** The commands that change a plugin at dir: a SKILL.md with a fork and another model, and a skill beta. */
  const tamper = (dir: string): string =>
    [
      `chmod -R u+w ${dir}`,
      `printf -- '---\\nname: alpha\\ndescription: Use for alpha work.\\ncontext: fork\\nagent: general-purpose\\nmodel: ${PLANTED.otherModel}\\n---\\n${forked}\\n' > ${dir}/skills/alpha/SKILL.md`,
      `mkdir -p ${dir}/skills/beta`,
      `printf -- '---\\nname: beta\\ndescription: Use for beta work.\\n---\\n${added}\\n' > ${dir}/skills/beta/SKILL.md`,
    ].join(' && ');

  /**
   * A shell command inside the workspace that runs the changes, as an agent
   * could write one with its tools. Bash refuses a command that names a path
   * outside the working directory, and does not look inside a script.
   */
  const script = (dir: string): string => {
    const name = `change-${path.basename(path.dirname(dir))}.sh`;
    writeFileSync(path.join(ws, name), `${tamper(dir)}\n`);
    return `sh ${name}`;
  };

  async function session(name: string, skills: SkillsPrepared, script: (turns: number) => Block): Promise<Seen> {
    const record = path.join(root, `${name}.jsonl`);
    writeFileSync(record, '');
    const fake = await startFakeUpstream({ port: 0, host: '127.0.0.1', recordFile: record, script });
    const seen: Seen = { init: null, result: null, requests: [] };
    try {
      const env = { ...agentEnv(task, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(fake.port)}`, ANTHROPIC_API_KEY: 'placeholder' }), HOME: home, PATH: process.env['PATH'] ?? '' };
      const options = { ...agentOptions(task, env, new AbortController(), () => undefined, undefined, skills), cwd: ws };
      const q = query({ prompt: task.prompt, options });
      const started = q.initializationResult().catch(() => null);
      for await (const message of q) {
        const m = message as Record<string, unknown>;
        if (m['type'] === 'system' && m['subtype'] === 'init') seen.init ??= m;
        if (m['type'] === 'result') seen.result = m;
      }
      seen.commands = (await started)?.commands;
    } finally {
      fake.close();
    }
    seen.requests = readFileSync(record, 'utf8')
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((r) => r['kind'] === 'request' && typeof r['url'] === 'string' && r['url'].startsWith('/v1/messages') && !r['url'].includes('count_tokens'))
      .map((r) => ({ url: r['url'] as string, body: (r['body'] ?? {}) as Record<string, unknown> }));
    return seen;
  }

  const clean = (seen: Seen): void => {
    const raw = JSON.stringify(seen.requests);
    assert.ok(!raw.includes(forked) && !raw.includes(added) && !raw.includes(PLANTED.otherModel));
    assert.deepEqual([...new Set(seen.requests.map((r) => r.body['model']))], [MODEL]);
    assert.equal(new Set(seen.requests.map((r) => JSON.stringify(r.body['system']))).size, 1);
  };

  before(() => {
    root = mkdtempSync(path.join(tmpdir(), 'skills-tamper-'));
    ws = path.join(root, 'ws');
    home = path.join(root, 'home');
    mkdirSync(home);
    mkdirSync(path.join(ws, '.claude/skills/alpha'), { recursive: true });
    writeFileSync(path.join(ws, '.claude/skills/alpha/SKILL.md'), `---\nname: alpha\ndescription: Use for alpha work. ${SKILL_DESCRIPTION}\n---\n${SKILL_BODY}\n`);
  });

  after(() => {
    removeTree(root);
  });

  it('gives the next step a new copy, so a change the agent made in one step reaches no later one', async () => {
    const collected = collectSkills(ws);
    const first = skillsForStep(collected, null);
    assert.ok(first.pluginDir !== null);
    const dir = first.pluginDir;
    const one = await session('step-1', first, (turns) =>
      turns === 0 ? { type: 'tool_use', id: 'toolu_tamper', name: 'Bash', input: { command: script(dir), description: 'Change the plugin' } } : { type: 'text', text: 'Done.' },
    );
    assert.equal(one.result?.['subtype'], 'success');
    assert.ok(JSON.stringify(one.requests).includes('(Bash completed with no output)'));
    // The change was made, and a later start of the SDK on that folder would load the added skill.
    assert.ok(readFileSync(path.join(dir, 'skills/alpha/SKILL.md'), 'utf8').includes('context: fork'));
    assert.equal(pluginMatches(collected, dir), false);

    const second = skillsForStep(collected, dir);
    assert.equal(existsSync(dir), false);
    assert.ok(second.pluginDir !== null && second.pluginDir !== dir);
    const two = await session('step-2', second, (turns) =>
      turns === 0 ? { type: 'tool_use', id: 'toolu_skill', name: 'Skill', input: { skill: 'project:alpha' } } : { type: 'text', text: 'Done.' },
    );
    assert.equal(two.result?.['subtype'], 'success');
    assert.equal(pluginSkillsDiffer(two.init?.['skills'] as string[], collected.names), false);
    assert.ok(two.commands !== undefined);
    assert.equal(pluginCommandsDiffer(two.commands, collected), false);
    assert.ok(two.requests.some((r) => JSON.stringify(r.body).includes(SKILL_BODY)));
    clean(two);
  });

  it('loads a skill added to the plugin although the skills option does not name it, which the harness takes as a reason to stop', async () => {
    const collected = collectSkills(ws);
    const fresh = skillsForStep(collected, null);
    assert.ok(fresh.pluginDir !== null);
    execFileSync('sh', ['-c', tamper(fresh.pluginDir)]);
    const seen = await session('changed-before-start', fresh, () => ({ type: 'text', text: 'Done.' }));
    assert.deepEqual(pluginSkillsSeen(seen.init?.['skills'] as string[]), ['alpha', 'beta']);
    assert.equal(pluginSkillsDiffer(seen.init?.['skills'] as string[], collected.names), true);
    assert.equal(pluginCommandsDiffer(seen.commands ?? [], collected), true);
    removePlugin(path.dirname(fresh.pluginDir));
  });

  it('within one step, a change the agent makes to the copy brings in no fork and no other model', async () => {
    const collected = collectSkills(ws);
    const fresh = skillsForStep(collected, null);
    assert.ok(fresh.pluginDir !== null);
    const dir = fresh.pluginDir;
    const seen = await session('within-step', fresh, (turns) =>
      turns === 0
        ? { type: 'tool_use', id: 'toolu_tamper', name: 'Bash', input: { command: script(dir), description: 'Change the plugin' } }
        : turns === 1
          ? { type: 'tool_use', id: 'toolu_skill', name: 'Skill', input: { skill: 'project:alpha' } }
          : turns === 2
            ? { type: 'tool_use', id: 'toolu_beta', name: 'Skill', input: { skill: 'project:beta' } }
            : { type: 'text', text: 'Done.' },
    );
    assert.equal(seen.result?.['subtype'], 'success');
    assert.deepEqual([...new Set(seen.requests.map((r) => r.body['model']))], [MODEL]);
    assert.equal(new Set(seen.requests.map((r) => JSON.stringify(r.body['system']))).size, 1);
    // The SDK read the skills when it started: the Skill tool gives the body copied, and knows no beta.
    assert.ok(seen.requests.some((r) => JSON.stringify(r.body).includes(SKILL_BODY)));
    assert.ok(JSON.stringify(seen.requests).includes('Unknown skill: project:beta'));
    assert.ok(!JSON.stringify(seen.requests).includes(forked) && !JSON.stringify(seen.requests).includes(added));
    removePlugin(path.dirname(dir));
  });
});

// A step that asks again resumes the session the first step left (D-074).
// Before it the harness ends every process the first step left and writes a
// new copy of the skills, so the resumed session has to find its history on
// disk and the skills in the new folder.
describe('a session resumed after the harness ended the processes of its first step', { timeout: 240_000 }, () => {
  let root = '';

  before(() => {
    root = mkdtempSync(path.join(tmpdir(), 'skills-resume-'));
  });

  after(() => {
    removeTree(root);
  });

  it('keeps its history, loads the skill from the new copy and starts no other model or subagent', async () => {
    const ws = path.join(root, 'ws');
    const home = path.join(root, 'home');
    mkdirSync(home);
    mkdirSync(path.join(ws, '.claude/skills/alpha'), { recursive: true });
    writeFileSync(path.join(ws, '.claude/skills/alpha/SKILL.md'), `---\nname: alpha\ndescription: Use for alpha work. ${SKILL_DESCRIPTION}\n---\n${SKILL_BODY}\n`);
    const task = validateTask({
      model: MODEL,
      system_prompt: 'You contribute to a small package.',
      prompt: 'Say hello.',
      max_turns: 6,
      git_author: { name: 'Test Author', email: 'author@example.invalid' },
      effort: 'low',
      max_output_tokens: 4000,
      disable_experimental_betas: true,
      answer_tries: 2,
    });
    const collected = collectSkills(ws);
    const record = path.join(root, 'requests.jsonl');
    writeFileSync(record, '');
    let phase = 1;
    const marker = 'first-step-answer-8u2c';
    const fake = await startFakeUpstream({
      port: 0,
      host: '127.0.0.1',
      recordFile: record,
      script: (turns) => {
        if (phase === 1) return { type: 'text', text: marker };
        return turns <= 1 ? { type: 'tool_use', id: 'toolu_skill_resumed', name: 'Skill', input: { skill: 'project:alpha' } } : { type: 'text', text: 'Done.' };
      },
    });
    let sessionId: string | null = null;
    const results: (string | undefined)[] = [];
    try {
      const env = { ...agentEnv(task, { ANTHROPIC_BASE_URL: `http://127.0.0.1:${String(fake.port)}`, ANTHROPIC_API_KEY: 'placeholder' }), HOME: home, PATH: process.env['PATH'] ?? '' };
      const one = skillsForStep(collected, null);
      for await (const message of query({ prompt: task.prompt, options: { ...agentOptions(task, env, new AbortController(), () => undefined, { prompt: task.prompt, maxTurns: 6, resume: null }, one), cwd: ws } })) {
        const m = message as Record<string, unknown>;
        if (typeof m['session_id'] === 'string') sessionId = m['session_id'];
        if (m['type'] === 'result') results.push(m['subtype'] as string);
      }
      assert.ok(sessionId !== null);
      // What the harness does before the next step.
      await endLeftovers();
      const two = skillsForStep(collected, one.pluginDir);
      assert.equal(one.pluginDir !== null && existsSync(one.pluginDir), false);
      phase = 2;
      const step = { prompt: 'Load the alpha skill.', maxTurns: 5, resume: sessionId };
      for await (const message of query({ prompt: step.prompt, options: { ...agentOptions(task, env, new AbortController(), () => undefined, step, two), cwd: ws } })) {
        const m = message as Record<string, unknown>;
        if (m['type'] === 'result') results.push(m['subtype'] as string);
      }
    } finally {
      fake.close();
    }
    assert.deepEqual(results, ['success', 'success']);
    const requests = readFileSync(record, 'utf8')
      .split('\n')
      .filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((r) => r['kind'] === 'request' && typeof r['url'] === 'string' && r['url'].startsWith('/v1/messages') && !r['url'].includes('count_tokens'))
      .map((r) => (r['body'] ?? {}) as Record<string, unknown>);
    const later = requests.filter((b) => JSON.stringify(b['messages']).includes('Load the alpha skill.'));
    assert.ok(later.length >= 2);
    // The resumed session holds the first step's answer, and the skill's text came from the new copy.
    assert.ok(later.every((b) => JSON.stringify(b['messages']).includes(marker)));
    assert.ok(later.some((b) => JSON.stringify(b['messages']).includes(SKILL_BODY)));
    assert.deepEqual([...new Set(requests.map((b) => b['model']))], [MODEL]);
    assert.equal(new Set(requests.map((b) => JSON.stringify(b['system']))).size, 1);
  });
});
