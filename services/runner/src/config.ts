// Configuration from the environment. Nothing here is secret: credentials
// arrive in the headers of the requests that need them.

import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

import { REMOVE_TIMEOUT_MS } from './fsutil.js';
import { DEFAULT_MERGE_READ_BYTES } from './merge.js';

export interface Config {
  /** An IP address, or a name only the loop network resolves. Checked in bind.ts. */
  bind: string;
  listenPort: number;
  /** Base URL of the Docker Engine API, the socket proxy in compose. */
  dockerUrl: string;
  /** Root of the runner_data volume inside the runner. */
  dataDir: string;
  /** The name of that volume as Docker knows it, for subpath mounts. */
  dataVolume: string;
  /** The network with a route out, shared by the runner and the per-run proxies. */
  outNetwork: string;
  harnessImage: string;
  egressImage: string;
  /** Image for the dependency install helper. It must hold npm. */
  npmImage: string;
  /** Image for the verification container. */
  verifyImage: string;
  /**
   * Prefix of every container and network name the runner creates. The
   * socket proxy lets the runner address only names with this prefix.
   */
  namePrefix: string;
  /** Value of the agentic-lab.runner label, so that one instance can tell its own resources apart. */
  instance: string;
  /** Base URL that owner/name is appended to for clone, push and tag. */
  gitBaseUrl: string;
  /** Upstream hosts (host or host:port) a run may name. */
  allowedUpstreamHosts: ReadonlySet<string>;
  /**
   * The provider in the ledger that each allowed upstream host bills, so
   * that a run is started only under a reservation for the provider it
   * spends at. Every allowed host has one.
   */
  upstreamProviders: ReadonlyMap<string, string>;
  /** Base URL of the control service, which holds the ledger. */
  controlUrl: string;
  branchPattern: RegExp;
  tagPattern: RegExp;
  maxConcurrentRuns: number;
  /** Verifications running at once, across workspaces. */
  maxConcurrentVerify: number;
  /** Dependency cache builds running at once. */
  maxConcurrentDeps: number;
  /** Cap on the writable directories of one agent run or verification. */
  diskCapBytes: number;
  /** The most bytes the agent's patches may add, by what they declare or imply, before they are applied. */
  applyMaxBytes: number;
  /** Past this many entries in those directories the cap counts as passed. */
  diskMaxEntries: number;
  /** How long one walk of those directories may take before the cap counts as passed. */
  diskWalkMs: number;
  /** CPUs for each kind of container, as Docker NanoCpus. */
  cpus: { agent: number; verify: number; export: number; deps: number };
  /** How much of a finished run's transcript is kept. */
  keptTranscriptBytes: number;
  maxFileBytes: number;
  /** The most the versions git may read to merge the default branch may add up to. */
  mergeReadBytes: number;
  /** The longest the removal of one tree a run filled may take. A constant, kept here so that tests can shorten it. */
  removeTimeoutMs: number;
  agentMemoryBytes: number;
  agentPidsLimit: number;
  exportTimeoutMs: number;
  depsTimeoutMs: number;
  verifyOutputBytes: number;
  /**
   * The folder prepared changes are read from (D-157), or null when none may
   * be applied. It is mounted into the runner alone, and it lies outside the
   * data folder, from which every container the runner starts mounts its
   * folders, so no agent can see it.
   */
  preparedDir: string | null;
}

function text(env: NodeJS.ProcessEnv, name: string, fallback?: string): string {
  const value = env[name];
  if (value !== undefined && value !== '') return value;
  if (fallback !== undefined) return fallback;
  throw new Error(`${name} must be set`);
}

