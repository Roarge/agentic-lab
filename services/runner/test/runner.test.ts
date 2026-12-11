import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { loadConfig } from '../src/config.js';
import { watchDisk } from '../src/disk.js';
import type { Docker } from '../src/docker.js';
import { measureTrees, removeTreeUnder, type TreeLimits } from '../src/fsutil.js';
import { exportRefusal, Runner } from '../src/runner.js';
import { agentSpec, dataVolume, depsSpec, exportSpec, NODE_MODULES_CACHE_DIRS, verifySpec } from '../src/sandbox.js';
import { Secret } from '../src/secret.js';
import { type RunRecord, Store, type WorkspaceRecord } from '../src/store.js';
import { sh } from './helpers.js';
import { parseRunRequest } from '../src/validate.js';
import { testTable } from './table.js';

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
  reservation_ref: 'e7-20261204T100000-run',
  role: 'writer',
  upstream: 'https://api.anthropic.com',
  auth_header: 'x-api-key',
  model: 'claude-haiku-5-5',
  prices: { input: 1, output: 5, cache_read: 0.1, cache_write_5m: 1.25, cache_write_1h: 2 },
  caps: { requests: 400, max_in_flight: 4, wall_clock_s: 1800, max_turns: 80 },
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
  const runner = new Runner(config, docker, store, () => undefined, testTable());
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
    // The ledger holds the reservation, so the run gets as far as the lock.
    const runner = new Runner(config, docker, store, () => undefined, testTable(), { read: () => Promise.resolve({ kind: 'reserved', provider: 'anthropic', nano: 2_500_000_000n, forRun: true }) });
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

function limits(extra: Partial<TreeLimits> = {}): TreeLimits {
  return { maxBytes: Number.POSITIVE_INFINITY, maxEntries: Number.POSITIVE_INFINITY, walkMs: 60_000, ...extra };
}

/** Waits until the condition holds, for at most five seconds. */
async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 250 && !condition(); i++) await new Promise((r) => setTimeout(r, 20));
}

async function treeBytes(dir: string): Promise<number> {
  return (await measureTrees([dir], limits())).bytes;
}

