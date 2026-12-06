// What the harness records about a run in /out/result.json. The agent runs
// in the same container and can write the same directory, so the file is the
// agent's word. The runner keeps a few plain fields of it, marked
// result_trusted: false, and does not rely on it: the exit code and the
// proxy's usage are the authority, and commits are inspected from outside.

import { createHash } from 'node:crypto';
import { closeSync, constants, lstatSync, openSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type Outcome = 'completed' | 'max_turns' | 'error';

/** The parts of the SDK's init message that show what was loaded. */
export interface InitReport {
  claude_code_version: string | null;
  model: string | null;
  permission_mode: string | null;
  cwd: string | null;
  tools: string[] | null;
  mcp_servers: unknown[] | null;
  slash_commands: string[] | null;
  skills: string[] | null;
  plugins: unknown[] | null;
  agents: string[] | null;
  output_style: string | null;
}

/**
 * What the harness applied to shape the requests, recorded with every run
 * so that runs can be compared on it.
 */
export interface Applied {
  model: string;
  effort: string;
  max_output_tokens: number;
  max_turns: number;
  disable_experimental_betas: boolean;
  permission_mode: string;
  tools: string[];
  allowed_tools: string[];
  denied_tools: string[];
  setting_sources: string[];
  inline_settings: unknown;
  /** The skills copied from the workspace's .claude/skills into the harness's plugin, and those not taken. */
  skills: { plugin: string; names: string[]; refused: { name: string; reason: string }[]; sha256: string | null };
  /** The agent's environment with the key and the proxy URL left out. */
  environment: Record<string, string>;
}

/** The variables of the agent's environment that are not recorded by value. */
const UNRECORDED = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL']);

export function recordedEnvironment(env: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of Object.keys(env).sort()) {
    const value = env[name];
    if (value !== undefined) out[name] = UNRECORDED.has(name) ? '(set, not recorded)' : value;
  }
  return out;
}

/** The parts of the SDK's result message that are copied as reported. */
export interface ResultReport {
  subtype: string;
  is_error: boolean;
  num_turns: number | null;
  total_cost_usd: number | null;
  usage: unknown;
  model_usage: unknown;
  duration_ms: number | null;
  duration_api_ms: number | null;
  stop_reason: string | null;
  permission_denials: number | null;
  errors: string[];
}

export interface RunResult {
  outcome: Outcome;
  error: string | null;
  sdk_version: string | null;
  claude_code_version: string | null;
  model: string | null;
  model_reported: string | null;
  turns: number | null;
  cost_usd_estimate: number | null;
  usage: unknown;
  model_usage: unknown;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  system_prompt_sha256: string | null;
  /**
   * The settings sources the harness asked for. The init message does not
   * report which sources were read, so this is the request and not a
   * report. The loaded hooks, skills and servers are reported below.
   */
  setting_sources_requested: string[];
  /** What the harness applied. Null when the run stopped before the task was read. */
  applied: Applied | null;
  tools: string[] | null;
  loaded: {
    mcp_servers: unknown[] | null;
    slash_commands: string[] | null;
    skills: string[] | null;
    plugins: unknown[] | null;
    agents: string[] | null;
    output_style: string | null;
  };
  sdk_result: ResultReport | null;
  /**
   * The text of the agent's last assistant message that had any text, cut
   * to FINAL_MESSAGE_LIMIT bytes of UTF-8. The runner hands it on as the
   * writer's summary. Null when the agent wrote no text.
   */
  final_message: string | null;
  final_message_truncated: boolean;
}

/** The most bytes of UTF-8 kept of the final message. */
export const FINAL_MESSAGE_LIMIT = 20_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === 'string') ? value : null;
}

function list(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Reads the init message. Returns null for any other message. */
export function readInit(message: unknown): InitReport | null {
  if (!isRecord(message) || message['type'] !== 'system' || message['subtype'] !== 'init') return null;
  return {
    claude_code_version: str(message['claude_code_version']),
    model: str(message['model']),
    permission_mode: str(message['permissionMode']),
    cwd: str(message['cwd']),
    tools: strings(message['tools']),
    mcp_servers: list(message['mcp_servers']),
    slash_commands: strings(message['slash_commands']),
    skills: strings(message['skills']),
    plugins: list(message['plugins']),
    agents: strings(message['agents']),
    output_style: str(message['output_style']),
  };
}

/** Reads a result message. Returns null for any other message. */
export function readResult(message: unknown): ResultReport | null {
  if (!isRecord(message) || message['type'] !== 'result') return null;
  const subtype = str(message['subtype']) ?? 'unknown';
  const denials = message['permission_denials'];
  return {
    subtype,
    is_error: message['is_error'] === true,
    num_turns: num(message['num_turns']),
    total_cost_usd: num(message['total_cost_usd']),
    usage: message['usage'] ?? null,
    model_usage: message['modelUsage'] ?? null,
    duration_ms: num(message['duration_ms']),
    duration_api_ms: num(message['duration_api_ms']),
    stop_reason: str(message['stop_reason']),
    permission_denials: Array.isArray(denials) ? denials.length : null,
    errors: strings(message['errors']) ?? [],
  };
}

/**
 * The text blocks of an assistant message, joined by blank lines. Null for
 * any other message, and for an assistant message without text, such as
 * one that only calls tools.
 */
export function assistantText(message: unknown): string | null {
  if (!isRecord(message) || message['type'] !== 'assistant') return null;
  const inner = message['message'];
  if (!isRecord(inner) || !Array.isArray(inner['content'])) return null;
  const texts: string[] = [];
  for (const block of inner['content'] as unknown[]) {
    if (isRecord(block) && block['type'] === 'text' && typeof block['text'] === 'string' && block['text'].trim() !== '') texts.push(block['text']);
  }
  return texts.length === 0 ? null : texts.join('\n\n');
}

/** Cuts text to at most limit bytes of UTF-8, never inside a character. */
export function limitFinalMessage(text: string | null, limit = FINAL_MESSAGE_LIMIT): { text: string | null; truncated: boolean } {
  if (text === null) return { text: null, truncated: false };
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= limit) return { text, truncated: false };
  let end = limit;
  // Step back over continuation bytes (10xxxxxx) to the start of a character.
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return { text: bytes.subarray(0, end).toString('utf8'), truncated: true };
}

