import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { loadConfig } from '../src/config.js';
import { watchDisk } from '../src/disk.js';
import type { Docker } from '../src/docker.js';
import { treeBytes } from '../src/fsutil.js';
import { Runner } from '../src/runner.js';
import { agentSpec, dataVolume, NODE_MODULES_CACHE_DIRS, verifySpec } from '../src/sandbox.js';
import { Secret } from '../src/secret.js';
import { Store, type WorkspaceRecord } from '../src/store.js';
import { parseRunRequest } from '../src/validate.js';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'runner-unit-'));
  dirs.push(d);
  return d;
}

const RUN_BODY = {
  role: 'writer',
  upstream: 'https://api.anthropic.com',
  auth_header: 'x-api-key',
  model: 'claude-haiku-5-5',
  prices: { input: 1, output: 5, cache_read: 0.1, cache_write_5m: 1.25, cache_write_1h: 2 },
  caps: { cost_usd: 2.5, requests: 400, max_in_flight: 4, wall_clock_s: 1800, max_turns: 80 },
  allowed_betas: [],
  system_prompt: 'You contribute to a small package.',
  prompt: 'Add a helper.',
  git_author: { name: 'Test Author', email: 'author@example.invalid' },
  effort: 'medium',
  max_output_tokens: 16000,
  disable_experimental_betas: false,
  policy: { allowed_paths: ['src/**'], forbidden_paths: [], max_files: 20, max_changed_lines: 800 },
  identity_terms: [],
};

async function testRunner(): Promise<{ runner: Runner; store: Store; data: string; config: ReturnType<typeof loadConfig>; ws: WorkspaceRecord }> {
  const data = tempDir();
  const config = loadConfig({
    RUNNER_BIND: '127.0.0.1',
    RUNNER_DATA_DIR: data,
    RUNNER_DATA_VOLUME: 'unused',
    RUNNER_OUT_NETWORK: 'unused',
    RUNNER_HARNESS_IMAGE: 'unused',
    RUNNER_EGRESS_IMAGE: 'unused',
    RUNNER_NPM_IMAGE: 'unused',
    // Nothing listens here, so a push that gets past the checks fails at the remote.
    RUNNER_GIT_BASE_URL: 'http://127.0.0.1:9',
  });
  const docker: Docker = { request: () => Promise.reject(new Error('no docker in this test')) };
  const store = new Store(data);
  await store.load();
  const runner = new Runner(config, docker, store, () => undefined);
  const base = 'b'.repeat(40);
  const head = 'c'.repeat(40);
  const ws: WorkspaceRecord = {
    id: 'wtest',
    repo: 'o/n',
    ref: 'main',
    base_sha: base,
    default_branch: 'main',
    head_sha: head,
    created_at: new Date().toISOString(),
    deps: { key: null, status: 'none' },
    last_inspection: { run_id: 'r1', head_sha: head, findings: [] },
    created_branches: [],
    pushes: [],
    tags: [],
    active_run: null,
    runs: [],
    identity_terms: [],
  };
  mkdirSync(path.join(data, 'ws', ws.id, 'runs'), { recursive: true });
  await store.saveWorkspace(ws);
  return { runner, store, data, config, ws };
}

describe('expect_sha on push and tag', () => {
  const token = (): Secret => new Secret('t'.repeat(20));

  it('refuses with 409 and a fixed message when the head is not the expected commit', async () => {
    const { runner } = await testRunner();
    const wrong = 'd'.repeat(40);
    for (const call of [() => runner.push('wtest', { branch: 'issue/x', force: false, expect_sha: wrong }, token()), () => runner.tag('wtest', { tag: 'tests/x/v1', expect_sha: wrong }, token())]) {
      await assert.rejects(call(), (err: Error & { status?: number }) => err.status === 409 && err.message === 'the workspace head is not the expected commit');
    }
  });

  it('goes on to the remote when the head is the expected commit', async () => {
    const { runner } = await testRunner();
    const head = 'c'.repeat(40);
    // The clone does not exist here, so the push fails at the remote with 502, after the check.
    await assert.rejects(runner.push('wtest', { branch: 'issue/x', force: false, expect_sha: head }, token()), (err: Error & { status?: number }) => err.status === 502);
    await assert.rejects(runner.tag('wtest', { tag: 'tests/x/v1', expect_sha: head }, token()), (err: Error & { status?: number }) => err.status === 502);
  });

  it('checks the expected commit before anything else, so a stale caller learns that first', async () => {
    const { runner, ws, store } = await testRunner();
    ws.active_run = 'rbusy';
    await store.saveWorkspace(ws);
    await assert.rejects(runner.push('wtest', { branch: 'issue/x', force: false, expect_sha: 'd'.repeat(40) }, token()), /not the expected commit/);
    await assert.rejects(runner.push('wtest', { branch: 'issue/x', force: false, expect_sha: 'c'.repeat(40) }, token()), /a run is in progress/);
  });
});