describe('disk watch', () => {
  it('counts the bytes under a directory without following links', async () => {
    const d = tempDir();
    writeFileSync(path.join(d, 'a'), Buffer.alloc(100_000));
    mkdirSync(path.join(d, 'sub'));
    writeFileSync(path.join(d, 'sub', 'b'), Buffer.alloc(50_000));
    const total = await treeBytes(d);
    assert.ok(total >= 150_000 && total < 200_000, String(total));
  });

  it('counts every entry as at least one 4096-byte block, empty files included', async () => {
    const d = tempDir();
    for (let i = 0; i < 2000; i++) writeFileSync(path.join(d, `e${String(i)}`), '');
    const total = await treeBytes(d);
    assert.ok(total >= 2000 * 4096, String(total));
  });

  it('ends at a directory the agent made unreadable, and leaves its mode alone', async () => {
    const d = tempDir();
    mkdirSync(path.join(d, 'hidden'));
    writeFileSync(path.join(d, 'hidden', 'big'), Buffer.alloc(1_200_000, 1));
    chmodSync(path.join(d, 'hidden'), 0o000);
    try {
      const size = await measureTrees([d], limits({ maxBytes: 1_000_000 }));
      // Root reads past the mode, as in the image's test stage. The runner itself runs as uid 10001.
      assert.equal(size.over, process.getuid?.() === 0 ? 'bytes' : 'unreadable');
      assert.equal(statSync(path.join(d, 'hidden')).mode & 0o777, 0);
    } finally {
      chmodSync(path.join(d, 'hidden'), 0o700);
    }
  });

  it('never follows a directory the agent swaps for a link, and never changes a mode through one', async () => {
    const d = tempDir();
    const tree = path.join(d, 'tree');
    const outside = path.join(d, 'outside');
    mkdirSync(path.join(tree, 'd'), { recursive: true });
    writeFileSync(path.join(tree, 'd', 'f'), 'x');
    mkdirSync(outside);
    writeFileSync(path.join(outside, 'big'), Buffer.alloc(2_000_000, 1));
    chmodSync(outside, 0o000);
    // The agent: swaps tree/d between the real directory and a link to the outside one, as fast as it can.
    const swapper = spawn(
      process.execPath,
      [
        '-e',
        `const fs=require('fs');const [t,o]=process.argv.slice(1);for(;;){try{fs.renameSync(t+'/d',t+'/d.real');fs.symlinkSync(o,t+'/d');fs.unlinkSync(t+'/d');fs.renameSync(t+'/d.real',t+'/d');}catch{}}`,
        tree,
        outside,
      ],
      { stdio: 'ignore' },
    );
    try {
      const seen: Record<string, number> = {};
      let mode = 0;
      for (let i = 0; i < 1500 && mode === 0; i++) {
        const size = await measureTrees([tree], limits({ maxBytes: 1_000_000 }));
        seen[String(size.over)] = (seen[String(size.over)] ?? 0) + 1;
        mode = statSync(outside).mode & 0o777;
      }
      assert.equal(mode, 0, `the mode of the outside directory changed, walks ended as ${JSON.stringify(seen)}`);
      assert.equal(seen['bytes'], undefined, JSON.stringify(seen));
    } finally {
      swapper.kill('SIGKILL');
      chmodSync(outside, 0o700);
    }
  });

  it('counts a tree deeper than 64 directories, or a path longer than 4096 bytes, as over the cap', async () => {
    const d = tempDir();
    let deep = d;
    for (let i = 0; i < 70; i++) deep = path.join(deep, 'x');
    mkdirSync(deep, { recursive: true });
    assert.equal((await measureTrees([d], limits())).over, 'depth');
    // Made one level at a time, since the whole path is longer than a system call takes.
    const l = tempDir();
    execFileSync(process.execPath, ['-e', `const fs=require('fs');for(let i=0;i<20;i++){fs.mkdirSync('${'y'.repeat(250)}');process.chdir('${'y'.repeat(250)}');}`], { cwd: l });
    try {
      assert.equal((await measureTrees([l], limits())).over, 'path');
    } finally {
      execFileSync('rm', ['-rf', l]);
    }
    // 64 levels are still counted.
    const ok = tempDir();
    let fine = ok;
    for (let i = 0; i < 63; i++) fine = path.join(fine, 'z');
    mkdirSync(fine, { recursive: true });
    assert.equal((await measureTrees([ok], limits())).over, null);
  });

  it('holds memory for the depth of the tree, not for the number of sibling directories', async () => {
    const d = tempDir();
    let prefix = d;
    for (let i = 0; i < 12; i++) prefix = path.join(prefix, 'p'.repeat(250));
    mkdirSync(prefix, { recursive: true });
    for (let i = 0; i < 30_000; i++) mkdirSync(path.join(prefix, `s${String(i)}`));
    global.gc?.();
    const base = process.memoryUsage().heapUsed;
    let peak = base;
    const sample = setInterval(() => (peak = Math.max(peak, process.memoryUsage().heapUsed)), 2);
    try {
      // The case measures memory, and the walk's time is not what it is about. The default of 60 seconds ended this walk
      // as 'time' on 9 December at a load average of about 10, so the walk gets 10 minutes, a time a loaded machine keeps.
      const size = await measureTrees([d], limits({ walkMs: 600_000 }));
      assert.equal(size.over, null);
      assert.ok(size.entries > 30_000, String(size.entries));
    } finally {
      clearInterval(sample);
    }
    // 30,000 pending paths of 3,000 bytes each would hold 90 MB, and the old
    // walk grew by 114 MB with 20,000. What this walk leaves is garbage, which
    // the young generation bounds, though how far depends on when GC runs.
    assert.ok(peak - base < 80_000_000, `heap grew by ${String(peak - base)} bytes`);
  });

  it('starts a walk\'s clock when the walk starts, so a large tree elsewhere does not end a small one', async () => {
    const big = tempDir();
    for (let g = 0; g < 20; g++) {
      mkdirSync(path.join(big, `g${String(g)}`));
      for (let i = 0; i < 500; i++) mkdirSync(path.join(big, `g${String(g)}`, `e${String(i)}`));
    }
    const small = tempDir();
    for (let i = 0; i < 100; i++) writeFileSync(path.join(small, `f${String(i)}`), '');
    const started = Date.now();
    const a = measureTrees([big], limits());
    // The small walk alone takes milliseconds: its 100 ms are its own, though the large walk takes longer.
    const b = await measureTrees([small], limits({ walkMs: 100 }));
    assert.equal(b.over, null, JSON.stringify(b));
    assert.equal(b.entries, 101);
    assert.equal((await a).over, null);
    assert.ok(Date.now() - started < 60_000);
  });

  it('keeps a run of 20,000 files within its cap beside a run of 36,000 empty directories', async () => {
    // The reviewer's two-run case, with both watches walking as often as they can.
    const make = (root: string, kind: 'dir' | 'file', n: number): void => {
      for (let i = 0; i < n; i++) {
        const d = path.join(root, `g${String(Math.floor(i / 500))}`);
        if (i % 500 === 0) mkdirSync(d);
        if (kind === 'dir') mkdirSync(path.join(d, `e${String(i)}`));
        else writeFileSync(path.join(d, `e${String(i)}`), '');
      }
    };
    const a = tempDir();
    const b = tempDir();
    make(a, 'dir', 36_000);
    make(b, 'file', 20_000);
    // The reviewer's limits were 30 seconds a walk, and with a queue the small
    // run waited for the large one and ran out. That limit failed this case
    // under load: on 4 December with another process running the same suite,
    // and on 9 December at a load average of about 10, when the large run's
    // own walk passed its 30 seconds. The walk is given 10 minutes
    // here, a time a loaded machine keeps, so the case checks that two watches
    // walking at once stay within their byte and entry caps. That each walk's
    // clock starts when the walk starts, which a queue broke, is the case
    // above, with a small walk beside a large one.
    const t0 = Date.now();
    await measureTrees([a], limits());
    const alone = Date.now() - t0;
    const lim = { capBytes: 2048 * 1024 * 1024, maxEntries: 200_000, walkMs: 600_000 };
    let calls = 0;
    const wa = watchDisk([a], lim, () => (calls += 1), 1);
    const wb = watchDisk([b], lim, () => (calls += 1), 1);
    await new Promise((r) => setTimeout(r, Math.max(2000, alone * 1.5)));
    wa.stop();
    wb.stop();
    assert.equal(wb.reason, null, `the small run ended as ${String(wb.reason)}`);
    assert.equal(wa.reason, null);
    assert.equal(calls, 0);
  });

  it('checks the time on every step, so a walk past its deadline stops at once', async () => {
    const d = tempDir();
    for (let i = 0; i < 2000; i++) mkdirSync(path.join(d, `e${String(i)}`));
    let calls = 0;
    // A clock that passes the walk's 60 seconds after 50 readings.
    const size = await measureTrees([d], limits({ walkMs: 60_000, clock: () => (++calls > 50 ? 120_000 : 0) }));
    assert.equal(size.over, 'time');
    assert.ok(size.entries <= 50, String(size.entries));
  });

  it('times a walk by a clock that a sleep of the machine does not move, so a jump of the wall clock ends no walk (D-160)', async () => {
    // On 11 December 2026 the machine slept for about 23 minutes during a verification. When it woke, the wall clock
    // had moved on and the walk under way was past its 30 seconds by it, so the runner stopped a check that was passing
    // as disk_limit (Run log row 841). Here every reading of the wall clock is an hour after the one before.
    const d = tempDir();
    for (let i = 0; i < 300; i++) writeFileSync(path.join(d, `e${String(i)}`), '');
    const real = Date.now;
    let jumps = 0;
    Date.now = () => real() + ++jumps * 3_600_000;
    let size;
    try {
      size = await measureTrees([d], limits({ walkMs: 30_000 }));
    } finally {
      Date.now = real;
    }
    assert.equal(size.over, null, JSON.stringify(size));
    assert.equal(size.entries, 301);
  });

  it('keeps watching through a jump of the wall clock, and stops nothing for it (D-160)', async () => {
    const d = tempDir();
    for (let i = 0; i < 300; i++) writeFileSync(path.join(d, `e${String(i)}`), '');
    const real = Date.now;
    let jumps = 0;
    Date.now = () => real() + ++jumps * 3_600_000;
    let calls = 0;
    const watch = watchDisk([d], { capBytes: 1 << 30, maxEntries: 200_000, walkMs: 30_000 }, () => (calls += 1), 5);
    try {
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      watch.stop();
      Date.now = real;
    }
    assert.equal(watch.reason, null);
    assert.equal(calls, 0);
  });

  it('stops at the entry cap and at the time limit, and says which', async () => {
    const d = tempDir();
    for (let i = 0; i < 300; i++) writeFileSync(path.join(d, `e${String(i)}`), '');
    assert.equal((await measureTrees([d], limits({ maxEntries: 250 }))).over, 'entries');
    assert.equal((await measureTrees([d], limits({ walkMs: -1 }))).over, 'time');
    assert.equal((await measureTrees([d], limits())).over, null);
    assert.equal((await measureTrees([path.join(d, 'missing')], limits())).bytes, 0);
  });

  it('calls back with the reason when the entry cap passes', async () => {
    const d = tempDir();
    for (let i = 0; i < 300; i++) writeFileSync(path.join(d, `e${String(i)}`), '');
    let calls = 0;
    const watch = watchDisk([d], { capBytes: 1 << 30, maxEntries: 250, walkMs: 5000 }, () => (calls += 1), 20);
    await until(() => calls > 0);
    await new Promise((r) => setTimeout(r, 80));
    watch.stop();
    assert.equal(calls, 1);
    assert.equal(watch.reason, 'entries');
  });

  it('calls back once the directories pass the cap, and not before', async () => {
    const d = tempDir();
    let calls = 0;
    const watch = watchDisk([d], { capBytes: 1_000_000, maxEntries: 200_000, walkMs: 5000 }, () => (calls += 1), 20);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(calls, 0);
    writeFileSync(path.join(d, 'big'), Buffer.alloc(1_200_000));
    await until(() => calls > 0);
    // A watch that has passed the cap stops checking, so no second call follows.
    await new Promise((r) => setTimeout(r, 80));
    watch.stop();
    assert.equal(calls, 1);
    assert.equal(watch.exceeded, true);
  });
});

