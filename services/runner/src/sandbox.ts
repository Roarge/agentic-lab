// The containers the runner starts, written out as Docker API specs. Every
// one runs as the unprivileged uid of the harness image with all
// capabilities dropped, no-new-privileges and a read-only root, and sees
// only its own directories of the data volume through subpath mounts.

import type { ContainerSpec, Mount } from './docker.js';

export const AGENT_UID = 10001;
const USER = `${String(AGENT_UID)}:${String(AGENT_UID)}`;

export const LABEL_RUNNER = 'agentic-lab.runner';
export const LABEL_RUN = 'agentic-lab.run';
export const LABEL_ROLE = 'agentic-lab.role';
export const LABEL_KIND = 'agentic-lab.kind';

/** The writer's name for its proxy on the run network. It says nothing about this project. */
export const PROXY_ALIAS = 'api-proxy';
export const PROXY_WRITER_PORT = 8080;
export const PROXY_ADMIN_PORT = 8081;

export interface Volume {
  name: string;
  subpath(rel: string, target: string, readOnly: boolean): Mount;
}

export function dataVolume(name: string): Volume {
  return {
    name,
    subpath(rel, target, readOnly) {
      return { Type: 'volume', Source: name, Target: target, ReadOnly: readOnly, VolumeOptions: { Subpath: rel, NoCopy: true } };
    },
  };
}

function labels(instance: string, run: string, kind: string, extra: Record<string, string> = {}): Record<string, string> {
  return { [LABEL_RUNNER]: instance, [LABEL_RUN]: run, [LABEL_KIND]: kind, ...extra };
}

const HARDENING = {
  ReadonlyRootfs: true,
  CapDrop: ['ALL'],
  SecurityOpt: ['no-new-privileges'],
} as const;

/** The flags of harness/test/integration/run.ts, as an API spec. */
export function agentSpec(o: {
  image: string;
  instance: string;
  run: string;
  role: string;
  network: string;
  volume: Volume;
  workRel: string;
  taskRel: string;
  outRel: string;
  depsRel: string | null;
  memoryBytes: number;
  pidsLimit: number;
}): ContainerSpec {
  const mounts: Mount[] = [
    o.volume.subpath(o.workRel, '/workspace', false),
    o.volume.subpath(o.taskRel, '/task', true),
    o.volume.subpath(o.outRel, '/out', false),
  ];
  const tmpfs: Record<string, string> = {
    '/tmp': 'rw,noexec,nosuid,size=256m',
    '/home/agent': `rw,nosuid,size=256m,uid=${String(AGENT_UID)},gid=${String(AGENT_UID)}`,
  };
  if (o.depsRel !== null) {
    mounts.push(o.volume.subpath(o.depsRel, '/workspace/node_modules', true));
    Object.assign(tmpfs, cacheTmpfs());
  }
  return {
    Image: o.image,
    User: USER,
    Env: [`ANTHROPIC_BASE_URL=http://${PROXY_ALIAS}:${String(PROXY_WRITER_PORT)}`, 'ANTHROPIC_API_KEY=placeholder'],
    Labels: labels(o.instance, o.run, 'agent', { [LABEL_ROLE]: o.role }),
    HostConfig: {
      NetworkMode: o.network,
      ...HARDENING,
      CapDrop: [...HARDENING.CapDrop],
      SecurityOpt: [...HARDENING.SecurityOpt],
      PidsLimit: o.pidsLimit,
      Memory: o.memoryBytes,
      Tmpfs: tmpfs,
      Mounts: mounts,
    },
  };
}

/** The per-run egress proxy, on the run network and on the out network at a fixed address. */
export function proxySpec(o: {
  image: string;
  instance: string;
  run: string;
  runNetwork: string;
  outNetwork: string;
  outAddress: string;
  adminToken: string;
  upstreamHost: string;
}): ContainerSpec {
  return {
    Image: o.image,
    Env: [
      // A random value for this run only. It lets the runner arm, read and
      // disarm this one proxy, and gives nothing else.
      `ADMIN_TOKEN=${o.adminToken}`,
      `ADMIN_BIND=${o.outAddress}`,
      `ALLOWED_UPSTREAM_HOSTS=${o.upstreamHost}`,
      `WRITER_PORT=${String(PROXY_WRITER_PORT)}`,
      `ADMIN_PORT=${String(PROXY_ADMIN_PORT)}`,
    ],
    Labels: labels(o.instance, o.run, 'proxy'),
    HostConfig: {
      NetworkMode: o.runNetwork,
      ...HARDENING,
      CapDrop: [...HARDENING.CapDrop],
      SecurityOpt: [...HARDENING.SecurityOpt],
      PidsLimit: 128,
      Memory: 512 * 1024 * 1024,
    },
    NetworkingConfig: {
      EndpointsConfig: {
        [o.runNetwork]: { Aliases: [PROXY_ALIAS] },
        [o.outNetwork]: { IPAMConfig: { IPv4Address: o.outAddress } },
      },
    },
  };
}

