// The environment the agent process gets. It is built from scratch and the
// harness's own environment is not passed on, so nothing reaches the agent
// that is not listed here.

import type { Task } from './task.js';

export const AGENT_HOME = '/home/agent';
export const AGENT_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin';

// Switches that stop traffic other than model calls, and text the client
// would add to the prompt. Each is documented at
// https://code.claude.com/docs/en/env-vars
export const QUIET_SWITCHES: Readonly<Record<string, string>> = {
  // Auto-updates, telemetry, error reporting, feedback, release notes and
  // feature-flag fetching.
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  // Named on their own as well, so that a change to what the switch above
  // covers does not turn them back on.
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  DISABLE_AUTOUPDATER: '1',
  // Leaves out the block that opens the system prompt with the client
  // version and a fingerprint. Any upstream but api.anthropic.com receives
  // it as prompt text.
  CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
  // npm, which the agent uses to run the repository's scripts, would
  // otherwise look for updates and audit and funding notices.
  npm_config_update_notifier: 'false',
  npm_config_audit: 'false',
  npm_config_fund: 'false',
};

// Every model alias and every background or helper model resolves to the
// one model of the run, because the proxy refuses any other.
export const MODEL_VARIABLES = [
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'CLAUDE_CODE_SUBAGENT_MODEL',
] as const;

export class EnvError extends Error {
  override name = 'EnvError';
}

/**
 * Builds the agent's environment. `source` is the harness's own environment,
 * read only for the proxy URL and the placeholder key.
 */
export function agentEnv(task: Task, source: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const baseUrl = source['ANTHROPIC_BASE_URL'];
  if (baseUrl === undefined || baseUrl === '') throw new EnvError('ANTHROPIC_BASE_URL must be set');
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new EnvError('ANTHROPIC_BASE_URL is not a URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new EnvError('ANTHROPIC_BASE_URL must be http or https');
  const key = source['ANTHROPIC_API_KEY'];
  if (key === undefined || key === '') throw new EnvError('ANTHROPIC_API_KEY must be set to the placeholder');

  const env: Record<string, string> = {
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_API_KEY: key,
    HOME: AGENT_HOME,
    PATH: AGENT_PATH,
    GIT_AUTHOR_NAME: task.git_author.name,
    GIT_AUTHOR_EMAIL: task.git_author.email,
    GIT_COMMITTER_NAME: task.git_author.name,
    GIT_COMMITTER_EMAIL: task.git_author.email,
    ...QUIET_SWITCHES,
  };
  for (const name of MODEL_VARIABLES) env[name] = task.model;
  // The output limit is set for every model, so that no run gets the SDK's
  // per-model default.
  env['CLAUDE_CODE_MAX_OUTPUT_TOKENS'] = String(task.max_output_tokens);
  // Any non-empty value switches the betas off, so the variable is left out
  // when they stay on.
  if (task.disable_experimental_betas) env['CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS'] = '1';
  return env;
}