describe('the removal of a tree a run filled', () => {
  it('removes a tree of 20,000 files with long paths without walking it in the runner\'s memory', async () => {
    const root = tempDir();
    const deep = path.join(root, 'w', ...Array.from({ length: 14 }, () => 'd'.repeat(200)));
    for (let i = 0; i < 20_000; i++) {
      const d = path.join(deep, `g${String(Math.floor(i / 1000))}`);
      if (i % 1000 === 0) mkdirSync(d, { recursive: true });
      writeFileSync(path.join(d, `f${String(i)}`), '');
    }
    const before = process.memoryUsage().rss;
    let peak = before;
    const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 5);
    try {
      await removeTreeUnder(path.join(root, 'w'), root);
    } finally {
      clearInterval(timer);
    }
    peak = Math.max(peak, process.memoryUsage().rss);
    assert.equal(existsSync(path.join(root, 'w')), false);
    // Node's own recursive removal grew the resident size by about 180 MiB on this tree.
    assert.ok(peak - before < 64 * 1024 * 1024, `the resident size grew by ${String(Math.round((peak - before) / 1048576))} MiB`);
  });

  it('removes only a path inside its root, follows no symlink, and opens directories a container made unwritable', async () => {
    const root = tempDir();
    const outside = tempDir();
    writeFileSync(path.join(outside, 'keep.txt'), 'keep\n');
    chmodSync(outside, 0o500);
    try {
      for (const bad of [root, path.dirname(root), path.join(root, '..', 'x'), outside, '/']) {
        await assert.rejects(removeTreeUnder(bad, root), /is not inside/, bad);
      }
      const t = path.join(root, 'work');
      mkdirSync(path.join(t, 'locked', 'inner'), { recursive: true });
      writeFileSync(path.join(t, 'locked', 'inner', 'f.txt'), 'x\n');
      symlinkSync(outside, path.join(t, 'locked', 'link'));
      chmodSync(path.join(t, 'locked', 'inner'), 0o500);
      chmodSync(path.join(t, 'locked'), 0o500);
      await removeTreeUnder(t, root);
      assert.equal(existsSync(t), false);
      assert.equal(statSync(outside).mode & 0o777, 0o500);
      assert.equal(readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'keep\n');
      // A symlink given as the path itself is removed, and what it points at stays as it was.
      symlinkSync(outside, path.join(root, 'out'));
      await removeTreeUnder(path.join(root, 'out'), root);
      assert.equal(existsSync(path.join(root, 'out')), false);
      assert.equal(statSync(outside).mode & 0o777, 0o500);
      // A path that is not there is no failure.
      await removeTreeUnder(path.join(root, 'gone'), root);
    } finally {
      chmodSync(outside, 0o700);
    }
  });

  it('stops the removal at its time limit and says so', async () => {
    const root = tempDir();
    mkdirSync(path.join(root, 'work'));
    // A stand-in for rm that never ends.
    const slow = path.join(tempDir(), 'slow-rm');
    writeFileSync(path.join(slow), '#!/bin/sh\nexec sleep 30\n', { mode: 0o755 });
    const started = Date.now();
    await assert.rejects(removeTreeUnder(path.join(root, 'work'), root, { timeoutMs: 300, rm: slow }), /took longer than 300 ms/);
    assert.ok(Date.now() - started < 10_000);
    await assert.rejects(removeTreeUnder(path.join(root, 'work'), root, { timeoutMs: 0 }), /took longer than 0 ms/);
    assert.equal(existsSync(path.join(root, 'work')), true);
  });

  it('waits for rm to end before it judges the removal, and a tree that is gone by then was removed', async () => {
    const root = tempDir();
    const tools = tempDir();
    // rm that removes the tree and then lingers past the time limit: the tree is gone when it is killed.
    const lingering = path.join(tools, 'lingering-rm');
    writeFileSync(lingering, '#!/bin/sh\n/bin/rm -rf -- "$3"\nexec sleep 30\n', { mode: 0o755 });
    mkdirSync(path.join(root, 'work'));
    await removeTreeUnder(path.join(root, 'work'), root, { timeoutMs: 300, rm: lingering });
    assert.equal(existsSync(path.join(root, 'work')), false);
    // rm that waits and then removes: killed at the limit, the tree is still there, and the error says why.
    const late = path.join(tools, 'late-rm');
    writeFileSync(late, '#!/bin/sh\nsleep 1\n/bin/rm -rf -- "$3"\n', { mode: 0o755 });
    mkdirSync(path.join(root, 'work'));
    await assert.rejects(removeTreeUnder(path.join(root, 'work'), root, { timeoutMs: 300, rm: late }), /took longer than 300 ms/);
    // Nothing removes it after the error: rm was ended before the error was given.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(existsSync(path.join(root, 'work')), true);
  });

  it('ends within its time limit and a short grace after the kill, whatever rm does', async () => {
    const root = tempDir();
    const tools = tempDir();
    // rm that leaves a child of its own behind: the child holds no pipe of the runner's, so rm's end is seen.
    const forking = path.join(tools, 'forking-rm');
    writeFileSync(forking, '#!/bin/sh\nsleep 30 &\nexec sleep 30\n', { mode: 0o755 });
    mkdirSync(path.join(root, 'work'));
    let started = Date.now();
    await assert.rejects(removeTreeUnder(path.join(root, 'work'), root, { timeoutMs: 300, rm: forking }), /took longer than 300 ms$/);
    assert.ok(Date.now() - started < 3000);
    // rm that does not end when it is killed, as a process waiting on a disk may not: given up after the grace.
    const stuck = path.join(tools, 'stuck-rm');
    writeFileSync(stuck, "#!/bin/sh\ntrap '' USR1\nsleep 30\n", { mode: 0o755 });
    started = Date.now();
    await assert.rejects(
      removeTreeUnder(path.join(root, 'work'), root, { timeoutMs: 300, rm: stuck, killSignal: 'SIGUSR1', graceMs: 500 }),
      /took longer than 300 ms, and stuck-rm had not ended 500 ms after it was killed$/,
    );
    assert.ok(Date.now() - started < 3000);
    assert.equal(existsSync(path.join(root, 'work')), true);
  });
});

