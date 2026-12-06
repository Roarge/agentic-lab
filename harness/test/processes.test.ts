import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { endLeftovers, leftovers, listProcesses, standing, type ProcessInfo } from '../src/processes.js';

const p = (pid: number, ppid: number, state = 'S'): ProcessInfo => ({ pid, ppid, state });

describe('the processes the agent left behind', () => {
  it('are every other running process when the harness is PID 1, and only its descendants otherwise', () => {
    const all = [p(1, 0), p(7, 1), p(8, 7), p(9, 1, 'Z'), p(12, 1, 'R')];
    assert.deepEqual(leftovers(all, 1), [7, 8, 12]);
    const host = [p(1, 0), p(50, 1), p(60, 50), p(61, 60), p(62, 61), p(70, 1), p(63, 60, 'Z')];
    assert.deepEqual(leftovers(host, 60), [61, 62]);
  });

  it('under a known init at PID 1, are every process but the init and the harness, orphans included', () => {
    const all = [p(1, 0), p(7, 1), p(20, 7), p(21, 1), p(22, 21), p(23, 1, 'Z')];
    assert.deepEqual(leftovers(all, 7, true), [20, 21, 22]);
    // An unknown process at PID 1 is not taken as an init: only descendants then.
    assert.deepEqual(leftovers(all, 7, false), [20]);
  });

  it('let the harness load skills only as PID 1 or as the one child of a known init', () => {
    assert.equal(standing([p(1, 0)], 1, false), 'pid1');
    assert.equal(standing([p(1, 0), p(7, 1)], 7, true), 'under-init');
    assert.equal(standing([p(1, 0), p(7, 1)], 7, false), 'none');
    assert.equal(standing([p(1, 0), p(7, 1), p(8, 1)], 7, true), 'none');
    assert.equal(standing([p(1, 0), p(5, 1), p(7, 5)], 7, true), 'none');
  });

  it('reads its own process from /proc', () => {
    const me = listProcesses().find((x) => x.pid === process.pid);
    assert.equal(me?.ppid, process.ppid);
  });

  it('stops each before it kills any, looks again, and ends when none is left', async () => {
    let alive = new Set([7, 8]);
    const signals: string[] = [];
    const ended = await endLeftovers({
      self: 1,
      list: () => [p(1, 0), ...[...alive].map((pid) => p(pid, 1))],
      kill: (pid, signal) => {
        signals.push(`${signal}:${String(pid)}`);
        if (signal === 'SIGKILL') alive = new Set([...alive].filter((x) => x !== pid));
      },
      pauseMs: 1,
    });
    assert.deepEqual(ended, [7, 8]);
    assert.deepEqual(signals, ['SIGSTOP:7', 'SIGSTOP:8', 'SIGKILL:7', 'SIGKILL:8']);
  });

  it('refuses to go on when a process outlives every round', async () => {
    await assert.rejects(
      endLeftovers({ self: 1, list: () => [p(1, 0), p(9, 1)], kill: () => undefined, rounds: 3, pauseMs: 1 }),
      /still running: 9/,
    );
  });

  it('ends a process that outlived its shell and kept rewriting the copy, so the next copy stays as written', (t) => {
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'linger.js');
    // A temporary directory of its own, so that the process it starts touches no other test's copies.
    const own = mkdtempSync(path.join(tmpdir(), 'linger-tmp-'));
    t.after(() => {
      rmSync(own, { recursive: true, force: true });
    });
    const run = spawnSync('unshare', ['--user', '--map-root-user', '--pid', '--fork', '--mount-proc', process.execPath, script], {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, TMPDIR: own },
    });
    if (run.error !== undefined || (run.status !== 0 && /unshare/.test(run.stderr))) {
      t.skip(`no new PID namespace here: ${(run.stderr || String(run.error)).trim().slice(0, 120)}`);
      return;
    }
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(run.stdout.trim().split('\n').pop() ?? '{}') as Record<string, unknown>;
    assert.equal(report['pid'], 1);
    assert.equal(report['standing'], 'pid1');
    // Node does not reap what it did not start, so the ended processes stay as zombies.
    assert.ok((report['zombies'] as number) >= 1);
    assert.equal(report['changedBefore'], true, 'the lingering process changed the first copy');
    assert.equal(report['probeChanged'], true, 'a new copy made beside the process was changed as well');
    assert.ok((report['runningBefore'] as number) >= 1);
    assert.ok((report['ended'] as number) >= 1);
    assert.equal(report['runningAfter'], 0);
    assert.equal(report['intactAfter'], true);
  });

  it('under an init at PID 1, which the runner starts the container with, ends the same process and leaves no zombie', (t) => {
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'linger.js');
    const own = mkdtempSync(path.join(tmpdir(), 'linger-tmp-'));
    t.after(() => {
      rmSync(own, { recursive: true, force: true });
    });
    // A shell reaps every child it is given, adopted orphans included, while it waits for its own.
    // Copied under the name tini, it stands for Docker's init, which the harness knows by name.
    const shell = realpathSync('/bin/sh');
    const init = path.join(own, 'tini');
    copyFileSync(shell, init);
    chmodSync(init, 0o755);
    const run = spawnSync('unshare', ['--user', '--map-root-user', '--pid', '--fork', '--mount-proc', init, '-c', `"${process.execPath}" "${script}"; exit $?`], {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, TMPDIR: own },
    });
    if (run.error !== undefined || (run.status !== 0 && /unshare/.test(run.stderr))) {
      t.skip(`no new PID namespace here: ${(run.stderr || String(run.error)).trim().slice(0, 120)}`);
      return;
    }
    assert.equal(run.status, 0, run.stderr);
    const report = JSON.parse(run.stdout.trim().split('\n').pop() ?? '{}') as Record<string, unknown>;
    assert.notEqual(report['pid'], 1);
    assert.equal(report['standing'], 'under-init');
    assert.equal(report['changedBefore'], true);
    assert.equal(report['probeChanged'], true);
    assert.ok((report['ended'] as number) >= 1);
    assert.equal(report['runningAfter'], 0);
    assert.equal(report['intactAfter'], true);
    assert.equal(report['zombies'], 0);
  });
});
