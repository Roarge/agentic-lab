// Git as the runner runs it: only in repositories the runner created and no
// agent has written to, with an environment built from scratch, no system or
// global configuration, hooks off and only http(s) as a transport. A
// credential reaches git through GIT_CONFIG_* variables of that one process.

import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Secret } from './secret.js';

export class GitError extends Error {
  override name = 'GitError';
  constructor(
    message: string,
    readonly code: number | null,
    /** timeout when git ran past timeoutMs, output when it wrote more than maxBuffer. Both kill it. */
    readonly reason?: 'timeout' | 'output',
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

/**
 * An identity for git commands that record one without making a commit,
 * such as git am --abort, which writes a reflog entry and fails without
 * one. The reflogs of the clean clone are emptied after every apply.
 */
export const HOUSEKEEPING_IDENTITY: Readonly<Record<string, string>> = {
  GIT_COMMITTER_NAME: 'runner',
  GIT_COMMITTER_EMAIL: 'runner@example.invalid',
  GIT_AUTHOR_NAME: 'runner',
  GIT_AUTHOR_EMAIL: 'runner@example.invalid',
};

/** Aborts a git am that is in progress, and does nothing when none is. */
export async function abortAm(repo: string): Promise<void> {
  await git(['am', '--abort'], { cwd: repo, env: { ...HOUSEKEEPING_IDENTITY } }).catch(() => undefined);
}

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
  return gitStatus(args, options, [0]).then((r) => r.stdout);
}

/**
 * Runs git and resolves with its exit status and output when the status is
 * one of accept, as for git merge-tree, which exits with 1 when the merge has
 * conflicts. Any other status rejects with a GitError.
 */
export function gitStatus(args: string[], options: GitOptions, accept: readonly number[]): Promise<{ code: number; stdout: Buffer }> {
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
          resolve({ code: 0, stdout });
          return;
        }
        const code = typeof err.code === 'number' ? err.code : null;
        const reason = err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'output' : err.killed ? 'timeout' : undefined;
        if (code !== null && reason === undefined && accept.includes(code)) {
          resolve({ code, stdout });
          return;
        }
        // stderr can name paths and refs. It never holds the header, which
        // git does not print, but it is redacted anyway before it leaves.
        let detail = stderr.toString('utf8').trim().slice(-800);
        if (options.auth !== undefined) {
          const b64 = Buffer.from(`x-access-token:${options.auth.token.reveal()}`).toString('base64');
          detail = options.auth.token.redact(detail, b64);
        }
        reject(new GitError(`git ${args[0] ?? ''} failed${detail === '' ? '' : `: ${detail}`}`, code, reason));
      },
    );
    if (options.input !== undefined) child.stdin?.end(options.input);
    else child.stdin?.end();
  });
}

export const SHA = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;

/**
 * The attributes the runner writes to $GIT_DIR/info/attributes of the clean
 * clone and of every clone it makes. That file takes precedence over every
 * .gitattributes in the tree, an agent's included, and !attr sets an
 * attribute back to unspecified, so none of the attributes git itself acts
 * on can change what the runner counts, detects, serves or checks out: a
 * file is binary when its bytes say so, line endings and encodings are
 * left as the blobs hold them, and no ident or filter runs. A macro defined
 * in the tree expands into these same attributes and is reset with them.
 */
export const ATTRIBUTE_RESET =
  '* !text !eol !crlf !working-tree-encoding !ident !filter !diff !merge !conflict-marker-size !whitespace !delta !encoding !export-ignore !export-subst\n';

/** Writes ATTRIBUTE_RESET into a non-bare repository the runner made. */
export async function resetAttributes(repo: string): Promise<void> {
  const info = path.join(repo, '.git', 'info');
  await fs.mkdir(info, { recursive: true });
  await fs.writeFile(path.join(info, 'attributes'), ATTRIBUTE_RESET, { mode: 0o644 });
}

/**
 * Clones a repository on this machine through the file:// transport. A
 * plain path would copy the whole object directory, objects that no ref
 * reaches included, such as an earlier agent's commits. Through the
 * transport only what the source's refs reach travels.
 */
export async function cloneReachable(source: string, dest: string): Promise<void> {
  await git(['-c', 'protocol.file.allow=always', 'clone', '-q', '--no-checkout', '--', pathToFileURL(source).href, dest], { cwd: path.dirname(dest) });
  // Before anything is checked out, so the copy holds the bytes of the blobs.
  await resetAttributes(dest);
}

/**
 * Empties the reflogs and removes loose objects that no ref reaches. Run in
 * the clean clone after every apply, so the agent's own commits and any file
 * it added and removed again are gone from it. gc.auto is off, so what git am
 * wrote stays loose and prune reaches it.
 */
export async function dropUnreachable(repo: string): Promise<void> {
  await git(['reflog', 'expire', '--expire=now', '--expire-unreachable=now', '--all'], { cwd: repo });
  await git(['prune', '--expire=now'], { cwd: repo });
}

/**
 * git's own lines for a remote that refused the credential, as git 2.39 and
 * 2.43 print them. With prompts off, a 401 makes git ask for a user name and
 * fail with the first. The other two are what git prints when it had a
 * credential to send and the remote refused it, and when it gives up on a
 * 401 at once. Only lines that git writes itself count, those that start
 * with fatal: or error:, never a remote: line, whose text the remote
 * chooses. A 403, a missing repository and a server fault match none.
 */
const AUTH_REFUSAL = [
  /^(fatal|error): could not read (Username|Password) for '[^'\n]*': terminal prompts disabled$/m,
  /^(fatal|error): Authentication failed for '[^'\n]*'$/m,
  /^(fatal|error): unable to access '[^'\n]*': The requested URL returned error: 401$/m,
];

/** True when a git command failed because the remote refused the token. */
export function isAuthRefusal(err: unknown): boolean {
  if (!(err instanceof GitError)) return false;
  // The message starts with "git <command> failed: " and then git's stderr.
  const stderr = err.message.replace(/^git \S* failed: /, '');
  return AUTH_REFUSAL.some((re) => re.test(stderr));
}
