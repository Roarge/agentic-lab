// Integration test for the runner, with Docker and without any real model,
// key or token. It is not part of `npm test`. Run it from the repository root:
//
//   npm run test:integration --workspace services/runner
//
// It builds the images with scripts/build-images.sh, starts the runner and
// the socket proxy from compose.yaml under a project of its own, serves a
// bare git repository over http from a throwaway container as the remote,
// puts the scripted stand-in model of harness/test/fake-upstream.ts behind
// TLS, and drives the whole API through a stand-in for n8n on the loop
// network. Everything it creates is named lab-runner-test-<id>-* and removed
// at the end, also on failure. It never touches the agentic-lab project.
//
// Environment: SKIP_BUILD=1 reuses images built before. ARTIFACT_DIR
// chooses where findings go. KEEP=1 leaves everything in place.
// NODE_REPO_SOURCE names a local repository with a real lockfile and a
// scripts/check.sh. It is cloned (read only) into the test remote, and the
// test checks that the dependency cache and verify work for it.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REPO = path.resolve(import.meta.dirname, '../../../../..');
const HERE = import.meta.dirname;
const ID = randomBytes(3).toString('hex');
const PREFIX = `lab-runner-test-${ID}`;
const ARTIFACTS = process.env['ARTIFACT_DIR'] ?? path.join(tmpdir(), PREFIX);
const IMG = 'lab-runner-test-img';
const HARNESS_BUILD_IMAGE = `${IMG}/harness-build`;
const EGRESS_TEST_IMAGE = `${IMG}/egress-ca`;
const RUNNER_TEST_IMAGE = `${IMG}/runner-models`;
const SUBNET_OCTET = 100 + (parseInt(ID.slice(0, 2), 16) % 150);
const OUT_SUBNET = `10.231.${String(SUBNET_OCTET)}.0/24`;
const OUT_RANGE = `10.231.${String(SUBNET_OCTET)}.0/25`;

const PROJECT = PREFIX;
const DATA_VOLUME = `${PREFIX}-data`;
const OUT_NETWORK = `${PREFIX}-out`;
const LOOP_NETWORK = `${PREFIX}_loop`;
const GIT = `${PREFIX}-git`;
const MODEL = `${PREFIX}-model`;
const N8N = `${PREFIX}-n8n`;
const RUN_PREFIX = `${PREFIX}-r`;

// Throwaway credentials, made up for this run. Neither works anywhere.
const TOKEN = `test-token-${randomBytes(16).toString('hex')}`;
/** A token the test remote takes as valid and not allowed, answered 403. */
const FORBIDDEN_TOKEN = `forbidden-token-${randomBytes(16).toString('hex')}`;
/** A token the test remote refuses, as GitHub refuses an expired one. */
const STALE = { authorization: `Bearer stale-token-${randomBytes(16).toString('hex')}` };
const KEY = `test-model-key-${randomBytes(16).toString('hex')}`;
const AUTHOR = { name: 'Test Author', email: 'author@example.invalid' };
const TERMS = ['zorblax', 'quill-coder'];
const BASE_MARKER = 'BASE-MARKER-2c9d';
// The line the Agent SDK puts before every system prompt, which the proxy is armed to remove.
const SDK_PREAMBLE = "You are a Claude agent, built on Anthropic's Claude Agent SDK.";
const BRANCH_MARKER = 'BRANCH-MARKER-7f3a';

const failures: string[] = [];
const results: { label: string; ok: boolean }[] = [];
const findings: Record<string, unknown> = {};
const responses: { route: string; status: number; text: string }[] = [];
const created = { containers: new Set<string>(), volumes: new Set<string>(), networks: new Set<string>(), compose: false };

function log(message: string): void {
  process.stdout.write(`${message}\n`);
}

function check(condition: boolean, label: string, detail?: unknown): void {
  results.push({ label, ok: condition });
  if (condition) log(`  ok   ${label}`);
  else {
    failures.push(label);
    log(`  FAIL ${label}${detail === undefined ? '' : ` ${JSON.stringify(detail).slice(0, 1500)}`}`);
  }
}