describe('the writer runs the checks as verification does', () => {
  it('gives the agent the same writable caches over the read-only dependency cache', () => {
    const volume = dataVolume('v');
    const agent = agentSpec({ image: 'h', instance: 'i', run: 'r', role: 'writer', network: 'n', volume, workRel: 'w', taskRel: 't', outRel: 'o', depsRel: 'deps/k/node_modules', memoryBytes: 1, pidsLimit: 64, nanoCpus: 1e9 });
    const verify = verifySpec({ image: 'h', instance: 'i', id: 'v', volume, copyRel: 'c', depsRel: 'deps/k/node_modules', command: ['npm'], memoryBytes: 1, pidsLimit: 64, nanoCpus: 1e9 });
    const caches = (spec: typeof agent): string[] => Object.keys(spec.HostConfig.Tmpfs ?? {}).filter((k) => k.startsWith('/workspace/node_modules/')).sort();
    assert.deepEqual(caches(agent), NODE_MODULES_CACHE_DIRS.map((d) => `/workspace/node_modules/${d}`).sort());
    assert.deepEqual(caches(agent), caches(verify));
    assert.ok(agent.HostConfig.Mounts?.some((m) => m.Target === '/workspace/node_modules' && m.ReadOnly === true));
  });
});

describe('the agent container', () => {
  it('runs the harness under Docker\'s init, which reaps what the harness ends, and the other containers without it', () => {
    const volume = dataVolume('v');
    const agent = agentSpec({ image: 'h', instance: 'i', run: 'r', role: 'writer', network: 'n', volume, workRel: 'w', taskRel: 't', outRel: 'o', depsRel: null, memoryBytes: 1, pidsLimit: 64, nanoCpus: 1e9 });
    assert.equal(agent.HostConfig.Init, true);
    const verify = verifySpec({ image: 'h', instance: 'i', id: 'v', volume, copyRel: 'c', depsRel: null, command: ['npm'], memoryBytes: 1, pidsLimit: 64, nanoCpus: 1e9 });
    assert.equal(verify.HostConfig.Init, undefined);
  });
});

