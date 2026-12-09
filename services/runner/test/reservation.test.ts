// A run starts only under a reservation the ledger holds, for the provider
// the run spends at, and the amount held is its cost cap (D-056). These tests
// give the runner a ledger of their own, and a Docker that refuses every call,
// so a run that gets past the checks is created and then fails at once.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { type Config, loadConfig } from '../src/config.js';
import type { Docker } from '../src/docker.js';
import { httpReservations, readAnswer, type ReservationAnswer, type Reservations } from '../src/reservation.js';
import { capOf, RESERVATION_REFUSALS, Runner, RunnerError } from '../src/runner.js';
import { Secret } from '../src/secret.js';
import { createServer } from '../src/server.js';
import { Store, type WorkspaceRecord } from '../src/store.js';
import { parseRunRequest, parseStreamRecordingRequest, type RunRequest } from '../src/validate.js';
import { TEST_PRICES, tableJson, testTable } from './table.js';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'runner-reservation-'));
  dirs.push(d);
  return d;
}

function runBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    reservation_ref: 'e1',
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
    ...overrides,
  };
}

const ENV = {
  RUNNER_BIND: '127.0.0.1',
  RUNNER_DATA_VOLUME: 'unused',
  RUNNER_OUT_NETWORK: 'unused',
  RUNNER_HARNESS_IMAGE: 'unused',
  RUNNER_EGRESS_IMAGE: 'unused',
  RUNNER_NPM_IMAGE: 'unused',
};

/** A ledger that answers from a table and remembers what it was asked. */
class FakeLedger implements Reservations {
  readonly asked: string[] = [];
  constructor(
    readonly table: Record<string, ReservationAnswer>,
    readonly delayMs = 0,
  ) {}
  async read(ref: string): Promise<ReservationAnswer> {
    this.asked.push(ref);
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
    return this.table[ref] ?? { kind: 'unknown' };
  }
}

