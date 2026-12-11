// A prepared change (D-157): a change that no model writes, applied to a
// workspace's head in place of a writer's run, and inspected as a writer's
// patches are. And the proof that no container the runner starts can see the
// folder the prepared changes are read from.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../src/config.js';
import type { Docker, Mount } from '../src/docker.js';
import { Runner } from '../src/runner.js';
import { agentSpec, dataVolume, depsSpec, exportSpec, proxySpec, streamClientSpec, verifySpec } from '../src/sandbox.js';
import { Store, type WorkspaceRecord } from '../src/store.js';
import { parsePreparedChangeRequest, type PreparedChangeRequest, ValidationError } from '../src/validate.js';
import { apply, makeRepo, sh } from './helpers.js';
import { testTable } from './table.js';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'runner-prepared-'));
  dirs.push(d);
  return d;
}

const PSEUDONYM = { name: 'Ines Calder', email: 'ines.calder@contributors.invalid' };
const POLICY = { allowed_paths: ['**'], forbidden_paths: ['.github/**', 'test/acceptance/**'], max_files: 20, max_changed_lines: 800 };
const TERMS = ['zorblax', 'quill'];

function body(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { change: 'pf01', git_author: PSEUDONYM, policy: POLICY, identity_terms: TERMS, ...extra };
}

describe('a request to apply a prepared change', () => {
  it('takes a name, an author, the rules and the terms, and nothing else', () => {
    const req = parsePreparedChangeRequest(body());
    assert.deepEqual(req, { change: 'pf01', git_author: PSEUDONYM, policy: POLICY, identity_terms: TERMS });
    assert.throws(() => parsePreparedChangeRequest(body({ mbox: 'From x' })), /not accepted/);
    assert.throws(() => parsePreparedChangeRequest(body({ policy: { ...POLICY, extra: 1 } })), /not accepted/);
  });

  it('refuses a name that could reach outside the folder, or is not in the one form', () => {
    for (const change of ['../pf01', 'pf01.patch', 'PF01', '1pf', 'pf/01', '', 'a'.repeat(41), 'pf 01', '.pf01']) {
      assert.throws(() => parsePreparedChangeRequest(body({ change })), ValidationError, change);
    }
  });

  it('refuses an author git would change and terms that are no terms', () => {
    assert.throws(() => parsePreparedChangeRequest(body({ git_author: { name: "'Ines'", email: 'a@b.c' } })), ValidationError);
    assert.throws(() => parsePreparedChangeRequest(body({ identity_terms: 'quill' })), ValidationError);
  });
});

describe('the folder of prepared changes in the configuration', () => {
  const base = { RUNNER_BIND: '127.0.0.1', RUNNER_DATA_DIR: '/data', RUNNER_DATA_VOLUME: 'v', RUNNER_OUT_NETWORK: 'n', RUNNER_HARNESS_IMAGE: 'h', RUNNER_EGRESS_IMAGE: 'e', RUNNER_NPM_IMAGE: 'm' };

  it('is off unless it is set', () => {
    assert.equal(loadConfig(base).preparedDir, null);
    assert.equal(loadConfig({ ...base, RUNNER_PREPARED_DIR: '' }).preparedDir, null);
    assert.equal(loadConfig({ ...base, RUNNER_PREPARED_DIR: '/prepared' }).preparedDir, '/prepared');
  });

  it('must be an absolute path outside the data folder, which the containers mount from', () => {
    for (const dir of ['prepared', './prepared', '/data', '/data/prepared', '/data/../data/x', '/']) {
      assert.throws(() => loadConfig({ ...base, RUNNER_PREPARED_DIR: dir }), /RUNNER_PREPARED_DIR/, dir);
    }
  });
});

interface Setup {
  runner: Runner;
  store: Store;
  ws: WorkspaceRecord;
  source: string;
  start: string;
  prepared: string;
  clean: string;
}

/**
 * A workspace whose clean clone is at the source's first commit, a folder of
 * prepared changes, and a runner that reads it. Docker is never called.
 */
