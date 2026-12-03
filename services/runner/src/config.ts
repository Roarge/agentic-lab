// Configuration from the environment. Nothing here is secret: credentials
// arrive in the headers of the requests that need them.

export interface Config {
  listenHost: string;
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
  /** Prefix of every container and network name the runner creates. */
  namePrefix: string;
  /** Value of the agentic-lab.runner label, so that one instance can tell its own resources apart. */
  instance: string;
  /** Base URL that owner/name is appended to for clone, push and tag. */
  gitBaseUrl: string;
  /** Upstream hosts (host or host:port) a run may name. */
  allowedUpstreamHosts: ReadonlySet<string>;
  branchPattern: RegExp;
  tagPattern: RegExp;
  maxConcurrentRuns: number;
  maxFileBytes: number;
  agentMemoryBytes: number;
  agentPidsLimit: number;
  exportTimeoutMs: number;
  depsTimeoutMs: number;
  verifyOutputBytes: number;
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
const HOST = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const namePrefix = text(env, 'RUNNER_NAME_PREFIX', 'sandbox-run');
  if (!NAME.test(namePrefix) || namePrefix.length > 40) throw new Error('RUNNER_NAME_PREFIX must be a short lower-case name');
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
  const harnessImage = text(env, 'RUNNER_HARNESS_IMAGE');
  return {
    listenHost: text(env, 'RUNNER_LISTEN_HOST', '0.0.0.0'),
    listenPort: integer(env, 'RUNNER_PORT', 8090, 1, 65535),
    dockerUrl: text(env, 'RUNNER_DOCKER_URL', 'http://socket-proxy:2375').replace(/\/+$/, ''),
    dataDir: text(env, 'RUNNER_DATA_DIR', '/data'),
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
    branchPattern: pattern(env, 'RUNNER_BRANCH_PATTERN', '^issue/[A-Za-z0-9._-]+$'),
    tagPattern: pattern(env, 'RUNNER_TAG_PATTERN', '^tests/[A-Za-z0-9._-]+/v[0-9]+$'),
    maxConcurrentRuns: integer(env, 'RUNNER_MAX_CONCURRENT_RUNS', 2, 1, 16),
    maxFileBytes: integer(env, 'RUNNER_MAX_FILE_BYTES', 1024 * 1024, 1024, 1024 * 1024 * 1024),
    agentMemoryBytes: integer(env, 'RUNNER_AGENT_MEMORY_MB', 2048, 256, 65536) * 1024 * 1024,
    agentPidsLimit: integer(env, 'RUNNER_AGENT_PIDS_LIMIT', 512, 64, 65536),
    exportTimeoutMs: integer(env, 'RUNNER_EXPORT_TIMEOUT_S', 300, 10, 3600) * 1000,
    depsTimeoutMs: integer(env, 'RUNNER_DEPS_TIMEOUT_S', 900, 30, 7200) * 1000,
    verifyOutputBytes: integer(env, 'RUNNER_VERIFY_OUTPUT_BYTES', 16384, 1024, 1024 * 1024),
  };
}
