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
  nanoCpus: number;
  /** Folders mounted read-only beside the workspace, by target: a reviewer's material and the skills of the default branch. */
  readOnly?: Readonly<Record<string, string>>;
}): ContainerSpec {
  const mounts: Mount[] = [
    o.volume.subpath(o.workRel, '/workspace', false),
    o.volume.subpath(o.taskRel, '/task', true),
    o.volume.subpath(o.outRel, '/out', false),
    ...Object.entries(o.readOnly ?? {}).map(([target, rel]) => o.volume.subpath(rel, target, true)),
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
      NanoCpus: o.nanoCpus,
      Tmpfs: tmpfs,
      Mounts: mounts,
      // Docker's init as PID 1, with the harness its one child. It reaps the
      // processes the harness ends before each step, which Node as PID 1
      // would leave as zombies under the limit on processes (D-087).
      Init: true,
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

/**
 * What the stream client runs (D-140): one request to the proxy on the run
 * network, with the body from BODY, read to its end and thrown away. The
 * proxy keeps the bytes. The exit code says how it went: 0 for a success,
 * 2 for an answer that was not, 3 for no answer.
 */
export const STREAM_CLIENT_SCRIPT = `const body = process.env.BODY || '';
fetch('http://${PROXY_ALIAS}:${String(PROXY_WRITER_PORT)}/v1/messages', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', accept: 'text/event-stream' },
  body,
  signal: AbortSignal.timeout(100000),
}).then(async (r) => { await r.arrayBuffer(); process.exit(r.ok ? 0 : 2); }, () => process.exit(3));`;

/** The container that sends the one request of a recording, on the run network and nowhere else. It holds no key. */
export function streamClientSpec(o: { image: string; instance: string; run: string; network: string; body: string }): ContainerSpec {
  return {
    Image: o.image,
    User: USER,
    Env: [`BODY=${o.body}`],
    Entrypoint: ['node'],
    Cmd: ['-e', STREAM_CLIENT_SCRIPT],
    Labels: labels(o.instance, o.run, 'client'),
    HostConfig: {
      NetworkMode: o.network,
      ...HARDENING,
      CapDrop: [...HARDENING.CapDrop],
      SecurityOpt: [...HARDENING.SecurityOpt],
      PidsLimit: 32,
      Memory: 128 * 1024 * 1024,
      Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=16m' },
    },
  };
}

// Run inside the export container. No git command runs with the work
// copy's configuration: a fresh bare repository, whose configuration the
// runner wrote, fetches the agent's HEAD over file://, so that only
// upload-pack, the part of git meant to face an untrusted repository, reads
// the work copy. format-patch then runs in the fresh repository with every
// option that shapes the output given on the command line, renames and
// copies off. A bare repository has no work tree, so no attributes or
// mailmap from the agent's tree apply either. WORK and OUT are set in tests.
/** The export script's exit code when the patches reach MAX_PATCH_BYTES. */
export const EXPORT_TOO_LARGE = 3;
/** Its exit code when there are more than MAX_COMMITS commits to export. */
export const EXPORT_TOO_MANY = 4;

export const EXPORT_SCRIPT = `set -eu
W=\${WORK:-/workspace}
E=\${OUT:-/export}
R="$E/repo"
MAXB=\${MAX_PATCH_BYTES:-67108864}
MAXC=\${MAX_COMMITS:-500}
export GIT_NO_REPLACE_OBJECTS=1
g() { git -c init.defaultBranch=main -c core.hooksPath=/dev/null -c core.fsmonitor=false -c core.pager=cat -c protocol.allow=never -c protocol.file.allow=always -c safe.directory="$W" "$@"; }
rm -rf "$R"
g init -q --bare "$R"
export GIT_DIR="$R"
mkdir -p "$E/patches"
if [ -z "$(g ls-remote "file://$W" HEAD)" ]; then rm -rf "$R"; printf '{"head":null}\\n' > "$E/export.json"; exit 0; fi
g fetch -q --no-tags --no-recurse-submodules --no-write-fetch-head "file://$W" "+HEAD:refs/heads/agent"
head=$(g rev-parse --verify -q 'refs/heads/agent^{commit}')
ancestor=false
count=0
merges=0
if g merge-base --is-ancestor "$START" "$head" 2>/dev/null; then
  ancestor=true
  count=$(g rev-list --count --no-merges "$START..$head")
  merges=$(g rev-list --count --merges "$START..$head")
fi
if [ "$count" -gt "$MAXC" ]; then rm -rf "$R"; exit ${String(EXPORT_TOO_MANY)}; fi
if [ "$ancestor" = true ] && [ "$count" -gt 0 ]; then
  # One mailbox, written through head, which stops at one byte past the
  # limit. format-patch then dies on the closed pipe instead of writing on.
  P="$E/patches/0001-export.patch"
  { if g -c diff.renames=false format-patch -q --stdout --no-renames --binary --full-index --no-signature --no-stat --no-notes --no-thread --no-cover-letter --no-ext-diff --no-textconv --no-color --no-relative --diff-algorithm=myers --src-prefix=a/ --dst-prefix=b/ "$START..$head"; then echo 0 > "$E/status"; else echo $? > "$E/status"; fi; } | head -c $((MAXB + 1)) > "$P"
  if [ "$(wc -c < "$P")" -gt "$MAXB" ]; then rm -rf "$R" "$E/status"; exit ${String(EXPORT_TOO_LARGE)}; fi
  st=$(cat "$E/status"); rm -f "$E/status"
  if [ "$st" != 0 ]; then rm -rf "$R"; exit 1; fi
fi
rm -rf "$R"
printf '{"head":"%s","ancestor":%s,"commits":%s,"merges":%s}\\n' "$head" "$ancestor" "$count" "$merges" > "$E/export.json"
`;

export function exportSpec(o: { image: string; instance: string; run: string; volume: Volume; workRel: string; exportRel: string; startSha: string; nanoCpus: number; maxPatchBytes: number; maxCommits: number }): ContainerSpec {
  return {
    Image: o.image,
    User: USER,
    Entrypoint: ['sh', '-c', EXPORT_SCRIPT],
    Env: [`START=${o.startSha}`, `MAX_PATCH_BYTES=${String(o.maxPatchBytes)}`, `MAX_COMMITS=${String(o.maxCommits)}`, 'HOME=/tmp', 'GIT_CONFIG_NOSYSTEM=1', 'GIT_CONFIG_GLOBAL=/dev/null', 'GIT_OPTIONAL_LOCKS=0', 'LC_ALL=C'],
    WorkingDir: '/export',
    NetworkDisabled: true,
    Labels: labels(o.instance, o.run, 'export'),
    HostConfig: {
      NetworkMode: 'none',
      ...HARDENING,
      CapDrop: [...HARDENING.CapDrop],
      SecurityOpt: [...HARDENING.SecurityOpt],
      PidsLimit: 256,
      Memory: 1024 * 1024 * 1024,
      NanoCpus: o.nanoCpus,
      Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=64m' },
      Mounts: [o.volume.subpath(o.workRel, '/workspace', true), o.volume.subpath(o.exportRel, '/export', false)],
    },
  };
}

/** The verification container: hardened like the agent, with no network at all. */
/** Where a verify container that runs the suite for a report finds the nonce of the run, until its reporter takes it (D-100). */
export const NONCE_MOUNT = '/runner-nonce';
/** Where it finds the runner's own reporter, read-only (D-099). */
export const REPORTER_MOUNT = '/runner-reporter';
/** Where a verify container that checks types finds the runner's script, read-only (D-108). */
export const TYPECHECK_SCRIPT_MOUNT = '/runner-typecheck';

export function verifySpec(o: {
  image: string;
  instance: string;
  id: string;
  volume: Volume;
  copyRel: string;
  depsRel: string | null;
  /** A directory the runner made for this container alone, outside the copy, that holds the nonce, mounted at NONCE_MOUNT. */
  nonceRel?: string;
  /** A directory that holds the runner's reporter, mounted read-only at REPORTER_MOUNT. */
  reporterRel?: string;
  /** A directory that holds the runner's type check script, mounted read-only at TYPECHECK_SCRIPT_MOUNT. */
  typecheckRel?: string;
  /** The copy mounted read-only, for a container that only reads it, such as a type check of a planner's own copy. */
  copyReadOnly?: boolean;
  command: string[];
  memoryBytes: number;
  pidsLimit: number;
  nanoCpus: number;
}): ContainerSpec {
  const mounts: Mount[] = [o.volume.subpath(o.copyRel, '/workspace', o.copyReadOnly === true)];
  if (o.nonceRel !== undefined) mounts.push(o.volume.subpath(o.nonceRel, NONCE_MOUNT, false));
  if (o.reporterRel !== undefined) mounts.push(o.volume.subpath(o.reporterRel, REPORTER_MOUNT, true));
  if (o.typecheckRel !== undefined) mounts.push(o.volume.subpath(o.typecheckRel, TYPECHECK_SCRIPT_MOUNT, true));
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
      NanoCpus: o.nanoCpus,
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
export function depsSpec(o: { image: string; instance: string; id: string; volume: Volume; depsRel: string; network: string; nanoCpus: number }): ContainerSpec {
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
      NanoCpus: o.nanoCpus,
      Tmpfs: { '/tmp': 'rw,noexec,nosuid,size=1g' },
      Mounts: [o.volume.subpath(o.depsRel, '/deps', false)],
    },
  };
}
