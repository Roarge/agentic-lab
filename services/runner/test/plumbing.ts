// Repositories built from git's objects alone, for the merge tests. Every
// tree is written with git mktree and every commit with hash-object
// --literally, so no command here sets or needs a git identity. A commit
// made this way has no author and no committer unless a test writes the
// lines itself, as a writer's fixture commit does.
//
// serveRepos puts bare repositories behind git's own http-backend in this
// process, as gitauth.test.ts does, since the runner clones only over HTTP.

import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

export const PLAIN_ENV = { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' };

/** A file's content, a file with a mode, a symlink, or a submodule's commit. */
export type Entry = string | Buffer | { data: string | Buffer; mode: '100644' | '100755' | '120000' } | { gitlink: string };
export type Files = Record<string, Entry>;

export interface Plumb {
  dir: string;
  git(args: string[], input?: string | Buffer, env?: Record<string, string>): string;
  blob(data: string | Buffer): string;
  tree(files: Files): string;
  /** A commit with no author and no committer, unless head lines are given. */
  commit(files: Files, parents?: string[], message?: string, head?: string): string;
  /** The content of a path at a commit, as bytes. */
  show(rev: string, file: string): Buffer;
}

export function plumb(dir: string, bare = false): Plumb {
  mkdirSync(dir, { recursive: true });
  const git = (args: string[], input?: string | Buffer, env: Record<string, string> = {}): string =>
    execFileSync('git', ['-c', 'core.logAllRefUpdates=false', '-c', 'init.defaultBranch=main', ...args], {
      cwd: dir,
      env: { ...PLAIN_ENV, ...env },
      input,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
    }).trim();
  git(bare ? ['init', '-q', '--bare'] : ['init', '-q']);
  const blob = (data: string | Buffer): string => git(['hash-object', '-w', '--stdin'], data);
  const tree = (files: Files): string => {
    // One level at a time: the entries of this directory, and a tree for each subdirectory.
    const here = new Map<string, Entry>();
    const below = new Map<string, Files>();
    for (const [p, e] of Object.entries(files)) {
      const slash = p.indexOf('/');
      if (slash === -1) here.set(p, e);
      else {
        const head = p.slice(0, slash);
        const sub = below.get(head) ?? {};
        sub[p.slice(slash + 1)] = e;
        below.set(head, sub);
      }
    }
    const lines: string[] = [];
    for (const [name, e] of here) {
      if (typeof e === 'object' && !Buffer.isBuffer(e) && 'gitlink' in e) lines.push(`160000 commit ${e.gitlink}\t${name}`);
      else if (typeof e === 'object' && !Buffer.isBuffer(e)) lines.push(`${e.mode} blob ${blob(e.data)}\t${name}`);
      else lines.push(`100644 blob ${blob(e)}\t${name}`);
    }
    for (const [name, sub] of below) lines.push(`040000 tree ${tree(sub)}\t${name}`);
    return git(['mktree'], lines.length === 0 ? '' : `${lines.join('\n')}\n`);
  };
  const commit = (files: Files, parents: string[] = [], message = 'A change', head = ''): string =>
    git(['hash-object', '-t', 'commit', '-w', '--stdin', '--literally'], `tree ${tree(files)}\n${parents.map((p) => `parent ${p}\n`).join('')}${head}\n${message}\n`);
  const show = (rev: string, file: string): Buffer =>
    execFileSync('git', ['cat-file', 'blob', `${rev}:${file}`], { cwd: dir, env: PLAIN_ENV, maxBuffer: 64 * 1024 * 1024 });
  return { dir, git, blob, tree, commit, show };
}

/**
 * A tree of files at the top level whose names are given as bytes, for paths
 * that are not UTF-8, which the keys of Files cannot hold.
 */
export function byteTree(p: Plumb, entries: readonly (readonly [Buffer | string, string | Buffer])[]): string {
  const lines = entries.map(([name, data]) => Buffer.concat([Buffer.from(`100644 blob ${p.blob(data)}\t`), Buffer.isBuffer(name) ? name : Buffer.from(name), Buffer.from([0])]));
  return execFileSync('git', ['mktree', '-z'], { cwd: p.dir, env: PLAIN_ENV, input: Buffer.concat(lines) })
    .toString()
    .trim();
}

/** A commit of a tree, with no author and no committer. */
export function commitOf(p: Plumb, tree: string, parents: readonly string[], message: string): string {
  return p.git(['hash-object', '-t', 'commit', '-w', '--stdin', '--literally'], `tree ${tree}\n${parents.map((x) => `parent ${x}\n`).join('')}\n${message}\n`);
}

/** Serves every bare repository under root at baseUrl/<owner>/<name>.git, for reading and for pushing. */
export async function serveRepos(root: string): Promise<{ baseUrl: string; close(): void }> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://git');
    const child = spawn('git', ['http-backend'], {
      env: {
        ...PLAIN_ENV,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        // With a user, http-backend takes pushes as well.
        REMOTE_USER: 'test',
        REQUEST_METHOD: req.method ?? 'GET',
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
        GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
      },
    });
    req.pipe(child.stdin);
    let head = Buffer.alloc(0);
    let headerDone = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (headerDone) {
        res.write(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end === -1) return;
      headerDone = true;
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of head.subarray(0, end).toString('latin1').split('\r\n')) {
        const i = line.indexOf(':');
        if (i === -1) continue;
        const name = line.slice(0, i).trim().toLowerCase();
        const value = line.slice(i + 1).trim();
        if (name === 'status') status = Number(value.split(' ')[0]);
        else headers[name] = value;
      }
      res.writeHead(status, headers);
      res.write(head.subarray(end + 4));
    });
    child.stdout.on('end', () => {
      if (!headerDone) res.writeHead(500);
      res.end();
    });
    child.stderr.resume();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    baseUrl: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    close: () => server.close(),
  };
}

/**
 * A bare repository at root/owner/<name>.git whose branch main is the
 * default branch's head and whose other branches are as given. HEAD names
 * main unless headRef says otherwise.
 */
export function remoteRepo(root: string, name: string): Plumb {
  return plumb(path.join(root, 'owner', `${name}.git`), true);
}

export function setBranches(remote: Plumb, branches: Record<string, string>, headRef = 'refs/heads/main'): void {
  for (const [b, sha] of Object.entries(branches)) remote.git(['update-ref', `refs/heads/${b}`, sha]);
  remote.git(['symbolic-ref', 'HEAD', headRef]);
}