// Run inside the export container. Settings on the command line win over
// whatever the agent put in .git/config, but nothing depends on that: the
// container has no network, no credential and a read-only view of the work.
export const EXPORT_SCRIPT = `set -eu
cd /workspace
g() { git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c core.untrackedCache=false -c core.pager=cat -c safe.directory=/workspace "$@"; }
mkdir -p /export/patches
head=$(g rev-parse --verify -q 'HEAD^{commit}' || true)
if [ -z "$head" ]; then printf '{"head":null}\\n' > /export/export.json; exit 0; fi
ancestor=false
if g merge-base --is-ancestor "$START" "$head"; then ancestor=true; fi
count=$(g rev-list --count --no-merges "$START..$head")
merges=$(g rev-list --count --merges "$START..$head")
if [ "$count" -gt 0 ]; then
  g format-patch -q --binary --full-index --no-signature --no-stat --no-ext-diff --no-textconv --no-color -o /export/patches "$START..$head"
fi
printf '{"head":"%s","ancestor":%s,"commits":%s,"merges":%s}\\n' "$head" "$ancestor" "$count" "$merges" > /export/export.json
`;

export function exportSpec(o: { image: string; instance: string; run: string; volume: Volume; workRel: string; exportRel: string; startSha: string }): ContainerSpec {
  return {
    Image: o.image,
    User: USER,
    Entrypoint: ['sh', '-c', EXPORT_SCRIPT],
    Env: [`START=${o.startSha}`, 'HOME=/tmp', 'GIT_CONFIG_NOSYSTEM=1', 'GIT_CONFIG_GLOBAL=/dev/null', 'GIT_OPTIONAL_LOCKS=0', 'LC_ALL=C'],
    WorkingDir: '/workspace',
    NetworkDisabled: true,
    Labels: labels(o.instance, o.run, 'export'),
    HostConfig: {
      NetworkMode: 'none',
      ...HARDENING,
      CapDrop: [...HARDENING.CapDrop],
      SecurityOpt: [...HARDENING.SecurityOpt],
      PidsLimit: 256,
      Memory: 1024 * 1024 * 1024,
      Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=64m' },
      Mounts: [o.volume.subpath(o.workRel, '/workspace', true), o.volume.subpath(o.exportRel, '/export', false)],
    },
  };
}

/** The verification container: hardened like the agent, with no network at all. */
export function verifySpec(o: {
  image: string;
  instance: string;
  id: string;
  volume: Volume;
  copyRel: string;
  depsRel: string | null;
  command: string[];
  memoryBytes: number;
  pidsLimit: number;
}): ContainerSpec {
  const mounts: Mount[] = [o.volume.subpath(o.copyRel, '/workspace', false)];
  const tmpfs: Record<string, string> = {
    '/tmp': 'rw,noexec,nosuid,size=256m',
    '/home/agent': `rw,nosuid,size=256m,uid=${String(AGENT_UID)},gid=${String(AGENT_UID)}`,
  };
  if (o.depsRel !== null) {
    mounts.push(o.volume.subpath(o.depsRel, '/workspace/node_modules', true));
    Object.assign(tmpfs, cacheTmpfs());
  }
  return {
    Image: o.image,
    User: USER,
    // The first word replaces the image's entry point, so that nothing of
    // the image runs before the command.
    Entrypoint: o.command.slice(0, 1),
    Cmd: o.command.slice(1),
    Env: ['HOME=/home/agent', 'CI=true', 'NO_COLOR=1', 'npm_config_update_notifier=false', 'npm_config_fund=false', 'npm_config_audit=false'],
    WorkingDir: '/workspace',
    NetworkDisabled: true,
    Labels: labels(o.instance, o.id, 'verify'),
    HostConfig: {
      NetworkMode: 'none',
      ...HARDENING,
      CapDrop: [...HARDENING.CapDrop],
      SecurityOpt: [...HARDENING.SecurityOpt],
      PidsLimit: o.pidsLimit,
      Memory: o.memoryBytes,
      Tmpfs: tmpfs,
      Mounts: mounts,
    },
  };
}

/**
 * Directories under node_modules where tools keep a cache: Vite bundles its
 * config into .vite-temp, Vitest keeps .vite and .vitest-cache, and others
 * use .cache. They are made empty in the dependency cache, so that verify
 * can put a temporary file system over each.
 */
export const NODE_MODULES_CACHE_DIRS = ['.cache', '.vite', '.vite-temp', '.vitest-cache'] as const;

/**
 * The dependency cache is read-only and shared. In an agent's container and
 * in verification alike, tools that keep a cache under node_modules get an
 * empty one of their own.
 */
function cacheTmpfs(): Record<string, string> {
  const tmpfs: Record<string, string> = {};
  for (const dir of NODE_MODULES_CACHE_DIRS) tmpfs[`/workspace/node_modules/${dir}`] = `rw,noexec,nosuid,size=256m,uid=${String(AGENT_UID)},gid=${String(AGENT_UID)}`;
  return tmpfs;
}

/**
 * The dependency install helper: npm ci with install scripts off, with a
 * route out to the registry and no credential of any kind. It sees the
 * manifest and lockfile of the base commit and nothing else.
 */
export function depsSpec(o: { image: string; instance: string; id: string; volume: Volume; depsRel: string; network: string }): ContainerSpec {
  return {
    Image: o.image,
    User: USER,
    Entrypoint: ['npm'],
    Cmd: ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--no-update-notifier'],
    Env: ['HOME=/tmp', 'npm_config_cache=/tmp/npm-cache', 'NODE_ENV=development'],
    WorkingDir: '/deps',
    Labels: labels(o.instance, o.id, 'deps'),
    HostConfig: {
      NetworkMode: o.network,
      ...HARDENING,
      CapDrop: [...HARDENING.CapDrop],
      SecurityOpt: [...HARDENING.SecurityOpt],
      PidsLimit: 512,
      Memory: 2048 * 1024 * 1024,
      Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=1g' },
      Mounts: [o.volume.subpath(o.depsRel, '/deps', false)],
    },
  };
}
