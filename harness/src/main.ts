// Entry point of the writer container. It reads the task, runs one agent
// in /workspace through the Agent SDK, and records what happened in /out.
// It prints one line of JSON per event to stdout, and never the task text
// or the content of a file.

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { query, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';

import { agentEnv } from './env.js';
import {
  buildResult,
  exitCodeFor,
  readInit,
  readResult,
  recordedEnvironment,
  writeResult,
  type Applied,
  type InitReport,
  type ResultReport,
} from './result.js';
import { converse, type Step } from './session.js';
import { endLeftovers, initAtOne, listProcesses, standing } from './processes.js';
import { PLUGIN_NAME, collectSkills, freshPlugin, pluginMatches, removePlugin, type SkillsCollected, type SkillsPrepared } from './skills.js';
import { parseTask, TASK_TOOLS, type Task } from './task.js';

export const TASK_DIR = '/task';
export const TASK_FILE = '/task/task.json';
export const WORKSPACE = '/workspace';
export const OUT_DIR = '/out';

// The tools the agent has: read, edit, write, search, the shell, and the
// Skill tool for the skills of the workspace (see skills.ts).
export const AGENT_TOOLS: string[] = [...TASK_TOOLS];
// Named again as deny rules, so that no setting can bring them back.
export const DENIED_TOOLS = ['WebFetch', 'WebSearch', 'Agent', 'NotebookEdit', 'Workflow'];
export const SETTING_SOURCES: [] = [];

/** The tools refused to a task: the deny list, and each tool of AGENT_TOOLS the task does not give. */
export function deniedFor(task: Task): string[] {
  return [...DENIED_TOOLS, ...AGENT_TOOLS.filter((t) => !task.tools.includes(t))];
}

/** Whether an init message reports a tool of AGENT_TOOLS that the task does not give. */
export function toolsWider(reported: readonly string[] | null | undefined, task: Task): boolean {
  return (reported ?? []).some((t) => AGENT_TOOLS.includes(t) && !task.tools.includes(t));
}

// Passed inline as flag settings. No settings file is read.
export const INLINE_SETTINGS = {
  // Without this the SDK tells the agent, in a reminder before the task, to
  // end each commit message with a Co-Authored-By line naming a Claude model.
  attribution: false,
  // The bundled skills and these built-in plugins are reported as loaded by
  // the init message even with settingSources [] and skills [].
  disableBundledSkills: true,
  enabledPlugins: {
    'cc-plugin-agents-md@builtin': false,
    'cc-plugin-privacy@builtin': false,
    'cc-plugin-plugin-authoring@builtin': false,
    'cc-plugin-verbs@builtin': false,
  },
  disableAllHooks: true,
  // A skill's !`command` would otherwise run as the skill is loaded, with no
  // tool call the agent made.
  disableSkillShellExecution: true,
} as const;

/** No skills: the options a run gets when the workspace has none. */
export const NO_SKILLS: SkillsPrepared = { pluginDir: null, names: [], refused: [], sha256: null };

const STDERR_TAIL = 4000;

function progress(event: string, fields: Record<string, unknown> = {}): void {
  process.stdout.write(`${JSON.stringify({ event, time: new Date().toISOString(), ...fields })}\n`);
}

function sdkVersion(): string | null {
  try {
    const entry = fileURLToPath(import.meta.resolve('@anthropic-ai/claude-agent-sdk'));
    const pkg = JSON.parse(readFileSync(path.join(path.dirname(entry), 'package.json'), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

export function agentOptions(
  task: Task,
  env: Record<string, string>,
  abort: AbortController,
  stderr: (s: string) => void,
  step?: Step,
  skills: SkillsPrepared = NO_SKILLS,
): Options {
  const options: Options = {
    cwd: WORKSPACE,
    model: task.model,
    systemPrompt: task.system_prompt,
    // A step that asks again gets only the turns the task has left.
    maxTurns: step?.maxTurns ?? task.max_turns,
    env,
    settingSources: SETTING_SOURCES,
    settings: INLINE_SETTINGS,
    strictMcpConfig: true,
    mcpServers: {},
    // The one plugin is the harness's copy of the workspace's skills, written
    // anew for this step. The SDK loads every skill a plugin holds whatever
    // this option names, so the copy itself is what limits the skills, and the
    // run stops when the init message reports others (pluginSkillsDiffer).
    plugins: skills.pluginDir === null ? [] : [{ type: 'local', path: skills.pluginDir, skipMcpDiscovery: true }],
    skills: skills.names.map((name) => `${PLUGIN_NAME}:${name}`),
    tools: [...task.tools],
    allowedTools: [...task.tools],
    disallowedTools: deniedFor(task),
    permissionMode: 'dontAsk',
    // The prompt is delivered as written: no @path expansion and no slash commands.
    verbatimPrompts: true,
    // Kept, in the agent's own temporary home, only when the session may be
    // resumed to ask for its answer again (D-074).
    persistSession: task.answer_tries > 0,
    // Given for every model, so that no run gets the SDK's per-model default.
    effort: task.effort,
    abortController: abort,
    stderr,
  };
  if (step?.resume !== undefined && step.resume !== null) options.resume = step.resume;
  return options;
}

/** The plugin's skills an init message reports, as names without the plugin's prefix, sorted. */
export function pluginSkillsSeen(reported: readonly string[] | null | undefined): string[] {
  const prefix = `${PLUGIN_NAME}:`;
  return (reported ?? []).filter((s) => s.startsWith(prefix)).map((s) => s.slice(prefix.length)).sort();
}

/** Whether an init message reports another set of the plugin's skills than the one copied. */
export function pluginSkillsDiffer(reported: readonly string[] | null | undefined, names: readonly string[]): boolean {
  const seen = pluginSkillsSeen(reported);
  const want = [...names].sort();
  return seen.length !== want.length || seen.some((s, i) => s !== want[i]);
}

/**
 * The skills for one step: a new copy of the plugin, read back before it is
 * handed over, and the previous copy removed. The agent can change a copy
 * while it works, and each step starts the SDK again, which reads the plugin
 * again, so no step reads a copy an earlier step could have changed.
 */
export function skillsForStep(collected: SkillsCollected, previous: string | null): SkillsPrepared {
  if (previous !== null) removePlugin(path.dirname(previous));
  return { pluginDir: freshPlugin(collected), names: collected.names, refused: collected.refused, sha256: collected.sha256 };
}

/**
 * Whether the commands the SDK reports at start differ from the copy in the
 * plugin's skills: another name, or another description for one of them. The
 * SDK reports no more of a skill than these, so a change to a skill's text
 * shows only in the read-back of the folder.
 */
export function pluginCommandsDiffer(commands: readonly { name: string; description: string }[], collected: SkillsCollected): boolean {
  const prefix = `${PLUGIN_NAME}:`;
  const seen = commands.filter((c) => c.name.startsWith(prefix));
  if (pluginSkillsDiffer(seen.map((c) => c.name), collected.names)) return true;
  // The SDK puts the plugin's name in parentheses before a plugin skill's description.
  return seen.some((c) => {
    const want = collected.descriptions[c.name.slice(prefix.length)];
    return want === undefined || (c.description !== want && c.description !== `(${PLUGIN_NAME}) ${want}`);
  });
}

export function appliedFor(task: Task, env: Record<string, string>, skills: SkillsPrepared = NO_SKILLS): Applied {
  return {
    model: task.model,
    effort: task.effort,
    max_output_tokens: task.max_output_tokens,
    max_turns: task.max_turns,
    disable_experimental_betas: task.disable_experimental_betas,
    permission_mode: 'dontAsk',
    tools: [...task.tools],
    allowed_tools: [...task.tools],
    denied_tools: deniedFor(task),
    setting_sources: [...SETTING_SOURCES],
    inline_settings: INLINE_SETTINGS,
    skills: { plugin: PLUGIN_NAME, names: [...skills.names], refused: skills.refused.map((r) => ({ ...r })), sha256: skills.sha256 },
    environment: recordedEnvironment(env),
  };
}

function toolNames(message: SDKMessage): string[] {
  if (message.type !== 'assistant') return [];
  const content: unknown = message.message.content;
  if (!Array.isArray(content)) return [];
  const names: string[] = [];
  for (const block of content as unknown[]) {
    if (typeof block === 'object' && block !== null && (block as { type?: unknown }).type === 'tool_use') {
      const name = (block as { name?: unknown }).name;
      if (typeof name === 'string') names.push(name);
    }
  }
  return names;
}

export async function run(): Promise<number> {
  const started = new Date();
  let task: Task | null = null;
  let applied: Applied | null = null;
  let init: InitReport | null = null;
  let result: ResultReport | null = null;
  let error: string | null = null;
  let finalMessage: string | null = null;
  let stderrTail = '';
  const abort = new AbortController();
  const transcript = path.join(OUT_DIR, 'transcript.jsonl');

  const onSignal = (signal: string): void => {
    error = `stopped by ${signal}`;
    progress('signal', { signal });
    abort.abort();
  };
  process.once('SIGTERM', () => {
    onSignal('SIGTERM');
  });
  process.once('SIGINT', () => {
    onSignal('SIGINT');
  });

  try {
    writeFileSync(transcript, '', { mode: 0o644 });
    task = parseTask(readFileSync(TASK_FILE, 'utf8'));
    const env = agentEnv(task, process.env);
    // Read before the agent starts, so the skills are those of the commit the
    // run began at. Each step gets its own copy of them (skillsForStep).
    const collected = collectSkills(task.skills_root);
    const skills: SkillsPrepared = { pluginDir: null, names: collected.names, refused: collected.refused, sha256: collected.sha256 };
    let pluginDir: string | null = null;
    // Only as PID 1 of its container, or as the one child of an init there, does
    // the harness see every process the agent may leave and must end before a step.
    if (collected.names.length > 0 && standing(listProcesses(), process.pid, initAtOne()) === 'none') {
      throw new Error('the harness is neither PID 1 of its container nor the one child of an init there, so it cannot end what the agent leaves running, and the skills are not loaded');
    }
    applied = appliedFor(task, env, skills);
    progress('start', {
      model: task.model,
      max_turns: task.max_turns,
      effort: task.effort,
      max_output_tokens: task.max_output_tokens,
      disable_experimental_betas: task.disable_experimental_betas,
      skills: skills.names,
      skills_refused: skills.refused.length,
    });

    const stderr = (chunk: string): void => {
      stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL);
    };
    const current = task;
    let assistantMessages = 0;
    const session = await converse({
      task: current,
      ask: async function* (step) {
        // Nothing the agent started in an earlier step may run beside this
        // one, or it could change the new copy of the skills after its check.
        const ended = await endLeftovers();
        if (ended.length > 0) progress('processes_ended', { count: ended.length });
        const forStep = skillsForStep(collected, pluginDir);
        pluginDir = forStep.pluginDir;
        const q = query({ prompt: step.prompt, options: agentOptions(current, env, abort, stderr, step, forStep) });
        if (collected.names.length > 0) {
          q.initializationResult()
            .then((init) => {
              if (pluginCommandsDiffer(init.commands, collected)) {
                error ??= 'the agent was offered other skills than the harness copied';
                progress('skills_differ', { from: 'commands' });
                abort.abort();
              }
            })
            .catch(() => undefined);
        }
        yield* q;
      },
      onMessage: (message) => {
        appendFileSync(transcript, `${JSON.stringify(message)}\n`);
        const seenInit = readInit(message);
        if (seenInit !== null) {
          progress('init', {
            claude_code_version: seenInit.claude_code_version,
            model: seenInit.model,
            permission_mode: seenInit.permission_mode,
            tools: seenInit.tools,
            mcp_servers: seenInit.mcp_servers?.length ?? null,
            skills: seenInit.skills?.length ?? null,
            slash_commands: seenInit.slash_commands?.length ?? null,
          });
          // Read back once more after the SDK has read the copy. A process the
          // agent left running could have changed it in between.
          if (pluginDir !== null && !pluginMatches(collected, pluginDir)) {
            error ??= 'the copy of the skills changed while the agent started';
            progress('skills_changed', {});
            abort.abort();
          }
          if (toolsWider(seenInit.tools, current)) {
            error ??= 'the agent was offered a tool the task does not give';
            progress('tools_differ', { seen: (seenInit.tools ?? []).slice(0, 40) });
            abort.abort();
          }
          if (pluginSkillsDiffer(seenInit.skills, collected.names)) {
            error ??= 'the agent was offered other skills than the harness copied';
            progress('skills_differ', { seen: pluginSkillsSeen(seenInit.skills).slice(0, 40) });
            abort.abort();
          }
          return;
        }
        const seenResult = readResult(message);
        if (seenResult !== null) {
          progress('result', { subtype: seenResult.subtype, turns: seenResult.num_turns, cost_usd_estimate: seenResult.total_cost_usd });
          return;
        }
        if ((message as SDKMessage).type === 'assistant') {
          assistantMessages += 1;
          progress('assistant', { n: assistantMessages, tool_uses: toolNames(message as SDKMessage) });
        }
      },
      onAskAgain: (n) => {
        progress('asked_again', { n });
      },
      outDir: OUT_DIR,
      taskDir: TASK_DIR,
      stopped: () => abort.signal.aborted,
      signal: abort.signal,
    });
    init = session.init;
    result = session.result;
    finalMessage = session.finalMessage;
    if (session.error !== null) error ??= session.error;
  } catch (err) {
    error ??= err instanceof Error ? `${err.name}: ${err.message}` : 'unknown failure';
  }

  if (error !== null && stderrTail !== '') error += ` (agent process stderr, last part: ${stderrTail.trim()})`;
  const record = buildResult({
    started,
    finished: new Date(),
    model: task?.model ?? null,
    systemPrompt: task?.system_prompt ?? null,
    sdkVersion: sdkVersion(),
    settingSources: SETTING_SOURCES,
    applied,
    init,
    result,
    error,
    finalMessage,
  });
  try {
    writeResult(OUT_DIR, record);
  } catch (err) {
    progress('result_not_written', { reason: err instanceof Error ? err.message : 'unknown' });
    return 1;
  }
  progress('done', { outcome: record.outcome, turns: record.turns, error: record.error === null ? null : 'see result.json' });
  return exitCodeFor(record.outcome);
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  run()
    .then((code) => process.exit(code))
    .catch(() => process.exit(1));
}