function integer(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} must be a whole number from ${String(min)} to ${String(max)}`);
  return value;
}

/** A number of CPUs, such as 2 or 0.5, as Docker's NanoCpus. */
function cpus(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isFinite(value) || value < 0.1 || value > 64) throw new Error(`${name} must be a number of CPUs from 0.1 to 64`);
  return Math.round(value * 1e9);
}

function pattern(env: NodeJS.ProcessEnv, name: string, fallback: string): RegExp {
  const source = text(env, name, fallback);
  if (!source.startsWith('^') || !source.endsWith('$')) throw new Error(`${name} must be anchored with ^ and $`);
  try {
    return new RegExp(source);
  } catch {
    throw new Error(`${name} is not a valid regular expression`);
  }
}

const NAME = /^[a-z0-9][a-z0-9_.-]{0,62}$/;
// Letters, digits and hyphens only, so that it stands for itself in the socket proxy's patterns.
const PREFIX = /^[a-z0-9][a-z0-9-]{0,39}$/;
const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;

// The names the ledger gives providers, as config/models.yaml writes them.
const PROVIDER = /^[a-z][a-z0-9_-]{0,31}$/;

/** host=provider pairs, separated by commas. A host may be named once. */
function providersOf(source: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const pair of source.split(',').map((p) => p.trim()).filter((p) => p !== '')) {
    const [host, provider, more] = pair.split('=').map((s) => s.trim());
    if (host === undefined || provider === undefined || more !== undefined || !HOST.test(host.toLowerCase()) || !PROVIDER.test(provider)) {
      throw new Error('RUNNER_UPSTREAM_PROVIDERS must be host=provider pairs separated by commas');
    }
    if (out.has(host.toLowerCase())) throw new Error('RUNNER_UPSTREAM_PROVIDERS names a host twice');
    out.set(host.toLowerCase(), provider);
  }
  return out;
}

/** RUNNER_PREPARED_DIR: unset or empty for none, otherwise an absolute path that is neither the data folder nor inside it nor holds it, with links followed. */
function preparedDir(env: NodeJS.ProcessEnv, dataDir: string): string | null {
  const raw = env['RUNNER_PREPARED_DIR'];
  if (raw === undefined || raw === '') return null;
  if (!path.isAbsolute(raw)) throw new Error('RUNNER_PREPARED_DIR must be an absolute path');
  const dir = path.resolve(raw);
  const data = path.resolve(dataDir);
  // Whether a is b or lies inside it.
  const within = (a: string, b: string): boolean => {
    const rel = path.relative(b, a);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
  };
  // Compared as given and again with links followed, where the paths exist, so that a link can lead neither into the
  // data folder nor around it.
  const real = (p: string): string => (existsSync(p) ? realpathSync(p) : p);
  if (within(dir, data) || within(data, dir) || within(real(dir), real(data)) || within(real(data), real(dir))) {
    throw new Error('RUNNER_PREPARED_DIR must lie outside the data folder and must not hold it');
  }
  return dir;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const namePrefix = text(env, 'RUNNER_NAME_PREFIX', 'sandbox-run');
  if (!PREFIX.test(namePrefix)) throw new Error('RUNNER_NAME_PREFIX must be at most 40 lower-case letters, digits and hyphens');
  const instance = text(env, 'RUNNER_INSTANCE', 'agentic-lab');
  if (!NAME.test(instance)) throw new Error('RUNNER_INSTANCE must be a lower-case name');
  const gitBaseUrl = text(env, 'RUNNER_GIT_BASE_URL', 'https://github.com').replace(/\/+$/, '');
  const parsed = new URL(gitBaseUrl);
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.username !== '' || parsed.password !== '' || parsed.search !== '') {
    throw new Error('RUNNER_GIT_BASE_URL must be a plain http or https URL');
  }
  const hosts = new Set(
    text(env, 'RUNNER_ALLOWED_UPSTREAM_HOSTS', 'api.anthropic.com,api.fireworks.ai')
      .split(',')
      .map((h) => h.trim().toLowerCase())
      .filter((h) => h !== ''),
  );
  for (const host of hosts) if (!HOST.test(host)) throw new Error('RUNNER_ALLOWED_UPSTREAM_HOSTS holds an entry that is not a host');
  const upstreamProviders = providersOf(text(env, 'RUNNER_UPSTREAM_PROVIDERS', 'api.anthropic.com=anthropic,api.fireworks.ai=fireworks'));
  for (const host of hosts) {
    if (!upstreamProviders.has(host)) throw new Error('RUNNER_UPSTREAM_PROVIDERS must name the provider of every host in RUNNER_ALLOWED_UPSTREAM_HOSTS');
  }
  const controlUrl = text(env, 'RUNNER_CONTROL_URL', 'http://control-api:8091').replace(/\/+$/, '');
  const control = new URL(controlUrl);
  if ((control.protocol !== 'https:' && control.protocol !== 'http:') || control.username !== '' || control.password !== '' || control.search !== '' || control.hash !== '' || control.pathname !== '/') {
    throw new Error('RUNNER_CONTROL_URL must be a plain http or https URL without a path');
  }
  const harnessImage = text(env, 'RUNNER_HARNESS_IMAGE');
  const dataDir = text(env, 'RUNNER_DATA_DIR', '/data');
  return {
    bind: text(env, 'RUNNER_BIND'),
    listenPort: integer(env, 'RUNNER_PORT', 8090, 1, 65535),
    dockerUrl: text(env, 'RUNNER_DOCKER_URL', 'http://socket-proxy:2375').replace(/\/+$/, ''),
    dataDir,
    dataVolume: text(env, 'RUNNER_DATA_VOLUME'),
    outNetwork: text(env, 'RUNNER_OUT_NETWORK'),
    harnessImage,
    egressImage: text(env, 'RUNNER_EGRESS_IMAGE'),
    npmImage: text(env, 'RUNNER_NPM_IMAGE'),
    verifyImage: text(env, 'RUNNER_VERIFY_IMAGE', harnessImage),
    namePrefix,
    instance,
    gitBaseUrl,
    allowedUpstreamHosts: hosts,
    upstreamProviders,
    controlUrl,
    branchPattern: pattern(env, 'RUNNER_BRANCH_PATTERN', '^issue/[A-Za-z0-9._-]+$'),
    tagPattern: pattern(env, 'RUNNER_TAG_PATTERN', '^tests/[A-Za-z0-9._-]+/v[0-9]+$'),
    maxConcurrentRuns: integer(env, 'RUNNER_MAX_CONCURRENT_RUNS', 2, 1, 16),
    maxConcurrentVerify: integer(env, 'RUNNER_MAX_CONCURRENT_VERIFY', 1, 1, 16),
    maxConcurrentDeps: integer(env, 'RUNNER_MAX_CONCURRENT_DEPS', 1, 1, 16),
    diskCapBytes: integer(env, 'RUNNER_DISK_CAP_MB', 2048, 16, 1024 * 1024) * 1024 * 1024,
    applyMaxBytes: integer(env, 'RUNNER_APPLY_MAX_MB', 128, 1, 1024 * 1024) * 1024 * 1024,
    diskMaxEntries: integer(env, 'RUNNER_DISK_MAX_ENTRIES', 200_000, 1000, 10_000_000),
    diskWalkMs: integer(env, 'RUNNER_DISK_WALK_S', 30, 1, 600) * 1000,
    cpus: {
      agent: cpus(env, 'RUNNER_AGENT_CPUS', 2),
      verify: cpus(env, 'RUNNER_VERIFY_CPUS', 2),
      export: cpus(env, 'RUNNER_EXPORT_CPUS', 1),
      deps: cpus(env, 'RUNNER_DEPS_CPUS', 1),
    },
    keptTranscriptBytes: integer(env, 'RUNNER_KEPT_TRANSCRIPT_MB', 16, 1, 128) * 1024 * 1024,
    maxFileBytes: integer(env, 'RUNNER_MAX_FILE_BYTES', 1024 * 1024, 1024, 1024 * 1024 * 1024),
    mergeReadBytes: integer(env, 'RUNNER_MERGE_READ_MB', DEFAULT_MERGE_READ_BYTES / (1024 * 1024), 1, 1024 * 1024) * 1024 * 1024,
    removeTimeoutMs: REMOVE_TIMEOUT_MS,
    agentMemoryBytes: integer(env, 'RUNNER_AGENT_MEMORY_MB', 2048, 256, 65536) * 1024 * 1024,
    agentPidsLimit: integer(env, 'RUNNER_AGENT_PIDS_LIMIT', 512, 64, 65536),
    exportTimeoutMs: integer(env, 'RUNNER_EXPORT_TIMEOUT_S', 300, 10, 3600) * 1000,
    depsTimeoutMs: integer(env, 'RUNNER_DEPS_TIMEOUT_S', 900, 30, 7200) * 1000,
    verifyOutputBytes: integer(env, 'RUNNER_VERIFY_OUTPUT_BYTES', 16384, 1024, 1024 * 1024),
    preparedDir: preparedDir(env, dataDir),
  };
}