function workspace(id: string): WorkspaceRecord {
  const sha = 'a'.repeat(40);
  return {
    id,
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
}

interface Setup {
  runner: Runner;
  store: Store;
  config: Config;
  data: string;
  ledger: FakeLedger;
}

async function setup(table: Record<string, ReservationAnswer>, data = tempDir(), delayMs = 0): Promise<Setup> {
  const config = loadConfig({ ...ENV, RUNNER_DATA_DIR: data });
  const docker: Docker = { request: () => Promise.reject(new Error('no docker in this test')) };
  const store = new Store(data);
  await store.load();
  const ledger = new FakeLedger(table, delayMs);
  const runner = new Runner(config, docker, store, () => undefined, testTable(), ledger);
  for (const id of [W1, W2]) {
    if (store.workspaces.has(id)) continue;
    mkdirSync(path.join(data, 'ws', id, 'runs'), { recursive: true });
    await store.saveWorkspace(workspace(id));
  }
  return { runner, store, config, data, ledger };
}

function request(config: Config, ref: string, overrides: Record<string, unknown> = {}): RunRequest {
  return parseRunRequest(runBody({ reservation_ref: ref, ...overrides }), config.allowedUpstreamHosts);
}

const key = (): Secret => new Secret('k'.repeat(20));

/** Waits until the run has ended, which it does at once with a Docker that refuses every call. */
async function ended(s: Setup, runId: string): Promise<void> {
  for (let i = 0; i < 250; i++) {
    const run = s.store.runs.get(runId);
    const ws = run === undefined ? undefined : s.store.workspaces.get(run.workspace_id);
    if (run?.status === 'failed' && ws?.active_run === null) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.fail('the run did not end');
}

function refusedWith(code: keyof typeof RESERVATION_REFUSALS, status = 409): (err: unknown) => boolean {
  return (err: unknown) => err instanceof RunnerError && err.status === status && err.code === code && err.message === RESERVATION_REFUSALS[code];
}

// Workspace ids in the form the runner gives them and its server accepts.
const W1 = 'w00000000000000a1';
const W2 = 'w00000000000000a2';

const HELD: ReservationAnswer = { kind: 'reserved', provider: 'anthropic', nano: 1_000_000_000n, forRun: true };

// ------------------------------------------------------------ the runner

describe('a run and its reservation', () => {
  it('starts under a held reservation, capped at the amount held, and records the ref and the provider', async () => {
    const s = await setup({ e1: { kind: 'reserved', provider: 'anthropic', nano: 2_345_678_999n, forRun: true } });
    const id = await s.runner.startRun(W1, request(s.config, 'e1'), key());
    const run = s.store.runs.get(id);
    assert.deepEqual([run?.reservation_ref, run?.provider, run?.caps.cost_usd], ['e1', 'anthropic', 2.345678]);
    assert.deepEqual(run?.caps, { cost_usd: 2.345678, requests: 400, max_in_flight: 4, wall_clock_s: 1800, max_turns: 80 });
    assert.deepEqual(s.ledger.asked, ['e1']);
    await ended(s, id);
    // On disk too, which is what survives a restart.
    const saved = JSON.parse(readFileSync(path.join(s.data, 'state', 'runs', `${id}.json`), 'utf8')) as { reservation_ref: string; caps: { cost_usd: number } };
    assert.deepEqual([saved.reservation_ref, saved.caps.cost_usd], ['e1', 2.345678]);
  });

  it('takes the provider from the upstream host, so a fireworks run needs a fireworks reservation', async () => {
    const s = await setup({ a: HELD, f: { kind: 'reserved', provider: 'fireworks', nano: 1_000_000_000n, forRun: true } });
    const fireworks = { upstream: 'https://api.fireworks.ai/inference', auth_header: 'bearer', model: 'accounts/fireworks/models/kimi-k3' };
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'a', fireworks), key()), refusedWith('reservation_other_provider'));
    const id = await s.runner.startRun(W1, request(s.config, 'f', fireworks), key());
    assert.equal(s.store.runs.get(id)?.provider, 'fireworks');
    await ended(s, id);
    await assert.rejects(s.runner.startRun(W2, request(s.config, 'f'), key()), refusedWith('reservation_used'));
  });

  it('refuses a ref a recording of a stream was started under, even one that failed (D-140)', async () => {
    const s = await setup({ rec: HELD });
    const recording = parseStreamRecordingRequest(
      { reservation_ref: 'rec', upstream: 'https://api.anthropic.com', auth_header: 'x-api-key', model: 'claude-haiku-5-5', prompt: 'Say hello.', max_tokens: 8 },
      s.config.allowedUpstreamHosts,
    );
    await assert.rejects(s.runner.recordStream(recording, key()), (err: unknown) => err instanceof RunnerError && err.code === 'recording_not_started');
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'rec'), key()), refusedWith('reservation_used'));
  });

  it('refuses a ref the ledger has never seen, and creates nothing', async () => {
    const s = await setup({});
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'nothing-here'), key()), refusedWith('reservation_unknown'));
    assert.equal(s.store.runs.size, 0);
    assert.deepEqual(s.store.workspaces.get(W1)?.runs, []);
    assert.deepEqual(readdirSync(path.join(s.data, 'state', 'runs')), []);
  });

  it('refuses a reservation that is settled or released', async () => {
    const s = await setup({
      settled: { kind: 'closed', provider: 'anthropic', state: 'settled' },
      released: { kind: 'closed', provider: 'anthropic', state: 'released' },
    });
    for (const ref of ['settled', 'released']) await assert.rejects(s.runner.startRun(W1, request(s.config, ref), key()), refusedWith('reservation_closed'), ref);
    assert.equal(s.store.runs.size, 0);
  });

  it('names the provider first when a closed reservation was for another provider', async () => {
    const s = await setup({ x: { kind: 'closed', provider: 'fireworks', state: 'settled' } });
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'x'), key()), refusedWith('reservation_other_provider'));
  });

  it('refuses a held reservation that was not made with the kind run, creates nothing, and leaves the ref free', async () => {
    const s = await setup({ shared: { kind: 'reserved', provider: 'anthropic', nano: 5_000_000_000n, forRun: false } });
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'shared'), key()), refusedWith('reservation_not_for_a_run'));
    assert.equal(s.store.runs.size, 0);
    assert.deepEqual(readdirSync(path.join(s.data, 'state', 'runs')), []);
    // Once the ledger says it is a run's own, the same ref starts the run.
    s.ledger.table['shared'] = { kind: 'reserved', provider: 'anthropic', nano: 5_000_000_000n, forRun: true };
    const id = await s.runner.startRun(W1, request(s.config, 'shared'), key());
    await ended(s, id);
  });

  it('names the provider before the kind', async () => {
    const s = await setup({ other: { kind: 'reserved', provider: 'fireworks', nano: 1_000_000_000n, forRun: false } });
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'other'), key()), refusedWith('reservation_other_provider'));
  });

  it('refuses with 400 a model the table does not have at the run\'s upstream host, before it asks the ledger', async () => {
    const s = await setup({ e1: HELD });
    const notInTable = (err: unknown): boolean => err instanceof RunnerError && err.status === 400 && err.code === 'model_not_in_table';
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'e1', { model: 'claude-opus-5-5' }), key()), notInTable);
    // A model of the table, sent to another provider's host.
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'e1', { model: 'accounts/fireworks/models/kimi-k3' }), key()), notInTable);
    // The table's own key, where a request carries the api_model.
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'e1', { model: 'kimi-k3', upstream: 'https://api.fireworks.ai/inference', auth_header: 'bearer' }), key()), notInTable);
    assert.deepEqual(s.ledger.asked, []);
    assert.equal(s.store.runs.size, 0);
    // The ref is left free.
    const id = await s.runner.startRun(W1, request(s.config, 'e1'), key());
    await ended(s, id);
  });

  it('refuses with 503 when the ledger gives no answer it can trust', async () => {
    const s = await setup({ away: { kind: 'unavailable', detail: 'the control service did not answer' } });
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'away'), key()), refusedWith('ledger_unavailable', 503));
    assert.equal(s.store.runs.size, 0);
  });

  it('refuses a reservation below one micro-dollar and one above what the proxy takes', async () => {
    const s = await setup({ tiny: { kind: 'reserved', provider: 'anthropic', nano: 999n, forRun: true }, huge: { kind: 'reserved', provider: 'anthropic', nano: 1_000_000_000_001_000n, forRun: true } });
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'tiny'), key()), refusedWith('reservation_too_small'));
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'huge'), key()), refusedWith('reservation_too_large'));
    assert.equal(s.store.runs.size, 0);
  });

  it('starts one run under a ref, after the first run has ended and after a restart, without asking the ledger again', async () => {
    const data = tempDir();
    const s = await setup({ e1: HELD }, data);
    const id = await s.runner.startRun(W1, request(s.config, 'e1'), key());
    await ended(s, id);
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'e1'), key()), refusedWith('reservation_used'));
    await assert.rejects(s.runner.startRun(W2, request(s.config, 'e1'), key()), refusedWith('reservation_used'));
    assert.deepEqual(s.ledger.asked, ['e1']);
    const again = await setup({ e1: HELD }, data);
    await assert.rejects(again.runner.startRun(W2, request(again.config, 'e1'), key()), refusedWith('reservation_used'));
    assert.deepEqual(again.ledger.asked, []);
  });

  it('starts one run when two requests with one ref arrive together', async () => {
    const s = await setup({ e1: HELD }, tempDir(), 50);
    const results = await Promise.allSettled([s.runner.startRun(W1, request(s.config, 'e1'), key()), s.runner.startRun(W2, request(s.config, 'e1'), key())]);
    const started = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    assert.equal(started.length, 1);
    assert.equal(refused.length, 1);
    assert.ok(refusedWith('reservation_used')(refused[0]?.reason));
    assert.equal(s.store.runs.size, 1);
    await ended(s, (started[0] as PromiseFulfilledResult<string>).value);
  });

  it('lets a ref be used again when its start was refused for another reason', async () => {
    const s = await setup({ e1: HELD });
    const ws = s.store.workspaces.get(W1);
    assert.ok(ws);
    ws.active_run = 'rbusy';
    await assert.rejects(s.runner.startRun(W1, request(s.config, 'e1'), key()), /a run is already in progress/);
    const id = await s.runner.startRun(W2, request(s.config, 'e1'), key());
    assert.equal(s.store.runs.get(id)?.reservation_ref, 'e1');
    await ended(s, id);
  });

  it('asks the ledger only for a workspace that exists', async () => {
    const s = await setup({ e1: HELD });
    await assert.rejects(s.runner.startRun('w00000000000000ff', request(s.config, 'e1'), key()), (err: unknown) => err instanceof RunnerError && err.status === 404);
    assert.deepEqual(s.ledger.asked, []);
  });
});

