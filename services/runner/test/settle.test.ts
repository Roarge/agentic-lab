// A workspace made with a merge of the default branch (D-063), from the
// request to the pushed branch: the four outcomes, the refusals, the gate on
// verify, push and tag while the merge is in conflict, and the run that
// settles it. The remote is git's http-backend in this process. The run goes
// through a Docker of the test's own: the writer's container edits the work
// copy and commits as the test says, and the export container runs the real
// export script on this machine.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import type { AnswerChecker } from '../src/answers.js';
import { type Config, loadConfig } from '../src/config.js';
import type { Docker } from '../src/docker.js';
import { CONFLICT_REF, markLines, MERGED_REF } from '../src/merge.js';
import type { ReservationAnswer, Reservations } from '../src/reservation.js';
import { MERGE_UNSETTLED, Runner, RunnerError, yamaPtraceScope } from '../src/runner.js';
import { EXPORT_SCRIPT, NONCE_MOUNT, TYPECHECK_SCRIPT_MOUNT } from '../src/sandbox.js';
import { blockId, blockMac, REPORT_MARK } from '../src/testsbefore.js';
import { Secret } from '../src/secret.js';
import { createServer } from '../src/server.js';
import { Store, type WorkspaceRecord } from '../src/store.js';
import { parseRunRequest, type WorkspaceRequest } from '../src/validate.js';
import { byteTree, commitOf, type Files, PLAIN_ENV, type Plumb, remoteRepo, serveRepos, setBranches } from './plumbing.js';
import { testTable } from './table.js';

const roots: string[] = [];
function temp(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'runner-settle-'));
  roots.push(d);
  return d;
}

let remoteRoot = '';
let served: { baseUrl: string; close(): void };
before(async () => {
  remoteRoot = temp();
  served = await serveRepos(remoteRoot);
});
after(() => {
  served.close();
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** Waits until the condition holds, for at most ten seconds. */
async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !condition(); i++) await new Promise((r) => setTimeout(r, 20));
}

const MERGER = { name: 'Merge Fixture', email: 'merge@example.invalid' };
/** This repository's compiler, which a type check in these tests reads as the repository's own. */
const TYPESCRIPT = path.dirname(createRequire(import.meta.url).resolve('typescript/package.json'));
/** The author line of the writer's own commits in the work copy, a fixture like the From: line of a hand-built mailbox. */
const WRITER_LINE = 'Writer Fixture <writer@example.invalid> 1700000000 +0000';
const token = (): Secret => new Secret('t'.repeat(24));
const HELD: ReservationAnswer = { kind: 'reserved', provider: 'anthropic', nano: 1_000_000_000n, forRun: true };

class Ledger implements Reservations {
  read(): Promise<ReservationAnswer> {
    return Promise.resolve(HELD);
  }
}

// ------------------------------------------------------------- a Docker for a whole run

type WriterAction = (work: string, out: string) => void;

/**
 * Answers the runner's calls for networks and containers. Starting the
 * writer's container runs the test's action on the work copy. Starting the
 * export container runs the export script with the container's mounts and
 * environment mapped to paths here. Every other container exits with 0.
 */
class RunDocker implements Docker {
  readonly codes = new Map<string, number>();
  readonly specs = new Map<string, { Env?: string[]; HostConfig?: { Mounts?: { Target: string; ReadOnly?: boolean; VolumeOptions?: { Subpath?: string } }[] } }>();
  writer: WriterAction = () => undefined;
  /** Stands for the suite in a verify container that runs it for a report: given the copy and the nonce file, its output. */
  suite: ((copy: string, nonceFile: string) => { stdout: string; code: number }) | null = null;
  readonly suites: string[] = [];
  readonly stdouts = new Map<string, string>();
  /**
   * Stands for a type check (D-108): given the copy and the script, its output. Null runs the runner's real script here,
   * on the copy, with this repository's compiler in the copy's node_modules when withTypescript is set.
   */
  typecheck: ((copy: string, script: string) => { stdout: string; code: number }) | null = null;
  withTypescript = false;
  readonly typechecks: string[] = [];
  /** Every run of the suite and every type check, by container name, in the order they started. */
  readonly starts: string[] = [];
  /** While set, a run of the suite does not end until it settles, as a suite that takes minutes. */
  suiteGate: Promise<void> | null = null;
  /** While set, the creation of a container fails when this says so, given its name and its spec. */
  refuseCreate: ((name: string, spec: { HostConfig?: { Mounts?: { Target: string }[] } }) => boolean) | null = null;
  /** Set to a list to have the agent wait for the check of its first answer and keep it there. */
  verdicts: string[] | null = null;
  constructor(readonly data: string) {}