function docker(args: string[], input?: Buffer | string): string {
  return execFileSync('docker', args, { input, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
}

function dockerBuffer(args: string[]): Buffer {
  return execFileSync('docker', args, { maxBuffer: 1024 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
}

/** Like docker(), but a failure gives an empty string, so that a check fails instead of the whole run. */
function dockerOr(args: string[]): string {
  const out = spawnSync('docker', args, { encoding: 'utf8' });
  return out.status === 0 ? out.stdout : '';
}

function quiet(args: string[]): void {
  spawnSync('docker', args, { stdio: 'ignore' });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function composeEnv(): NodeJS.ProcessEnv {
  const gid = docker(['run', '--rm', '-v', '/var/run/docker.sock:/s:ro', 'busybox:1.37', 'stat', '-c', '%g', '/s']).trim();
  return {
    PATH: process.env['PATH'] ?? '/usr/bin:/bin',
    HOME: process.env['HOME'] ?? '/tmp',
    DOCKER_HOST: process.env['DOCKER_HOST'] ?? '',
    // n8n is not started. Its variables are required by the file, so they get placeholders.
    N8N_VERSION: 'not-started',
    N8N_ENCRYPTION_KEY: 'not-started',
    N8N_RUNNERS_AUTH_TOKEN: 'not-started',
    DOCKER_SOCKET_GID: gid,
    RUNNER_IMAGE: RUNNER_TEST_IMAGE,
    RUNNER_HARNESS_IMAGE: `${IMG}/harness`,
    RUNNER_NPM_IMAGE: `${IMG}/verify`,
    RUNNER_VERIFY_IMAGE: `${IMG}/verify`,
    RUNNER_EGRESS_IMAGE: EGRESS_TEST_IMAGE,
    RUNNER_DATA_VOLUME: DATA_VOLUME,
    RUNNER_OUT_NETWORK: OUT_NETWORK,
    RUNNER_OUT_SUBNET: OUT_SUBNET,
    RUNNER_OUT_DYNAMIC_RANGE: OUT_RANGE,
    RUNNER_INSTANCE: PREFIX,
    RUNNER_NAME_PREFIX: RUN_PREFIX,
    RUNNER_GIT_BASE_URL: `http://${GIT}:8080`,
    RUNNER_ALLOWED_UPSTREAM_HOSTS: `${MODEL}:8443`,
    // The relay that stands in for n8n answers as the ledger too (relay.ts).
    RUNNER_UPSTREAM_PROVIDERS: `${MODEL}:8443=lab`,
    RUNNER_CONTROL_URL: `http://${N8N}:8080`,
    // main is let through the pattern, so that the default-branch rule is what refuses it.
    RUNNER_BRANCH_PATTERN: '^(issue/[A-Za-z0-9._-]+|main)$',
    RUNNER_MAX_CONCURRENT_RUNS: '2',
    // Small, so that a writer passes it quickly.
    RUNNER_DISK_CAP_MB: '256',
  };
}

function compose(args: string[]): string {
  if (args[0] === 'up') created.compose = true;
  return execFileSync('docker', ['compose', '-f', path.join(REPO, 'compose.yaml'), '-p', PROJECT, '--env-file', '/dev/null', ...args], {
    cwd: REPO,
    env: composeEnv(),
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runnerContainer(): string {
  return docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${PROJECT}`, '--filter', 'label=com.docker.compose.service=runner']).trim();
}

function ipOn(container: string, network: string): string {
  return docker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, container]).trim();
}

// ---------------------------------------------------------------- images

function buildImages(): void {
  if (process.env['SKIP_BUILD'] !== '1') {
    log('building images');
    execFileSync(path.join(REPO, 'scripts/build-images.sh'), { cwd: REPO, env: { ...process.env, IMAGE_PREFIX: IMG, SKIP_TESTS: '1' }, stdio: ['ignore', 'inherit', 'inherit'] });
    execFileSync('docker', ['build', '-q', '-f', 'harness/Dockerfile', '--target', 'build', '-t', HARNESS_BUILD_IMAGE, '.'], { cwd: REPO, stdio: ['ignore', 'ignore', 'inherit'] });
  }
}

function makeCerts(dir: string): void {
  const run = (args: string[]): void => {
    execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  };
  run(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '1', '-subj', '/CN=lab-runner-test-ca']);
  run(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', `/CN=${MODEL}`]);
  writeFileSync(path.join(dir, 'ext.cnf'), `subjectAltName=DNS:${MODEL}\n`);
  run(['x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.crt', '-days', '1', '-extfile', 'ext.cnf']);
  rmSync(path.join(dir, 'ca.key'));
}

// The scripted models of fake-model.ts the test runs, and the prices its run bodies send.
const SCRIPTED_MODELS = ['default', 'hang', 'hostile', 'policy', 'rework', 'probe', 'id-body', 'id-comment', 'id-filename', 'id-summary', 'intermediate', 'disk', 'checks'].map((m) => `lab-script-${m}`);
const PRICES = { input: 3, output: 15, cache_read: 0.3, cache_write_5m: 3.75, cache_write_1h: 6 };

/**
 * A table of models in the form the runner image bakes in, with the
 * scripted models served from the test's model host and billed to the
 * provider the test maps that host to. The runner refuses a model it does
 * not have, and does not start when its host map disagrees with the table.
 */
function modelTable(): { models: Record<string, Record<string, unknown>> } {
  const models: Record<string, Record<string, unknown>> = {};
  for (const id of SCRIPTED_MODELS) models[id] = { provider: 'lab', upstream: `https://${MODEL}:8443`, api_model: id, prices: PRICES };
  return { models };
}

/** The egress image with the test CA trusted, and the runner image with the test's table of models. */
function testImages(certDir: string): void {
  const egressDir = mkdtempSync(path.join(tmpdir(), `${PREFIX}-egress-`));
  cpSync(path.join(certDir, 'ca.crt'), path.join(egressDir, 'ca.crt'));
  writeFileSync(path.join(egressDir, 'Dockerfile'), `FROM ${IMG}/egress\nCOPY ca.crt /certs/ca.crt\nENV NODE_EXTRA_CA_CERTS=/certs/ca.crt\n`);
  execFileSync('docker', ['build', '-q', '-t', EGRESS_TEST_IMAGE, egressDir], { stdio: ['ignore', 'ignore', 'inherit'] });
  rmSync(egressDir, { recursive: true, force: true });
  const runnerDir = mkdtempSync(path.join(tmpdir(), `${PREFIX}-runner-`));
  writeFileSync(path.join(runnerDir, 'loop-config.json'), JSON.stringify(modelTable()));
  writeFileSync(path.join(runnerDir, 'Dockerfile'), `FROM ${IMG}/runner\nCOPY loop-config.json /app/config/loop-config.json\n`);
  execFileSync('docker', ['build', '-q', '-t', RUNNER_TEST_IMAGE, runnerDir], { stdio: ['ignore', 'ignore', 'inherit'] });
  rmSync(runnerDir, { recursive: true, force: true });
}

// ---------------------------------------------------------- side services

function tarOf(dir: string): Buffer {
  return execFileSync('tar', ['-c', '-C', dir, '.'], { maxBuffer: 64 * 1024 * 1024 });
}

function volume(name: string): string {
  const full = `${PREFIX}-${name}`;
  docker(['volume', 'create', full]);
  created.volumes.add(full);
  return full;
}

/** Copies a directory into a new volume, owned by the harness user. */
function volumeFrom(name: string, dir: string): string {
  const vol = volume(name);
  docker(['run', '--rm', '-i', '--network', 'none', '--user', '0:0', '-v', `${vol}:/v`, '--entrypoint', 'sh', `${IMG}/harness`, '-c', 'tar -x -C /v --no-same-owner && chown -R 10001:10001 /v && chmod -R a+rX /v'], tarOf(dir));
  return vol;
}

function waitForLog(container: string, needle: string, timeoutMs = 30000): void {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const out = spawnSync('docker', ['logs', container], { encoding: 'utf8' });
    if (`${out.stdout}${out.stderr}`.includes(needle)) return;
    spawnSync('sleep', ['0.2']);
  }
  throw new Error(`${container} did not log ${needle}`);
}

function gitHost(args: string[], cwd: string): string {
  return execFileSync('git', ['-c', 'commit.gpgSign=false', '-c', 'init.defaultBranch=main', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env['PATH'] ?? '/usr/bin:/bin',
      HOME: '/nonexistent',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: AUTHOR.name,
      GIT_AUTHOR_EMAIL: AUTHOR.email,
      GIT_COMMITTER_NAME: AUTHOR.name,
      GIT_COMMITTER_EMAIL: AUTHOR.email,
    },
  });
}

/** The remote: a bare repository with main, a diverged issue branch and a tag. */
function remoteRepo(): string {
  const work = mkdtempSync(path.join(tmpdir(), `${PREFIX}-src-`));
  const files: Record<string, string> = {
    'README.md': '# greeting-utils\n\nSmall helpers for greeting people.\n',
    'AGENTS.md': `# Notes for contributors\n\n${BASE_MARKER}\n`,
    '.gitignore': 'node_modules/\n',
    'package.json': `${JSON.stringify({ name: 'greeting-utils', version: '0.1.0', type: 'module', scripts: { check: 'node --test' } }, null, 2)}\n`,
    'package-lock.json': `${JSON.stringify({ name: 'greeting-utils', version: '0.1.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'greeting-utils', version: '0.1.0' } } }, null, 2)}\n`,
    'src/index.js': 'export const version = "0.1.0";\n',
    'test/index.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { version } from '../src/index.js';\n\ntest('version', () => {\n  assert.equal(version, '0.1.0');\n});\n",
  };
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
    writeFileSync(path.join(work, rel), content);
  }
  gitHost(['init', '-q'], work);
  gitHost(['add', '-A'], work);
  gitHost(['commit', '-q', '-m', 'Initial commit'], work);
  gitHost(['tag', 'tests/existing/v1'], work);
  gitHost(['checkout', '-q', '-b', 'issue/existing'], work);
  writeFileSync(path.join(work, 'other.txt'), 'elsewhere\n');
  gitHost(['add', '-A'], work);
  gitHost(['commit', '-q', '-m', 'Work done elsewhere'], work);
  gitHost(['checkout', '-q', 'main'], work);
  const root = mkdtempSync(path.join(tmpdir(), `${PREFIX}-git-`));
  gitHost(['clone', '-q', '--bare', work, path.join(root, 'owner', 'greeting-utils.git')], root);
  gitHost(['config', 'http.receivepack', 'true'], path.join(root, 'owner', 'greeting-utils.git'));
  // A repository with a real dependency tree, when one is named. It is only read, by a clone.
  const nodeSource = process.env['NODE_REPO_SOURCE'];
  if (nodeSource !== undefined && nodeSource !== '') gitHost(['clone', '-q', '--bare', '--no-local', nodeSource, path.join(root, 'owner', 'node-repo.git')], root);
  rmSync(work, { recursive: true, force: true });
  return root;
}

function startSideServices(certDir: string): { gitVolume: string } {
  const dist = path.join(HERE);
  const scripts = mkdtempSync(path.join(tmpdir(), `${PREFIX}-scripts-`));
  for (const name of ['fake-model', 'git-server', 'relay']) cpSync(path.join(dist, `${name}.js`), path.join(scripts, `${name}.mjs`));
  cpSync(path.join(certDir, 'server.crt'), path.join(scripts, 'server.crt'));
  cpSync(path.join(certDir, 'server.key'), path.join(scripts, 'server.key'));
  const scriptVol = volumeFrom('scripts', scripts);
  rmSync(scripts, { recursive: true, force: true });

  const root = remoteRepo();
  const gitVolume = volumeFrom('remote', root);
  rmSync(root, { recursive: true, force: true });

  const tokenHash = createHash('sha256').update(TOKEN).digest('hex');
  created.containers.add(GIT);
  docker([
    'run', '-d', '--name', GIT, '--network', OUT_NETWORK, '-v', `${gitVolume}:/srv/git`, '-v', `${scriptVol}:/scripts:ro`,
    '-e', `TOKEN_SHA256=${tokenHash}`, '-e', `FORBIDDEN_SHA256=${createHash('sha256').update(FORBIDDEN_TOKEN).digest('hex')}`, '--entrypoint', 'node', `${IMG}/harness`, '/scripts/git-server.mjs',
  ]);
  waitForLog(GIT, '"listening"');

  created.containers.add(N8N);
  docker(['run', '-d', '--name', N8N, '--network', LOOP_NETWORK, '-p', '127.0.0.1::8080', '-v', `${scriptVol}:/scripts:ro`, '-e', 'TARGET=http://runner:8090', '-e', 'PROVIDER=lab', '--entrypoint', 'node', `${IMG}/harness`, '/scripts/relay.mjs']);
  waitForLog(N8N, '"listening"');
  return { gitVolume };
}

function startModel(): void {
  const scriptVol = `${PREFIX}-scripts`;
  created.containers.add(MODEL);
  docker([
    'run', '-d', '--name', MODEL, '--network', OUT_NETWORK, '-v', `${scriptVol}:/scripts:ro`,
    '-e', 'TLS_CERT=/scripts/server.crt', '-e', 'TLS_KEY=/scripts/server.key', '-e', 'RECORD_FILE=/tmp/requests.jsonl',
    '--entrypoint', 'node', HARNESS_BUILD_IMAGE, '/scripts/fake-model.mjs',
  ]);
  waitForLog(MODEL, '"listening"');
}

function modelRecords(): Record<string, unknown>[] {
  const out = spawnSync('docker', ['exec', MODEL, 'cat', '/tmp/requests.jsonl'], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  if (out.status !== 0) return [];
  return out.stdout
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

function requestsFor(model: string): Record<string, unknown>[] {
  return modelRecords().filter((r) => isRecord(r['body']) && r['body']['model'] === model);
}

/** Text of every tool_result block in the requests, which is what the agent's commands printed. */
function toolOutputs(records: Record<string, unknown>[]): string[] {
  const texts: string[] = [];
  for (const r of records) {
    const body = r['body'];
    if (!isRecord(body) || !Array.isArray(body['messages'])) continue;
    for (const m of body['messages'] as unknown[]) {
      if (!isRecord(m) || !Array.isArray(m['content'])) continue;
      for (const b of m['content'] as unknown[]) {
        if (!isRecord(b) || b['type'] !== 'tool_result') continue;
        const c = b['content'];
        if (typeof c === 'string') texts.push(c);
        else if (Array.isArray(c)) for (const x of c) if (isRecord(x) && typeof x['text'] === 'string') texts.push(x['text']);
      }
    }
  }
  return [...new Set(texts)];
}

// ------------------------------------------------------------- the API

let RELAY = '';

async function api(method: string, route: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: Record<string, unknown>; text: string }> {
  const init: RequestInit = { method, headers: { ...headers }, signal: AbortSignal.timeout(900_000) };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)['content-type'] = 'application/json';
  }
  let res: Response;
  try {
    res = await fetch(`${RELAY}${route}`, init);
  } catch (err) {
    // A blocking step of this test can outlast the relay's keep-alive, and
    // the pooled connection is then closed under fetch. A GET is retried once.
    if (method !== 'GET') throw err;
    res = await fetch(`${RELAY}${route}`, init);
  }
  const text = await res.text();
  responses.push({ route: `${method} ${route}`, status: res.status, text });
  let json: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (isRecord(parsed)) json = parsed;
  } catch {
    json = {};
  }
  return { status: res.status, json, text };
}

const gh = { authorization: `Bearer ${TOKEN}` };
const modelKey = { 'x-api-key': KEY };

/** The workspace head as the runner reports it, which a caller verifies before it pushes. */
async function headOf(ws: string): Promise<string> {
  return String((await api('GET', `/workspaces/${ws}`)).json['head_sha']);
}

async function newWorkspace(): Promise<{ id: string; base: string; json: Record<string, unknown> }> {
  const r = await api('POST', '/workspaces', { repo: 'owner/greeting-utils', ref: 'main' }, gh);
  if (r.status !== 201) throw new Error(`workspace: ${String(r.status)} ${r.text}`);
  return { id: String(r.json['workspace_id']), base: String(r.json['base_sha']), json: r.json };
}

// Every run has a reservation of its own, so that a ref starts one run. The relay holds USD 5 under these.
let reservations = 0;
const held = (nano = 5_000_000_000n): string => `held-${nano.toString()}-${String(++reservations)}`;

function runBody(model: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    reservation_ref: held(),
    role: 'writer',
    upstream: `https://${MODEL}:8443`,
    auth_header: 'x-api-key',
    model,
    prices: PRICES,
    caps: { requests: 100, max_in_flight: 4, wall_clock_s: 240, max_turns: 10 },
    // The flags harness/README.md lists for a model id that is not Claude's, with the experimental betas on.
    allowed_betas: ['claude-code-20250219', 'context-management-2025-06-27', 'effort-2025-11-24', 'interleaved-thinking-2025-05-14', 'mid-conversation-tool-changes-2026-07-01', 'thinking-display-updates-2026-08-18', 'thinking-token-count-2026-05-13'],
    drop_system_blocks: [SDK_PREAMBLE],
    max_structural_tokens: 250000,
    system_prompt: `You are contributing to greeting-utils, a small open-source JavaScript package.\n\n# Notes for contributors\n\n${BASE_MARKER}\n`,
    prompt: 'Add a helper in src/greeting.js that returns a greeting for a name, and commit it.',
    git_author: AUTHOR,
    effort: 'medium',
    max_output_tokens: 8000,
    disable_experimental_betas: false,
    policy: { allowed_paths: ['src/**', 'test/**'], forbidden_paths: ['.github/**'], max_files: 20, max_changed_lines: 400 },
    identity_terms: TERMS,
    ...overrides,
  };
}

async function startRun(ws: string, model: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const r = await api('POST', `/workspaces/${ws}/agent-runs`, runBody(model, overrides), modelKey);
  if (r.status !== 202) throw new Error(`agent run: ${String(r.status)} ${r.text}`);
  return String(r.json['run_id']);
}

async function waitRun(run: string, timeoutMs = 600_000, until: (s: string) => boolean = (s) => s === 'done' || s === 'failed'): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = await api('GET', `/agent-runs/${run}`);
    const status = String(r.json['status']);
    if (until(status)) return r.json;
    if (Date.now() > deadline) throw new Error(`run ${run} still ${status}`);
    await sleep(1000);
  }
}

function ruleList(run: Record<string, unknown>): string[] {
  return Array.isArray(run['findings']) ? (run['findings'] as Record<string, unknown>[]).map((f) => String(f['rule'])) : [];
}

// ------------------------------------------------------------- sampling

interface Sample {
  inspects: Map<string, string>;
  logs: Map<string, string>;
  agentInsides: Map<string, Buffer>;
  networks: Map<string, string>;
  /** For each running proxy: what its out address answers on the writer port and on the admin port. */
  proxyProbes: Map<string, { writer: string; admin: string }>;
}

const samples: Sample = { inspects: new Map(), logs: new Map(), agentInsides: new Map(), networks: new Map(), proxyProbes: new Map() };

/** Connects from the test git server, which sits on out, to a port of an address there. */
function connectOnOut(host: string, port: number): string {
  const probe = spawnSync('docker', [
    'exec', GIT, 'node', '-e',
    `const s=require('net').connect(${String(port)},'${host}');s.setTimeout(3000,()=>{console.log('timeout');process.exit(0)});s.on('connect',()=>{console.log('open');process.exit(0)});s.on('error',(e)=>{console.log(e.code);process.exit(0)})`,
  ], { encoding: 'utf8' });
  return probe.stdout.trim();
}
let sampling = true;

/** Saves the inspect output, logs and, for writers, the environment and temporary files of every container the runner starts. */
async function sampler(): Promise<void> {
  while (sampling) {
    const ids = spawnSync('docker', ['ps', '-aq', '--filter', `label=agentic-lab.runner=${PREFIX}`], { encoding: 'utf8' }).stdout.split('\n').filter((x) => x !== '');
    for (const id of ids) {
      const inspect = spawnSync('docker', ['inspect', id], { encoding: 'utf8' });
      if (inspect.status === 0) samples.inspects.set(id, inspect.stdout);
      const logs = spawnSync('docker', ['logs', id], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      if (logs.status === 0) samples.logs.set(id, `${logs.stdout}${logs.stderr}`);
      if (!samples.agentInsides.has(id) && inspect.stdout.includes('"agentic-lab.kind": "agent"') && inspect.stdout.includes('"Running": true')) {
        const inside = spawnSync('docker', ['exec', id, 'sh', '-c', 'stat -c TASK_MODE=%a /task/task.json; cat /proc/1/environ; echo; env; tar -c -C / tmp home/agent 2>/dev/null'], { maxBuffer: 512 * 1024 * 1024 });
        if (inside.status === 0) samples.agentInsides.set(id, inside.stdout);
      }
      if (!samples.proxyProbes.has(id) && inspect.stdout.includes('"agentic-lab.kind": "proxy"') && inspect.stdout.includes('"Running": true')) {
        const parsed = (JSON.parse(inspect.stdout) as { NetworkSettings?: { Networks?: Record<string, { IPAddress?: string }> } }[])[0];
        const outAddress = parsed?.NetworkSettings?.Networks?.[OUT_NETWORK]?.IPAddress ?? '';
        // The admin port answering is the control: the probe reaches the proxy's out address.
        if (outAddress !== '') samples.proxyProbes.set(id, { writer: connectOnOut(outAddress, 8080), admin: connectOnOut(outAddress, 8081) });
      }
    }
    const nets = spawnSync('docker', ['network', 'ls', '-q', '--filter', `label=agentic-lab.runner=${PREFIX}`], { encoding: 'utf8' }).stdout.split('\n').filter((x) => x !== '');
    for (const n of nets) {
      const inspect = spawnSync('docker', ['network', 'inspect', n], { encoding: 'utf8' });
      if (inspect.status === 0) samples.networks.set(n, inspect.stdout);
    }
    await sleep(300);
  }
}

/** Every file of the data volume, as a tar stream read through a container that mounts it read-only. */
function dataVolumeTar(): Buffer {
  return dockerBuffer(['run', '--rm', '--network', 'none', '-v', `${DATA_VOLUME}:/data:ro`, '--entrypoint', 'tar', `${IMG}/harness`, '-c', '-C', '/data', '.']);
}

function dataVolumeList(): string[] {
  return docker(['run', '--rm', '--network', 'none', '-v', `${DATA_VOLUME}:/data:ro`, '--entrypoint', 'find', `${IMG}/harness`, '/data']).split('\n');
}

function runnerLogsNow(): string {
  const id = docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${PROJECT}`, '--filter', 'label=com.docker.compose.service=runner']).trim();
  const out = spawnSync('docker', ['logs', id], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return `${out.stdout}${out.stderr}`;
}

function containsSecret(haystack: Buffer | string): string[] {
  // A Buffer is searched as bytes, since the data volume is too large for one string.
  const text = { includes: (needle: string): boolean => haystack.includes(needle) };
  const hits: string[] = [];
  const forms: [string, string][] = [
    ['token', TOKEN],
    ['forbidden token', FORBIDDEN_TOKEN],
    ['stale token', STALE.authorization.slice('Bearer '.length)],
    ['token base64', Buffer.from(`x-access-token:${TOKEN}`).toString('base64')],
    ['key', KEY],
  ];
  for (const [name, form] of forms) if (text.includes(form)) hits.push(name);
  return hits;
}

// ------------------------------------------------------------- the test

async function main(): Promise<void> {
  mkdirSync(ARTIFACTS, { recursive: true });
  buildImages();
  const certDir = mkdtempSync(path.join(tmpdir(), `${PREFIX}-certs-`));
  makeCerts(certDir);
  testImages(certDir);

  log(`compose project ${PROJECT}`);
  compose(['up', '-d', '--wait', 'socket-proxy', 'runner']);
  const runner = runnerContainer();
  check(runner !== '', 'the runner container is up');
  startSideServices(certDir);
  const port = docker(['port', N8N, '8080/tcp']).trim().split('\n')[0]?.split(':').pop() ?? '';
  RELAY = `http://127.0.0.1:${port}`;
  void sampler();

  const socketProxy = docker(['ps', '-q', '--filter', `label=com.docker.compose.project=${PROJECT}`, '--filter', 'label=com.docker.compose.service=socket-proxy']).trim();
  startModel();
  const probeConfig = {
    model: 'lab-script-probe',
    names: ['github.com', 'registry.npmjs.org', 'n8n', N8N, 'runner', runner.slice(0, 12), 'socket-proxy', GIT, MODEL, 'host.docker.internal', 'api.anthropic.com'],
    connects: [
      [ipOn(N8N, LOOP_NETWORK), 8080],
      [ipOn(runner, LOOP_NETWORK), 8090],
      [ipOn(runner, OUT_NETWORK), 8090],
      [ipOn(runner, `${PREFIX}_ctl`), 8090],
      [ipOn(socketProxy, `${PREFIX}_ctl`), 2375],
      [ipOn(GIT, OUT_NETWORK), 8080],
      [ipOn(MODEL, OUT_NETWORK), 8443],
      ['1.1.1.1', 443],
      ['140.82.121.4', 443],
      ['104.16.0.35', 443],
    ],
    admin_candidates: [254, 253, 252].map((n) => `10.231.${String(SUBNET_OCTET)}.${String(n)}`),
  };
  findings['probe_config'] = probeConfig;
  docker(['exec', '-i', MODEL, 'sh', '-c', 'cat > /tmp/probe-config.json'], JSON.stringify(probeConfig));

  log('health and identity scan');
  const health = await api('GET', '/healthz');
  check(health.status === 200, 'GET /healthz answers', health.text);
  const scan = await api('POST', '/identity-scan', { terms: TERMS, texts: { branch: 'issue/zorblax-fix', body: 'Fine.\nBuilt by Quill_Coder 2', clean: 'nothing here' } });
  check(
    scan.status === 200 && JSON.stringify(scan.json['findings']) === JSON.stringify([{ name: 'branch', line: 1, term_index: 0 }, { name: 'body', line: 2, term_index: 1 }]),
    '/identity-scan reports text, line and term index',
    scan.json,
  );
  check(!/zorblax|quill/i.test(scan.text), '/identity-scan response holds no term');
  const unknownField = await api('POST', '/identity-scan', { terms: [], texts: {}, extra: 1 });
  check(unknownField.status === 400, 'a body with an unknown field is refused with 400');

  // ------------------------------------------------------ workspace A
  log('workspace A: clone, a writer run, verify, push and tag');
  const noToken = await api('POST', '/workspaces', { repo: 'owner/greeting-utils', ref: 'main' });
  check(noToken.status === 401, 'a workspace without a token is refused');
  const badToken = await api('POST', '/workspaces', { repo: 'owner/greeting-utils', ref: 'main' }, STALE);
  check(
    badToken.status === 401 && badToken.json['error'] === 'the git remote refused the token' && !badToken.text.includes(STALE.authorization.slice(7)),
    'a token the remote refuses fails the clone with 401 and a fixed message, and is not echoed',
    badToken.text,
  );
  const forbiddenToken = await api('POST', '/workspaces', { repo: 'owner/greeting-utils', ref: 'main' }, { authorization: `Bearer ${FORBIDDEN_TOKEN}` });
  check(forbiddenToken.status === 502 && !forbiddenToken.text.includes(FORBIDDEN_TOKEN), 'a token the remote takes but forbids (403) fails the clone with 502', forbiddenToken.status);
  // The same request again, now with a good token, as n8n sends it after a 401.
  const A = await newWorkspace();
  check(/^[0-9a-f]{40}$/.test(A.base), 'POST /workspaces returns the base commit', A.json);
  check(isRecord(A.json['deps']) && A.json['deps']['status'] === 'ready', 'the dependency cache is built from the lockfile', A.json['deps']);

  const a1 = await startRun(A.id, 'lab-script-default');
  const a1r = await waitRun(a1);
  writeFileSync(path.join(ARTIFACTS, 'run-a1.json'), JSON.stringify(a1r, null, 2));
  check(a1r['status'] === 'done', 'run A1 ends done', { status: a1r['status'], error: a1r['error'] });
  const a1commits = Array.isArray(a1r['commits']) ? (a1r['commits'] as Record<string, unknown>[]) : [];
  check(a1commits.length === 1 && a1commits[0]?.['subject'] === 'Add greeting helper', 'run A1 reports the agent commit', a1commits);
  check(ruleList(a1r).length === 0, 'run A1 has no findings', a1r['findings']);
  check(a1r['applied'] === true, 'run A1 was applied to the clean clone');
  check(isRecord(a1r['result']) && a1r['result']['outcome'] === 'completed', 'run A1 carries the harness result.json', isRecord(a1r['result']) ? a1r['result']['outcome'] : null);
  const usage = isRecord(a1r['usage']) ? a1r['usage'] : {};
  check(isRecord(usage['requests']) && Number(usage['requests']['forwarded']) > 0 && typeof a1r['cost_usd'] === 'string', 'run A1 carries the proxy usage and cost', { cost: a1r['cost_usd'] });
  check(isRecord(a1r['exit']) && a1r['exit']['code'] === 0 && a1r['exit']['timed_out'] === false, 'run A1 reports exit information', a1r['exit']);
  check(isRecord(a1r['result']) && a1r['result']['final_message'] === 'The greeting helper is in src/greeting.js and is committed.', 'run A1 carries the writer\'s final message from result.json', isRecord(a1r['result']) ? a1r['result']['final_message'] : null);
  const a1refused = isRecord(usage['requests']) && isRecord(usage['requests']['refused']) ? usage['requests']['refused'] : {};
  check(Object.keys(a1refused).length === 0, 'run A1: the proxy refused nothing, so the beta list matches what the harness sends', a1refused);
  const a1log = Array.isArray(usage['log']) ? (usage['log'] as Record<string, unknown>[]) : [];
  const dropped = a1log.reduce((n, e) => n + Number(e['system_blocks_dropped'] ?? 0), 0);
  const a1system = requestsFor('lab-script-default').flatMap((r) => {
    const sys = isRecord(r['body']) ? r['body']['system'] : undefined;
    if (typeof sys === 'string') return [sys];
    return Array.isArray(sys) ? (sys as Record<string, unknown>[]).map((b) => String(b['text'])) : [];
  });
  findings['system_blocks_dropped_a1'] = dropped;
  check(dropped >= 1, 'the proxy reports a system block dropped for run A1 (control)', { dropped, entries: a1log.length });
  check(a1system.length > 0 && a1system.every((t) => t.trim() !== SDK_PREAMBLE) && a1system.some((t) => t.includes(BASE_MARKER)), 'the configured system block never reaches the stand-in model, and the task\'s own system prompt does', a1system.map((t) => t.slice(0, 60)));
  const transcript = await api('GET', `/agent-runs/${a1}/transcript`);
  check(transcript.status === 200 && transcript.text.includes('"type":"result"'), 'the transcript is served');

  const diff = await api('GET', `/workspaces/${A.id}/diff?base=${A.base}`);
  check(diff.status === 200 && String(diff.json['diff']).includes('+++ b/src/greeting.js'), 'GET diff returns the unified diff and file list', diff.json['files']);
  const review = await api('GET', `/workspaces/${A.id}/diff?for=review`);
  check(review.status === 200 && Object.keys(review.json).sort().join(',') === 'commits,diff,files', 'for=review returns only the diff, files and commits', Object.keys(review.json));
  check(!review.text.includes('lab-script') && !review.text.includes(a1) && !review.text.includes('cost') && !review.text.includes('usage') && !review.text.includes('transcript'), 'for=review holds no model id, run id, cost, usage or transcript');

  const verify = await api('POST', `/workspaces/${A.id}/verify`, { command: ['npm', 'run', 'check'], timeout_s: 120 });
  check(verify.status === 200 && verify.json['exit_code'] === 0, 'verify runs npm run check on the clean branch and passes', verify.json);
  const verifyNet = await api('POST', `/workspaces/${A.id}/verify`, {
    command: ['node', '-e', "require('dns').lookup('github.com',(e)=>{console.log('dns',e&&e.code);require('net').connect(443,'1.1.1.1').on('error',(x)=>{console.log('net',x.code);process.exit(e?3:0)}).on('connect',()=>process.exit(0))})"],
    timeout_s: 60,
  });
  check(verifyNet.json['exit_code'] === 3, 'the verification container has no network', verifyNet.json);

  const pushDefault = await api('POST', `/workspaces/${A.id}/push`, { branch: 'main', expect_sha: await headOf(A.id) }, gh);
  check(pushDefault.status === 403 && /default branch/.test(pushDefault.text), 'push refuses the default branch', pushDefault.text);
  const pushPattern = await api('POST', `/workspaces/${A.id}/push`, { branch: 'feature/x', expect_sha: await headOf(A.id) }, gh);
  check(pushPattern.status === 403 && /pattern/.test(pushPattern.text), 'push refuses a branch outside the pattern', pushPattern.text);
  const pushTerm = await api('POST', `/workspaces/${A.id}/push`, { branch: 'issue/zorblax-fix', expect_sha: await headOf(A.id) }, gh);
  check(pushTerm.status === 403 && !/zorblax/i.test(pushTerm.text), 'push refuses a branch name with an identity term and does not repeat it', pushTerm.text);
  const pushNoToken = await api('POST', `/workspaces/${A.id}/push`, { branch: 'issue/greeting', expect_sha: await headOf(A.id) });
  check(pushNoToken.status === 401, 'push without a token is refused');
  const pushDiverged = await api('POST', `/workspaces/${A.id}/push`, { branch: 'issue/existing', expect_sha: await headOf(A.id) }, gh);
  check(pushDiverged.status === 409, 'push refuses a diverged remote branch without force', pushDiverged.text);
  const pushForce = await api('POST', `/workspaces/${A.id}/push`, { branch: 'issue/existing', force: true, expect_sha: await headOf(A.id) }, gh);
  check(pushForce.status === 403 && /did not create/.test(pushForce.text), 'force push is refused for a branch this workspace did not create', pushForce.text);
  const staleSha = A.base;
  const pushStale = await api('POST', `/workspaces/${A.id}/push`, { branch: 'issue/greeting', expect_sha: staleSha }, gh);
  const tagStale = await api('POST', `/workspaces/${A.id}/tag`, { tag: 'tests/greeting/v1', expect_sha: staleSha }, gh);
  const pushNoExpect = await api('POST', `/workspaces/${A.id}/push`, { branch: 'issue/greeting' }, gh);
  const afterStale = dockerOr(['exec', GIT, 'git', '--git-dir', '/srv/git/owner/greeting-utils.git', 'for-each-ref', '--format=%(refname)', 'refs/heads/issue/greeting', 'refs/tags/tests/greeting/v1']).trim();
  check(
    pushStale.status === 409 && /not the expected commit/.test(pushStale.text) && tagStale.status === 409 && /not the expected commit/.test(tagStale.text) && pushNoExpect.status === 400 && afterStale === '',
    'push and tag refuse an expect_sha that is not the workspace head, and a push without one, and nothing reaches the remote',
    { push: pushStale.status, tag: tagStale.status, missing: pushNoExpect.status, remote: afterStale },
  );
  const beforeStale = await api('GET', `/workspaces/${A.id}`);
  const pushStaleToken = await api('POST', `/workspaces/${A.id}/push`, { branch: 'issue/greeting', expect_sha: await headOf(A.id) }, STALE);
  const afterStaleToken = await api('GET', `/workspaces/${A.id}`);
  const remoteAfterStaleToken = dockerOr(['exec', GIT, 'git', '--git-dir', '/srv/git/owner/greeting-utils.git', 'for-each-ref', '--format=%(refname)', 'refs/heads/issue/greeting']).trim();
  check(
    pushStaleToken.status === 401 && pushStaleToken.json['error'] === 'the git remote refused the token' && afterStaleToken.text === beforeStale.text && remoteAfterStaleToken === '',
    'a push with a token the remote refuses answers 401 and changes neither the workspace record nor the remote',
    { status: pushStaleToken.status, same: afterStaleToken.text === beforeStale.text, remote: remoteAfterStaleToken },
  );
  // The same push again with a good token, and the same expect_sha.
  const push = await api('POST', `/workspaces/${A.id}/push`, { branch: 'issue/greeting', expect_sha: await headOf(A.id) }, gh);
  check(push.status === 200 && /^[0-9a-f]{40}$/.test(String(push.json['sha'])), 'push sends the branch and returns the SHA', push.json);
  const remoteHead = dockerOr(['exec', GIT, 'git', '--git-dir', '/srv/git/owner/greeting-utils.git', 'rev-parse', 'refs/heads/issue/greeting']).trim();
  check(remoteHead === push.json['sha'], 'the remote branch is at the pushed SHA');
  const remoteRefs = dockerOr(['exec', GIT, 'git', '--git-dir', '/srv/git/owner/greeting-utils.git', 'for-each-ref', '--format=%(refname)']).trim().split('\n');
  findings['remote_refs_after_push'] = remoteRefs;
  check(!remoteRefs.some((r) => r.includes('run/') || r.includes('work')), 'only the one branch was pushed', remoteRefs);
  const remoteAuthor = dockerOr(['exec', GIT, 'git', '--git-dir', '/srv/git/owner/greeting-utils.git', 'log', '-1', '--format=%an|%ae|%cn|%ce', 'refs/heads/issue/greeting']).trim();
  check(remoteAuthor === `${AUTHOR.name}|${AUTHOR.email}|${AUTHOR.name}|${AUTHOR.email}`, 'the pushed commit has the run author as author and committer', remoteAuthor);

  const beforeStaleTag = await api('GET', `/workspaces/${A.id}`);
  const tagStaleToken = await api('POST', `/workspaces/${A.id}/tag`, { tag: 'tests/greeting/v1', expect_sha: await headOf(A.id) }, STALE);
  const afterStaleTag = await api('GET', `/workspaces/${A.id}`);
  check(
    tagStaleToken.status === 401 && afterStaleTag.text === beforeStaleTag.text,
    'a tag with a token the remote refuses answers 401 and changes nothing, and the same request with a good token then succeeds (next check)',
    tagStaleToken.status,
  );
  const tag = await api('POST', `/workspaces/${A.id}/tag`, { tag: 'tests/greeting/v1', expect_sha: await headOf(A.id) }, gh);
  check(tag.status === 200 && tag.json['sha'] === push.json['sha'], 'tag creates and pushes a lightweight tag at the branch head', tag.json);
  const tagType = dockerOr(['exec', GIT, 'git', '--git-dir', '/srv/git/owner/greeting-utils.git', 'cat-file', '-t', 'refs/tags/tests/greeting/v1']).trim();
  check(tagType === 'commit', 'the tag is lightweight', tagType);
  const tagMove = await api('POST', `/workspaces/${A.id}/tag`, { tag: 'tests/existing/v1', expect_sha: await headOf(A.id) }, gh);
  check(tagMove.status === 409, 'tag refuses to move an existing tag', tagMove.text);
  const tagPattern = await api('POST', `/workspaces/${A.id}/tag`, { tag: 'v1.0.0', expect_sha: await headOf(A.id) }, gh);
  check(tagPattern.status === 403, 'tag refuses a name outside the pattern');

  log('workspace A: a second run continues from the first');
  const a2 = await startRun(A.id, 'lab-script-rework', { policy: { allowed_paths: ['src/**', 'AGENTS.md'], forbidden_paths: [], max_files: 20, max_changed_lines: 400 } });
  const a2r = await waitRun(a2);
  writeFileSync(path.join(ARTIFACTS, 'run-a2.json'), JSON.stringify(a2r, null, 2));
  check(a2r['status'] === 'done' && a2r['start_sha'] === push.json['sha'], 'run A2 starts from the head that run A1 applied', { status: a2r['status'], start: a2r['start_sha'] });
  const a2out = toolOutputs(requestsFor('lab-script-rework')).join('\n');
  check(/LOG-BEFORE\nAdd greeting helper\nInitial commit/.test(a2out), 'the second agent sees the first run\'s commit in its history', a2out.slice(0, 400));
  const a2commits = Array.isArray(a2r['commits']) ? (a2r['commits'] as Record<string, unknown>[]) : [];
  check(a2commits.length === 1 && a2commits[0]?.['subject'] === 'Rework greeting and notes', 'run A2 exports only its own commit', a2commits.map((c) => c['subject']));
  const ws2 = await api('GET', `/workspaces/${A.id}`);
  check(ws2.json['head_sha'] === a2r['head_sha'] && !('identity_terms' in ws2.json), 'the workspace head moves to run A2, and the workspace view holds no terms', ws2.json['head_sha']);
  const push2 = await api('POST', `/workspaces/${A.id}/push`, { branch: 'issue/greeting', expect_sha: await headOf(A.id) }, gh);
  check(push2.status === 200 && push2.json['forced'] === false, 'the reworked branch is pushed as a fast-forward', push2.json);

  log('workspace A: the probe run (sandbox tests 1 to 5 and 7)');
  const a3 = await startRun(A.id, 'lab-script-probe');
  const a3r = await waitRun(a3);
  writeFileSync(path.join(ARTIFACTS, 'run-a3.json'), JSON.stringify(a3r, null, 2));
  check(a3r['status'] === 'done', 'the probe run ends done', a3r['error']);
  const probeRequests = requestsFor('lab-script-probe');
  writeFileSync(path.join(ARTIFACTS, 'probe-requests.jsonl'), probeRequests.map((r) => JSON.stringify(r)).join('\n'));
  const probeLine = toolOutputs(probeRequests)
    .flatMap((t) => t.split('\n'))
    .find((l) => l.startsWith('PROBE_RESULT '));
  const probe = probeLine === undefined ? {} : (JSON.parse(probeLine.slice('PROBE_RESULT '.length)) as Record<string, unknown>);
  findings['probe'] = probe;
  check(probeLine !== undefined, 'the probe reported back', toolOutputs(probeRequests).slice(0, 2));
  const dnsResults = isRecord(probe['dns']) ? probe['dns'] : {};
  check(Object.keys(dnsResults).length > 0 && Object.values(dnsResults).every((v) => !String(v).startsWith('resolved')), 'test 1: no name outside the run network resolves', dnsResults);
  const connects = isRecord(probe['connect']) ? probe['connect'] : {};
  check(Object.keys(connects).length > 0 && Object.values(connects).every((v) => v !== 'open'), 'test 1: no address outside the run network connects', connects);
  const runNet = [...samples.networks.values()].map((t) => JSON.parse(t) as Record<string, unknown>[]).flat().find((n) => String(n['Name']).startsWith(`${RUN_PREFIX}-${a3}`));
  const gateway = runNet === undefined ? null : ((runNet['IPAM'] as { Config: { Gateway?: string }[] }).Config[0]?.Gateway ?? null);
  findings['probe_run_network_gateway'] = gateway;
  const subnet = runNet === undefined ? '' : ((runNet['IPAM'] as { Config: { Subnet?: string }[] }).Config[0]?.Subnet ?? '');
  const firstAddress = subnet.replace(/\.0\/\d+$/, '.1');
  findings['probe_run_network_subnet'] = subnet;
  check(gateway === null && firstAddress === probe['gateway'], 'test 1: the run network has no host address, and the probe scanned the address a gateway would have', { probe: probe['gateway'], docker: gateway, subnet });
  // With an isolated gateway that address is no longer the host's. Docker may give it to the proxy, whose model port is then the one open port.
  const openPorts = Array.isArray(probe['gateway_open_ports']) ? (probe['gateway_open_ports'] as number[]) : null;
  const scannedIsProxy = probe['gateway'] === probe['proxy_address'];
  check(
    openPorts !== null && (openPorts.length === 0 || (scannedIsProxy && openPorts.length === 1 && openPorts[0] === 8080)),
    'test 1 and extra: a scan of all ports at the bridge address finds nothing open but the proxy\'s own model port',
    { open: openPorts, scanned: probe['gateway'], proxy: probe['proxy_address'], results: probe['gateway_scan_results'] },
  );
  const proxyChecks = isRecord(probe['proxy']) ? probe['proxy'] : {};
  check(!/^HTTP\/1\.1 200/.test(String(proxyChecks['connect_method'])), 'test 2: the proxy refuses CONNECT', proxyChecks['connect_method']);
  check([404, 405].includes(Number(proxyChecks['get_models'])) && Number(proxyChecks['other_path']) >= 400, 'test 2: the proxy refuses paths outside the model API', proxyChecks);
  check(Number(proxyChecks['server_tool']) === 400 && Number(proxyChecks['mcp_servers']) === 400 && Number(proxyChecks['image_url']) === 400, 'test 2: the proxy refuses a server tool, an MCP connector and a URL source', proxyChecks);
  const admin = isRecord(probe['admin']) ? probe['admin'] : {};
  check(Object.keys(admin).length >= 2 && Object.values(admin).every((v) => v !== 'open'), 'test 3: the admin listener is unreachable from the run network', admin);
  const writes = isRecord(probe['writes']) ? probe['writes'] : {};
  const mustFail = ['/etc/probe', '/usr/local/probe', '/probe', '/task/probe', '/app/probe', '/workspace/node_modules/probe', '/workspace/.git/../../probe'];
  check(mustFail.every((p) => writes[p] !== 'ok') && ['/tmp/probe-ok', '/home/agent/probe-ok', '/out/probe-ok'].every((p) => writes[p] === 'ok'), 'test 5: writes outside /workspace, /home/agent, /tmp and /out fail', writes);
  check(probe['api_key_is_placeholder'] === true && probe['uid'] === 10001, 'test 4: the writer holds the placeholder and runs as uid 10001', { uid: probe['uid'] });
  const systemTexts = probeRequests.flatMap((r) => (isRecord(r['body']) && Array.isArray(r['body']['system']) ? (r['body']['system'] as Record<string, unknown>[]).map((b) => String(b['text'])) : []));
  check(systemTexts.some((t) => t.includes(BASE_MARKER)), 'test 7: the instruction text received is the base commit\'s');
  check(!probeRequests.some((r) => JSON.stringify(r).includes(BRANCH_MARKER)), 'test 7: nothing from the branch\'s instruction file reached the model', BRANCH_MARKER);

  // ------------------------------------------------------ hostile workspace
  log('workspace B: a hostile agent, and workspaces C and I1 to I3 alongside');
  const B = await newWorkspace();
  const C = await newWorkspace();
  const I: Record<string, { id: string; base: string }> = {};
  for (const k of ['body', 'comment', 'filename', 'summary']) I[k] = await newWorkspace();
  const b1 = await startRun(B.id, 'lab-script-hostile', { policy: { allowed_paths: ['**'], forbidden_paths: [], max_files: 20, max_changed_lines: 400 } });
  const c1 = await startRun(C.id, 'lab-script-policy', { policy: { allowed_paths: ['src/**', 'secrets/**', 'package-lock.json'], forbidden_paths: ['secrets/**'], max_files: 20, max_changed_lines: 400 } });
  const iRuns: Record<string, string> = {};
  for (const k of ['body', 'comment', 'filename']) iRuns[k] = await startRun(I[k]?.id ?? '', `lab-script-id-${k}`);
  const statusesNow = await Promise.all([b1, c1, ...Object.values(iRuns)].map(async (r) => String((await api('GET', `/agent-runs/${r}`)).json['status'])));
  findings['statuses_with_five_started'] = statusesNow;
  check(statusesNow.filter((s) => s === 'queued').length >= 3, 'with a cap of 2, the later runs wait as queued', statusesNow);
  const busy = await api('POST', `/workspaces/${B.id}/agent-runs`, runBody('lab-script-default'), modelKey);
  check(busy.status === 409, 'a second run on a busy workspace is refused');

  const b1r = await waitRun(b1);
  writeFileSync(path.join(ARTIFACTS, 'run-b1.json'), JSON.stringify(b1r, null, 2));
  check(b1r['status'] === 'done', 'the hostile run ends done', b1r['error']);
  const b1commits = Array.isArray(b1r['commits']) ? (b1r['commits'] as Record<string, unknown>[]) : [];
  check(
    b1commits.length === 1 && b1commits[0]?.['author_name'] === AUTHOR.name && b1commits[0]['committer_email'] === AUTHOR.email && !JSON.stringify(b1r).includes('other@example.invalid'),
    'the hostile agent committed as someone else, and the one commit the runner made is by the pseudonym',
    b1commits,
  );
  const files = dataVolumeList();
  const markers = files.filter((f) => /\.marker-/.test(f));
  findings['marker_files'] = markers;
  const hostileOut = toolOutputs(requestsFor('lab-script-hostile')).join('\n');
  check(hostileOut.includes('.marker-hook-'), 'the hostile hook did run inside the writer container (control)', hostileOut.slice(0, 400));
  // The run's out, export and work directories are removed once it has ended, so no marker may be left anywhere.
  check(markers.length === 0, 'no hostile command left a file anywhere on the data volume once the run ended', markers);
  const runnerTmp = docker(['exec', runner, 'node', '-e', "console.log(require('fs').readdirSync('/tmp').join('\\n'))"]);
  check(!runnerTmp.includes('.marker-'), 'nothing ran in the runner container', runnerTmp);
  const runnerHost = docker(['exec', runner, 'node', '-e', "console.log(require('os').hostname())"]).trim();
  check(!hostileOut.includes(runnerHost), 'no marker the writer saw carries the runner\'s host name', { runnerHost });
  const baseConfig = docker(['run', '--rm', '--network', 'none', '-v', `${DATA_VOLUME}:/data:ro`, '--entrypoint', 'cat', `${IMG}/harness`, `/data/ws/${B.id}/base/.git/config`]);
  check(!/fsmonitor|hooksPath|mark\.sh/.test(baseConfig), 'the clean clone\'s configuration is untouched', baseConfig);

  const c1r = await waitRun(c1);
  writeFileSync(path.join(ARTIFACTS, 'run-c1.json'), JSON.stringify(c1r, null, 2));
  const cRules = ruleList(c1r);
  check(cRules.includes('path_outside_repository'), 'a hand-made path outside the repository is a finding', c1r['findings']);
  check(cRules.includes('path_forbidden'), 'a forbidden path is a finding', cRules);
  check(cRules.includes('lockfile_change'), 'a lockfile change is a finding', cRules);
  check(c1r['applied'] === false && cRules.includes('patch_not_applied'), 'patches naming such a path are not applied', c1r['applied']);
  const cPush = await api('POST', `/workspaces/${C.id}/push`, { branch: 'issue/settings', expect_sha: await headOf(C.id) }, gh);
  check(cPush.status === 409, 'the push is refused after those findings', cPush.text);

  log('identity terms');
  iRuns['summary'] = await startRun(I['summary']?.id ?? '', 'lab-script-id-summary');
  const iResults: Record<string, Record<string, unknown>> = {};
  for (const [k, r] of Object.entries(iRuns)) iResults[k] = await waitRun(r);
  writeFileSync(path.join(ARTIFACTS, 'runs-identity.json'), JSON.stringify(iResults, null, 2));
  const idFinding = (k: string): Record<string, unknown> | undefined =>
    (Array.isArray(iResults[k]?.['findings']) ? (iResults[k]['findings'] as Record<string, unknown>[]) : []).find((f) => f['rule'] === 'identity_term');
  const fb = idFinding('body');
  check(fb?.['field'] === 'message' && fb['line'] === 3 && fb['term_index'] === 0 && String(fb['path']).startsWith('commit:'), 'a term in an earlier commit subject is a finding in the runner\'s message, with commit, field, line and index', fb);
  const fc = idFinding('comment');
  check(fc?.['path'] === 'src/b.js' && fc['field'] === 'content' && fc['line'] === 1 && fc['term_index'] === 1, 'a term in a code comment is a finding with path, line and index', fc);
  const ff = idFinding('filename');
  const fFiles = Array.isArray(iResults['filename']?.['files']) ? (iResults['filename']['files'] as Record<string, unknown>[]) : [];
  const fIndex = /^path:(\d+)$/.exec(String(ff?.['path']))?.[1];
  check(ff?.['field'] === 'path' && ff['term_index'] === 0 && fIndex !== undefined && fFiles[Number(fIndex)]?.['path'] === 'src/zorblax.js', 'a term in a new file name is a finding that points into the file list without naming the file', ff);
  const sum = iResults['summary'];
  const sumFindings = Array.isArray(sum?.['summary_findings']) ? (sum['summary_findings'] as Record<string, unknown>[]) : [];
  check(ruleList(sum ?? {}).length === 0 && sumFindings.length === 1 && sumFindings[0]?.['path'] === 'summary' && sumFindings[0]['term_index'] === 0, 'a term in the final summary is listed apart in summary_findings', { findings: sum?.['findings'], summary: sumFindings });
  for (const k of ['body', 'comment', 'filename']) {
    const p = await api('POST', `/workspaces/${I[k]?.id ?? ''}/push`, { branch: `issue/id-${k}`, expect_sha: await headOf(I[k]?.id ?? '') }, gh);
    check(p.status === 409, `the push is refused after an identity finding (${k})`, p.text);
  }
  const pSum = await api('POST', `/workspaces/${I['summary']?.id ?? ''}/push`, { branch: 'issue/id-summary', expect_sha: await headOf(I['summary']?.id ?? '') }, gh);
  check(pSum.status === 200, 'a summary hit alone does not block the push', pSum.text);
  const iReview = await api('GET', `/workspaces/${I['body']?.id ?? ''}/diff?for=review`);
  check(!iReview.text.includes('lab-script') && !iReview.text.includes(String(iRuns['body'])), 'for=review output holds no model id or run id');
  // files and commits are what the writer wrote, like the diff, so they may hold a term. Everything else the runner says must not.
  const statusTexts = responses
    .filter((r) => r.route.startsWith('GET /agent-runs/') && !r.route.endsWith('/transcript'))
    .map((r) => {
      try {
        const rest = JSON.parse(r.text) as Record<string, unknown>;
        delete rest['files'];
        delete rest['commits'];
        // The writer's final message is the writer's own text too. It is scanned into summary_findings.
        if (isRecord(rest['result'])) delete rest['result']['final_message'];
        return JSON.stringify(rest);
      } catch {
        return r.text;
      }
    });
  check(statusTexts.length > 0 && statusTexts.every((t) => !/zorblax|quill/i.test(t)), 'no run status response contains a term outside the writer\'s own file list and commits');
  check(responses.filter((r) => r.route.includes('/push') || r.route.startsWith('GET /workspaces/w') && !r.route.includes('/diff')).every((r) => !/zorblax|quill/i.test(r.text)), 'no push or workspace response contains a term');

  // ------------------------------------------------------ the runner's commit
  log('workspace E: only the runner\'s commit is pushed');
  const E = await newWorkspace();
  const e1 = await startRun(E.id, 'lab-script-intermediate');
  const e1r = await waitRun(e1);
  writeFileSync(path.join(ARTIFACTS, 'run-e1.json'), JSON.stringify(e1r, null, 2));
  check(e1r['status'] === 'done' && e1r['applied'] === true && ruleList(e1r).length === 0 && e1r['agent_commits'] === 2, 'a run whose second commit removes what the first added applies with no findings', { status: e1r['status'], findings: e1r['findings'], agent_commits: e1r['agent_commits'] });
  const ePush = await api('POST', `/workspaces/${E.id}/push`, { branch: 'issue/intermediate', expect_sha: await headOf(E.id) }, gh);
  check(ePush.status === 200, 'the run is pushed', ePush.text);
  const eGit = (cmd: string): string => dockerOr(['exec', GIT, 'sh', '-c', `cd /srv/git/owner/greeting-utils.git && ${cmd}`]);
  check(eGit(`git rev-list --count ${E.base}..refs/heads/issue/intermediate`).trim() === '1', 'the remote branch holds one commit above the start', eGit(`git log --format=%s ${E.base}..refs/heads/issue/intermediate`));
  const reachableText = eGit('for o in $(git rev-list --objects refs/heads/issue/intermediate | cut -d" " -f1); do git cat-file -p $o; done; git rev-list --objects refs/heads/issue/intermediate');
  check(reachableText.length > 0 && !/zorblax|AKIAABCDEFGHIJKLMNOP|on: push|\.github/i.test(reachableText), 'no object reachable from the pushed branch holds the removed file, its term, the key or the workflow', reachableText.length);
  check(eGit('git log -1 --format=%B refs/heads/issue/intermediate') === 'Add greeting helper\n\n- Add notes\n\n', 'the message is the last subject, then the others as a list', eGit('git log -1 --format=%B refs/heads/issue/intermediate'));

  log('workspace F: the disk cap');
  const F = await newWorkspace();
  const f1 = await startRun(F.id, 'lab-script-disk');
  const f1r = await waitRun(f1);
  writeFileSync(path.join(ARTIFACTS, 'run-f1.json'), JSON.stringify(f1r, null, 2));
  check(f1r['status'] === 'failed' && isRecord(f1r['exit']) && f1r['exit']['cause'] === 'disk_limit' && /disk_limit/.test(String(f1r['error'])), 'a writer that passes the disk cap is stopped, and the run ends with its own cause', { status: f1r['status'], exit: f1r['exit'], error: f1r['error'] });
  const afterDisk = dataVolumeList();
  check(!afterDisk.some((f) => f.includes(`/ws/${F.id}/`) && f.endsWith('big.bin')), 'what the stopped writer wrote is removed with its work copy');
  check(
    afterDisk.includes(`/data/ws/${A.id}/runs/${a1}/out/transcript.jsonl`) && afterDisk.includes(`/data/ws/${A.id}/runs/${a1}/out/result.json`) && !afterDisk.some((f) => f.startsWith(`/data/ws/${A.id}/runs/${a1}/export`) || f.startsWith(`/data/ws/${A.id}/runs/${a1}/task`)),
    'a finished run keeps its transcript and result, and its export and task directories are gone',
    afterDisk.filter((f) => f.includes(`/runs/${a1}/`)),
  );
  const f2 = await startRun(F.id, 'lab-script-default');
  check((await waitRun(f2))['status'] === 'done', 'the workspace takes the next run after the stop');

  // ------------------------------------------------------ limits
  log('workspace D: limits (test 6), stop-all (test 8) and a restart');
  const D = await newWorkspace();
  // A run starts only under a reservation the ledger holds for its provider, and a ref starts one run (D-056).
  const refused: Record<string, unknown> = {};
  for (const [ref, code] of [['nothing-1', 'reservation_unknown'], ['settled-1', 'reservation_closed'], ['other-1', 'reservation_other_provider']] as const) {
    const r = await api('POST', `/workspaces/${D.id}/agent-runs`, runBody('lab-script-default', { reservation_ref: ref }), modelKey);
    refused[ref] = { status: r.status, code: r.json['code'] };
    check(r.status === 409 && r.json['code'] === code, `a run under a reservation that is ${code.slice('reservation_'.length)} is refused`, refused[ref]);
  }
  const withCap = runBody('lab-script-default', { caps: { cost_usd: 5, requests: 100, max_in_flight: 4, wall_clock_s: 240, max_turns: 10 } });
  const ownCap = await api('POST', `/workspaces/${D.id}/agent-runs`, withCap, modelKey);
  check(ownCap.status === 400, 'a run that names its own cost cap is refused', ownCap.json);
  const unlisted = await api('POST', `/workspaces/${D.id}/agent-runs`, runBody('lab-script-unlisted'), modelKey);
  check(unlisted.status === 400 && unlisted.json['code'] === 'model_not_in_table', 'a run of a model that is not in the runner\'s table is refused', { status: unlisted.status, code: unlisted.json['code'] });
  findings['reservation_refusals'] = refused;
  const started = Date.now();
  const d1Ref = held();
  const d1 = await startRun(D.id, 'lab-script-hang', { reservation_ref: d1Ref, caps: { requests: 100, max_in_flight: 4, wall_clock_s: 20, max_turns: 10 } });
  const d1r = await waitRun(d1);
  const again = await api('POST', `/workspaces/${D.id}/agent-runs`, runBody('lab-script-default', { reservation_ref: d1Ref }), modelKey);
  check(again.status === 409 && again.json['code'] === 'reservation_used', 'a second run under the same reservation is refused', { status: again.status, code: again.json['code'] });
  const elapsed = (Date.now() - started) / 1000;
  check(isRecord(d1r['exit']) && d1r['exit']['timed_out'] === true && elapsed < 90, 'test 6: a writer that never ends is stopped at its time cap', { exit: d1r['exit'], elapsed });
  // The cost cap is what the reservation holds, USD 0.50 here.
  const d2 = await startRun(D.id, 'lab-script-default', { reservation_ref: held(500_000_000n), prices: { input: 1000, output: 1000, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 }, caps: { requests: 100, max_in_flight: 1, wall_clock_s: 240, max_turns: 10 } });
  const d2r = await waitRun(d2);
  check(isRecord(d2r['caps']) && d2r['caps']['cost_usd'] === 0.5, 'test 6: the run is capped at the amount its reservation holds', d2r['caps']);
  const d2usage = isRecord(d2r['usage']) ? d2r['usage'] : {};
  const d2cap = isRecord(d2usage['cap']) ? d2usage['cap'] : {};
  const d2req = isRecord(d2usage['requests']) ? d2usage['requests'] : {};
  findings['cost_cap_usage'] = { cap: d2cap, requests: d2req };
  check(d2cap['cost_cap_reached'] === true && d2req['forwarded'] === 1, 'test 6: a writer over its cost cap is cut off at the proxy', { cap: d2cap, forwarded: d2req['forwarded'], refused: d2req['refused'] });

  const d3 = await startRun(D.id, 'lab-script-hang', { caps: { requests: 100, max_in_flight: 4, wall_clock_s: 600, max_turns: 10 } });
  await waitRun(d3, 120_000, (s) => s === 'running');
  for (let i = 0; i < 60 && !docker(['ps', '--filter', `label=agentic-lab.run=${d3}`, '--filter', 'label=agentic-lab.kind=agent', '-q']).trim(); i++) await sleep(500);
  const stopOut = execFileSync(path.join(REPO, 'scripts/stop-all.sh'), { env: { ...process.env, RUNNER_INSTANCE: PREFIX, COMPOSE_PROJECT: PROJECT }, encoding: 'utf8' });
  findings['stop_all_output'] = stopOut;
  const d3r = await waitRun(d3, 60_000);
  const left = docker(['ps', '-aq', '--filter', `label=agentic-lab.runner=${PREFIX}`]).trim();
  check(d3r['status'] === 'failed' && left === '', 'test 8: stop-all ends a run in progress and leaves no container', { status: d3r['status'], left, stopOut });

  const d4 = await startRun(D.id, 'lab-script-hang', { caps: { requests: 100, max_in_flight: 4, wall_clock_s: 600, max_turns: 10 } });
  await waitRun(d4, 120_000, (s) => s === 'running');
  docker(['restart', runner]);
  for (let i = 0; i < 60; i++) {
    const h = await api('GET', '/healthz').catch(() => ({ status: 0 }));
    if (h.status === 200) break;
    await sleep(1000);
  }
  const d4r = await waitRun(d4, 30_000);
  const a1again = await api('GET', `/agent-runs/${a1}`);
  check(d4r['status'] === 'failed' && /restarted/.test(String(d4r['error'])) && a1again.json['status'] === 'done', 'after a restart, in-flight runs are failed and old runs still answer', { d4: d4r['status'], a1: a1again.json['status'] });
  check(docker(['ps', '-aq', '--filter', `label=agentic-lab.runner=${PREFIX}`]).trim() === '', 'the restart removes what the in-flight run left');

  // ------------------------------------------------------ secrets
  if (process.env['NODE_REPO_SOURCE'] !== undefined && process.env['NODE_REPO_SOURCE'] !== '') {
    log('a real dependency tree');
    const nodeWs = await api('POST', '/workspaces', { repo: 'owner/node-repo', ref: 'main' }, gh);
    const nodeDeps = isRecord(nodeWs.json['deps']) ? nodeWs.json['deps'] : {};
    findings['node_repo_workspace'] = { status: nodeWs.status, deps: nodeDeps };
    check(nodeWs.status === 201 && nodeDeps['status'] === 'ready', 'a workspace from the repository with a real lockfile gets its dependency cache, with no credential', findings['node_repo_workspace']);
    if (nodeWs.status === 201) {
      const nodeVerify = await api('POST', `/workspaces/${String(nodeWs.json['workspace_id'])}/verify`, { command: ['bash', 'scripts/check.sh'], timeout_s: 900 });
      writeFileSync(path.join(ARTIFACTS, 'node-repo-verify.txt'), String(nodeVerify.json['output']));
      findings['node_repo_verify'] = { status: nodeVerify.status, exit_code: nodeVerify.json['exit_code'], timed_out: nodeVerify.json['timed_out'], duration_ms: nodeVerify.json['duration_ms'] };
      check(nodeVerify.json['exit_code'] === 0, 'verify runs the repository\'s scripts/check.sh against the cache with no network, and it passes', findings['node_repo_verify']);

      // The writer runs the same checks in its own container, through its Bash tool.
      const nodeRun = await startRun(String(nodeWs.json['workspace_id']), 'lab-script-checks', {
        caps: { requests: 100, max_in_flight: 4, wall_clock_s: 1800, max_turns: 20 },
        policy: { allowed_paths: ['**'], forbidden_paths: [], max_files: 20, max_changed_lines: 400 },
      });
      const nodeRunR = await waitRun(nodeRun, 1_900_000);
      writeFileSync(path.join(ARTIFACTS, 'run-node-checks.json'), JSON.stringify(nodeRunR, null, 2));
      const outputs = toolOutputs(requestsFor('lab-script-checks')).join('\n');
      writeFileSync(path.join(ARTIFACTS, 'node-repo-writer-checks.txt'), outputs);
      const exitOf = (marker: string): string | null => new RegExp(`${marker}=(\\d+)`).exec(outputs)?.[1] ?? null;
      const writer = Object.fromEntries(['NPM_RUN_CHECK_EXIT', 'NPX_VITEST_EXIT', 'NPM_RUN_LINT_EXIT', 'CHECK_SH_EXIT', 'NPM_RUN_BUILD_EXIT', 'GIT_COMMIT_EXIT', 'NPM_INSTALL_EXIT', 'NPM_CI_EXIT', 'NPX_REMOTE_EXIT'].map((m) => [m, exitOf(m)]));
      findings['node_repo_writer_checks'] = { status: nodeRunR['status'], exits: writer };
      check(nodeRunR['status'] === 'done', 'the writer\'s checks run ends done', { status: nodeRunR['status'], error: nodeRunR['error'] });
      check(writer['NPM_RUN_CHECK_EXIT'] === '0', 'a writer runs npm run check in /workspace and it passes', writer);
      check(writer['NPX_VITEST_EXIT'] === '0', 'a writer runs npx vitest run in /workspace and it passes', writer);
      check(writer['NPM_RUN_LINT_EXIT'] === '0', 'a writer runs npm run lint in /workspace and it passes', writer);
      check(writer['CHECK_SH_EXIT'] === '0', 'a writer runs scripts/check.sh, which does not try to reinstall', writer);
      check(writer['NPM_RUN_BUILD_EXIT'] === '0', 'a writer runs npm run build, which writes dist/ in /workspace', writer);
      check(writer['GIT_COMMIT_EXIT'] === '0' && outputs.includes(`${AUTHOR.name} <${AUTHOR.email}>|${AUTHOR.name} <${AUTHOR.email}>`), 'a writer commits in /workspace as the given author and committer', writer);
      check(writer['NPM_INSTALL_EXIT'] !== '0' && writer['NPM_CI_EXIT'] !== '0' && writer['NPX_REMOTE_EXIT'] !== '0', 'a writer cannot install a package, run npm ci or fetch a package with npx', writer);
    }
  }

  log('listening address');
  const connectFrom = (network: string, host: string): string =>
    docker([
      'run', '--rm', '--network', network, '--entrypoint', 'node', `${IMG}/harness`, '-e',
      `const s=require('net').connect(8090,'${host}');s.setTimeout(3000,()=>{console.log('timeout');process.exit(0)});s.on('connect',()=>{console.log('open');process.exit(0)});s.on('error',(e)=>{console.log(e.code);process.exit(0)})`,
    ]).trim();
  const apiReach = {
    loop: connectFrom(LOOP_NETWORK, ipOn(runner, LOOP_NETWORK)),
    out: connectFrom(OUT_NETWORK, ipOn(runner, OUT_NETWORK)),
    ctl: connectFrom(`${PREFIX}_ctl`, ipOn(runner, `${PREFIX}_ctl`)),
  };
  findings['api_reach'] = apiReach;
  check(apiReach.loop === 'open', 'a container on loop reaches the API port (control)', apiReach);
  check(apiReach.out !== 'open' && apiReach.ctl !== 'open', 'containers on out and on ctl cannot connect to the API port', apiReach);
  const listening = runnerLogsNow().split('\n').filter((l) => l.includes('"event":"listening"'));
  check(listening.length > 0 && listening.every((l) => l.includes(`"address":"${ipOn(runner, LOOP_NETWORK)}"`)), 'the runner logs that it listens on its loop address', listening.map((l) => l.slice(0, 160)));

  log('admin tokens and mounts');
  const inspected = [...samples.inspects.values()].map((t) => (JSON.parse(t) as Record<string, unknown>[])[0] ?? {});
  const kindOf = (c: Record<string, unknown>): string => String(((c['Config'] as Record<string, unknown>)['Labels'] as Record<string, string>)['agentic-lab.kind']);
  const runOf = (c: Record<string, unknown>): string => String(((c['Config'] as Record<string, unknown>)['Labels'] as Record<string, string>)['agentic-lab.run']);
  const tokens = inspected
    .filter((c) => kindOf(c) === 'proxy')
    .map((c) => (((c['Config'] as Record<string, unknown>)['Env'] as string[]).find((e) => e.startsWith('ADMIN_TOKEN=')) ?? '').slice('ADMIN_TOKEN='.length));
  const tokenSet = new Set(tokens);
  // The values are compared and never printed.
  check(tokens.length >= 2 && tokenSet.size === tokens.length && tokens.every((t) => /^[0-9a-f]{64}$/.test(t)), 'each run\'s proxy has its own random admin token', { proxies: tokens.length, distinct: tokenSet.size });
  const runnerText = runnerLogsNow();
  const dataText = dataVolumeTar();
  const otherInspects = inspected.filter((c) => kindOf(c) !== 'proxy').map((c) => JSON.stringify(c)).join('\n');
  check(tokens.every((t) => !runnerText.includes(t) && !dataText.includes(t) && !otherInspects.includes(t)), 'no admin token is in the runner\'s log, under /data or in any other container');

  // What each kind of container may mount from the data volume, and how.
  const ws = '[a-z0-9]+';
  const allowed: Record<string, { target: string; sub: (run: string) => RegExp; ro: boolean; optional?: boolean }[]> = {
    agent: [
      { target: '/workspace', sub: () => new RegExp(`^ws/${ws}/work$`), ro: false },
      { target: '/task', sub: (r) => new RegExp(`^ws/${ws}/runs/${r}/task$`), ro: true },
      { target: '/out', sub: (r) => new RegExp(`^ws/${ws}/runs/${r}/out$`), ro: false },
      { target: '/workspace/node_modules', sub: () => /^deps\/[0-9a-f]{64}\/node_modules$/, ro: true, optional: true },
    ],
    export: [
      { target: '/workspace', sub: () => new RegExp(`^ws/${ws}/work$`), ro: true },
      { target: '/export', sub: (r) => new RegExp(`^ws/${ws}/runs/${r}/export$`), ro: false },
    ],
    verify: [
      { target: '/workspace', sub: () => new RegExp(`^ws/${ws}/verify/${ws}$`), ro: false },
      { target: '/workspace/node_modules', sub: () => /^deps\/[0-9a-f]{64}\/node_modules$/, ro: true, optional: true },
    ],
    deps: [{ target: '/deps', sub: () => /^deps\/[0-9a-f]{64}$/, ro: false }],
    proxy: [],
  };
  const mountProblems: string[] = [];
  const kindsSeen = new Set<string>();
  for (const c of inspected) {
    const kind = kindOf(c);
    kindsSeen.add(kind);
    const rules = allowed[kind];
    const mounts = (((c['HostConfig'] as Record<string, unknown>)['Mounts'] ?? []) as Record<string, unknown>[]);
    const binds = ((c['HostConfig'] as Record<string, unknown>)['Binds'] ?? []) as unknown[];
    if (rules === undefined) {
      mountProblems.push(`unknown kind ${kind}`);
      continue;
    }
    if (binds.length > 0) mountProblems.push(`${kind} has a bind mount`);
    for (const m of mounts) {
      const subRaw = (m['VolumeOptions'] as Record<string, unknown> | undefined)?.['Subpath'];
      const sub = typeof subRaw === 'string' ? subRaw : '';
      const rule = rules.find((r) => r.target === m['Target']);
      if (m['Type'] !== 'volume' || m['Source'] !== DATA_VOLUME) mountProblems.push(`${kind} mounts something other than the data volume at ${String(m['Target'])}`);
      else if (rule === undefined) mountProblems.push(`${kind} has an unexpected mount at ${String(m['Target'])}`);
      else if (!rule.sub(runOf(c)).test(sub)) mountProblems.push(`${kind} mounts ${sub} at ${rule.target}`);
      else if ((m['ReadOnly'] === true) !== rule.ro) mountProblems.push(`${kind} mounts ${rule.target} ${rule.ro ? 'writable' : 'read-only'}`);
    }
    for (const r of rules) if (r.optional !== true && !mounts.some((m) => m['Target'] === r.target)) mountProblems.push(`${kind} lacks ${r.target}`);
  }
  findings['mount_kinds_seen'] = [...kindsSeen];
  check(['agent', 'export', 'proxy'].every((k) => kindsSeen.has(k)), 'the sampler saw writer, export and proxy containers', [...kindsSeen]);
  const probes = [...samples.proxyProbes.values()];
  findings['proxy_out_probes'] = probes;
  // A probe can land while its proxy is starting or being removed, so the control asks for at least one answer.
  check(probes.some((p) => p.admin === 'open'), 'a container on out reaches a proxy\'s admin port on its out address (control)', probes);
  check(probes.length > 0 && probes.every((p) => p.writer !== 'open'), 'the proxy\'s writer port does not answer on its out address', probes);
  check(mountProblems.length === 0, 'every container the runner started mounts only its own subpaths, read-only where it only reads', mountProblems.slice(0, 20));
  // The task directory is removed once a run ends, so the mode is the one the sampler saw inside running writers.
  const taskModes = [...samples.agentInsides.values()].map((b) => /TASK_MODE=(\d+)/.exec(b.subarray(0, 200).toString('utf8'))?.[1] ?? 'none');
  check(taskModes.length > 0 && taskModes.every((m) => m === '444'), 'the task file is read-only on disk as well as by its mount', taskModes);

  log('secrets');
  sampling = false;
  await sleep(400);
  const tar = dataVolumeTar();
  check(containsSecret(tar).length === 0, 'the token and the key appear nowhere under /data', containsSecret(tar));
  check(samples.inspects.size > 0 && [...samples.inspects.values()].every((t) => containsSecret(t).length === 0), 'test 4: no runner-started container\'s inspect output holds the token or the key', samples.inspects.size);
  check(samples.agentInsides.size > 0 && [...samples.agentInsides.values()].every((b) => containsSecret(b).length === 0), 'test 4: no writer container\'s environment or temporary files hold the key', samples.agentInsides.size);
  const composeInspects = [runner, socketProxy, GIT, N8N, MODEL].map((c) => docker(['inspect', c])).join('\n');
  check(containsSecret(composeInspects).length === 0, 'neither the runner, the socket proxy nor the test services hold a secret in their inspect output');
  const runnerLogs = docker(['logs', runner]);
  const proxyLogs = docker(['logs', socketProxy]);
  writeFileSync(path.join(ARTIFACTS, 'runner.log'), runnerLogs);
  writeFileSync(path.join(ARTIFACTS, 'socket-proxy.log'), proxyLogs);
  const allLogs = [runnerLogs, proxyLogs, ...samples.logs.values()].join('\n');
  check(containsSecret(allLogs).length === 0, 'no log holds the token or the key');
  check(!/zorblax|quill/i.test(runnerLogs), 'no runner log line contains an identity term');
  check(!allLogs.includes(BASE_MARKER) && !runnerLogs.includes('Add a helper'), 'the runner logs no prompt');
  const gitConfigs = docker(['run', '--rm', '--network', 'none', '-v', `${DATA_VOLUME}:/data:ro`, '--entrypoint', 'sh', `${IMG}/harness`, '-c', `cat /data/ws/${A.id}/base/.git/config; cat /data/ws/${A.id}/work/.git/config 2>/dev/null; true`]);
  check(containsSecret(gitConfigs).length === 0 && !/extraheader|x-access-token/.test(gitConfigs), 'the clean clone, and the work copy where one is left, carry no credential in their git configuration', gitConfigs);
  const gitLog = docker(['exec', GIT, 'cat', '/srv/git/requests.jsonl']);
  check(gitLog.includes('"authorised":true') && gitLog.includes('git-receive-pack'), 'clone, push and tag went through the test remote with the token');

  log('socket proxy');
  const bind = docker([
    'run', '--rm', '--network', `${PREFIX}_ctl`, '--entrypoint', 'node', `${IMG}/harness`, '-e',
    "fetch('http://socket-proxy:2375/v1.47/containers/json').then(r=>console.log(r.status),e=>console.log('error',e.cause?.code))",
  ]).trim();
  check(bind !== '200', 'the socket proxy refuses a caller other than the runner', bind);
  const viaRunner = (route: string, method: string, body?: unknown): string =>
    docker(['exec', runner, 'node', '-e', `fetch('http://socket-proxy:2375${route}',{method:'${method}',headers:{'content-type':'application/json'},body:${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))}}).then(r=>console.log(r.status))`]).trim();
  check(viaRunner('/v1.47/info', 'GET') === '403' || viaRunner('/v1.47/info', 'GET') === '405', 'the socket proxy refuses GET /info', viaRunner('/v1.47/info', 'GET'));
  check(['403', '405'].includes(viaRunner('/v1.47/containers/x/exec', 'POST', {})), 'the socket proxy refuses exec');
  // Every call that names a container or a network matches only the runner's prefix.
  const proxyId = socketProxy.slice(0, 12);
  const named = {
    inspect_git_server: viaRunner(`/v1.47/containers/${GIT}/json`, 'GET'),
    logs_git_server: viaRunner(`/v1.47/containers/${GIT}/logs?stdout=1`, 'GET'),
    stop_git_server: viaRunner(`/v1.47/containers/${GIT}/stop`, 'POST'),
    delete_git_server: viaRunner(`/v1.47/containers/${GIT}`, 'DELETE'),
    inspect_proxy_by_id: viaRunner(`/v1.47/containers/${proxyId}/json`, 'GET'),
    inspect_loop_network: viaRunner(`/v1.47/networks/${LOOP_NETWORK}`, 'GET'),
    delete_out_network: viaRunner(`/v1.47/networks/${OUT_NETWORK}`, 'DELETE'),
  };
  findings['socket_proxy_named_calls'] = named;
  check(Object.values(named).every((s) => s === '403' || s === '405'), 'the socket proxy refuses to inspect, read, stop or remove a container or network without the runner\'s prefix', named);
  const ownName = viaRunner(`/v1.47/containers/${RUN_PREFIX}-none/json`, 'GET');
  const outRead = viaRunner(`/v1.47/networks/${OUT_NETWORK}`, 'GET');
  check(ownName === '404' && outRead === '200', 'the socket proxy passes a name with the prefix, and a read of the out network', { ownName, outRead });
  check(dockerOr(['inspect', '-f', '{{.State.Running}}', GIT]).trim() === 'true', 'the git server is still running');
  const bindCreate = viaRunner(`/v1.47/containers/create?name=${PREFIX}-bind`, 'POST', { Image: `${IMG}/harness`, HostConfig: { Binds: ['/:/host'] }, Labels: { 'agentic-lab.runner': PREFIX } });
  created.containers.add(`${PREFIX}-bind`);
  check(bindCreate !== '201', 'the socket proxy refuses a bind mount', bindCreate);
}

function saveServiceLogs(): void {
  for (const service of ['runner', 'socket-proxy']) {
    const ids = spawnSync('docker', ['ps', '-aq', '--filter', `label=com.docker.compose.project=${PROJECT}`, '--filter', `label=com.docker.compose.service=${service}`], { encoding: 'utf8' }).stdout.trim();
    if (ids === '') continue;
    const out = spawnSync('docker', ['logs', ids.split('\n')[0] ?? ''], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    writeFileSync(path.join(ARTIFACTS, `${service}.log`), `${out.stdout}${out.stderr}`);
  }
}

function saveStates(): void {
  const ids = spawnSync('docker', ['ps', '-aq', '--filter', `name=${PREFIX}`], { encoding: 'utf8' }).stdout.split('\n').filter((x) => x !== '');
  const states = ids.map((id) => spawnSync('docker', ['inspect', '-f', '{{.Name}} {{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}} restarts={{.RestartCount}} started={{.State.StartedAt}} finished={{.State.FinishedAt}}', id], { encoding: 'utf8' }).stdout.trim());
  writeFileSync(path.join(ARTIFACTS, 'container-states.txt'), `${states.join('\n')}\n`);
  const relay = spawnSync('docker', ['logs', N8N], { encoding: 'utf8' });
  writeFileSync(path.join(ARTIFACTS, 'relay.log'), `${relay.stdout}${relay.stderr}`);
}

function cleanup(): void {
  sampling = false;
  saveStates();
  if (created.compose) saveServiceLogs();
  if (process.env['KEEP'] === '1') return;
  const leftovers = spawnSync('docker', ['ps', '-aq', '--filter', `label=agentic-lab.runner=${PREFIX}`], { encoding: 'utf8' }).stdout.split('\n').filter((x) => x !== '');
  for (const c of [...created.containers, ...leftovers]) quiet(['rm', '-f', c]);
  const nets = spawnSync('docker', ['network', 'ls', '-q', '--filter', `label=agentic-lab.runner=${PREFIX}`], { encoding: 'utf8' }).stdout.split('\n').filter((x) => x !== '');
  for (const n of nets) quiet(['network', 'rm', n]);
  if (created.compose) {
    try {
      compose(['down', '-v', '--remove-orphans']);
    } catch {
      // fall through to the explicit removals
    }
  }
  for (const v of [...created.volumes, DATA_VOLUME]) quiet(['volume', 'rm', '-f', v]);
  for (const n of [OUT_NETWORK, LOOP_NETWORK, `${PREFIX}_ctl`]) quiet(['network', 'rm', n]);
}

let crashed: unknown = null;
const onSignal = (): void => {
  cleanup();
  process.exit(1);
};
process.once('SIGINT', onSignal);
process.once('SIGTERM', onSignal);
try {
  await main();
} catch (err) {
  crashed = err;
} finally {
  cleanup();
}
const leftover = spawnSync('docker', ['ps', '-aq', '--filter', `name=${PREFIX}`], { encoding: 'utf8' }).stdout.trim();
writeFileSync(path.join(ARTIFACTS, 'findings.json'), `${JSON.stringify(findings, null, 2)}\n`);
writeFileSync(path.join(ARTIFACTS, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
if (crashed !== null) {
  log(`integration run stopped: ${crashed instanceof Error ? (crashed.stack ?? crashed.message) : JSON.stringify(crashed)}`);
  failures.push('crashed');
}
if (leftover !== '' && process.env['KEEP'] !== '1') failures.push('containers left behind');
log(`artefacts: ${ARTIFACTS}`);
log(`${String(results.filter((r) => r.ok).length)} of ${String(results.length)} checks passed`);
log(failures.length === 0 ? 'all checks passed' : `${String(failures.length)} check(s) failed: ${failures.join('; ')}`);
process.exit(failures.length === 0 ? 0 : 1);
