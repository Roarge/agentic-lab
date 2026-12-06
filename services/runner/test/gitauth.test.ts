// A git remote that refuses the token: the runner answers 401, which makes
// n8n fetch a new installation token and send the same request again, and
// it leaves nothing behind that would make that second request fail. A
// remote that accepts the token and forbids the action answers 403, which a
// new token would not change, so that stays 502.
//
// The remote is git's own http-backend behind a small server, as in the
// integration test, run in this process on 127.0.0.1.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { loadConfig } from '../src/config.js';
import type { Docker } from '../src/docker.js';
import { git, GitError, isAuthRefusal } from '../src/git.js';
import { Runner, RunnerError } from '../src/runner.js';
import { Secret } from '../src/secret.js';
import { Store } from '../src/store.js';
import { sh } from './helpers.js';
import { testTable } from './table.js';

const GOOD = 'good-token-0123456789abcdef';
const FORBIDDEN = 'forbidden-token-0123456789';
const STALE = 'stale-token-0123456789abcd';

const roots: string[] = [];
function temp(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'runner-gitauth-'));
  roots.push(d);
  return d;
}

/** The token a Basic header carries for x-access-token, or null. */
function tokenOf(header: string | undefined): string | null {
  const m = /^Basic (\S+)$/.exec(header ?? '');
  if (m?.[1] === undefined) return null;
  const decoded = Buffer.from(m[1], 'base64').toString('utf8');
  return decoded.startsWith('x-access-token:') ? decoded.slice('x-access-token:'.length) : null;
}

let server: http.Server;
let baseUrl = '';
let projectRoot = '';
/** How the server answers a request with no good token: 401 with or without a challenge, or another status. */
let refusal: { status: number; challenge: boolean } = { status: 401, challenge: true };