describe('workspace lock', () => {
  it('a run cannot start on a workspace that is being deleted', async () => {
    const data = tempDir();
    const config = loadConfig({
      RUNNER_BIND: '127.0.0.1',
      RUNNER_DATA_DIR: data,
      RUNNER_DATA_VOLUME: 'unused',
      RUNNER_OUT_NETWORK: 'unused',
      RUNNER_HARNESS_IMAGE: 'unused',
      RUNNER_EGRESS_IMAGE: 'unused',
      RUNNER_NPM_IMAGE: 'unused',
    });
    // Every Docker call fails: the run, if it starts, fails at once.
    const docker: Docker = { request: () => Promise.reject(new Error('no docker in this test')) };
    const store = new Store(data);
    await store.load();
    const runner = new Runner(config, docker, store, () => undefined);
    const sha = 'a'.repeat(40);
    const ws: WorkspaceRecord = {
      id: 'wtest',
      repo: 'o/n',
      ref: 'main',
      base_sha: sha,
      default_branch: 'main',
      head_sha: sha,
      created_at: new Date().toISOString(),
      deps: { key: null, status: 'none' },
      last_inspection: null,
      created_branches: [],
      pushes: [],
      tags: [],
      active_run: null,
      runs: [],
      identity_terms: [],
    };
    mkdirSync(path.join(data, 'ws', ws.id, 'runs'), { recursive: true });
    await store.saveWorkspace(ws);
    const req = parseRunRequest(RUN_BODY, config.allowedUpstreamHosts);

    const deleting = runner.deleteWorkspace(ws.id);
    const starting = runner.startRun(ws.id, req, new Secret('k'.repeat(20)));
    const [deleted, started] = await Promise.allSettled([deleting, starting]);
    assert.ok(!(deleted.status === 'fulfilled' && started.status === 'fulfilled'), 'the workspace was deleted under a run that started');
    assert.equal(deleted.status, 'fulfilled');
    assert.equal(started.status, 'rejected');
    await new Promise((r) => setTimeout(r, 200));
  });
});

describe('disk watch', () => {
  it('counts the bytes under a directory without following links', async () => {
    const d = tempDir();
    writeFileSync(path.join(d, 'a'), Buffer.alloc(100_000));
    mkdirSync(path.join(d, 'sub'));
    writeFileSync(path.join(d, 'sub', 'b'), Buffer.alloc(50_000));
    const total = await treeBytes(d);
    assert.ok(total >= 150_000 && total < 200_000, String(total));
  });

  it('calls back once the directories pass the cap, and not before', async () => {
    const d = tempDir();
    let calls = 0;
    const watch = watchDisk([d], 1_000_000, () => (calls += 1), 20);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(calls, 0);
    writeFileSync(path.join(d, 'big'), Buffer.alloc(1_200_000));
    await new Promise((r) => setTimeout(r, 120));
    watch.stop();
    assert.equal(calls, 1);
    assert.equal(watch.exceeded, true);
  });
});

describe('the writer runs the checks as verification does', () => {
  it('gives the agent the same writable caches over the read-only dependency cache', () => {
    const volume = dataVolume('v');
    const agent = agentSpec({ image: 'h', instance: 'i', run: 'r', role: 'writer', network: 'n', volume, workRel: 'w', taskRel: 't', outRel: 'o', depsRel: 'deps/k/node_modules', memoryBytes: 1, pidsLimit: 64 });
    const verify = verifySpec({ image: 'h', instance: 'i', id: 'v', volume, copyRel: 'c', depsRel: 'deps/k/node_modules', command: ['npm'], memoryBytes: 1, pidsLimit: 64 });
    const caches = (spec: typeof agent): string[] => Object.keys(spec.HostConfig.Tmpfs ?? {}).filter((k) => k.startsWith('/workspace/node_modules/')).sort();
    assert.deepEqual(caches(agent), NODE_MODULES_CACHE_DIRS.map((d) => `/workspace/node_modules/${d}`).sort());
    assert.deepEqual(caches(agent), caches(verify));
    assert.ok(agent.HostConfig.Mounts?.some((m) => m.Target === '/workspace/node_modules' && m.ReadOnly === true));
  });
});