// ------------------------------------------------------------ the second read

/**
 * A clean clone with one empty commit. The commit object is written by hand
 * with no author and no committer, so that these tests make up no identity.
 * git clones it and checks it out like any other.
 */
function cleanClone(data: string, wsId: string): string {
  const dir = path.join(data, 'ws', wsId, 'base');
  mkdirSync(dir, { recursive: true });
  const env = { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (args: string[], input?: string): string =>
    execFileSync('git', ['-c', 'core.logAllRefUpdates=false', '-c', 'init.defaultBranch=main', ...args], { cwd: dir, env, input, encoding: 'utf8' }).trim();
  git(['init', '-q']);
  const tree = git(['mktree'], '');
  const commit = git(['hash-object', '-t', 'commit', '-w', '--stdin', '--literally'], `tree ${tree}\n\nAn empty commit\n`);
  git(['update-ref', 'refs/heads/main', commit]);
  return commit;
}

/** A ledger whose answers for a ref change from one read to the next. The last answer stays. */
class ScriptedLedger implements Reservations {
  readonly asked: string[] = [];
  constructor(readonly script: Record<string, ReservationAnswer[]>) {}
  read(ref: string): Promise<ReservationAnswer> {
    this.asked.push(ref);
    const answers = this.script[ref] ?? [];
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    return Promise.resolve(answer ?? { kind: 'unknown' });
  }
}

/**
 * A Docker that lets a run get as far as a healthy proxy: networks and
 * containers are made and removed, and nothing else is answered. The first
 * network can be held, so that the run that asked for it keeps the slot.
 */
class FakeDocker implements Docker {
  readonly calls: string[] = [];
  #release: ((status: number) => void) | undefined;
  #holdFirst: boolean;
  constructor(holdFirst = false) {
    this.#holdFirst = holdFirst;
  }
  get holding(): boolean {
    return this.#release !== undefined;
  }
  /** Lets the held network be answered, with a failure, so that its run ends and frees the slot. */
  letGo(): void {
    this.#release?.(500);
  }
  request(method: string, p: string): Promise<{ status: number; body: Buffer }> {
    this.calls.push(`${method} ${p}`);
    const answer = (status: number, body: unknown = {}): Promise<{ status: number; body: Buffer }> => Promise.resolve({ status, body: Buffer.from(JSON.stringify(body)) });
    if (method === 'POST' && p === '/networks/create') {
      if (this.#holdFirst) {
        this.#holdFirst = false;
        return new Promise((resolve) => {
          this.#release = (status) => {
            resolve({ status, body: Buffer.from('{"message":"held"}') });
          };
        });
      }
      return answer(201, { Id: 'n' });
    }
    if (method === 'GET' && p === '/networks/lab-out') {
      return answer(200, { Name: 'lab-out', IPAM: { Config: [{ Subnet: '127.0.0.0/24', IPRange: '127.0.0.0/25', Gateway: '127.0.0.1' }] }, Containers: {} });
    }
    if (method === 'GET' && p.startsWith('/networks/')) {
      return answer(200, { Name: p.slice('/networks/'.length), IPAM: { Config: [] }, Containers: null, Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' } });
    }
    if (method === 'POST' && p.startsWith('/containers/create?')) return answer(201, { Id: 'c' });
    if (method === 'POST' && p.endsWith('/start')) return answer(204);
    if (method === 'DELETE') return answer(204);
    return answer(500, { message: 'not in this test' });
  }
}

/**
 * Answers the runner's calls to the admin port of a run's proxy: healthy,
 * and a refusal to arm, so that a run that gets as far as arming ends there.
 * Every other request goes to the real fetch.
 */
function fakeProxyAdmin(): { arms: Record<string, unknown>[]; restore: () => void } {
  const real = globalThis.fetch;
  const arms: Record<string, unknown>[] = [];
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.port !== '8081') return real(input, init);
    if (url.pathname === '/healthz') return Response.json({ status: 'ok', state: 'unarmed' });
    if (url.pathname === '/arm') {
      // The runner sends the arm call's body as a string of JSON.
      arms.push(JSON.parse(typeof init?.body === 'string' ? init.body : 'null') as Record<string, unknown>);
      return Response.json({ errors: ['refused in this test'] }, { status: 500 });
    }
    return Response.json({ error: 'not in this test' }, { status: 404 });
  };
  return {
    arms,
    restore: () => {
      globalThis.fetch = real;
    },
  };
}

