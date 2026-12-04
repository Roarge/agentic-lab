// Git as the runner runs it: only in repositories the runner created and no
// agent has written to, with an environment built from scratch, no system or
// global configuration, hooks off and only http(s) as a transport. A
// credential reaches git through GIT_CONFIG_* variables of that one process.

import { execFile, spawn } from 'node:child_process';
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
    /** The signal that ended git, when the runner did not send it. */
    readonly signal?: string,
    /** What git wrote to its standard error, the last 800 bytes of it at most. */
    readonly stderr = '',
  ) {
    super(message);
  }
}

/** The git command among the arguments, after any -c settings, for messages. */
function commandOf(args: readonly string[]): string {
  return args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '-c') ?? '';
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
  /** With BOUNDED_SETTINGS and BOUNDED_ENV, as the merge and the check of a settling run ask for. */
  bounded?: boolean;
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
 * Settings that bound what git holds beside what it reads, however a fetch
 * stored the objects: at most 1 MiB of delta bases kept for reuse, and at
 * most 8 MiB of pack files mapped, in windows of 1 MiB. A version stored as
 * a delta against a larger one is read by building the larger one first,
 * which git would otherwise keep, and a pack holding a long history would
 * otherwise be mapped whole.
 */
export const BOUNDED_SETTINGS = ['core.deltaBaseCacheLimit=1m', 'core.packedGitLimit=8m', 'core.packedGitWindowSize=1m'];

/**
 * Has the C library give back to the system every buffer of 128 KiB or more
 * that git frees, such as the larger version a delta was applied to, rather
 * than keep the space for reuse, where small buffers made since could hold
 * it.
 */
export const BOUNDED_ENV: Readonly<Record<string, string>> = { GLIBC_TUNABLES: 'glibc.malloc.mmap_threshold=131072' };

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

export function gitEnv(options: Pick<GitOptions, 'env' | 'auth' | 'bounded'>): Record<string, string> {
  const env: Record<string, string> = {
    PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
    HOME: '/nonexistent',
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    ...(options.bounded === true ? BOUNDED_ENV : {}),
    ...options.env,
  };
  if (options.auth !== undefined) {
    env['GIT_CONFIG_COUNT'] = '1';
    env['GIT_CONFIG_KEY_0'] = `http.${options.auth.urlBase}/.extraheader`;
    env['GIT_CONFIG_VALUE_0'] = basicAuthHeader(options.auth.token);
  }
  return env;
}

/**
 * The program the runner starts as git. Only tests change it, to put in a
 * stand-in that fails as git can fail on what a repository holds, whatever
 * the version of git on the machine.
 */
export const gitProgram = { file: 'git' };

function settingsFor(options: Pick<GitOptions, 'bounded'>): readonly string[] {
  return options.bounded === true ? [...SAFE_SETTINGS, ...BOUNDED_SETTINGS] : SAFE_SETTINGS;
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
  const full = [...settingsFor(options).flatMap((s) => ['-c', s]), ...args];
  return new Promise((resolve, reject) => {
    const child = execFile(
      gitProgram.file,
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
        const signal = reason === undefined && typeof err.signal === 'string' ? err.signal : undefined;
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
        reject(new GitError(`git ${commandOf(args)} failed${detail === '' ? '' : `: ${detail}`}`, code, reason, signal, detail));
      },
    );
    if (options.input !== undefined) child.stdin?.end(options.input);
    else child.stdin?.end();
  });
}

/**
 * The time left before a deadline, given as milliseconds since the epoch, for
 * one git command among several that share it. Throws the GitError of a git
 * command that ran out of time once none is left.
 */
export function timeLeft(deadline: number, now: () => number = Date.now): number {
  const left = deadline - now();
  if (left <= 0) throw new GitError('the time limit passed before git was run', null, 'timeout');
  return left;
}

/**
 * Runs git and hands each NUL-ended field of its output to onField as it
 * arrives, so that a long listing is never held whole in memory. A field
 * longer than maxField, by default 1 MiB, ends git with a GitError whose
 * reason is output, and one past timeoutMs with reason timeout. An error
 * that onField throws ends git and is passed on.
 */
export function gitFields(args: string[], options: Omit<GitOptions, 'auth' | 'maxBuffer'> & { maxField?: number }, onField: (field: Buffer) => void): Promise<void> {
  const full = [...settingsFor(options).flatMap((s) => ['-c', s]), ...args];
  const maxField = options.maxField ?? 1024 * 1024;
  return new Promise((resolve, reject) => {
    const child = spawn(gitProgram.file, full, { cwd: options.cwd, env: gitEnv(options), stdio: ['pipe', 'pipe', 'pipe'] });
    let carry = Buffer.alloc(0);
    let stderr = '';
    let reason: 'timeout' | 'output' | undefined;
    let thrown: { err: unknown } | undefined;
    let done = false;
    const finish = (err?: unknown): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (err === undefined) resolve();
      else reject(err instanceof Error ? err : new Error('git could not be read'));
    };
    const stop = (why: 'timeout' | 'output' | undefined, err?: unknown): void => {
      reason ??= why;
      if (err !== undefined) thrown ??= { err };
      child.kill('SIGKILL');
    };
    const timer = setTimeout(() => {
      stop('timeout');
    }, options.timeoutMs ?? 300_000);
    child.stdout.on('data', (chunk: Buffer) => {
      if (reason !== undefined || thrown !== undefined) return;
      const data = carry.length === 0 ? chunk : Buffer.concat([carry, chunk]);
      let start = 0;
      try {
        for (let nul = data.indexOf(0, start); nul !== -1; nul = data.indexOf(0, start)) {
          if (nul - start > maxField) {
            stop('output');
            return;
          }
          onField(data.subarray(start, nul));
          start = nul + 1;
        }
      } catch (err) {
        stop(undefined, err);
        return;
      }
      // A copy, so that the chunk it came from can be freed.
      carry = Buffer.from(data.subarray(start));
      if (carry.length > maxField) stop('output');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-800);
    });
    child.on('error', (err) => {
      finish(err);
    });
    child.on('close', (code, signal) => {
      if (thrown !== undefined) return finish(thrown.err);
      if (reason !== undefined) return finish(new GitError(`git ${commandOf(args)} failed`, code, reason));
      if (code !== 0) return finish(new GitError(`git ${commandOf(args)} failed${stderr.trim() === '' ? '' : `: ${stderr.trim()}`}`, code, undefined, signal ?? undefined, stderr.trim()));
      try {
        if (carry.length > 0) onField(carry);
      } catch (err) {
        return finish(err);
      }
      finish();
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input);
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