/** The outcome a result message stands for. No result at all is an error. */
export function outcomeOf(result: ResultReport | null): Outcome {
  if (result === null) return 'error';
  if (result.subtype === 'error_max_turns') return 'max_turns';
  if (result.subtype === 'success' && !result.is_error) return 'completed';
  return 'error';
}

export interface ResultInputs {
  started: Date;
  finished: Date;
  model: string | null;
  systemPrompt: string | null;
  sdkVersion: string | null;
  settingSources: string[];
  applied: Applied | null;
  init: InitReport | null;
  result: ResultReport | null;
  /** A failure seen by the harness itself, which wins over the SDK's outcome. */
  error: string | null;
  /** The text of the last assistant message that had text, not yet cut. */
  finalMessage: string | null;
}

export function buildResult(inputs: ResultInputs): RunResult {
  const { init, result } = inputs;
  let outcome = outcomeOf(result);
  let error = inputs.error;
  const final = limitFinalMessage(inputs.finalMessage);
  if (error !== null) outcome = 'error';
  else if (outcome === 'error') {
    error = result === null ? 'the run ended without a result message' : `the run ended with ${result.subtype}`;
    if (result !== null && result.errors.length > 0) error += `: ${result.errors.join('; ')}`;
  }
  return {
    outcome,
    error,
    sdk_version: inputs.sdkVersion,
    claude_code_version: init?.claude_code_version ?? null,
    model: inputs.model,
    model_reported: init?.model ?? null,
    turns: result?.num_turns ?? null,
    cost_usd_estimate: result?.total_cost_usd ?? null,
    usage: result?.usage ?? null,
    model_usage: result?.model_usage ?? null,
    started_at: inputs.started.toISOString(),
    finished_at: inputs.finished.toISOString(),
    duration_ms: inputs.finished.getTime() - inputs.started.getTime(),
    system_prompt_sha256: inputs.systemPrompt === null ? null : sha256(inputs.systemPrompt),
    setting_sources_requested: inputs.settingSources,
    applied: inputs.applied,
    tools: init?.tools ?? null,
    loaded: {
      mcp_servers: init?.mcp_servers ?? null,
      slash_commands: init?.slash_commands ?? null,
      skills: init?.skills ?? null,
      plugins: init?.plugins ?? null,
      agents: init?.agents ?? null,
      output_style: init?.output_style ?? null,
    },
    sdk_result: result,
    final_message: final.text,
    final_message_truncated: final.truncated,
  };
}

/**
 * Removes what stands at a path, without following a link: a directory with
 * what it holds, or a file or link. Nothing happens when the path is free.
 */
function clear(file: string): void {
  let stat;
  try {
    stat = lstatSync(file);
  } catch {
    return;
  }
  if (stat.isDirectory()) rmSync(file, { recursive: true, force: true });
  else unlinkSync(file);
}

/**
 * Writes result.json through a temporary file, so a reader never sees half
 * of it. The agent can write to the same directory, so whatever stands at
 * the temporary name is removed first, and the file is then created only if
 * the name is still free, which never follows a link put there meanwhile. A
 * directory at result.json is removed too, so that the rename can land.
 */
export function writeResult(outDir: string, result: RunResult): void {
  const target = path.join(outDir, 'result.json');
  const temporary = path.join(outDir, '.result.json.tmp');
  clear(temporary);
  const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  try {
    writeFileSync(fd, `${JSON.stringify(result, null, 2)}\n`);
  } finally {
    closeSync(fd);
  }
  try {
    if (lstatSync(target).isDirectory()) clear(target);
  } catch {
    // Nothing at result.json yet.
  }
  renameSync(temporary, target);
}

/** The exit code for an outcome: 0 completed, 2 out of turns, 1 anything else. */
export function exitCodeFor(outcome: Outcome): number {
  switch (outcome) {
    case 'completed':
      return 0;
    case 'max_turns':
      return 2;
    case 'error':
      return 1;
  }
}