describe('CPU limits', () => {
  const base = { RUNNER_BIND: '127.0.0.1', RUNNER_DATA_DIR: '/d', RUNNER_DATA_VOLUME: 'v', RUNNER_OUT_NETWORK: 'n', RUNNER_HARNESS_IMAGE: 'h', RUNNER_EGRESS_IMAGE: 'e', RUNNER_NPM_IMAGE: 'm' };

  it('defaults to 2 CPUs for the writer and verify and 1 for export and deps, and reads the configuration', () => {
    assert.deepEqual(loadConfig(base).cpus, { agent: 2e9, verify: 2e9, export: 1e9, deps: 1e9 });
    assert.deepEqual(loadConfig({ ...base, RUNNER_AGENT_CPUS: '4', RUNNER_VERIFY_CPUS: '1.5', RUNNER_EXPORT_CPUS: '0.5', RUNNER_DEPS_CPUS: '3' }).cpus, { agent: 4e9, verify: 1.5e9, export: 0.5e9, deps: 3e9 });
    assert.throws(() => loadConfig({ ...base, RUNNER_AGENT_CPUS: '0' }), /RUNNER_AGENT_CPUS/);
  });

  it('sets NanoCpus on the agent, export, verify and deps containers', () => {
    const volume = dataVolume('v');
    const specs = {
      agent: agentSpec({ image: 'h', instance: 'i', run: 'r', role: 'writer', network: 'n', volume, workRel: 'w', taskRel: 't', outRel: 'o', depsRel: null, memoryBytes: 1, pidsLimit: 64, nanoCpus: 2e9 }),
      export: exportSpec({ image: 'h', instance: 'i', run: 'r', volume, workRel: 'w', exportRel: 'x', startSha: 'a'.repeat(40), nanoCpus: 1e9, maxPatchBytes: 1 << 20, maxCommits: 10 }),
      verify: verifySpec({ image: 'h', instance: 'i', id: 'v', volume, copyRel: 'c', depsRel: null, command: ['npm'], memoryBytes: 1, pidsLimit: 64, nanoCpus: 2e9 }),
      deps: depsSpec({ image: 'n', instance: 'i', id: 'd', volume, depsRel: 'deps/k', network: 'n', nanoCpus: 1e9 }),
    };
    assert.deepEqual(Object.fromEntries(Object.entries(specs).map(([k, v]) => [k, v.HostConfig.NanoCpus])), { agent: 2e9, export: 1e9, verify: 2e9, deps: 1e9 });
  });
});

