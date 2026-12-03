// Git as the runner runs it: only in repositories the runner created and no
// agent has written to, with an environment built from scratch, no system or
// global configuration, hooks off and only http(s) as a transport. A
// credential reaches git through GIT_CONFIG_* variables of that one process.

import { execFile } from 'node:child_process';

import type { Secret } from './secret.js';

export class GitError extends Error {
  override name = 'GitError';
  constructor(
    message: string,
    readonly code: number | null,
  ) {
    super(message);
  }
}

export interface GitOptions {
  cwd: string;
  /** Extra environment, such as author and committer. */
  env?: Record<string, string>;
  /** Credential for an http remote, sent as an Authorization header to urlBase only. */
  auth?: { token: Secret; urlBase: string };
  input?: string | Buffer;
  maxBuffer?: number;
  timeoutMs?: number;
}

// Settings on every call. Repository settings cannot turn these back on,
// because command-line settings win over the repository's own file.
export const SAFE_SETTINGS = [
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.untrackedCache=false',
  'core.sshCommand=false',
  'core.pager=cat',
  'credential.helper=',
  'protocol.allow=never',
  'protocol.https.allow=always',
  'protocol.http.allow=always',
  'submodule.recurse=false',
  'commit.gpgSign=false',
  'tag.gpgSign=false',
  'gc.auto=0',
  'maintenance.auto=false',
  'advice.detachedHead=false',
  'init.defaultBranch=main',
];

export function basicAuthHeader(token: Secret): string {
  return `Authorization: Basic ${Buffer.from(`x-access-token:${token.reveal()}`).toString('base64')}`;
}

export function gitEnv(options: Pick<GitOptions, 'env' | 'auth'>): Record<string, string> {
  const env: Record<string, string> = {
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: '/nonexistent',
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    ...options.env,
  };
  if (options.auth !== undefined) {
    env['GIT_CONFIG_COUNT'] = '1';
    env['GIT_CONFIG_KEY_0'] = `http.${options.auth.urlBase}/.extraheader`;
    env['GIT_CONFIG_VALUE_0'] = basicAuthHeader(options.auth.token);
  }
  return env;
}

export function git(args: string[], options: GitOptions): Promise<string> {
  return gitBuffer(args, options).then((b) => b.toString('utf8'));
}

export function gitBuffer(args: string[], options: GitOptions): Promise<Buffer> {
  const full = [...SAFE_SETTINGS.flatMap((s) => ['-c', s]), ...args];
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      full,
      {
        cwd: options.cwd,
        env: gitEnv(options),
        encoding: 'buffer',
        maxBuffer: options.maxBuffer ?? 64 * 1024 * 1024,
        timeout: options.timeoutMs ?? 300_000,
      },
      (err, stdout, stderr) => {
        if (err === null) {
          resolve(stdout);
          return;
        }
        // stderr can name paths and refs. It never holds the header, which
        // git does not print, but it is redacted anyway before it leaves.
        let detail = stderr.toString('utf8').trim().slice(-800);
        if (options.auth !== undefined) {
          const b64 = Buffer.from(`x-access-token:${options.auth.token.reveal()}`).toString('base64');
          detail = options.auth.token.redact(detail, b64);
        }
        const code = typeof err.code === 'number' ? err.code : null;
        reject(new GitError(`git ${args[0] ?? ''} failed${detail === '' ? '' : `: ${detail}`}`, code));
      },
    );
    if (options.input !== undefined) child.stdin?.end(options.input);
    else child.stdin?.end();
  });
}

export const SHA = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;