describe('the second read of a reservation, after the slot is taken and before the proxy is armed', () => {
  interface Second {
    runner: Runner;
    store: Store;
    config: Config;
    ledger: ScriptedLedger;
    docker: FakeDocker;
  }

  async function second(script: Record<string, ReservationAnswer[]>, holdFirst = false, table = testTable()): Promise<Second> {
    const data = tempDir();
    const config = loadConfig({ ...ENV, RUNNER_DATA_DIR: data, RUNNER_OUT_NETWORK: 'lab-out', RUNNER_MAX_CONCURRENT_RUNS: '1' });
    const store = new Store(data);
    await store.load();
    for (const id of [W1, W2]) {
      const head = cleanClone(data, id);
      mkdirSync(path.join(data, 'ws', id, 'runs'), { recursive: true });
      await store.saveWorkspace({ ...workspace(id), base_sha: head, head_sha: head });
    }
    const ledger = new ScriptedLedger(script);
    const docker = new FakeDocker(holdFirst);
    return { runner: new Runner(config, docker, store, () => undefined, table, ledger), store, config, ledger, docker };
  }

  async function until(what: string, test: () => boolean): Promise<void> {
    for (let i = 0; i < 500; i++) {
      if (test()) return;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.fail(`waited in vain until ${what}`);
  }

  async function finished(s: Second, runId: string): Promise<void> {
    await until('the run ended', () => s.store.runs.get(runId)?.status === 'failed' && s.store.workspaces.get(s.store.runs.get(runId)?.workspace_id ?? '')?.active_run === null);
  }

  /** What a run that failed at the second read says of itself: the cause, and nothing sent or spent. */
  function refusedAtSecondRead(s: Second, runId: string, code: keyof typeof RESERVATION_REFUSALS): void {
    const run = s.store.runs.get(runId);
    assert.ok(run !== undefined);
    assert.equal(run.status, 'failed');
    assert.equal(run.cause, code);
    assert.equal(run.error, RESERVATION_REFUSALS[code]);
    assert.equal(run.cost_usd, '0');
    assert.deepEqual((run.usage as { requests?: unknown } | null)?.requests, { forwarded: 0, in_flight: 0, upstream_failures: 0, unmetered_success_responses: 0, incomplete_streams: 0 });
    assert.deepEqual((run.usage as { totals?: unknown } | null)?.totals, { cost_usd: '0' });
    assert.equal(run.exit, null);
    // No writer, and the proxy and the network that were made for the run are gone again.
    const named = s.docker.calls.filter((c) => c.includes(runId));
    assert.ok(!named.some((c) => c.includes('-agent')), JSON.stringify(named));
    assert.ok(named.includes(`DELETE /containers/sandbox-run-${runId}-proxy?force=true&v=false`), JSON.stringify(named));
    assert.ok(named.includes(`DELETE /networks/sandbox-run-${runId}-net`), JSON.stringify(named));
  }

  it('fails a queued run whose reservation was released while it waited, with nothing armed', async () => {
    const admin = fakeProxyAdmin();
    try {
      const s = await second({ r1: [HELD], r2: [HELD] }, true);
      const first = await s.runner.startRun(W1, request(s.config, 'r1'), key());
      await until('the first run holds the slot', () => s.docker.holding);
      const queued = await s.runner.startRun(W2, request(s.config, 'r2'), key());
      assert.equal(s.store.runs.get(queued)?.status, 'queued');
      // Whoever holds the ledger closes the reservation while the run waits for its slot.
      s.ledger.script['r2'] = [{ kind: 'closed', provider: 'anthropic', state: 'released' }];
      s.docker.letGo();
      await finished(s, first);
      await finished(s, queued);
      assert.deepEqual(admin.arms, []);
      assert.deepEqual(s.ledger.asked.filter((r) => r === 'r2'), ['r2', 'r2']);
      refusedAtSecondRead(s, queued, 'reservation_closed');
    } finally {
      admin.restore();
    }
  });

  it('fails the run when the ledger gives no answer at the second read, as when the loop is stopped', async () => {
    const admin = fakeProxyAdmin();
    try {
      const s = await second({ e1: [HELD, { kind: 'unavailable', detail: 'the control service answered 503' }] });
      const id = await s.runner.startRun(W1, request(s.config, 'e1'), key());
      await finished(s, id);
      assert.deepEqual(admin.arms, []);
      refusedAtSecondRead(s, id, 'ledger_unavailable');
    } finally {
      admin.restore();
    }
  });

  it('fails the run when the reservation is gone or is for another provider at the second read', async () => {
    const admin = fakeProxyAdmin();
    try {
      const s = await second({ a: [HELD, { kind: 'unknown' }], b: [HELD, { kind: 'reserved', provider: 'fireworks', nano: 1_000_000_000n, forRun: true }] });
      const a = await s.runner.startRun(W1, request(s.config, 'a'), key());
      await finished(s, a);
      refusedAtSecondRead(s, a, 'reservation_unknown');
      const b = await s.runner.startRun(W2, request(s.config, 'b'), key());
      await finished(s, b);
      refusedAtSecondRead(s, b, 'reservation_other_provider');
      assert.deepEqual(admin.arms, []);
    } finally {
      admin.restore();
    }
  });

  it('fails the run when the reservation is not a run\'s own at the second read', async () => {
    const admin = fakeProxyAdmin();
    try {
      const s = await second({ e1: [HELD, { kind: 'reserved', provider: 'anthropic', nano: 1_000_000_000n, forRun: false }] });
      const id = await s.runner.startRun(W1, request(s.config, 'e1'), key());
      await finished(s, id);
      assert.deepEqual(admin.arms, []);
      refusedAtSecondRead(s, id, 'reservation_not_for_a_run');
    } finally {
      admin.restore();
    }
  });

  it('arms the proxy with the table\'s price wherever the request names a lower one, prices of 0 included', async () => {
    const admin = fakeProxyAdmin();
    try {
      const s = await second({ zero: [HELD], mixed: [HELD] });
      const zero = await s.runner.startRun(W1, request(s.config, 'zero', { prices: { input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 } }), key());
      await finished(s, zero);
      const mixed = await s.runner.startRun(W2, request(s.config, 'mixed', { prices: { input: 0, output: 50, cache_read: 0.1, cache_write_5m: 0, cache_write_1h: 9 } }), key());
      await finished(s, mixed);
      assert.deepEqual(admin.arms.map((a) => a['models']), [
        { 'claude-haiku-5-5': TEST_PRICES },
        { 'claude-haiku-5-5': { input: 1, output: 50, cache_read: 0.1, cache_write_5m: 1.25, cache_write_1h: 9 } },
      ]);
    } finally {
      admin.restore();
    }
  });

  it('arms the proxy with the table\'s long-prompt prices when the request leaves them out', async () => {
    const admin = fakeProxyAdmin();
    try {
      const json = tableJson();
      const long = { threshold_tokens: 100_000, input: 2, output: 10, cache_read: 0.2, cache_write_5m: 2.5, cache_write_1h: 4 };
      (json.models['claude-haiku-5-5'] as Record<string, unknown>)['long_prompt'] = long;
      const s = await second({ e1: [HELD] }, false, testTable(json));
      const id = await s.runner.startRun(W1, request(s.config, 'e1'), key());
      await finished(s, id);
      assert.deepEqual(admin.arms.map((a) => a['models']), [{ 'claude-haiku-5-5': { ...TEST_PRICES, long_prompt: long } }]);
    } finally {
      admin.restore();
    }
  });

  it('arms the proxy with the smaller of the two caps, and records that cap', async () => {
    const admin = fakeProxyAdmin();
    try {
      const s = await second({
        lower: [{ kind: 'reserved', provider: 'anthropic', nano: 2_500_000_000n, forRun: true }, { kind: 'reserved', provider: 'anthropic', nano: 1_250_000_000n, forRun: true }],
        higher: [{ kind: 'reserved', provider: 'anthropic', nano: 2_500_000_000n, forRun: true }, { kind: 'reserved', provider: 'anthropic', nano: 9_000_000_000n, forRun: true }],
      });
      const lower = await s.runner.startRun(W1, request(s.config, 'lower'), key());
      await finished(s, lower);
      const higher = await s.runner.startRun(W2, request(s.config, 'higher'), key());
      await finished(s, higher);
      assert.deepEqual(admin.arms.map((a) => a['caps']), [
        { cost_usd: 1.25, requests: 400, max_in_flight: 4 },
        { cost_usd: 2.5, requests: 400, max_in_flight: 4 },
      ]);
      assert.deepEqual([s.store.runs.get(lower)?.caps.cost_usd, s.store.runs.get(higher)?.caps.cost_usd], [1.25, 2.5]);
      // These two failed at the arm, which is not the ledger's doing.
      assert.deepEqual([s.store.runs.get(lower)?.cause, s.store.runs.get(higher)?.cause], [undefined, undefined]);
    } finally {
      admin.restore();
    }
  });
});

describe('the cost cap of a reservation', () => {
  it('is the amount held, rounded down to the micro-dollar the proxy counts in', () => {
    assert.equal(capOf(1000n), 0.000001);
    assert.equal(capOf(1999n), 0.000001);
    assert.equal(capOf(1_000_000_000n), 1);
    assert.equal(capOf(999_999_999n), 0.999999);
    assert.equal(capOf(2_500_000_000n), 2.5);
    assert.equal(String(capOf(123_456_789_123n)), '123.456789');
    assert.equal(capOf(1_000_000_000_000_000n), 1_000_000);
    assert.equal(capOf(1_000_000_000_000_999n), 1_000_000);
    // Never above what is held: the cap in nano-dollars is at most the hold.
    for (const nano of [1000n, 1001n, 33_333_333_333n, 99_999_999_999_999n]) {
      const back = BigInt(Math.round(capOf(nano) * 1e6)) * 1000n;
      assert.ok(back <= nano && nano - back < 1000n, String(nano));
    }
  });

  it('refuses below one micro-dollar and above USD 1,000,000', () => {
    assert.throws(() => capOf(999n), refusedWith('reservation_too_small'));
    assert.throws(() => capOf(0n), refusedWith('reservation_too_small'));
    assert.throws(() => capOf(1_000_000_000_001_000n), refusedWith('reservation_too_large'));
  });
});

// ------------------------------------------------------------ the answer

describe('the answer of the control service', () => {
  const ok = (body: unknown): string => JSON.stringify(body);

  it('reads a held, a settled and a released reservation', () => {
    assert.deepEqual(readAnswer('e1', 200, ok({ ref: 'e1', provider: 'anthropic', state: 'reserved', kind: 'run', reserved_usd: 1, reserved_nano: '1000000000', since: '2026-12-04T10:00:00.000Z' })), { kind: 'reserved', provider: 'anthropic', nano: 1_000_000_000n, forRun: true });
    assert.deepEqual(readAnswer('e1', 200, ok({ ref: 'e1', provider: 'fireworks', state: 'settled', kind: 'run', spent_usd: 0.5 })), { kind: 'closed', provider: 'fireworks', state: 'settled' });
    assert.deepEqual(readAnswer('e1', 200, ok({ ref: 'e1', provider: 'fireworks', state: 'released', kind: null, released_usd: 1 })), { kind: 'closed', provider: 'fireworks', state: 'released' });
  });

  it('reads a held reservation without the kind run, or from a ledger from before kinds, as not made for a run', () => {
    const held = { ref: 'e1', provider: 'anthropic', state: 'reserved', reserved_nano: '1000000000' };
    assert.deepEqual(readAnswer('e1', 200, ok({ ...held, kind: null })), { kind: 'reserved', provider: 'anthropic', nano: 1_000_000_000n, forRun: false });
    assert.deepEqual(readAnswer('e1', 200, ok(held)), { kind: 'reserved', provider: 'anthropic', nano: 1_000_000_000n, forRun: false });
    // A kind the ledger never gives is no answer.
    for (const kind of ['Run', 'plan', '', 1, true, ['run'], {}]) assert.equal(readAnswer('e1', 200, ok({ ...held, kind })).kind, 'unavailable', JSON.stringify(kind));
  });

  it('takes 404 as an unknown ref only with the code unknown_ref, since an older control answers 404 to a route it lacks', () => {
    assert.deepEqual(readAnswer('e1', 404, ok({ error: 'nothing is recorded under this ref', code: 'unknown_ref' })), { kind: 'unknown' });
    assert.equal(readAnswer('e1', 404, ok({ error: 'no such route' })).kind, 'unavailable');
    assert.equal(readAnswer('e1', 404, 'not json').kind, 'unavailable');
  });

  it('counts every other answer as no answer', () => {
    const reserved = { ref: 'e1', provider: 'anthropic', state: 'reserved', reserved_nano: '1000' };
    const cases: [number, string | undefined][] = [
      [503, ok({ error: 'the loop is stopped' })],
      [500, ok({ error: 'internal error' })],
      [400, ok({ error: 'the ref in the path is not in the accepted form' })],
      [200, 'not json'],
      [200, undefined],
      [200, ok([reserved])],
      [200, ok({ ...reserved, ref: 'e2' })],
      [200, ok({ ...reserved, provider: 'Anthropic' })],
      [200, ok({ ...reserved, provider: 7 })],
      [200, ok({ ...reserved, state: 'held' })],
      [200, ok({ ...reserved, reserved_nano: '0' })],
      [200, ok({ ...reserved, reserved_nano: '-1000' })],
      [200, ok({ ...reserved, reserved_nano: '1e12' })],
      [200, ok({ ...reserved, reserved_nano: '01000' })],
      [200, ok({ ...reserved, reserved_nano: 1000 })],
      [200, ok({ ...reserved, reserved_nano: '1'.repeat(31) })],
    ];
    for (const [status, text] of cases) assert.equal(readAnswer('e1', status, text).kind, 'unavailable', `${String(status)} ${String(text)}`);
  });
});

describe('the client of the control service', () => {
  async function serve(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
    const server = http.createServer(handler);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    return {
      url: `http://127.0.0.1:${String(address.port)}`,
      close: () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    };
  }

  it('asks GET /ledger/reservations/<ref> with the ref as it is, a colon included', async () => {
    const seen: string[] = [];
    const s = await serve((req, res) => {
      seen.push(`${req.method ?? ''} ${req.url ?? ''}`);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ref: 'e1:run.2', provider: 'anthropic', state: 'reserved', kind: 'run', reserved_nano: '2500000000' }));
    });
    try {
      assert.deepEqual(await httpReservations(s.url).read('e1:run.2'), { kind: 'reserved', provider: 'anthropic', nano: 2_500_000_000n, forRun: true });
      assert.deepEqual(seen, ['GET /ledger/reservations/e1:run.2']);
    } finally {
      await s.close();
    }
  });

  it('gives no answer for a ref out of form, a long answer, a redirect, a slow answer or nobody listening', async () => {
    let mode = 'long';
    const s = await serve((_req, res) => {
      if (mode === 'long') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(`{"ref":"e1","pad":"${'x'.repeat(70_000)}"}`);
      } else if (mode === 'redirect') {
        res.writeHead(302, { location: 'http://127.0.0.1:9/ledger/reservations/e1' });
        res.end();
      } else {
        // Never answers.
      }
    });
    try {
      const client = httpReservations(s.url, 300);
      assert.equal((await client.read('e1/../stop')).kind, 'unavailable');
      assert.equal((await client.read('e1')).kind, 'unavailable');
      mode = 'redirect';
      assert.equal((await client.read('e1')).kind, 'unavailable');
      mode = 'slow';
      assert.equal((await client.read('e1')).kind, 'unavailable');
    } finally {
      await s.close();
    }
    assert.equal((await httpReservations('http://127.0.0.1:9', 2000).read('e1')).kind, 'unavailable');
  });
});