describe('restart after a crash', () => {
  it('removes verify copies, the crashed run\'s task and export, trims its output and aborts a half-done git am', async () => {
    const data = tempDir();
    const config = loadConfig({
      RUNNER_BIND: '127.0.0.1',
      RUNNER_DATA_DIR: data,
      RUNNER_DATA_VOLUME: 'unused',
      RUNNER_OUT_NETWORK: 'unused',
      RUNNER_HARNESS_IMAGE: 'unused',
      RUNNER_EGRESS_IMAGE: 'unused',
      RUNNER_NPM_IMAGE: 'unused',
      RUNNER_KEPT_TRANSCRIPT_MB: '1',
    });
    // Docker lists nothing left over.
    const docker: Docker = { request: () => Promise.resolve({ status: 200, body: Buffer.from('[]') }) };
    const store = new Store(data);
    await store.load();

    const wsDir = path.join(data, 'ws', 'wcrash');
    const base = path.join(wsDir, 'base');
    mkdirSync(path.join(base, 'src'), { recursive: true });
    writeFileSync(path.join(base, 'src', 'a.txt'), 'one\n');
    sh(base, ['init', '-q']);
    sh(base, ['add', '-A']);
    sh(base, ['commit', '-q', '-m', 'init']);
    const head = sh(base, ['rev-parse', 'HEAD']).trim();
    sh(base, ['checkout', '-q', '--detach', head]);
    // A patch that does not apply leaves git am half done, as a crash in the middle of an apply would.
    const mbox = path.join(wsDir, 'bad.mbox');
    writeFileSync(mbox, 'From 0000000000000000000000000000000000000000 Mon Sep 17 00:00:00 2001\nFrom: Test Author <author@example.invalid>\nDate: Mon, 1 Jan 2026 00:00:00 +0000\nSubject: [PATCH] change\n\n---\ndiff --git a/src/b.txt b/src/b.txt\n--- a/src/b.txt\n+++ b/src/b.txt\n@@ -1 +1 @@\n-x\n+y\n');
    assert.throws(() => sh(base, ['am', '-q', mbox]));
    assert.ok(existsSync(path.join(base, '.git', 'rebase-apply')));
    rmSync(mbox);

    const ws = { id: 'wcrash', repo: 'o/n', ref: 'main', base_sha: head, default_branch: 'main', head_sha: head, created_at: new Date().toISOString(), deps: { key: null, status: 'none' }, last_inspection: null, created_branches: [], pushes: [], tags: [], active_run: 'rcrash', runs: ['rcrash'], identity_terms: [] } as WorkspaceRecord;
    await store.saveWorkspace(ws);
    const run = { id: 'rcrash', workspace_id: 'wcrash', status: 'running', error: null, timings: {}, result: null, findings: [], summary_findings: [] } as unknown as RunRecord;
    await store.saveRun(run);

    mkdirSync(path.join(wsDir, 'verify', 'vdead', 'src'), { recursive: true });
    writeFileSync(path.join(wsDir, 'verify', 'vdead', 'src', 'x'), 'x');
    mkdirSync(path.join(wsDir, 'work'), { recursive: true });
    const runDir = path.join(wsDir, 'runs', 'rcrash');
    for (const sub of ['task', 'export/patches', 'out/sub']) mkdirSync(path.join(runDir, sub), { recursive: true });
    writeFileSync(path.join(runDir, 'task', 'task.json'), '{}');
    writeFileSync(path.join(runDir, 'export', 'patches', '0001-x.patch'), 'x');
    writeFileSync(path.join(runDir, 'out', 'sub', 'big'), Buffer.alloc(1000));
    writeFileSync(path.join(runDir, 'out', 'transcript.jsonl'), `${'{"type":"line"}\n'.repeat(200_000)}`);
    writeFileSync(path.join(runDir, 'out', 'result.json'), `{"outcome":"error","final_message":"x","usage":${'['.repeat(50_000)}${']'.repeat(50_000)}}`);

    // A workspace whose making was cut short before its record was saved, and an entry the runner did not make.
    const orphan = path.join(data, 'ws', 'w0011223344556677');
    mkdirSync(path.join(orphan, 'base', 'src'), { recursive: true });
    writeFileSync(path.join(orphan, 'base', 'src', 'a.txt'), 'one\n');
    mkdirSync(path.join(data, 'ws', 'notes'));

    const runner = new Runner(config, docker, store, () => undefined, testTable());
    await runner.recover();

    assert.equal(existsSync(orphan), false, 'a workspace directory with no record is removed');
    assert.deepEqual(readdirSync(path.join(data, 'ws')).sort(), ['notes', 'wcrash']);
    assert.equal(existsSync(path.join(base, '.git', 'rebase-apply')), false, 'git am was aborted');
    assert.equal(sh(base, ['rev-parse', 'HEAD']).trim(), head);
    assert.deepEqual(existsSync(path.join(wsDir, 'verify')) ? readdirSync(path.join(wsDir, 'verify')) : [], []);
    assert.equal(existsSync(path.join(wsDir, 'work')), false);
    assert.equal(existsSync(path.join(runDir, 'task')), false);
    assert.equal(existsSync(path.join(runDir, 'export')), false);
    assert.deepEqual(readdirSync(path.join(runDir, 'out')).sort(), ['result.json', 'transcript.jsonl']);
    const transcript = readFileSync(path.join(runDir, 'out', 'transcript.jsonl'), 'utf8');
    assert.ok(statSync(path.join(runDir, 'out', 'transcript.jsonl')).size <= 1024 * 1024 + 200);
    const lines = transcript.trimEnd().split('\n');
    assert.equal(lines.at(-2), '{"type":"line"}');
    assert.match(lines.at(-1) ?? '', /^\{"type":"runner_truncated",/);
    assert.deepEqual(JSON.parse(readFileSync(path.join(runDir, 'out', 'result.json'), 'utf8')), { outcome: 'error', final_message: 'x', result_trusted: false });
    assert.equal(store.runs.get('rcrash')?.status, 'failed');
    // The cut is in the run record, since an agent can write a marker line itself.
    const saved = JSON.parse(readFileSync(path.join(data, 'state', 'runs', 'rcrash.json'), 'utf8')) as RunRecord;
    assert.equal(saved.transcript_truncated, true);
    assert.equal(saved.transcript_kept_bytes, lines.slice(0, -1).join('\n').length + 1);
  });
});

describe('the export outcome', () => {
  it('turns the export script\'s own exit codes and a passed disk cap into a refusal with a rule of its own', () => {
    const rules = (r: ReturnType<typeof exportRefusal>): string[] => (Array.isArray(r) ? r.map((f) => f.rule) : []);
    assert.equal(exportRefusal(0, null), null);
    // Each refusal has a rule of its own and says that nothing was applied.
    assert.deepEqual(rules(exportRefusal(3, null)), ['export_too_large', 'patch_not_applied']);
    assert.deepEqual(rules(exportRefusal(4, null)), ['too_many_commits', 'patch_not_applied']);
    assert.deepEqual(rules(exportRefusal(-1, 'bytes')), ['export_too_large', 'patch_not_applied']);
    assert.deepEqual(rules(exportRefusal(0, 'entries')), ['export_too_large', 'patch_not_applied']);
    // Any other failure is an error of the run, not a finding.
    assert.equal(exportRefusal(1, null), 'error');
  });
});

