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
  assistantText,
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
import { parseTask, type Task } from './task.js';

export const TASK_FILE = '/task/task.json';
export const WORKSPACE = '/workspace';
export const OUT_DIR = '/out';

// The tools the agent has: read, edit, write, search and the shell.
export const AGENT_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'Bash'];
// Named again as deny rules, so that no setting can bring them back.
export const DENIED_TOOLS = ['WebFetch', 'WebSearch', 'Agent', 'NotebookEdit', 'Skill', 'Workflow'];
export const SETTING_SOURCES: [] = [];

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
} as const;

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

export function agentOptions(task: Task, env: Record<string, string>, abort: AbortController, stderr: (s: string) => void): Options {
  const options: Options = {
    cwd: WORKSPACE,
    model: task.model,
    systemPrompt: task.system_prompt,
    maxTurns: task.max_turns,
    env,
    settingSources: SETTING_SOURCES,
    settings: INLINE_SETTINGS,
    strictMcpConfig: true,
    mcpServers: {},
    plugins: [],
    skills: [],
    tools: AGENT_TOOLS,
    allowedTools: AGENT_TOOLS,
    disallowedTools: DENIED_TOOLS,
    permissionMode: 'dontAsk',
    // The prompt is delivered as written: no @path expansion and no slash commands.
    verbatimPrompts: true,
    persistSession: false,
    // Given for every model, so that no run gets the SDK's per-model default.
    effort: task.effort,
    abortController: abort,
    stderr,
  };
  return options;
}

export function appliedFor(task: Task, env: Record<string, string>): Applied {
  return {
    model: task.model,
    effort: task.effort,
    max_output_tokens: task.max_output_tokens,
    max_turns: task.max_turns,
    disable_experimental_betas: task.disable_experimental_betas,
    permission_mode: 'dontAsk',
    tools: [...AGENT_TOOLS],
    allowed_tools: [...AGENT_TOOLS],
    denied_tools: [...DENIED_TOOLS],
    setting_sources: [...SETTING_SOURCES],
    inline_settings: INLINE_SETTINGS,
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
    applied = appliedFor(task, env);
    progress('start', {
      model: task.model,
      max_turns: task.max_turns,
      effort: task.effort,
      max_output_tokens: task.max_output_tokens,
      disable_experimental_betas: task.disable_experimental_betas,
    });

    const stderr = (chunk: string): void => {
      stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL);
    };
    let assistantMessages = 0;
    for await (const message of query({ prompt: task.prompt, options: agentOptions(task, env, abort, stderr) })) {
      appendFileSync(transcript, `${JSON.stringify(message)}\n`);
      const seenInit = readInit(message);
      if (seenInit !== null) {
        init = seenInit;
        progress('init', {
          claude_code_version: init.claude_code_version,
          model: init.model,
          permission_mode: init.permission_mode,
          tools: init.tools,
          mcp_servers: init.mcp_servers?.length ?? null,
          skills: init.skills?.length ?? null,
          slash_commands: init.slash_commands?.length ?? null,
        });
        continue;
      }
      const seenResult = readResult(message);
      if (seenResult !== null) {
        result = seenResult;
        progress('result', { subtype: result.subtype, turns: result.num_turns, cost_usd_estimate: result.total_cost_usd });
        continue;
      }
      if (message.type === 'assistant') {
        finalMessage = assistantText(message) ?? finalMessage;
        assistantMessages += 1;
        progress('assistant', { n: assistantMessages, tool_uses: toolNames(message) });
      }
    }
  } catch (err) {
    // After an error result (out of turns, for one) the SDK also throws,
    // with that result's message. The result message is then the outcome.
    const echoOfResult = result !== null && result.is_error && error === null;
    if (!echoOfResult) error ??= err instanceof Error ? `${err.name}: ${err.message}` : 'unknown failure';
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