// ------------------------------------------------------------ the route

describe('POST /workspaces/{id}/agent-runs', () => {
  it('answers a refusal with its code beside the error, and says nothing of the ref', async () => {
    const s = await setup({});
    const server = createServer(s.runner, s.config.allowedUpstreamHosts, () => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    try {
      const post = async (body: unknown): Promise<{ status: number; body: Record<string, unknown> }> => {
        const res = await fetch(`http://127.0.0.1:${String(address.port)}/workspaces/${W1}/agent-runs`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': 'k'.repeat(20) },
          body: JSON.stringify(body),
        });
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      };
      const unknown = await post(runBody({ reservation_ref: 'zq7marker' }));
      assert.deepEqual(unknown, { status: 409, body: { error: RESERVATION_REFUSALS.reservation_unknown, code: 'reservation_unknown' } });
      // A body from before the reservation: 400, no code, and the missing field named.
      const old = runBody({ caps: { cost_usd: 1, requests: 400, max_in_flight: 4, wall_clock_s: 1800, max_turns: 80 } });
      delete old['reservation_ref'];
      assert.deepEqual(await post(old), { status: 400, body: { error: 'body.reservation_ref must be a string' } });
      // A model the runner's table does not have: 400 with its code, and the model is not repeated.
      const model = await post(runBody({ model: 'zq7model' }));
      assert.equal(model.status, 400);
      assert.equal(model.body['code'], 'model_not_in_table');
      assert.doesNotMatch(String(model.body['error']), /zq7model/);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

// ------------------------------------------------------------ the run under a ref

describe('the run under a ledger ref', () => {
  it('says that no run was started under a ref it never took, and gives a run with what was metered', async () => {
    const s = await setup({ e1: HELD });
    assert.deepEqual(s.runner.reservationRun('e1'), { ref: 'e1', starting: false, run: null });
    const id = await s.runner.startRun(W1, request(s.config, 'e1'), key());
    await ended(s, id);
    // A run that ended before its proxy was read has no usage, so what it may not have metered is not known.
    assert.deepEqual(s.runner.reservationRun('e1'), {
      ref: 'e1',
      starting: false,
      run: { id, status: 'failed', finished: true, cost_usd: null, requests_forwarded: null, requests_unmetered: null },
    });
    const run = s.store.runs.get(id);
    assert.ok(run !== undefined);
    run.cost_usd = '0.123456';
    run.usage = { requests: { forwarded: 7, in_flight: 0, upstream_failures: 1, unmetered_success_responses: 0, incomplete_streams: 2 } };
    assert.deepEqual(s.runner.reservationRun('e1').run, { id, status: 'failed', finished: true, cost_usd: '0.123456', requests_forwarded: 7, requests_unmetered: 3 });
    run.usage = { requests: { forwarded: 7, in_flight: 0, upstream_failures: 0, unmetered_success_responses: 0 } };
    assert.equal(s.runner.reservationRun('e1').run?.requests_unmetered, null);
    run.usage = { requests: { forwarded: 7, in_flight: -1, upstream_failures: 0, unmetered_success_responses: 0, incomplete_streams: 0 } };
    assert.equal(s.runner.reservationRun('e1').run?.requests_unmetered, null);
    run.status = 'running';
    assert.equal(s.runner.reservationRun('e1').run?.finished, false);
  });

  it('says a start is under way while the ledger is still being asked', async () => {
    const s = await setup({ e1: HELD }, tempDir(), 200);
    const start = s.runner.startRun(W1, request(s.config, 'e1'), key());
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(s.runner.reservationRun('e1'), { ref: 'e1', starting: true, run: null });
    await ended(s, await start);
    assert.equal(s.runner.reservationRun('e1').starting, false);
  });

  it('answers GET /reservations/{ref}, and a ref out of form as no reservation without repeating it', async () => {
    const s = await setup({ e1: HELD });
    const server = createServer(s.runner, s.config.allowedUpstreamHosts, () => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address !== null && typeof address === 'object');
    try {
      const get = async (ref: string): Promise<{ status: number; text: string }> => {
        const res = await fetch(`http://127.0.0.1:${String(address.port)}/reservations/${ref}`);
        return { status: res.status, text: await res.text() };
      };
      const none = await get('e7-20261209T100000-run');
      assert.deepEqual([none.status, JSON.parse(none.text)], [200, { ref: 'e7-20261209T100000-run', starting: false, run: null }]);
      for (const bad of ['-zq7marker', 'zq7marker%41', `zq7marker${'x'.repeat(60)}`]) {
        const r = await get(bad);
        assert.equal(r.status, 404, bad);
        assert.doesNotMatch(r.text, /zq7marker/, bad);
      }
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

// ------------------------------------------------------------ configuration

describe('the configuration of the reservation check', () => {
  it('defaults to the control service on the loop network and the two providers', () => {
    const config = loadConfig({ ...ENV, RUNNER_DATA_DIR: '/data' });
    assert.equal(config.controlUrl, 'http://control-api:8091');
    assert.deepEqual([...config.upstreamProviders], [
      ['api.anthropic.com', 'anthropic'],
      ['api.fireworks.ai', 'fireworks'],
    ]);
  });

  it('refuses a host without a provider, a pair out of form, and a control URL with more than a host', () => {
    const base = { ...ENV, RUNNER_DATA_DIR: '/data' };
    const cases: [Record<string, string>, RegExp][] = [
      [{ RUNNER_ALLOWED_UPSTREAM_HOSTS: 'api.anthropic.com,fake:8443' }, /must name the provider of every host/],
      [{ RUNNER_UPSTREAM_PROVIDERS: 'api.anthropic.com=anthropic' }, /must name the provider of every host/],
      [{ RUNNER_UPSTREAM_PROVIDERS: 'api.anthropic.com' }, /host=provider pairs/],
      [{ RUNNER_UPSTREAM_PROVIDERS: 'api.anthropic.com=Anthropic,api.fireworks.ai=fireworks' }, /host=provider pairs/],
      [{ RUNNER_UPSTREAM_PROVIDERS: 'api.anthropic.com=a=b,api.fireworks.ai=fireworks' }, /host=provider pairs/],
      [{ RUNNER_UPSTREAM_PROVIDERS: 'https://api.anthropic.com=anthropic,api.fireworks.ai=fireworks' }, /host=provider pairs/],
      [{ RUNNER_UPSTREAM_PROVIDERS: 'api.anthropic.com=anthropic,api.anthropic.com=other,api.fireworks.ai=fireworks' }, /names a host twice/],
      [{ RUNNER_CONTROL_URL: 'ftp://control-api:8091' }, /RUNNER_CONTROL_URL must be/],
      [{ RUNNER_CONTROL_URL: 'http://user:pw@control-api:8091' }, /RUNNER_CONTROL_URL must be/],
      [{ RUNNER_CONTROL_URL: 'http://control-api:8091/ledger' }, /RUNNER_CONTROL_URL must be/],
      [{ RUNNER_CONTROL_URL: 'http://control-api:8091/?x=1' }, /RUNNER_CONTROL_URL must be/],
    ];
    for (const [env, message] of cases) assert.throws(() => loadConfig({ ...base, ...env }), message, JSON.stringify(env));
    // A provider for a host that is not allowed does no harm, and a trailing slash is dropped.
    const extra = loadConfig({ ...base, RUNNER_UPSTREAM_PROVIDERS: 'api.anthropic.com=anthropic,api.fireworks.ai=fireworks,fake:8443=fireworks', RUNNER_CONTROL_URL: 'http://control-api:8091/' });
    assert.equal(extra.upstreamProviders.get('fake:8443'), 'fireworks');
    assert.equal(extra.controlUrl, 'http://control-api:8091');
  });
});

/** A file at the repository root, found from this file upwards. */
function rootFile(name: string): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8');
    dir = path.dirname(dir);
  }
  throw new Error(`${name} not found`);
}

describe('compose.yaml and config/models.yaml', () => {
  /** The block of one service, up to the next service. */
  function service(compose: string, name: string): string {
    const start = compose.indexOf(`\n  ${name}:\n`);
    assert.ok(start >= 0, name);
    const rest = compose.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[a-z][a-z0-9-]*:\n|\n[a-z]/);
    return next < 0 ? rest : rest.slice(0, next + 1);
  }
  const defaultOf = (block: string, name: string): string => {
    const m = new RegExp(`${name}: \\$\\{${name}:-([^}]*)\\}`).exec(block);
    assert.ok(m?.[1] !== undefined, name);
    return m[1];
  };

  it('gives the runner the control service by its loop alias, and the runner and control share the loop network', () => {
    const compose = rootFile('compose.yaml');
    const runner = service(compose, 'runner');
    const control = service(compose, 'control');
    assert.equal(defaultOf(runner, 'RUNNER_CONTROL_URL'), 'http://control-api:8091');
    assert.match(runner, /networks:\n {6}loop:\n {8}aliases: \[runner-api\]/);
    assert.match(control, /networks:\n {6}loop:\n {8}aliases: \[control-api\]\n/);
    // The control service stays on loop alone: no route to the writers' networks or out.
    assert.doesNotMatch(control.slice(control.indexOf('networks:')), /\n {6}(ctl|out):/);
    assert.match(control, /CONTROL_PORT: "8091"/);
  });

  it('maps the upstream host of every provider in models.yaml to that provider, and allows only those hosts', () => {
    const compose = rootFile('compose.yaml');
    const runner = service(compose, 'runner');
    const models = rootFile('config/models.yaml');
    const block = models.slice(models.indexOf('\nproviders:\n'), models.indexOf('\nmodels:\n'));
    const providers = [...block.matchAll(/\n {2}([a-z][a-z0-9_-]*):\n {4}upstream: (\S+)/g)].map((m) => [new URL(m[2] ?? '').host, m[1] ?? ''] as const);
    assert.ok(providers.length >= 2);
    const config = loadConfig({
      ...ENV,
      RUNNER_DATA_DIR: '/data',
      RUNNER_ALLOWED_UPSTREAM_HOSTS: defaultOf(runner, 'RUNNER_ALLOWED_UPSTREAM_HOSTS'),
      RUNNER_UPSTREAM_PROVIDERS: defaultOf(runner, 'RUNNER_UPSTREAM_PROVIDERS'),
    });
    assert.deepEqual([...config.upstreamProviders].sort(), [...providers].sort());
    assert.deepEqual([...config.allowedUpstreamHosts].sort(), providers.map(([host]) => host).sort());
    // The defaults in config.ts are the same as those in compose.yaml.
    const defaults = loadConfig({ ...ENV, RUNNER_DATA_DIR: '/data' });
    assert.deepEqual([...defaults.upstreamProviders].sort(), [...config.upstreamProviders].sort());
  });
});