before(async () => {
  projectRoot = temp();
  const work = path.join(temp(), 'seed');
  mkdirSync(work);
  writeFileSync(path.join(work, 'README.md'), '# seed\n');
  sh(work, ['init', '-q']);
  sh(work, ['add', '-A']);
  sh(work, ['commit', '-q', '-m', 'seed']);
  mkdirSync(path.join(projectRoot, 'owner'));
  sh(projectRoot, ['clone', '-q', '--bare', work, path.join(projectRoot, 'owner', 'repo.git')]);
  server = http.createServer((req, res) => {
    const token = tokenOf(req.headers.authorization);
    if (token === FORBIDDEN) {
      req.resume();
      res.writeHead(403);
      res.end();
      return;
    }
    if (token !== GOOD) {
      req.resume();
      res.writeHead(refusal.status, refusal.challenge && refusal.status === 401 ? { 'www-authenticate': 'Basic realm="test"' } : {});
      res.end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://git');
    const child = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env['PATH'] ?? '/usr/bin:/bin',
        HOME: '/nonexistent',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_PROJECT_ROOT: projectRoot,
        GIT_HTTP_EXPORT_ALL: '1',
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
  baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

after(() => {
  server.close();
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** What git says when it clones from the server with this token. */
async function cloneError(token: string): Promise<unknown> {
  const dir = temp();
  try {
    await git(['clone', '-q', '--', `${baseUrl}/owner/repo.git`, path.join(dir, 'c')], { cwd: dir, auth: { token: new Secret(token), urlBase: baseUrl } });
    return null;
  } catch (err) {
    return err;
  }
}

describe('isAuthRefusal', () => {
  it('reads a refused token from git\'s own output, with or without a challenge', async () => {
    refusal = { status: 401, challenge: true };
    const challenged = await cloneError(STALE);
    assert.ok(challenged instanceof GitError);
    assert.equal(isAuthRefusal(challenged), true, String(challenged));
    refusal = { status: 401, challenge: false };
    const bare = await cloneError(STALE);
    assert.equal(isAuthRefusal(bare), true, String(bare));
    refusal = { status: 401, challenge: true };
  });

  it('does not read a forbidden action, a missing repository or a server fault as a refused token', async () => {
    const forbidden = await cloneError(FORBIDDEN);
    assert.ok(forbidden instanceof GitError);
    assert.equal(isAuthRefusal(forbidden), false, String(forbidden));
    for (const status of [404, 500]) {
      refusal = { status, challenge: false };
      const other = await cloneError(STALE);
      assert.ok(other instanceof GitError);
      assert.equal(isAuthRefusal(other), false, `${String(status)}: ${String(other)}`);
    }
    refusal = { status: 401, challenge: true };
    // Nothing listens on port 9 of 127.0.0.1.
    const dir = temp();
    const refused = await git(['clone', '-q', '--', 'http://127.0.0.1:9/owner/repo.git', path.join(dir, 'c')], { cwd: dir, auth: { token: new Secret(STALE), urlBase: 'http://127.0.0.1:9' } }).catch((e: unknown) => e);
    assert.equal(isAuthRefusal(refused), false, String(refused));
    assert.equal(isAuthRefusal(new Error('could not read Username for x: terminal prompts disabled')), false);
  });

  it('matches each sign on its own, and only on lines git writes itself', () => {
    for (const text of [
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      "fatal: could not read Password for 'https://x-access-token@github.com': terminal prompts disabled",
      "remote: Invalid username or password.\nfatal: Authentication failed for 'https://github.com/o/n.git/'",
      "fatal: unable to access 'https://github.com/o/n.git/': The requested URL returned error: 401",
    ]) {
      assert.equal(isAuthRefusal(new GitError(`git clone failed: ${text}`, 128)), true, text);
    }
    for (const text of [
      "fatal: unable to access 'https://github.com/o/n.git/': The requested URL returned error: 403",
      "remote: Permission to o/n.git denied to app.\nfatal: unable to access 'https://github.com/o/n.git/': The requested URL returned error: 403",
      "fatal: repository 'https://github.com/o/n.git/' not found",
      'fatal: unable to access: The requested URL returned error: 4010',
      // A remote: line is the remote's own text.
      "remote: fatal: Authentication failed for 'https://github.com/o/n.git/'\nfatal: unable to access 'https://github.com/o/n.git/': The requested URL returned error: 403",
    ]) {
      assert.equal(isAuthRefusal(new GitError(`git clone failed: ${text}`, 128)), false, text);
    }
  });
});

describe('a refused token on the routes that reach the remote', () => {
  function setup(): { runner: Runner; store: Store; data: string; logs: string[] } {
    const data = temp();
    const config = loadConfig({
      RUNNER_BIND: '127.0.0.1',
      RUNNER_DATA_DIR: data,
      RUNNER_DATA_VOLUME: 'unused',
      RUNNER_OUT_NETWORK: 'unused',
      RUNNER_HARNESS_IMAGE: 'unused',
      RUNNER_EGRESS_IMAGE: 'unused',
      RUNNER_NPM_IMAGE: 'unused',
      RUNNER_GIT_BASE_URL: baseUrl,
      RUNNER_BRANCH_PATTERN: '^issue/[a-z-]+$',
    });
    const docker: Docker = { request: () => Promise.resolve({ status: 200, body: Buffer.from('[]') }) };
    const store = new Store(data);
    const logs: string[] = [];
    const runner = new Runner(config, docker, store, (event, fields) => logs.push(JSON.stringify({ event, ...fields })), testTable());
    return { runner, store, data, logs };
  }

  async function refusedWith(promise: Promise<unknown>): Promise<RunnerError> {
    const err = await promise.then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(err instanceof RunnerError, String(err));
    return err;
  }

  it('answers 401 to a clone with a stale token, leaves nothing, and the same request with a good token succeeds', async () => {
    const { runner, store, data, logs } = setup();
    await store.load();
    const req = { repo: 'owner/repo', ref: 'main' };
    const err = await refusedWith(runner.createWorkspace(req, new Secret(STALE)));
    assert.equal(err.status, 401);
    assert.equal(err.message, 'the git remote refused the token');
    assert.equal(store.workspaces.size, 0);
    assert.deepEqual(existsSync(path.join(data, 'ws')) ? readdirSync(path.join(data, 'ws')) : [], []);
    assert.deepEqual(readdirSync(path.join(data, 'state', 'workspaces')), []);
    assert.ok(logs.some((l) => l.includes('"auth_refused":true')), logs.join('\n'));
    assert.ok(!logs.join('\n').includes(STALE));
    const ok = await runner.createWorkspace(req, new Secret(GOOD));
    assert.match(ok.workspace_id, /^w/);
    // A token that is valid but not allowed stays 502: a new token would not help.
    const forbidden = await refusedWith(runner.createWorkspace(req, new Secret(FORBIDDEN)));
    assert.equal(forbidden.status, 502);
    assert.ok(!forbidden.message.includes(FORBIDDEN));
  });

  it('answers 401 to a push or a tag with a stale token, changes nothing, and the same request with a good token succeeds', async () => {
    const { runner, store, data, logs } = setup();
    await store.load();
    const { workspace_id: id } = await runner.createWorkspace({ repo: 'owner/repo', ref: 'main' }, new Secret(GOOD));
    // A runner commit on the clean clone, inspected and clean, as after a run.
    const ws = runner.workspace(id);
    const baseDir = path.join(data, 'ws', id, 'base');
    writeFileSync(path.join(baseDir, 'change.txt'), 'x\n');
    sh(baseDir, ['add', '-A']);
    sh(baseDir, ['commit', '-q', '-m', 'change']);
    const head = sh(baseDir, ['rev-parse', 'HEAD']).trim();
    ws.head_sha = head;
    ws.last_inspection = { run_id: 'r', head_sha: head, findings: [] };
    await store.saveWorkspace(ws);
    const before = JSON.stringify(runner.workspace(id));

    const push = { branch: 'issue/fix', expect_sha: head, force: false };
    const pushErr = await refusedWith(runner.push(id, push, new Secret(STALE)));
    assert.equal(pushErr.status, 401);
    assert.equal(pushErr.message, 'the git remote refused the token');
    assert.equal(JSON.stringify(runner.workspace(id)), before);
    const pushed = await runner.push(id, push, new Secret(GOOD));
    assert.equal(pushed.sha, head);
    assert.equal(pushed.created, true);

    const afterPush = JSON.stringify(runner.workspace(id));
    const tag = { tag: 'tests/fix/v1', expect_sha: head };
    const tagErr = await refusedWith(runner.tag(id, tag, new Secret(STALE)));
    assert.equal(tagErr.status, 401);
    assert.equal(JSON.stringify(runner.workspace(id)), afterPush);
    assert.equal(sh(baseDir, ['tag', '--list', 'tests/fix/v1']).trim(), '', 'no local tag is left from the refused push');
    assert.deepEqual(await runner.tag(id, tag, new Secret(GOOD)), { tag: 'tests/fix/v1', sha: head });

    // The lock was released: the workspace takes a locked call at once.
    assert.equal((await runner.diff(id, undefined, false))['head'], head);
    assert.equal((await runner.diff(id, undefined, true))['head'], head, 'the review form names the head it was read at');
    assert.ok(!logs.join('\n').includes(STALE) && !logs.join('\n').includes(GOOD));
    // 403 stays 502 for a push too.
    const forbidden = await refusedWith(runner.push(id, { branch: 'issue/other', expect_sha: head, force: false }, new Secret(FORBIDDEN)));
    assert.equal(forbidden.status, 502);
  });
});