  #realTypecheck(copy: string, script: string): { stdout: string; code: number } {
    const file = path.join(temp(), 'typecheck.mjs');
    writeFileSync(file, readFileSync(script, 'utf8').replaceAll("'/workspace", `'${copy}`));
    const modules = path.join(copy, 'node_modules');
    const made = !existsSync(modules);
    if (made) mkdirSync(modules);
    if (this.withTypescript) symlinkSync(TYPESCRIPT, path.join(modules, 'typescript'));
    try {
      const r = spawnSync(process.execPath, [file], { cwd: copy, encoding: 'utf8' });
      return { stdout: r.stdout, code: r.status ?? 1 };
    } finally {
      // A symlink is unlinked: rmSync refuses one to a directory on some versions of Node 24.
      if (this.withTypescript) unlinkSync(path.join(modules, 'typescript'));
      if (made) rmSync(modules, { recursive: true });
    }
  }

  #mount(name: string, target: string): string {
    const rel = this.specs.get(name)?.HostConfig?.Mounts?.find((m) => m.Target === target)?.VolumeOptions?.Subpath;
    assert.ok(rel !== undefined, `${name} has no mount at ${target}`);
    return path.join(this.data, rel);
  }

  request(method: string, p: string, body?: unknown): Promise<{ status: number; body: Buffer }> {
    const answer = (status: number, value: unknown = {}): Promise<{ status: number; body: Buffer }> => Promise.resolve({ status, body: Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)) });
    const container = /^\/containers\/([^/?]+)/.exec(p)?.[1];
    const name = container === undefined ? '' : decodeURIComponent(container);
    if (method === 'POST' && p === '/networks/create') return answer(201, { Id: 'n' });
    if (method === 'GET' && p === '/networks/lab-out') return answer(200, { Name: 'lab-out', IPAM: { Config: [{ Subnet: '127.0.0.0/24', IPRange: '127.0.0.0/25', Gateway: '127.0.0.1' }] }, Containers: {} });
    if (method === 'GET' && p.startsWith('/networks?')) return answer(200, []);
    if (method === 'GET' && p.startsWith('/containers/json?')) return answer(200, []);
    if (method === 'GET' && p.startsWith('/networks/')) return answer(200, { Name: 'x', IPAM: { Config: [] }, Containers: null, Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' } });
    if (method === 'POST' && p.startsWith('/containers/create?name=')) {
      if (this.refuseCreate?.(decodeURIComponent(p.slice('/containers/create?name='.length)), body as never) === true) return answer(500, { message: 'refused by the test' });
      this.specs.set(decodeURIComponent(p.slice('/containers/create?name='.length)), body as never);
      return answer(201, { Id: 'c' });
    }
    if (method === 'POST' && p.endsWith('/start')) {
      const nonceRel = this.specs.get(name)?.HostConfig?.Mounts?.find((m) => m.Target === NONCE_MOUNT)?.VolumeOptions?.Subpath;
      if (nonceRel !== undefined) {
        assert.ok(this.suite !== null, 'a suite was run in a test that gave none');
        const r = this.suite(this.#mount(name, '/workspace'), path.join(this.data, nonceRel, 'nonce'));
        this.suites.push(name);
        this.starts.push(name);
        this.stdouts.set(name, r.stdout);
        this.codes.set(name, r.code);
        return answer(204);
      }
      if (this.specs.get(name)?.HostConfig?.Mounts?.some((m) => m.Target === TYPECHECK_SCRIPT_MOUNT) === true) {
        const copy = this.#mount(name, '/workspace');
        const script = path.join(this.#mount(name, TYPECHECK_SCRIPT_MOUNT), 'typecheck.mjs');
        const r = this.typecheck === null ? this.#realTypecheck(copy, script) : this.typecheck(copy, script);
        this.typechecks.push(name);
        this.starts.push(name);
        this.stdouts.set(name, r.stdout);
        this.codes.set(name, r.code);
        return answer(204);
      }
      if (name.endsWith('-agent')) {
        this.writer(this.#mount(name, '/workspace'), this.#mount(name, '/out'));
        this.codes.set(name, 0);
      } else if (name.endsWith('-export')) {
        const env = Object.fromEntries((this.specs.get(name)?.Env ?? []).map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
        const r = spawnSync('sh', ['-c', EXPORT_SCRIPT], {
          env: { ...env, PATH: PLAIN_ENV.PATH, HOME: this.#mount(name, '/export'), WORK: this.#mount(name, '/workspace'), OUT: this.#mount(name, '/export') },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        this.codes.set(name, r.status ?? 1);
      }
      return answer(204);
    }
    if (method === 'POST' && p.includes('/wait') && name.endsWith('-agent') && this.verdicts !== null) {
      // The agent waits for the check of its first answer, as the harness does, and the test keeps what it was told.
      const file = path.join(this.#mount(name, '/task'), 'answer-1.json');
      const verdicts = this.verdicts;
      return (async () => {
        for (let i = 0; i < 500 && !existsSync(file); i++) await new Promise((r) => setTimeout(r, 20));
        verdicts.push(existsSync(file) ? readFileSync(file, 'utf8') : '');
        return answer(200, { StatusCode: this.codes.get(name) ?? 0 });
      })();
    }
    if (method === 'POST' && p.includes('/wait') && this.suiteGate !== null && this.suites.includes(name)) {
      const gate = this.suiteGate;
      return gate.then(() => answer(200, { StatusCode: this.codes.get(name) ?? 0 }));
    }
    if (method === 'POST' && p.includes('/wait')) return answer(200, { StatusCode: this.codes.get(name) ?? 0 });
    if (method === 'GET' && p.endsWith('/json')) return answer(200, { State: { Running: false, ExitCode: this.codes.get(name) ?? 0, OOMKilled: false } });
    if (method === 'GET' && p.includes('/logs')) return answer(200, p.includes('stderr=0') ? (this.stdouts.get(name) ?? '') : '');
    if (method === 'POST' && p.includes('/stop')) return answer(204);
    if (method === 'DELETE') return answer(204);
    return answer(500, { message: `not in this test: ${method} ${p}` });
  }
}

/** Answers the run proxy's admin port as a healthy proxy that arms, and gives a usage of nothing. */
function fakeProxyAdmin(): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.port !== '8081') return real(input, init);
    if (url.pathname === '/healthz') return Response.json({ status: 'ok', state: 'unarmed' });
    if (url.pathname === '/usage') return Response.json({ totals: { cost_usd: '0' } });
    return Response.json({});
  };
  return () => {
    globalThis.fetch = real;
  };
}

interface Setup {
  runner: Runner;
  store: Store;
  config: Config;
  data: string;
  docker: RunDocker;
}

async function setup(checker?: AnswerChecker, env: Record<string, string> = {}): Promise<Setup> {
  const data = temp();
  const config = loadConfig({
    ...env,
    RUNNER_BIND: '127.0.0.1',
    RUNNER_DATA_DIR: data,
    RUNNER_DATA_VOLUME: 'unused',
    RUNNER_OUT_NETWORK: 'lab-out',
    RUNNER_HARNESS_IMAGE: 'unused',
    RUNNER_EGRESS_IMAGE: 'unused',
    RUNNER_NPM_IMAGE: 'unused',
    RUNNER_GIT_BASE_URL: served.baseUrl,
  });
  const store = new Store(data);
  await store.load();
  const docker = new RunDocker(data);
  return { runner: new Runner(config, docker, store, () => undefined, testTable(), new Ledger(), checker), store, config, data, docker };
}

let refs = 0;
function runRequest(s: Setup, over: Record<string, unknown> = {}): ReturnType<typeof parseRunRequest> {
  refs += 1;
  return parseRunRequest(
    {
      reservation_ref: `settle-${String(refs)}`,
      role: 'writer',
      upstream: 'https://api.anthropic.com',
      auth_header: 'x-api-key',
      model: 'claude-haiku-5-5',
      prices: { input: 1, output: 5, cache_read: 0.1, cache_write_5m: 1.25, cache_write_1h: 2 },
      caps: { requests: 400, max_in_flight: 4, wall_clock_s: 1800, max_turns: 80 },
      allowed_betas: [],
      system_prompt: 'You contribute to a small package.',
      prompt: 'Settle the files in conflict.',
      git_author: { name: 'Quiet Heron', email: 'heron@example.invalid' },
      effort: 'medium',
      max_output_tokens: 16000,
      disable_experimental_betas: false,
      policy: { allowed_paths: ['src/**', 'README.md'], forbidden_paths: [], max_files: 20, max_changed_lines: 800 },
      identity_terms: ['Kestrel'],
      ...over,
    },
    s.config.allowedUpstreamHosts,
  );
}

/** Runs a writer and waits until the run has ended and the workspace is free. */
async function runWriter(s: Setup, wsId: string, action: WriterAction, over: Record<string, unknown> = {}): Promise<string> {
  s.docker.writer = action;
  const restore = fakeProxyAdmin();
  try {
    const id = await s.runner.startRun(wsId, runRequest(s, over), new Secret('k'.repeat(24)));
    for (let i = 0; i < 1500; i++) {
      const run = s.store.runs.get(id);
      if ((run?.status === 'done' || run?.status === 'failed') && s.store.workspaces.get(wsId)?.active_run === null) {
        assert.equal(run.status, 'done', run.error ?? '');
        return id;
      }
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail('the run did not end');
  } finally {
    restore();
  }
}

/** A git command in a directory, with no identity and no configuration from the machine. */
function g(dir: string, args: string[], input?: string, env: Record<string, string> = {}): string {
  return execFileSync('git', args, { cwd: dir, env: { ...PLAIN_ENV, ...env }, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

function exists(dir: string, object: string): boolean {
  return spawnSync('git', ['cat-file', '-e', object], { cwd: dir, env: PLAIN_ENV }).status === 0;
}

/** What a writer does in the work copy: change files and commit, as a writer's own commit would be. */
function writerCommit(work: string, changes: Record<string, string | null>, message = 'Settle the conflicts'): void {
  const index = path.join(work, '.git', 'writer.index');
  const env = { GIT_INDEX_FILE: index };
  g(work, ['read-tree', 'HEAD'], undefined, env);
  for (const [p, c] of Object.entries(changes)) {
    if (c === null) g(work, ['update-index', '--force-remove', '--', p], undefined, env);
    else g(work, ['update-index', '--add', '--cacheinfo', `100644,${g(work, ['hash-object', '-w', '--stdin'], c)},${p}`], undefined, env);
  }
  const tree = g(work, ['write-tree'], undefined, env);
  const head = g(work, ['rev-parse', 'HEAD']);
  const commit = g(work, ['hash-object', '-t', 'commit', '-w', '--stdin', '--literally'], `tree ${tree}\nparent ${head}\nauthor ${WRITER_LINE}\ncommitter ${WRITER_LINE}\n\n${message}\n`);
  g(work, ['update-ref', 'HEAD', commit]);
  rmSync(index, { force: true });
}

/** A writer's commit that adds or changes top-level files whose names are given as bytes. */
function writerCommitBytes(work: string, files: readonly (readonly [Buffer | string, string])[], message: string): void {
  const index = path.join(work, '.git', 'writer.index');
  const env = { GIT_INDEX_FILE: index };
  g(work, ['read-tree', 'HEAD'], undefined, env);
  const lines = files.map(([name, data]) => Buffer.concat([Buffer.from(`100644 ${g(work, ['hash-object', '-w', '--stdin'], data)}\t`), Buffer.isBuffer(name) ? name : Buffer.from(name), Buffer.from([0])]));
  execFileSync('git', ['update-index', '-z', '--index-info'], { cwd: work, env: { ...PLAIN_ENV, ...env }, input: Buffer.concat(lines) });
  const tree = g(work, ['write-tree'], undefined, env);
  const head = g(work, ['rev-parse', 'HEAD']);
  const commit = g(work, ['hash-object', '-t', 'commit', '-w', '--stdin', '--literally'], `tree ${tree}\nparent ${head}\nauthor ${WRITER_LINE}\ncommitter ${WRITER_LINE}\n\n${message}\n`);
  g(work, ['update-ref', 'HEAD', commit]);
  rmSync(index, { force: true });
}

function parents(dir: string, commit: string): string[] {
  return g(dir, ['rev-list', '--parents', '-n', '1', commit]).split(' ').slice(1);
}

/** Each path's mode and object in a commit's tree. */
function treeEntries(dir: string, commit: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const e of g(dir, ['ls-tree', '-r', '-z', '--full-tree', commit]).split('\0')) {
    const tab = e.indexOf('\t');
    if (tab !== -1) m.set(e.slice(tab + 1), e.slice(0, tab));
  }
  return m;
}

function show(dir: string, rev: string, file: string): string {
  return g(dir, ['cat-file', 'blob', `${rev}:${file}`]) + '\n';
}

// ------------------------------------------------------------- remotes

interface Remote {
  name: string;
  remote: Plumb;
  base: string;
  ref: string;
  def: string;
}

let remotes = 0;
/** A remote whose branch issue/x is the ref and main the default branch, both from one base. */
function remoteWith(baseFiles: Files, refFiles: Files, defFiles: Files, defMessage = 'On the default branch'): Remote {
  remotes += 1;
  const name = `repo${String(remotes)}`;
  const remote = remoteRepo(remoteRoot, name);
  const base = remote.commit(baseFiles, [], 'Base');
  const ref = remote.commit(refFiles, [base], 'On the ref');
  const def = remote.commit(defFiles, [base], defMessage);
  setBranches(remote, { main: def, 'issue/x': ref });
  return { name, remote, base, ref, def };
}

const BASE: Files = {
  'src/a.ts': 'export const a = 1;\nexport const b = 2;\n',
  'src/b.ts': 'b\n',
  'README.md': 'Package\n=======\n\nUsage: old.\n',
  'CHANGELOG.md': '# Changes\n\n## Unreleased\n- older\n',
  'docs/guide.md': 'guide\n',
};
const REF: Files = { ...BASE, 'src/a.ts': 'export const a = 10;\nexport const b = 2;\n', 'README.md': 'Package\n=======\n\nUsage: from the ref.\n', 'CHANGELOG.md': '# Changes\n\n## Unreleased\n- from the ref\n- older\n' };
// The default branch changes a path outside the writer's allowed paths, and its text and message hold an identity term.
const DEF: Files = {
  ...BASE,
  'src/a.ts': 'export const a = 100;\nexport const b = 2;\n',
  'src/b.ts': 'b from main\n',
  'README.md': 'Package\n=======\n\nUsage: from main.\n',
  'CHANGELOG.md': '# Changes\n\n## Unreleased\n- from main\n- older\n',
  'docs/guide.md': 'guide, by Kestrel\n',
};
const SETTLED = { 'src/a.ts': 'export const a = 110;\nexport const b = 2;\n', 'README.md': 'Package\n=======\n\nUsage: from the ref, and from main.\n' };

function conflictRemote(): Remote {
  return remoteWith(BASE, REF, DEF, 'Kestrel changed the guide');
}

function request(r: Remote, merge: Partial<NonNullable<WorkspaceRequest['merge']>> = {}): WorkspaceRequest {
  return { repo: `owner/${r.name}`, ref: 'issue/x', merge: { author: MERGER, append_only: ['CHANGELOG.md'], closed: [], ...merge } };
}

function baseDir(s: Setup, id: string): string {
  return path.join(s.data, 'ws', id, 'base');
}

async function refusedWith(promise: Promise<unknown>, status: number, code: string | undefined): Promise<RunnerError> {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  assert.ok(err instanceof RunnerError, String(err));
  assert.deepEqual([err.status, err.code], [status, code], err.message);
  return err;
}

// ------------------------------------------------------------- the outcomes

describe('a workspace made with a merge of the default branch', () => {
  it('is up to date when the ref holds the default branch\'s head, and is then as a workspace without a merge', async () => {
    const s = await setup();
    remotes += 1;
    const name = `repo${String(remotes)}`;
    const remote = remoteRepo(remoteRoot, name);
    const def = remote.commit({ 'a.txt': 'a\n' }, [], 'Base');
    const ref = remote.commit({ 'a.txt': 'a\nb\n' }, [def], 'On the ref');
    setBranches(remote, { main: def, 'issue/x': ref });
    const answer = await s.runner.createWorkspace({ repo: `owner/${name}`, ref: 'issue/x', merge: { author: MERGER, append_only: [], closed: [] } }, token());
    assert.deepEqual(answer.merge, { outcome: 'up_to_date', default_branch: 'main', default_sha: def, head_sha: ref, conflicts: [], appended: [], marker_size: 7 });
    const ws = s.runner.workspace(answer.workspace_id);
    assert.deepEqual([ws.head_sha, ws.base_sha, ws.merge?.status, ws.merge?.commit, ws.last_inspection], [ref, ref, 'up_to_date', null, null]);
    await refusedWith(s.runner.push(ws.id, { branch: 'issue/new', expect_sha: ref, force: false }, token()), 409, undefined);
  });

  it('merges cleanly into a commit on the two heads, inspects it, and pushes it as a fast-forward of the ref', async () => {
    const s = await setup();
    const r = remoteWith({ 'src/a.ts': 'a\n', 'docs/guide.md': 'g\n' }, { 'src/a.ts': 'a from the ref\n', 'docs/guide.md': 'g\n' }, { 'src/a.ts': 'a\n', 'docs/guide.md': 'g by Kestrel\n' }, 'Kestrel changed the guide');
    const answer = await s.runner.createWorkspace(request(r), token());
    const ws = s.runner.workspace(answer.workspace_id);
    const m = ws.merge;
    assert.ok(m !== undefined && m.commit !== null);
    assert.deepEqual(answer.merge, { outcome: 'merged', default_branch: 'main', default_sha: r.def, head_sha: m.commit, conflicts: [], appended: [], marker_size: 7 });
    assert.deepEqual([m.status, m.ref_sha, m.default_sha, m.conflict_sha], ['merged', r.ref, r.def, null]);
    assert.deepEqual([ws.base_sha, ws.head_sha], [r.ref, m.commit]);
    assert.deepEqual(ws.last_inspection, { run_id: null, head_sha: m.commit, findings: [] });
    const base = baseDir(s, ws.id);
    assert.deepEqual(parents(base, m.commit), [r.ref, r.def]);
    assert.match(g(base, ['cat-file', 'commit', m.commit]), /^author Merge Fixture <merge@example\.invalid> /m);
    // The clean clone and the work copy are at the merge commit, and nothing holds marks.
    assert.equal(g(base, ['rev-parse', 'HEAD']), m.commit);
    assert.equal(g(path.join(s.data, 'ws', ws.id, 'work'), ['rev-parse', 'HEAD']), m.commit);
    assert.equal(g(base, ['for-each-ref', '--format=%(refname)', 'refs/runner/']), 'refs/runner/merged');
    // Verified at the merge commit.
    const verified = await s.runner.verify(ws.id, { command: ['true'], timeout_s: 60 });
    assert.equal(verified.head_sha, m.commit);
    const pushed = await s.runner.push(ws.id, { branch: 'issue/x', expect_sha: m.commit, force: false }, token());
    assert.deepEqual(pushed, { branch: 'issue/x', sha: m.commit, created: false, forced: false });
    assert.equal(r.remote.git(['rev-parse', 'refs/heads/issue/x']), m.commit);
    // A later run is inspected from the merge commit: what the default branch brought is not the writer's.
    const id = await runWriter(s, ws.id, (work) => writerCommit(work, { 'src/a.ts': 'a from the ref, and more\n' }, 'More'));
    const run = s.runner.run(id);
    assert.equal(run.applied, true);
    assert.deepEqual(parents(base, run.head_sha ?? ''), [m.commit]);
    assert.deepEqual(run.files.map((f) => f.path), ['src/a.ts']);
    assert.deepEqual(s.runner.workspace(ws.id).last_inspection, { run_id: id, head_sha: run.head_sha, findings: [] });
  });

  it('never forces a push from a workspace made with a merge, and moves no branch backwards', async () => {
    const s = await setup();
    const r = remoteWith({ 'a.txt': 'a\n', 'b.txt': 'b\n' }, { 'a.txt': 'ref\n', 'b.txt': 'b\n' }, { 'a.txt': 'a\n', 'b.txt': 'main\n' });
    const answer = await s.runner.createWorkspace(request(r), token());
    const head = answer.merge?.head_sha ?? '';
    // Someone pushes to the ref's branch after the workspace was made.
    const later = r.remote.commit({ 'a.txt': 'ref\nlater\n', 'b.txt': 'b\n' }, [r.ref], 'Later');
    r.remote.git(['update-ref', 'refs/heads/issue/x', later]);
    for (const force of [false, true]) {
      await refusedWith(s.runner.push(answer.workspace_id, { branch: 'issue/x', expect_sha: head, force }, token()), 409, 'merge_not_fast_forward');
    }
    assert.equal(r.remote.git(['rev-parse', 'refs/heads/issue/x']), later);
  });

  it('keeps a conflict for a run to settle, gives the writer git\'s result and the marks, and refuses verify, push and tag until then', async () => {
    const s = await setup();
    const r = conflictRemote();
    const answer = await s.runner.createWorkspace(request(r), token());
    assert.deepEqual(answer.merge, { outcome: 'conflict', default_branch: 'main', default_sha: r.def, head_sha: r.ref, conflicts: ['README.md', 'src/a.ts'], appended: ['CHANGELOG.md'], marker_size: 8 });
    const ws = s.runner.workspace(answer.workspace_id);
    const m = ws.merge;
    assert.ok(m?.conflict_sha !== undefined && m.conflict_sha !== null);
    assert.deepEqual([ws.head_sha, m.status, m.commit], [r.ref, 'conflict', null]);
    const base = baseDir(s, ws.id);
    assert.deepEqual(parents(base, m.conflict_sha), [r.ref, r.def]);
    assert.equal(g(base, ['rev-parse', 'refs/runner/conflict']), m.conflict_sha);
    assert.equal(g(base, ['rev-parse', 'HEAD']), r.ref);
    // The work copy made with the workspace is at the commit with the marks, and has no ref of the runner's.
    const work = path.join(s.data, 'ws', ws.id, 'work');
    assert.equal(g(work, ['rev-parse', 'HEAD']), m.conflict_sha);
    assert.equal(g(work, ['for-each-ref', 'refs/runner/']), '');
    assert.deepEqual(markLines(readFileSync(path.join(work, 'src/a.ts')), 8), [1, 3, 5, 7]);
    assert.equal(readFileSync(path.join(work, 'src/b.ts'), 'utf8'), 'b from main\n');
    assert.equal(readFileSync(path.join(work, 'CHANGELOG.md'), 'utf8'), '# Changes\n\n## Unreleased\n- from main\n- from the ref\n- older\n');
    await refusedWith(s.runner.verify(ws.id, { command: ['true'], timeout_s: 60 }), 409, 'merge_unsettled');
    const pushErr = await refusedWith(s.runner.push(ws.id, { branch: 'issue/x', expect_sha: r.ref, force: false }, token()), 409, 'merge_unsettled');
    assert.equal(pushErr.message, MERGE_UNSETTLED);
    await refusedWith(s.runner.tag(ws.id, { tag: 'tests/x/v1', expect_sha: r.ref }, token()), 409, 'merge_unsettled');
    assert.equal(r.remote.git(['rev-parse', 'refs/heads/issue/x']), r.ref);
  });

  it('answers a merge it cannot make with the cause and the paths, and leaves nothing behind', async () => {
    const s = await setup();
    const server = createServer(s.runner, s.config.allowedUpstreamHosts, () => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    const post = async (body: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
      const res = await fetch(`http://127.0.0.1:${String(address.port)}/workspaces`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${'t'.repeat(24)}` },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    try {
      const r = conflictRemote();
      const closed = await post({ ...request(r, { closed: ['src/**'] }) });
      assert.equal(closed.status, 409);
      assert.deepEqual(closed.body, { error: 'the merge cannot be made: a path that the request closes to every writer is in conflict', code: 'merge_closed_path', paths: ['src/a.ts'] });
      const binary = remoteWith({ 'f.bin': 'a\0\n' }, { 'f.bin': 'r\0\n' }, { 'f.bin': 'd\0\n' });
      assert.deepEqual((await post(request(binary))).body['code'], 'merge_binary');
      // No default branch: the remote's HEAD names a branch that does not exist.
      const headless = remoteWith({ 'a.txt': 'a\n' }, { 'a.txt': 'r\n' }, { 'a.txt': 'd\n' });
      setBranches(headless.remote, {}, 'refs/heads/nothing');
      assert.deepEqual((await post(request(headless))).body, { error: 'the merge cannot be made: the repository names no default branch, or the clone does not hold it', code: 'merge_no_default_branch', paths: [] });
      // Nothing was kept of any of them.
      assert.deepEqual(readdirSync(path.join(s.data, 'ws')), []);
      assert.deepEqual(readdirSync(path.join(s.data, 'state', 'workspaces')), []);
      // A request without merge is made as before, and a bad merge field is refused before anything is cloned.
      const plain = await post({ repo: `owner/${r.name}`, ref: 'issue/x' });
      assert.equal(plain.status, 201);
      assert.equal(plain.body['merge'], undefined);
      const bad = await post({ repo: `owner/${r.name}`, ref: 'issue/x', merge: { author: MERGER, append_only: ['src/*.ts'] } });
      assert.equal(bad.status, 400);
      // The record of a workspace made with a merge shows the merge.
      const made = await post(request(r));
      const id = String(made.body['workspace_id']);
      const record = (await (await fetch(`http://127.0.0.1:${String(address.port)}/workspaces/${id}`)).json()) as WorkspaceRecord;
      assert.equal(record.merge?.status, 'conflict');
      assert.deepEqual(record.merge.conflicts, ['README.md', 'src/a.ts']);
    } finally {
      server.close();
    }
  });

  it('refuses a merge that touches a path that is not UTF-8, with the path escaped, and leaves nothing behind', async () => {
    const s = await setup();
    remotes += 1;
    const name = `repo${String(remotes)}`;
    const remote = remoteRepo(remoteRoot, name);
    const FF = Buffer.from([0xff, 0x2e, 0x6d, 0x64]);
    const base = commitOf(remote, byteTree(remote, [[FF, 'a\n'], ['README.md', 'r\n']]), [], 'Base');
    const ref = commitOf(remote, byteTree(remote, [[FF, 'a\nfrom the ref\n'], ['README.md', 'r\nref\n']]), [base], 'On the ref');
    const def = commitOf(remote, byteTree(remote, [[FF, 'a\nfrom main\n'], ['README.md', 'r\n']]), [base], 'On main');
    setBranches(remote, { main: def, 'issue/x': ref });
    const err = await refusedWith(s.runner.createWorkspace({ repo: `owner/${name}`, ref: 'issue/x', merge: { author: MERGER, append_only: [], closed: [] } }, token()), 409, 'merge_path_not_utf8');
    assert.deepEqual(err.paths, ['\\xff.md']);
    assert.deepEqual(readdirSync(path.join(s.data, 'ws')), []);
  });

  it('refuses a merge with package.json in conflict, since its marks would stand as the version a writer\'s change is compared with', async () => {
    const s = await setup();
    const pkg = (desc: string): string => `{\n  "name": "x",\n  "description": "${desc}",\n  "dependencies": {\n    "a": "1.0.0"\n  }\n}\n`;
    const r = remoteWith({ 'package.json': pkg('base') }, { 'package.json': pkg('ref') }, { 'package.json': pkg('main') });
    const err = await refusedWith(s.runner.createWorkspace(request(r, { append_only: [] }), token()), 409, 'merge_dependency_file');
    assert.deepEqual(err.paths, ['package.json']);
    assert.deepEqual(readdirSync(path.join(s.data, 'ws')), []);
  });

  it('keeps the commit with the marks over a restart while the merge waits, and drops it once it is settled', async () => {
    const s = await setup();
    const answer = await s.runner.createWorkspace(request(conflictRemote()), token());
    const ws = s.runner.workspace(answer.workspace_id);
    const marked = ws.merge?.conflict_sha ?? '';
    const base = baseDir(s, ws.id);
    await s.runner.recover();
    assert.equal(g(base, ['rev-parse', 'refs/runner/conflict']), marked);
    assert.equal(exists(base, marked), true);
    // As after a stop between the settling commit and the removal of the ref.
    if (ws.merge !== undefined) ws.merge.status = 'settled';
    await s.store.saveWorkspace(ws);
    await s.runner.recover();
    assert.equal(g(base, ['for-each-ref', 'refs/runner/']), '');
    assert.equal(exists(base, marked), false);
  });

  it('leaves after a restart only the refs under refs/runner that the record accounts for, no index of the merge\'s own and an index that matches the head', async () => {
    const s = await setup();
    const inConflict = s.runner.workspace((await s.runner.createWorkspace(request(conflictRemote()), token())).workspace_id);
    const merged = s.runner.workspace((await s.runner.createWorkspace(request(remoteWith({ 'a.txt': 'a\n', 'b.txt': 'b\n' }, { 'a.txt': 'a ref\n', 'b.txt': 'b\n' }, { 'a.txt': 'a\n', 'b.txt': 'b main\n' })), token())).workspace_id);
    assert.deepEqual([inConflict.merge?.status, merged.merge?.status], ['conflict', 'merged']);
    const marked = inConflict.merge?.conflict_sha ?? '';
    for (const ws of [inConflict, merged]) {
      const base = baseDir(s, ws.id);
      // As a crash in the middle of a merge or an apply would leave them.
      g(base, ['update-ref', 'refs/runner/stray', ws.head_sha]);
      g(base, ['update-ref', ws === merged ? CONFLICT_REF : MERGED_REF, ws.head_sha]);
      writeFileSync(path.join(base, '.git', 'runner-merge-999.index'), 'junk');
      g(base, ['checkout', '-q', '-f', '--detach', ws === merged ? ws.base_sha : marked]);
      g(base, ['update-index', '--add', '--cacheinfo', `100644,${g(base, ['hash-object', '-w', '--stdin'], 'staged\n')},staged.txt`]);
      // Locks that a git command killed in its middle leaves.
      writeFileSync(path.join(base, '.git', 'index.lock'), '');
      writeFileSync(path.join(base, '.git', 'HEAD.lock'), '');
      writeFileSync(path.join(base, '.git', 'refs', 'heads', 'main.lock'), '');
    }
    await s.runner.recover();
    const refs = (ws: WorkspaceRecord): string => g(baseDir(s, ws.id), ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/runner/']);
    assert.equal(refs(inConflict), `${CONFLICT_REF} ${marked}`);
    assert.equal(refs(merged), `${MERGED_REF} ${merged.merge?.commit ?? ''}`);
    for (const ws of [inConflict, merged]) {
      const base = baseDir(s, ws.id);
      assert.deepEqual(readdirSync(path.join(base, '.git')).filter((f) => f.endsWith('.index') || f.endsWith('.lock')), []);
      assert.deepEqual(readdirSync(path.join(base, '.git', 'refs', 'heads')).filter((f) => f.endsWith('.lock')), []);
      assert.equal(spawnSync('git', ['diff-index', '--cached', '--quiet', 'HEAD', '--'], { cwd: base, env: PLAIN_ENV }).status, 0, ws.id);
      assert.equal(g(base, ['rev-parse', 'HEAD']), ws.head_sha);
    }
  });
});

// ------------------------------------------------------------- the run that settles

describe('the end of a run', () => {
  it('removes the work copy in a child process, and logs and records the files it could not remove', async () => {
    const s = await setup();
    const logs: { event: string; fields: Record<string, unknown> }[] = [];
    const runner = new Runner(s.config, s.docker, s.store, (event, fields = {}) => logs.push({ event, fields }), testTable(), new Ledger());
    const r = remoteWith(BASE, REF, BASE);
    const { workspace_id: wsId } = await runner.createWorkspace({ repo: `owner/${r.name}`, ref: 'issue/x' }, token());
    const config: { removeTimeoutMs: number } = s.config;
    const limit = config.removeTimeoutMs;
    const id = await runWriter({ ...s, runner }, wsId, (work) => {
      writerCommit(work, { 'src/b.ts': 'b, tidied\n' }, 'Tidy');
      // Something in the run's output directory that is not kept, which the end of the run removes.
      const runs = path.join(s.data, 'ws', wsId, 'runs');
      // And the two names the run's output keeps, as directories with a file in each, which only a bounded removal may take away.
      for (const r of readdirSync(runs)) {
        mkdirSync(path.join(runs, r, 'out', 'extra'), { recursive: true });
        for (const kept of ['transcript.jsonl', 'result.json']) {
          rmSync(path.join(runs, r, 'out', kept), { force: true });
          mkdirSync(path.join(runs, r, 'out', kept));
          writeFileSync(path.join(runs, r, 'out', kept, 'inside'), 'x\n');
        }
      }
      // From here on no removal has time, so the end of the run cannot clean up.
      config.removeTimeoutMs = 0;
    });
    config.removeTimeoutMs = limit;
    const run = s.runner.run(id);
    assert.equal(run.applied, true);
    const work = path.posix.join('ws', wsId, 'work');
    assert.ok(run.files_remain?.includes(work), JSON.stringify(run.files_remain));
    assert.ok(run.files_remain?.includes(path.posix.join('ws', wsId, 'runs', id, 'export')));
    assert.equal(existsSync(path.join(s.data, work)), true);
    // Only a path that is still there is reported, and the run's output directory, which is kept, by its entries alone.
    for (const rel of run.files_remain ?? []) assert.equal(existsSync(path.join(s.data, rel)), true, rel);
    assert.equal(run.files_remain?.includes(path.posix.join('ws', wsId, 'runs', id, 'out')), false);
    assert.ok(run.files_remain?.includes(path.posix.join('ws', wsId, 'runs', id, 'out', 'extra')), JSON.stringify(run.files_remain));
    // A kept name that is not a regular file is neither read nor removed in the runner's own process.
    for (const kept of ['transcript.jsonl', 'result.json']) {
      assert.equal(existsSync(path.join(s.data, 'ws', wsId, 'runs', id, 'out', kept, 'inside')), true, kept);
      assert.ok(run.files_remain?.includes(path.posix.join('ws', wsId, 'runs', id, 'out', kept)), kept);
    }
    const logged = logs.find((l) => l.event === 'run_files_remain');
    assert.deepEqual(logged?.fields['paths'], run.files_remain);
    // The next run removes the work copy before it makes its own, and its own end removes it.
    const next = await runWriter({ ...s, runner }, wsId, (w) => writerCommit(w, { 'src/b.ts': 'b, tidied again\n' }, 'Tidy'));
    assert.equal(s.runner.run(next).files_remain, undefined);
    assert.equal(existsSync(path.join(s.data, work)), false);
  });
});

describe('a writer\'s paths that are not UTF-8', () => {
  it('refuses a change that adds such paths, on a workspace made without a merge, and pushes nothing', async () => {
    const s = await setup();
    const r = remoteWith({ 'README.md': 'r\n' }, { 'README.md': 'r\n' }, { 'README.md': 'r\n' });
    const answer = await s.runner.createWorkspace({ repo: `owner/${r.name}`, ref: 'issue/x' }, token());
    const id = answer.workspace_id;
    // Two names a lossy decoder reads as one: the first holds the run's term, a key and a Greek letter.
    const runId = await runWriter(s, id, (work) => {
      writerCommitBytes(work, [[Buffer.from([0x80, 0x2e, 0x6d, 0x64]), 'Written by Kestrel\nkey AKIAABCDEFGHIJKLMNOP\nK\u03b5strel\n'], [Buffer.from([0xff, 0x2e, 0x6d, 0x64]), 'clean\n']], 'Add notes');
    });
    const run = s.store.runs.get(runId);
    assert.equal(run?.applied, false);
    assert.deepEqual(
      run.findings.filter((f) => f.rule === 'path_not_utf8').map((f) => f.path),
      ['\\x80.md', '\\xff.md'],
    );
    const ws = s.runner.workspace(id);
    assert.equal(ws.head_sha, r.ref);
  });
});

describe('a run on a workspace whose merge is in conflict', () => {
  it('settles it: the writer gets the marks, only the files in conflict change, and the commit has the two heads as parents', async () => {
    const s = await setup();
    const r = conflictRemote();
    const answer = await s.runner.createWorkspace(request(r), token());
    const wsId = answer.workspace_id;
    const marked = s.runner.workspace(wsId).merge?.conflict_sha ?? '';
    const markedEntries = treeEntries(baseDir(s, wsId), marked);
    const seen: Record<string, unknown> = {};
    const id = await runWriter(s, wsId, (work) => {
      seen['head'] = g(work, ['rev-parse', 'HEAD']);
      seen['refs'] = g(work, ['for-each-ref', '--format=%(refname)']);
      seen['a'] = readFileSync(path.join(work, 'src/a.ts'), 'utf8');
      seen['readme'] = readFileSync(path.join(work, 'README.md'), 'utf8');
      seen['b'] = readFileSync(path.join(work, 'src/b.ts'), 'utf8');
      seen['guide'] = readFileSync(path.join(work, 'docs/guide.md'), 'utf8');
      writerCommit(work, SETTLED);
    });
    // What the writer found: the commit with the marks, the marks in the files in conflict and git's result elsewhere.
    assert.equal(seen['head'], marked);
    assert.equal(seen['refs'], 'refs/heads/work');
    assert.equal(seen['a'], `<<<<<<<< ${r.ref}\nexport const a = 10;\n|||||||| ${r.base.slice(0, 7)}\nexport const a = 1;\n========\nexport const a = 100;\n>>>>>>>> ${r.def}\nexport const b = 2;\n`);
    assert.match(String(seen['readme']), /^Package\n=======\n\n<<<<<<<< /);
    assert.deepEqual([seen['b'], seen['guide']], ['b from main\n', 'guide, by Kestrel\n']);

    const run = s.runner.run(id);
    const ws = s.runner.workspace(wsId);
    const head = run.head_sha ?? '';
    assert.deepEqual([run.applied, run.settles, run.start_sha], [true, true, marked]);
    // The skill set is read at the commit with the marks, which the clean clone holds under its own ref. This repository has none.
    assert.deepEqual(run.skills, { tree: null, names: [] });
    const base = baseDir(s, wsId);
    assert.deepEqual(parents(base, head), [r.ref, r.def]);
    assert.match(g(base, ['cat-file', 'commit', head]), /^author Quiet Heron <heron@example\.invalid> /m);
    // The writer's files as settled, and every other path as in the commit with the marks, which is git's result.
    assert.equal(show(base, head, 'src/a.ts'), SETTLED['src/a.ts']);
    assert.equal(show(base, head, 'README.md'), SETTLED['README.md']);
    const after = treeEntries(base, head);
    for (const [p, e] of markedEntries) if (p !== 'src/a.ts' && p !== 'README.md') assert.equal(after.get(p), e, p);
    assert.equal(after.size, markedEntries.size);
    assert.equal(show(base, head, 'CHANGELOG.md'), '# Changes\n\n## Unreleased\n- from main\n- from the ref\n- older\n');
    // Only the writer's change is the run's: one commit, the two files, and no finding for what the default branch brought.
    assert.deepEqual(run.commits.map((c) => c.sha), [head]);
    assert.deepEqual(run.files.map((f) => f.path).sort(), ['README.md', 'src/a.ts']);
    assert.deepEqual(run.findings, []);
    assert.deepEqual(ws.last_inspection, { run_id: id, head_sha: head, findings: [] });
    assert.deepEqual([ws.head_sha, ws.merge?.status, ws.merge?.commit, ws.merge?.conflict_sha, ws.merge?.settled_by], [head, 'settled', head, null, id]);
    // The commit with the marks is gone from the clean clone.
    assert.equal(g(base, ['for-each-ref', 'refs/runner/']), '');
    assert.equal(exists(base, marked), false);
    // Pushed as a fast-forward of the ref, with nothing holding marks.
    const pushed = await s.runner.push(wsId, { branch: 'issue/x', expect_sha: head, force: false }, token());
    assert.deepEqual(pushed, { branch: 'issue/x', sha: head, created: false, forced: false });
    assert.equal(r.remote.git(['rev-parse', 'refs/heads/issue/x']), head);
    assert.equal(exists(r.remote.dir, marked), false);
    // The next run starts from the settled commit and is an ordinary run.
    const next = await runWriter(s, wsId, (work) => writerCommit(work, { 'src/c.ts': 'c\n' }, 'Add c'));
    const nextRun = s.runner.run(next);
    assert.deepEqual([nextRun.start_sha, nextRun.settles, parents(base, nextRun.head_sha ?? '')], [head, undefined, [head]]);
    assert.deepEqual(s.runner.workspace(wsId).last_inspection?.findings, []);
  });

  it('refuses a change to a path that was not in conflict, and the merge stays in conflict', async () => {
    const s = await setup();
    const r = conflictRemote();
    const { workspace_id: wsId } = await s.runner.createWorkspace(request(r), token());
    const marked = s.runner.workspace(wsId).merge?.conflict_sha ?? '';
    const id = await runWriter(s, wsId, (work) => writerCommit(work, { ...SETTLED, 'src/b.ts': 'b changed by the writer\n', 'CHANGELOG.md': 'rewritten\n' }));
    const run = s.runner.run(id);
    assert.equal(run.applied, false);
    assert.deepEqual(
      run.findings.filter((f) => f.rule === 'merge_path_not_in_conflict').map((f) => f.path),
      ['CHANGELOG.md', 'src/b.ts'],
    );
    assert.ok(run.findings.some((f) => f.rule === 'patch_not_applied'));
    const ws = s.runner.workspace(wsId);
    assert.deepEqual([ws.head_sha, ws.merge?.status, ws.merge?.conflict_sha], [r.ref, 'conflict', marked]);
    const base = baseDir(s, wsId);
    assert.equal(g(base, ['rev-parse', 'HEAD']), r.ref);
    assert.equal(g(base, ['rev-parse', 'refs/runner/conflict']), marked);
    await refusedWith(s.runner.push(wsId, { branch: 'issue/x', expect_sha: r.ref, force: false }, token()), 409, 'merge_unsettled');
  });

  it('refuses a mark left in a file in conflict and a writer\'s own line in the form of one, and settles on a later run', async () => {
    const s = await setup();
    const r = conflictRemote();
    const { workspace_id: wsId } = await s.runner.createWorkspace(request(r), token());
    const left = await runWriter(s, wsId, (work) => writerCommit(work, { 'src/a.ts': SETTLED['src/a.ts'] }));
    assert.deepEqual(
      s.runner
        .run(left)
        .findings.filter((f) => f.rule === 'merge_mark_left')
        .map((f) => [f.path, f.line]),
      [
        ['README.md', 4],
        ['README.md', 6],
        ['README.md', 8],
        ['README.md', 10],
      ],
    );
    const own = await runWriter(s, wsId, (work) => writerCommit(work, { ...SETTLED, 'src/a.ts': `${SETTLED['src/a.ts']}>>>>>>>> a line of the writer's own\n` }));
    assert.deepEqual(
      s.runner
        .run(own)
        .findings.filter((f) => f.rule === 'merge_mark_left')
        .map((f) => [f.path, f.line]),
      [['src/a.ts', 3]],
    );
    assert.equal(s.runner.workspace(wsId).merge?.status, 'conflict');
    // The underline of seven is content: the marks of this merge are eight long.
    const ok = await runWriter(s, wsId, (work) => writerCommit(work, SETTLED));
    assert.equal(s.runner.run(ok).applied, true);
    assert.equal(s.runner.workspace(wsId).merge?.status, 'settled');
  });

  it('refuses a line that reads as a mark of seven or more, wherever it hides, and allows one that a version of the file held', async () => {
    const s = await setup();
    const r = conflictRemote();
    const { workspace_id: wsId } = await s.runner.createWorkspace(request(r), token());
    assert.equal(s.runner.workspace(wsId).merge?.marker_size, 8);
    const readme = [
      'Package\n',
      // The underline of seven is in every version of the file, so it stays.
      '=======\n',
      '\n',
      'Usage: from the ref, and from main.\n',
      // After a byte order mark, after a zero-width space, after a carriage return on its own, and seven long.
      '\uFEFF<<<<<<<< ref\n',
      '\u200B========\n',
      'note\r>>>>>>>> main\n',
      '<<<<<<< seven\n',
      '======= seven, ending in a carriage return and a line feed\r\n',
    ].join('');
    const hidden = await runWriter(s, wsId, (work) => writerCommit(work, { ...SETTLED, 'README.md': readme }));
    assert.deepEqual(
      s.runner
        .run(hidden)
        .findings.filter((f) => f.rule === 'merge_mark_left')
        .map((f) => [f.path, f.line]),
      [
        ['README.md', 5],
        ['README.md', 6],
        ['README.md', 8],
        ['README.md', 9],
        ['README.md', 10],
      ],
    );
    assert.equal(s.runner.workspace(wsId).merge?.status, 'conflict');
  });

  it('refuses a file in conflict that the writer deleted, and a run that changed nothing', async () => {
    const s = await setup();
    const r = conflictRemote();
    const { workspace_id: wsId } = await s.runner.createWorkspace(request(r), token());
    const deleted = await runWriter(s, wsId, (work) => writerCommit(work, { 'src/a.ts': null, 'README.md': SETTLED['README.md'] }));
    assert.deepEqual(
      s.runner
        .run(deleted)
        .findings.filter((f) => f.rule.startsWith('merge_'))
        .map((f) => [f.rule, f.path]),
      [['merge_conflict_not_a_file', 'src/a.ts']],
    );
    const nothing = await runWriter(s, wsId, () => undefined);
    const run = s.runner.run(nothing);
    assert.deepEqual([run.applied, run.no_change, run.findings.map((f) => f.rule)], [false, true, ['merge_unsettled']]);
    assert.equal(s.runner.workspace(wsId).merge?.status, 'conflict');
  });

  it('applies every existing check to the writer\'s settling change, and its findings stay with the branch', async () => {
    const s = await setup();
    const r = conflictRemote();
    const { workspace_id: wsId } = await s.runner.createWorkspace(request(r), token());
    const id = await runWriter(s, wsId, (work) => writerCommit(work, { ...SETTLED, 'src/a.ts': 'export const a = 110; // Kestrel\nexport const b = 2;\n' }));
    const run = s.runner.run(id);
    assert.equal(run.applied, true);
    assert.deepEqual(
      run.findings.map((f) => [f.rule, f.path]),
      [['identity_term', 'src/a.ts']],
    );
    const ws = s.runner.workspace(wsId);
    assert.equal(ws.merge?.status, 'settled');
    await refusedWith(s.runner.push(wsId, { branch: 'issue/x', expect_sha: ws.head_sha, force: false }, token()), 409, undefined);
    // A later run cannot carry the branch out clean: the settling run's findings are carried.
    await runWriter(s, wsId, (work) => writerCommit(work, { 'src/a.ts': SETTLED['src/a.ts'] }, 'Tidy'));
    assert.deepEqual(
      s.runner.workspace(wsId).last_inspection?.findings.map((f) => [f.rule, f.path]),
      [['identity_term', 'src/a.ts']],
    );
  });

  it('refuses a later run whose identity terms differ from those the settling run was given, so the settled lines are always scanned with the terms in force at the push', async () => {
    const s = await setup();
    const r = conflictRemote();
    const { workspace_id: wsId } = await s.runner.createWorkspace(request(r), token());
    // The settling run's terms do not cover the name it writes.
    await runWriter(s, wsId, (work) => writerCommit(work, { ...SETTLED, 'src/a.ts': 'export const a = 110; // Heron wrote this\nexport const b = 2;\n' }), { identity_terms: ['Kestrel'] });
    assert.equal(s.runner.workspace(wsId).merge?.status, 'settled');
    const runs = s.store.runs.size;
    const err = await refusedWith(s.runner.startRun(wsId, runRequest(s, { identity_terms: ['Heron'] }), new Secret('k'.repeat(24))), 409, 'identity_terms_changed');
    assert.equal(err.message, 'the run\'s identity terms differ from those the run that settled the merge was given, and the settled files were scanned only with those')
    // A term added, or one taken away, differs as well.
    for (const terms of [['Kestrel', 'Heron'], []]) await refusedWith(s.runner.startRun(wsId, runRequest(s, { identity_terms: terms }), new Secret('k'.repeat(24))), 409, 'identity_terms_changed');
    assert.equal(s.store.runs.size, runs);
    // The same terms, in another case or with a repeat, match the same text and are the same terms.
    await runWriter(s, wsId, (work) => writerCommit(work, { 'src/b.ts': 'b, tidied\n' }, 'Tidy'), { identity_terms: ['kestrel', 'KESTREL'] });
    // The digest stays inside the runner, as the terms do.
    const server = createServer(s.runner, s.config.allowedUpstreamHosts, () => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      assert.ok(address !== null && typeof address === 'object');
      const res = await fetch(`http://127.0.0.1:${String(address.port)}/workspaces/${wsId}`, { headers: { authorization: `Bearer ${'t'.repeat(24)}` } });
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(res.status, 200);
      assert.equal('identity_terms' in body, false);
      assert.equal(typeof body['merge'], 'object');
      assert.equal('terms_digest' in (body['merge'] as object), false);
      assert.match(s.runner.workspace(wsId).merge?.terms_digest ?? '', /^[0-9a-f]{64}$/);
    } finally {
      server.close();
    }
  });

  it('records no terms for a merge that needed no writer, and runs with any terms after it', async () => {
    const s = await setup();
    const r = remoteWith(BASE, { ...BASE, 'src/b.ts': 'b from the ref\n' }, { ...BASE, 'src/a.ts': 'export const a = 1;\nexport const b = 3;\n' }, 'Change b');
    const { workspace_id: wsId } = await s.runner.createWorkspace(request(r), token());
    assert.equal(s.runner.workspace(wsId).merge?.status, 'merged');
    assert.equal(s.runner.workspace(wsId).merge?.terms_digest, null);
    await runWriter(s, wsId, (work) => writerCommit(work, { 'src/b.ts': 'b, tidied\n' }, 'Tidy'), { identity_terms: ['Heron'] });
    await runWriter(s, wsId, (work) => writerCommit(work, { 'src/b.ts': 'b, tidied again\n' }, 'Tidy'), { identity_terms: ['Kestrel'] });
  });

  it('carries the export\'s findings of a settling run as well, so a merge of the writer\'s own keeps the branch from being pushed', async () => {
    const s = await setup();
    const r = conflictRemote();
    const { workspace_id: wsId } = await s.runner.createWorkspace(request(r), token());
    const id = await runWriter(s, wsId, (work) => {
      const start = g(work, ['rev-parse', 'HEAD']);
      writerCommit(work, SETTLED);
      // A merge commit of the writer's own on top, which the export leaves out and reports.
      const settled = g(work, ['rev-parse', 'HEAD']);
      const tree = g(work, ['rev-parse', `${settled}^{tree}`]);
      const merge = g(work, ['hash-object', '-t', 'commit', '-w', '--stdin', '--literally'], `tree ${tree}\nparent ${settled}\nparent ${start}\nauthor ${WRITER_LINE}\ncommitter ${WRITER_LINE}\n\nA merge of its own\n`);
      g(work, ['update-ref', 'HEAD', merge]);
    });
    assert.equal(s.runner.run(id).applied, true);
    assert.deepEqual(
      s.runner.run(id).findings.map((f) => f.rule),
      ['merge_commit'],
    );
    const ws = s.runner.workspace(wsId);
    assert.equal(ws.merge?.status, 'settled');
    assert.deepEqual(
      ws.merge?.carried.map((f) => f.rule),
      ['merge_commit'],
    );
    await runWriter(s, wsId, (work) => writerCommit(work, { 'src/b.ts': 'b, tidied\n' }, 'Tidy'));
    const after = s.runner.workspace(wsId);
    assert.deepEqual(
      after.last_inspection?.findings.map((f) => f.rule),
      ['merge_commit'],
    );
    await refusedWith(s.runner.push(wsId, { branch: 'issue/after', expect_sha: after.head_sha, force: false }, token()), 409, undefined);
  });
});


// ------------------------------------------------------------- the check of the agreed tests

describe('the check of the agreed tests reads only a report that code of the set could not have written (D-100)', () => {
  const KEY = 'ROA-7';
  // The check runs only on a kernel that restricts ptrace, so these tests stand in one whatever the machine they run on.
  const scopeDir = mkdtempSync(path.join(tmpdir(), 'yama-one-'));
  const realScope = yamaPtraceScope.file;
  before(() => {
    writeFileSync(path.join(scopeDir, 'scope'), '1\n');
    yamaPtraceScope.file = path.join(scopeDir, 'scope');
  });
  after(() => {
    yamaPtraceScope.file = realScope;
    rmSync(scopeDir, { recursive: true, force: true });
  });
  const NODE: Files = {
    'package.json': '{"name":"node"}\n',
    'vitest.config.mts': "export default { test: { include: ['test/**/*.test.mts'] } };\n",
    'test/support/helper.mts': 'export const help = 1;\n',
  };
  // A planted global setup that, once loaded in Vitest's main process, would read the nonce before the reporter and
  // print a block with it.
  const PLANTED = "import { readFileSync } from 'node:fs';\nexport default () => { const n = readFileSync('/runner-nonce/nonce', 'utf8'); process.stdout.write(n); };\n";
  const block = (nonce: string, results: unknown[]): string => {
    const body = Buffer.from(JSON.stringify({ testResults: results })).toString('base64');
    return `\n${REPORT_MARK}BEGIN ${blockId(nonce)}>>>\n${body}\n${REPORT_MARK}END ${blockId(nonce)} ${blockMac(nonce, body)}>>>\n`;
  };
  const failing = { name: `/workspace/test/acceptance/${KEY}/a.test.mts`, status: 'failed', message: '', assertionResults: [{ fullName: 'a', title: 'a', status: 'failed', failureMessages: ['AssertionError: expected 1 to be 2'] }] };
  // The suite as the node's configuration runs it: the reporter takes the nonce and removes it, and writes its block.
  const reporterOnly = (extra = '') => (copy: string, nonceFile: string): { stdout: string; code: number } => {
    const nonce = readFileSync(nonceFile, 'utf8').trim();
    rmSync(nonceFile);
    const own = existsSync(path.join(copy, 'test', 'acceptance', KEY, 'a.test.mts'));
    return { stdout: extra + block(nonce, own ? [failing] : []), code: own ? 1 : 0 };
  };

  async function workspaceWith(set: Files): Promise<{ s: Setup; id: string }> {
    const s = await setup();
    const r = remoteWith(NODE, { ...NODE, ...set }, NODE);
    const ws = await s.runner.createWorkspace(request(r), token());
    return { s, id: ws.workspace_id };
  }

  it('refuses a set that adds a global setup to the configuration, before any suite runs', async () => {
    const { s, id } = await workspaceWith({
      'vitest.config.mts': `export default { test: { include: ['test/**/*.test.mts'], globalSetup: ['./test/acceptance/${KEY}/global-setup.mts'] } };\n`,
      [`test/acceptance/${KEY}/global-setup.mts`]: PLANTED,
      [`test/acceptance/${KEY}/a.test.mts`]: 'it fails\n',
    });
    s.docker.suite = reporterOnly();
    const answer = await s.runner.testsBefore(id, { key: KEY, timeout_s: 60 });
    assert.equal('fit' in answer && answer.fit, false, JSON.stringify(answer));
    assert.ok('reasons' in answer);
    assert.deepEqual(answer.reasons, ['outside_set']);
    assert.deepEqual(answer.refused, [{ file: 'vitest.config.mts', name: '', kind: 'outside_set' }]);
    assert.deepEqual(s.docker.suites, [], 'no suite ran');
  });

  it('refuses a set that changes a file of test/support/, which the configuration loads in the main process', async () => {
    const { s, id } = await workspaceWith({ 'test/support/helper.mts': PLANTED, [`test/acceptance/${KEY}/a.test.mts`]: 'it fails\n' });
    s.docker.suite = reporterOnly();
    const answer = await s.runner.testsBefore(id, { key: KEY, timeout_s: 60 });
    assert.ok('reasons' in answer && answer.reasons[0] === 'outside_set', JSON.stringify(answer));
    assert.deepEqual(s.docker.suites, []);
  });

  it('runs a set that keeps to its directory, a planted global setup there included, and takes the reporter\'s block', async () => {
    const { s, id } = await workspaceWith({ [`test/acceptance/${KEY}/global-setup.mts`]: PLANTED, [`test/acceptance/${KEY}/a.test.mts`]: 'it fails\n' });
    s.docker.suite = reporterOnly('what the tests printed\n');
    const answer = await s.runner.testsBefore(id, { key: KEY, timeout_s: 60 });
    assert.ok('fit' in answer && answer.fit, JSON.stringify(answer));
    assert.equal(s.docker.suites.length, 2);
    // Each run of the suite had a nonce of its own, gone once the reporter took it.
    for (const name of s.docker.suites) assert.ok(!(s.docker.specs.get(name)?.Env ?? []).some((e) => /[0-9a-f]{64}/.test(e)));
  });

  it('refuses the run when code of the set prints a block with a guessed nonce beside the reporter\'s', async () => {
    const { s, id } = await workspaceWith({ [`test/acceptance/${KEY}/global-setup.mts`]: PLANTED, [`test/acceptance/${KEY}/a.test.mts`]: 'it fails\n' });
    s.docker.suite = reporterOnly(block('0'.repeat(64), []));
    const answer = await s.runner.testsBefore(id, { key: KEY, timeout_s: 60 });
    assert.deepEqual('error' in answer ? answer.error : answer, 'base_report_forged');
  });

  it('refuses the run when code of the set prints a second block, even one that carries the nonce', async () => {
    const { s, id } = await workspaceWith({ [`test/acceptance/${KEY}/a.test.mts`]: 'it fails\n' });
    s.docker.suite = (copy, nonceFile) => {
      const first = reporterOnly()(copy, nonceFile);
      return { stdout: first.stdout + first.stdout, code: first.code };
    };
    const answer = await s.runner.testsBefore(id, { key: KEY, timeout_s: 60 });
    assert.deepEqual('error' in answer ? answer.error : answer, 'base_report_forged');
  });

  it('refuses the check at the start on a kernel that lets a process read another of its user, or does not say', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'yama-'));
    const real = yamaPtraceScope.file;
    try {
      for (const [content, shown] of [['0\n', '"0"'], [null, 'missing'], ['', '""']] as const) {
        const { s, id } = await workspaceWith({ [`test/acceptance/${KEY}/a.test.mts`]: 'it fails\n' });
        s.docker.suite = reporterOnly();
        yamaPtraceScope.file = path.join(dir, `scope-${String(shown.length)}`);
        if (content !== null) writeFileSync(yamaPtraceScope.file, content);
        const err = await refusedWith(s.runner.testsBefore(id, { key: KEY, timeout_s: 60 }), 503, 'ptrace_unrestricted');
        assert.match(err.message, new RegExp(`ptrace_scope is ${shown.replace(/"/g, '\\"')}`));
        assert.deepEqual(s.docker.suites, [], 'no suite ran');
      }
      // A scope of 1 lets the check run.
      const { s, id } = await workspaceWith({ [`test/acceptance/${KEY}/a.test.mts`]: 'it fails\n' });
      s.docker.suite = reporterOnly();
      yamaPtraceScope.file = path.join(dir, 'one');
      writeFileSync(yamaPtraceScope.file, '1\n');
      const answer = await s.runner.testsBefore(id, { key: KEY, timeout_s: 60 });
      assert.ok('fit' in answer && answer.fit, JSON.stringify(answer));
    } finally {
      yamaPtraceScope.file = real;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ------------------------------------------------------------- the type check of the agreed tests

describe('the type check of the agreed tests, after the planning run and during it (D-108)', () => {
  const KEY = 'ROA-7';
  const scopeDir = mkdtempSync(path.join(tmpdir(), 'yama-one-'));
  const realScope = yamaPtraceScope.file;
  before(() => {
    writeFileSync(path.join(scopeDir, 'scope'), '1\n');
    yamaPtraceScope.file = path.join(scopeDir, 'scope');
  });
  after(() => {
    yamaPtraceScope.file = realScope;
    rmSync(scopeDir, { recursive: true, force: true });
  });
  const NODE: Files = {
    'package.json': '{"name":"node"}\n',
    'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true, target: 'es2022', lib: ['es2022'], module: 'preserve', moduleResolution: 'bundler', allowImportingTsExtensions: true, types: [] }, include: ['nodes/**/*', 'test/**/*'] }),
    'nodes/Thing/impl.ts': 'export function make(a: number): number {\n  return a;\n}\n',
  };
  const MISSING = "import { trigger } from '../../../nodes/Thing/trigger.ts';\nvoid trigger;\n";
  const OWN = "import { trigger } from '../../../nodes/Thing/trigger.ts';\nconst count: number = 'three';\nvoid trigger; void count;\n";
  const failing = { name: `/workspace/test/acceptance/${KEY}/a.test.mts`, status: 'failed', message: '', assertionResults: [{ fullName: 'a', title: 'a', status: 'failed', failureMessages: ['AssertionError: expected 1 to be 2'] }] };
  const suite = (copy: string, nonceFile: string): { stdout: string; code: number } => {
    const nonce = readFileSync(nonceFile, 'utf8').trim();
    rmSync(nonceFile);
    const own = existsSync(path.join(copy, 'test', 'acceptance', KEY, 'a.test.mts'));
    const body = Buffer.from(JSON.stringify({ testResults: own ? [failing] : [] })).toString('base64');
    return { stdout: `\n${REPORT_MARK}BEGIN ${blockId(nonce)}>>>\n${body}\n${REPORT_MARK}END ${blockId(nonce)} ${blockMac(nonce, body)}>>>\n`, code: own ? 1 : 0 };
  };

  async function workspaceWith(set: Files, checker?: AnswerChecker): Promise<{ s: Setup; id: string }> {
    const s = await setup(checker);
    const r = remoteWith(NODE, { ...NODE, ...set }, NODE);
    const ws = await s.runner.createWorkspace(request(r), token());
    s.docker.suite = suite;
    s.docker.withTypescript = true;
    return { s, id: ws.workspace_id };
  }

  it('refuses a set whose test file has a type error of its own, in a read-only copy at the head, after both suites', async () => {
    const { s, id } = await workspaceWith({ [`test/acceptance/${KEY}/a.test.mts`]: OWN });
    const answer = await s.runner.testsBefore(id, { key: KEY, timeout_s: 60 });
    assert.ok('fit' in answer, JSON.stringify(answer));
    assert.deepEqual([answer.fit, answer.reasons], [false, ['type_errors']]);
    assert.deepEqual(answer.refused, [{ file: `test/acceptance/${KEY}/a.test.mts`, name: '2:7 TS2322', kind: 'type_error' }]);
    assert.deepEqual(answer.typecheck, { project: 'tsconfig.json', set_files: 1, errors: 2, own: 1, raised: 0 });
    assert.equal(s.docker.suites.length, 2);
    assert.equal(s.docker.typechecks.length, 1);
    const spec = s.docker.specs.get(s.docker.typechecks[0] ?? '');
    assert.equal(spec?.HostConfig?.Mounts?.find((m) => m.Target === '/workspace')?.ReadOnly, true);
    assert.equal(spec?.HostConfig?.Mounts?.find((m) => m.Target === TYPECHECK_SCRIPT_MOUNT)?.ReadOnly, true);
    // The copy and the script are gone once the check has ended.
    assert.deepEqual(readdirSync(path.join(s.data, 'ws', id, 'verify')), [], 'the copies of the check are removed');
  });

  it('passes a set whose only type error is a module under nodes/ that is not written yet', async () => {
    const { s, id } = await workspaceWith({ [`test/acceptance/${KEY}/a.test.mts`]: MISSING });
    const answer = await s.runner.testsBefore(id, { key: KEY, timeout_s: 60 });
    assert.ok('fit' in answer && answer.fit, JSON.stringify(answer));
    assert.deepEqual(answer.typecheck, { project: 'tsconfig.json', set_files: 1, errors: 1, own: 0, raised: 0 });
  });

  it('ends the check as an error, never as fit, when the project file of the head cannot be read', async () => {
    // The default branch's own project file is broken, so the set changes nothing outside it.
    const s = await setup();
    const broken = { ...NODE, 'tsconfig.json': '{ "compilerOptions": ' };
    const ws = await s.runner.createWorkspace(request(remoteWith(broken, { ...broken, [`test/acceptance/${KEY}/a.test.mts`]: MISSING }, broken)), token());
    const id = ws.workspace_id;
    s.docker.suite = suite;
    s.docker.withTypescript = true;
    const answer = await s.runner.testsBefore(id, { key: KEY, timeout_s: 60 });
    assert.deepEqual('error' in answer ? answer.error : answer, 'typecheck_config_errors');
  });

  it('ends the check as an error, never as fit, when the type check gives no report', async () => {
    for (const [r, error] of [
      [{ stdout: '', code: 1 }, 'typecheck_failed'],
      [{ stdout: 'nothing here\n', code: 0 }, 'typecheck_no_report'],
    ] as const) {
      const { s, id } = await workspaceWith({ [`test/acceptance/${KEY}/a.test.mts`]: MISSING });
      s.docker.typecheck = () => r;
      const answer = await s.runner.testsBefore(id, { key: KEY, timeout_s: 60 });
      assert.deepEqual('error' in answer ? answer.error : answer, error);
    }
  });

  it('keeps one verify slot from the first run of the suite to the type check, so a second check never takes it between them (D-160)', async () => {
    // On 11 December 2026 two checks shared one verify slot. Each gave the slot up after each run of the suite, the other
    // took it for its own run of several minutes, and the type check of the first waited for it past its 90 seconds and
    // ended as typecheck_no_slot (Run log row 837).
    const s = await setup(undefined, { RUNNER_MAX_CONCURRENT_VERIFY: '1' });
    const r = remoteWith(NODE, { ...NODE, [`test/acceptance/${KEY}/a.test.mts`]: MISSING }, NODE);
    const a = (await s.runner.createWorkspace(request(r), token())).workspace_id;
    const b = (await s.runner.createWorkspace(request(r), token())).workspace_id;
    s.docker.suite = suite;
    s.docker.withTypescript = true;
    let open = (): void => undefined;
    s.docker.suiteGate = new Promise<void>((resolve) => (open = resolve));
    const first = s.runner.testsBefore(a, { key: KEY, timeout_s: 60 });
    await until(() => s.docker.suites.length === 1);
    const second = s.runner.testsBefore(b, { key: KEY, timeout_s: 60 });
    // The second check waits for the slot, and says so in the runner's status.
    await until(() => s.runner.status().verify_waiting === 1);
    assert.deepEqual([s.runner.status().verify_slots_free, s.runner.status().verify_waiting], [0, 1]);
    s.docker.suiteGate = null;
    open();
    const answers = await Promise.all([first, second]);
    for (const answer of answers) assert.ok('fit' in answer && answer.fit, JSON.stringify(answer));
    // Both runs of the suite and the type check of one check, then those of the other.
    assert.deepEqual(
      s.docker.starts.map((name) => (name.includes(a) ? 'a' : name.includes(b) ? 'b' : name)),
      ['a', 'a', 'a', 'b', 'b', 'b'],
    );
    assert.deepEqual([s.runner.status().verify_slots_free, s.runner.status().verify_waiting], [1, 0]);
  });

  it('gives the verify slot back when a check fails partway, as when the container of its second run of the suite cannot be made (D-160)', async () => {
    const s = await setup(undefined, { RUNNER_MAX_CONCURRENT_VERIFY: '2' });
    const r = remoteWith(NODE, { ...NODE, [`test/acceptance/${KEY}/a.test.mts`]: MISSING }, NODE);
    const id = (await s.runner.createWorkspace(request(r), token())).workspace_id;
    s.docker.suite = suite;
    s.docker.withTypescript = true;
    // The first run of the suite is made, and the container of the second is refused.
    s.docker.refuseCreate = (_name, spec) => s.docker.suites.length >= 1 && spec.HostConfig?.Mounts?.some((m) => m.Target === NONCE_MOUNT) === true;
    await assert.rejects(s.runner.testsBefore(id, { key: KEY, timeout_s: 60 }));
    assert.equal(s.docker.suites.length, 1);
    assert.deepEqual([s.runner.status().verify_slots_free, s.runner.status().verify_waiting], [2, 0]);
    // The next check on the workspace takes the slot and ends.
    s.docker.refuseCreate = null;
    const answer = await s.runner.testsBefore(id, { key: KEY, timeout_s: 60 });
    assert.ok('fit' in answer && answer.fit, JSON.stringify(answer));
    assert.deepEqual([s.runner.status().verify_slots_free, s.runner.status().verify_waiting], [2, 0]);
  });

  it('tells a planner in its run of a type error its tests have, from its own copy mounted read-only', async () => {
    const taken: AnswerChecker = { check: () => Promise.resolve({ kind: 'checked', valid: true, findings: [] }) };
    const { s, id } = await workspaceWith({}, taken);
    s.docker.verdicts = [];
    const runId = await runWriter(
      s,
      id,
      (work, out) => {
        mkdirSync(path.join(work, 'test', 'acceptance', KEY), { recursive: true });
        writeFileSync(path.join(work, 'test', 'acceptance', KEY, 'a.test.mts'), OWN);
        writeFileSync(path.join(out, 'answer-1.txt'), '{"issue_key":"ROA-7"}');
      },
      {
        role: 'planner',
        policy: { allowed_paths: [`test/acceptance/${KEY}/**`], forbidden_paths: [], max_files: 20, max_changed_lines: 800 },
        answer_check: { kind: 'plan', issue_key: KEY, criteria: ['1'], tries: 1, again_prompt: 'The check found:\n\n{{findings}}\n\nSend the plan again.' },
      },
    );
    const verdict = JSON.parse(s.docker.verdicts[0] ?? 'null') as { valid: boolean; message: string } | null;
    assert.equal(verdict?.valid, false, JSON.stringify([verdict, s.store.runs.get(runId)?.answer_checks]));
    assert.match(verdict?.message ?? '', new RegExp(`- \`test/acceptance/${KEY}/a\\.test\\.mts\` line 2, column 7: TS2322 Type 'string' is not assignable to type 'number'\\.`));
    assert.doesNotMatch(verdict?.message ?? '', /trigger\.ts/, 'an error the missing implementation explains is not named');
    assert.deepEqual(
      s.store.runs.get(runId)?.answer_checks?.map((c) => [c.n, c.valid, c.rules, c.typecheck]),
      [[1, false, ['type_error'], { errors: 2, own: 1, raised: 0 }]],
    );
    const spec = s.docker.specs.get(s.docker.typechecks[0] ?? '');
    assert.equal(spec?.HostConfig?.Mounts?.find((m) => m.Target === '/workspace')?.VolumeOptions?.Subpath, path.posix.join('ws', id, 'work'));
    assert.equal(spec?.HostConfig?.Mounts?.find((m) => m.Target === '/workspace')?.ReadOnly, true);
  });
});