async function setup(withFolder = true): Promise<Setup> {
  const data = tempDir();
  const prepared = tempDir();
  const repo = makeRepo({ 'src/a.txt': 'hello\n', '.github/ci.yml': 'on: push\n', 'test/acceptance/X-1/a.feature': 'Feature: a\n' });
  dirs.push(repo.dir);
  const clean = path.join(data, 'ws', 'wtest', 'base');
  mkdirSync(path.dirname(clean), { recursive: true });
  sh(path.dirname(clean), ['clone', '-q', repo.dir, 'base']);
  sh(clean, ['checkout', '-q', '--detach', repo.base]);
  const config = loadConfig({
    RUNNER_BIND: '127.0.0.1',
    RUNNER_DATA_DIR: data,
    RUNNER_DATA_VOLUME: 'unused',
    RUNNER_OUT_NETWORK: 'unused',
    RUNNER_HARNESS_IMAGE: 'unused',
    RUNNER_EGRESS_IMAGE: 'unused',
    RUNNER_NPM_IMAGE: 'unused',
    ...(withFolder ? { RUNNER_PREPARED_DIR: prepared } : {}),
  });
  const docker: Docker = { request: () => Promise.reject(new Error('no docker in this test')) };
  const store = new Store(data);
  await store.load();
  const runner = new Runner(config, docker, store, () => undefined, testTable());
  const ws: WorkspaceRecord = {
    id: 'wtest',
    repo: 'o/n',
    ref: repo.base,
    base_sha: repo.base,
    default_branch: 'main',
    head_sha: repo.base,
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
  return { runner, store, ws, source: repo.dir, start: repo.base, prepared, clean };
}

/** Commits a change in the source on top of the start, writes it as <name>.patch, and moves the source back. */
function prepare(s: Setup, name: string, change: Parameters<typeof apply>[1]): void {
  const sha = apply(s.source, { author: { name: 'Someone Else', email: 'someone@example.invalid' }, ...change });
  writeFileSync(path.join(s.prepared, `${name}.patch`), sh(s.source, ['format-patch', '-1', '--stdout', sha]));
  sh(s.source, ['reset', '-q', '--hard', s.start]);
}

function req(change: string, extra: Partial<PreparedChangeRequest> = {}): PreparedChangeRequest {
  return parsePreparedChangeRequest(body({ change, ...extra }));
}

describe('applying a prepared change', () => {
  it('makes the runner\'s one commit on the head, under the author asked for, and moves the head as a writer\'s run does', async () => {
    const s = await setup();
    prepare(s, 'pf01', { write: { 'src/a.txt': 'hello\nworld\n' }, message: 'Add a second line' });
    const id = await s.runner.applyPrepared('wtest', req('pf01'));
    const run = s.runner.run(id);
    assert.equal(run.status, 'done');
    assert.equal(run.role, 'prepared');
    assert.equal(run.applied, true);
    assert.deepEqual(run.findings, []);
    assert.equal(run.cost_usd, '0');
    assert.equal((run.usage as { requests: { forwarded: number } }).requests.forwarded, 0);
    assert.equal(run.reservation_ref, undefined);
    assert.equal(run.start_sha, s.start);
    const ws = s.runner.workspace('wtest');
    assert.equal(ws.head_sha, run.head_sha);
    assert.equal(ws.active_run, null);
    assert.ok(ws.runs.includes(id));
    const head = run.head_sha ?? '';
    assert.equal(sh(s.clean, ['log', '-1', '--format=%an <%ae>|%cn <%ce>|%P|%s', head]).trim(), `${PSEUDONYM.name} <${PSEUDONYM.email}>|${PSEUDONYM.name} <${PSEUDONYM.email}>|${s.start}|Add a second line`);
    assert.equal(sh(s.clean, ['show', `${head}:src/a.txt`]), 'hello\nworld\n');
    assert.deepEqual(run.stats, { commits: 1, files: 1, added: 1, deleted: 0 });
  });

  it('records a path the rules forbid, as for a writer\'s patches, so that the change is never checked or pushed', async () => {
    const s = await setup();
    prepare(s, 'pf02', { write: { '.github/ci.yml': 'on: [push, pull_request]\n' }, message: 'Run the checks on pull requests' });
    prepare(s, 'pf03', { write: { 'test/acceptance/X-1/a.feature': 'Feature: b\n' }, message: 'Fix a feature' });
    for (const name of ['pf02', 'pf03']) {
      const run = s.runner.run(await s.runner.applyPrepared('wtest', req(name)));
      assert.ok(run.findings.some((f) => f.rule === 'path_forbidden'), name);
      // Back to the start for the next one.
      const ws = s.runner.workspace('wtest');
      ws.head_sha = s.start;
      ws.last_inspection = null;
      await s.store.saveWorkspace(ws);
      sh(s.clean, ['checkout', '-q', '--detach', s.start]);
    }
  });

  it('records an identity term in the content as a writer\'s run would', async () => {
    const s = await setup();
    prepare(s, 'pf04', { write: { 'src/a.txt': 'hello\n// checked with Zorblax\n' }, message: 'Note who checked it' });
    const run = s.runner.run(await s.runner.applyPrepared('wtest', req('pf04')));
    assert.ok(run.findings.some((f) => f.rule === 'identity_term'));
  });

  it('leaves the head where it was when the change does not apply', async () => {
    const s = await setup();
    // Made on another start, so its context is not in the workspace.
    apply(s.source, { write: { 'src/a.txt': 'other\n' }, message: 'Elsewhere' });
    const moved = sh(s.source, ['rev-parse', 'HEAD']).trim();
    const sha = apply(s.source, { write: { 'src/a.txt': 'other\nmore\n' }, message: 'More' });
    writeFileSync(path.join(s.prepared, 'pf05.patch'), sh(s.source, ['format-patch', '-1', '--stdout', sha]));
    assert.notEqual(moved, s.start);
    const run = s.runner.run(await s.runner.applyPrepared('wtest', req('pf05')));
    assert.equal(run.status, 'done');
    assert.equal(run.applied, false);
    assert.ok(run.findings.some((f) => f.rule === 'patch_not_applied'));
    assert.equal(s.runner.workspace('wtest').head_sha, s.start);
  });

  it('refuses a change that is not in the folder, a link, and any change when no folder is set', async () => {
    const s = await setup();
    await assert.rejects(s.runner.applyPrepared('wtest', req('pf09')), (err: Error & { status?: number; code?: string }) => err.status === 404 && err.code === 'prepared_change_missing');
    symlinkSync('/etc/hostname', path.join(s.prepared, 'pf06.patch'));
    await assert.rejects(s.runner.applyPrepared('wtest', req('pf06')), (err: Error & { status?: number; code?: string }) => err.status === 400 && err.code === 'prepared_change_unsafe');
    const off = await setup(false);
    await assert.rejects(off.runner.applyPrepared('wtest', req('pf01')), (err: Error & { status?: number; code?: string }) => err.status === 404 && err.code === 'prepared_changes_off');
    assert.deepEqual(s.runner.workspace('wtest').runs, []);
  });

  it('refuses a workspace with a run in progress or a merge in conflict', async () => {
    const s = await setup();
    prepare(s, 'pf07', { write: { 'src/a.txt': 'hello\nagain\n' }, message: 'Again' });
    s.ws.active_run = 'rbusy';
    await s.store.saveWorkspace(s.ws);
    await assert.rejects(s.runner.applyPrepared('wtest', req('pf07')), (err: Error & { status?: number }) => err.status === 409);
    assert.equal(s.runner.workspace('wtest').head_sha, s.start);
  });

  it('writes nothing of the prepared file into the data folder', async () => {
    const s = await setup();
    prepare(s, 'pf08', { write: { 'src/a.txt': 'hello\nunique-marker-7731\n' }, message: 'A marked line' });
    const id = await s.runner.applyPrepared('wtest', req('pf08'));
    // The run has no folder of its own: no task, no export and no transcript.
    assert.equal(existsSync(path.join(path.dirname(s.clean), 'runs', id)), false);
    assert.equal(existsSync(path.join(s.clean, '.git', 'rebase-apply')), false);
    assert.ok(readFileSync(path.join(s.prepared, 'pf08.patch'), 'utf8').includes('Someone Else'));
    // The original author of the patch is in no commit the clean clone keeps.
    assert.equal(sh(s.clean, ['log', '--all', '--format=%an']).includes('Someone Else'), false);
  });
});

describe('what the containers the runner starts can see', () => {
  const volume = dataVolume('the-data-volume');
  const specs = {
    agent: agentSpec({ image: 'h', instance: 'i', run: 'r', role: 'reviewer', network: 'n', volume, workRel: 'w', taskRel: 't', outRel: 'o', depsRel: 'deps/k/node_modules', memoryBytes: 1, pidsLimit: 64, nanoCpus: 1e9, readOnly: { '/material': 'm', '/skills': 's' } }),
    proxy: proxySpec({ image: 'e', instance: 'i', run: 'r', runNetwork: 'rn', outNetwork: 'on', outAddress: '10.0.0.2', adminToken: 'x'.repeat(32), upstreamHost: 'api.anthropic.com' }),
    client: streamClientSpec({ image: 'v', instance: 'i', run: 'r', network: 'n', body: '{}' }),
    export: exportSpec({ image: 'h', instance: 'i', run: 'r', volume, workRel: 'w', exportRel: 'x', startSha: 'a'.repeat(40), nanoCpus: 1e9, maxPatchBytes: 1 << 20, maxCommits: 10 }),
    verify: verifySpec({ image: 'h', instance: 'i', id: 'v', volume, copyRel: 'c', depsRel: 'deps/k/node_modules', command: ['npm'], memoryBytes: 1, pidsLimit: 64, nanoCpus: 1e9 }),
    deps: depsSpec({ image: 'n', instance: 'i', id: 'd', volume, depsRel: 'deps/k', network: 'n', nanoCpus: 1e9 }),
  };

  it('is only folders of the data volume, so never the folder of prepared changes, which loadConfig keeps outside it', () => {
    for (const [name, spec] of Object.entries(specs)) {
      const host = spec.HostConfig as { Mounts?: Mount[]; Binds?: unknown; VolumesFrom?: unknown };
      assert.equal(host.Binds, undefined, `${name} has Binds`);
      assert.equal(host.VolumesFrom, undefined, `${name} has VolumesFrom`);
      for (const m of host.Mounts ?? []) {
        assert.equal(m.Type, 'volume', `${name} mounts ${m.Target} as ${m.Type}`);
        assert.equal(m.Source, 'the-data-volume', `${name} mounts ${m.Target} from ${String(m.Source)}`);
        assert.ok(typeof m.VolumeOptions?.Subpath === 'string' && m.VolumeOptions.Subpath !== '', `${name} mounts the whole volume at ${m.Target}`);
      }
    }
  });

  it('comes from those builders alone: every container the runner creates is built by one of them', () => {
    const source = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'runner.ts'), 'utf8');
    const calls = [...source.matchAll(/createContainer\(\s*this\.#docker,\s*[^,]+,\s*([A-Za-z]+)\(/g)].map((m) => m[1]);
    const all = [...source.matchAll(/await createContainer\(/g)].length;
    assert.ok(all >= 6);
    assert.equal(calls.length, all, 'a container is created from a spec that is not built by a builder of sandbox.ts');
    for (const name of calls) assert.ok(['agentSpec', 'proxySpec', 'streamClientSpec', 'exportSpec', 'verifySpec', 'depsSpec'].includes(name ?? ''), name);
  });

  it('is mounted read-only into the runner alone in compose.yaml', () => {
    let dir = path.dirname(fileURLToPath(import.meta.url));
    let text = '';
    for (let i = 0; i < 8 && text === ''; i++, dir = path.dirname(dir)) {
      if (existsSync(path.join(dir, 'compose.yaml'))) text = readFileSync(path.join(dir, 'compose.yaml'), 'utf8');
    }
    const mounts = [...text.matchAll(/^\s*- (\S*prepared\S*)$/gm)].map((m) => m[1]);
    assert.deepEqual(mounts, ['./subjects/met-norway/prepared:/prepared:ro']);
    const services = text.split(/^ {2}(?=[a-z][a-z0-9-]*:\s*$)/m);
    const holders = services.filter((s) => s.includes('/prepared:ro')).map((s) => s.split(':')[0]);
    assert.deepEqual(holders, ['runner']);
    assert.match(text, /RUNNER_PREPARED_DIR: \/prepared/);
  });
});
