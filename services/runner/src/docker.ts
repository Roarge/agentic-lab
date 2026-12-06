// A small client for the Docker Engine API over plain HTTP, as served by the
// socket proxy. Only the calls the runner needs are here, and the socket
// proxy refuses every other one.

import http from 'node:http';

export const API_VERSION = 'v1.47';

export class DockerError extends Error {
  override name = 'DockerError';
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface DockerResponse {
  status: number;
  body: Buffer;
  /** True when the body passed maxBodyBytes and was not read to its end. */
  cut?: boolean;
}

export interface Mount {
  Type: 'volume' | 'tmpfs';
  Source?: string;
  Target: string;
  ReadOnly?: boolean;
  VolumeOptions?: { Subpath?: string; NoCopy?: boolean };
}

export interface ContainerSpec {
  Image: string;
  Cmd?: string[];
  Entrypoint?: string[];
  Env?: string[];
  User?: string;
  WorkingDir?: string;
  Labels: Record<string, string>;
  NetworkDisabled?: boolean;
  HostConfig: {
    NetworkMode: string;
    ReadonlyRootfs: boolean;
    CapDrop: string[];
    SecurityOpt: string[];
    PidsLimit?: number;
    Memory?: number;
    /** CPUs in billionths of a CPU. */
    NanoCpus?: number;
    Tmpfs?: Record<string, string>;
    Mounts?: Mount[];
    AutoRemove?: boolean;
    Init?: boolean;
  };
  NetworkingConfig?: {
    EndpointsConfig: Record<string, { Aliases?: string[]; IPAMConfig?: { IPv4Address: string } }>;
  };
}

export interface ContainerSummary {
  Id: string;
  Names: string[];
  Labels: Record<string, string>;
  State: string;
}

export interface NetworkSummary {
  Id: string;
  Name: string;
  Labels: Record<string, string> | null;
}

export interface NetworkInspect {
  Name: string;
  IPAM: { Config: { Subnet?: string; IPRange?: string; Gateway?: string }[] | null };
  Containers: Record<string, { Name: string; IPv4Address: string }> | null;
  Options?: Record<string, string> | null;
}

export interface Docker {
  request(method: string, path: string, body?: unknown, options?: { signal?: AbortSignal; timeoutMs?: number; maxBodyBytes?: number }): Promise<DockerResponse>;
}

/** Docker over HTTP at baseUrl, for example http://socket-proxy:2375. */
export function httpDocker(baseUrl: string): Docker {
  const url = new URL(baseUrl);
  return {
    request(method, path, body, options = {}) {
      return new Promise((resolve, reject) => {
        const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
        const req = http.request(
          {
            host: url.hostname,
            port: url.port === '' ? 80 : Number(url.port),
            method,
            path: `/${API_VERSION}${path}`,
            headers: payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': payload.length },
            signal: options.signal,
            timeout: options.timeoutMs ?? 60_000,
          },
          (res) => {
            const chunks: Buffer[] = [];
            let size = 0;
            res.on('data', (c: Buffer) => {
              size += c.length;
              // A body past its cap is not read on, and is answered as cut, with what came before the cap.
              if (options.maxBodyBytes !== undefined && size > options.maxBodyBytes) {
                chunks.push(c);
                res.destroy();
                resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), cut: true });
                return;
              }
              chunks.push(c);
            });
            res.on('end', () => {
              resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) });
            });
            res.on('error', reject);
          },
        );
        req.on('timeout', () => req.destroy(new Error('docker request timed out')));
        req.on('error', reject);
        req.end(payload);
      });
    },
  };
}

function message(res: DockerResponse): string {
  try {
    const parsed = JSON.parse(res.body.toString('utf8')) as { message?: unknown };
    if (typeof parsed.message === 'string') return parsed.message.slice(0, 500);
  } catch {
    // not JSON
  }
  return res.body.toString('utf8').slice(0, 200);
}

async function call(docker: Docker, method: string, path: string, ok: number[], body?: unknown, options?: { signal?: AbortSignal; timeoutMs?: number; maxBodyBytes?: number }): Promise<DockerResponse> {
  const res = await docker.request(method, path, body, options);
  if (!ok.includes(res.status)) throw new DockerError(`${method} ${path.split('?')[0] ?? ''}: ${String(res.status)} ${message(res)}`, res.status);
  return res;
}

function json<T>(res: DockerResponse): T {
  return JSON.parse(res.body.toString('utf8')) as T;
}

const enc = encodeURIComponent;

/**
 * Creates a container and returns its name. Every later call addresses it
 * by that name, because the socket proxy matches the runner's name prefix
 * and not ids.
 */
export async function createContainer(docker: Docker, name: string, spec: ContainerSpec): Promise<string> {
  await call(docker, 'POST', `/containers/create?name=${enc(name)}`, [201], spec);
  return name;
}

export async function startContainer(docker: Docker, id: string): Promise<void> {
  await call(docker, 'POST', `/containers/${enc(id)}/start`, [204, 304]);
}

export async function stopContainer(docker: Docker, id: string, graceSeconds: number): Promise<void> {
  await call(docker, 'POST', `/containers/${enc(id)}/stop?t=${String(graceSeconds)}`, [204, 304, 404], undefined, { timeoutMs: (graceSeconds + 30) * 1000 });
}

export async function removeContainer(docker: Docker, id: string): Promise<void> {
  await call(docker, 'DELETE', `/containers/${enc(id)}?force=true&v=false`, [204, 404, 409]);
}

/** Waits for the container to stop. Rejects when the signal aborts first. */
export async function waitContainer(docker: Docker, id: string, signal: AbortSignal): Promise<number> {
  const res = await call(docker, 'POST', `/containers/${enc(id)}/wait?condition=not-running`, [200], undefined, { signal, timeoutMs: 0 });
  return json<{ StatusCode: number }>(res).StatusCode;
}

export async function inspectContainer(docker: Docker, id: string): Promise<{ State: { Running: boolean; ExitCode: number; OOMKilled: boolean } } | null> {
  const res = await call(docker, 'GET', `/containers/${enc(id)}/json`, [200, 404]);
  return res.status === 404 ? null : json(res);
}

/** The last tailBytes of stdout and stderr together, demultiplexed. */
export async function containerOutput(docker: Docker, id: string, tailBytes: number): Promise<string> {
  const res = await call(docker, 'GET', `/containers/${enc(id)}/logs?stdout=1&stderr=1&tail=2000`, [200]);
  const out = demultiplex(res.body);
  return out.length > tailBytes ? out.subarray(out.length - tailBytes).toString('utf8') : out.toString('utf8');
}

/**
 * The whole standard output of a container that has stopped, demultiplexed, or null when the stream passes maxBytes. Only
 * stdout is read, so nothing written to stderr is taken for it.
 */
export async function containerStdout(docker: Docker, id: string, maxBytes: number): Promise<string | null> {
  // Each frame has an 8-byte header, so the stream of maxBytes of output is a little longer than that.
  const res = await call(docker, 'GET', `/containers/${enc(id)}/logs?stdout=1&stderr=0`, [200], undefined, { maxBodyBytes: maxBytes * 2 });
  if (res.cut === true) return null;
  const out = demultiplex(res.body);
  return out.length > maxBytes ? null : out.toString('utf8');
}

/** Docker frames each chunk of a non-TTY stream with an 8-byte header. */
export function demultiplex(raw: Buffer): Buffer {
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= raw.length) {
    const stream = raw[offset];
    const size = raw.readUInt32BE(offset + 4);
    if (stream === undefined || stream > 2 || raw[offset + 1] !== 0 || raw[offset + 2] !== 0 || raw[offset + 3] !== 0) {
      // Not framed: a container with a TTY. Return what is left as it is.
      parts.push(raw.subarray(offset));
      return Buffer.concat(parts);
    }
    parts.push(raw.subarray(offset + 8, offset + 8 + size));
    offset += 8 + size;
  }
  return Buffer.concat(parts);
}

export async function listContainers(docker: Docker, labels: string[]): Promise<ContainerSummary[]> {
  const filters = enc(JSON.stringify({ label: labels }));
  return json<ContainerSummary[]>(await call(docker, 'GET', `/containers/json?all=true&filters=${filters}`, [200]));
}

export async function createNetwork(docker: Docker, name: string, labels: Record<string, string>): Promise<string> {
  await call(docker, 'POST', '/networks/create', [201], {
    Name: name,
    Driver: 'bridge',
    Internal: true,
    Attachable: false,
    EnableIPv6: false,
    Labels: labels,
    // isolated leaves the host without an address on this bridge, so a
    // writer cannot reach a host service that listens on every interface.
    // It needs Docker Engine 28 or later. runNetworkIsolated checks it.
    Options: { 'com.docker.network.bridge.enable_icc': 'true', 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' },
  });
  // Addressed by name from here on, as containers are.
  return name;
}

/** True when a run network was made internal with no host address, as createNetwork asks for. */
export function runNetworkIsolated(net: NetworkInspect): boolean {
  if (net.Options?.['com.docker.network.bridge.gateway_mode_ipv4'] !== 'isolated') return false;
  return (net.IPAM.Config ?? []).every((c) => c.Gateway === undefined || c.Gateway === '');
}

export async function removeNetwork(docker: Docker, id: string): Promise<void> {
  await call(docker, 'DELETE', `/networks/${enc(id)}`, [204, 404]);
}

export async function inspectNetwork(docker: Docker, id: string): Promise<NetworkInspect> {
  return json<NetworkInspect>(await call(docker, 'GET', `/networks/${enc(id)}`, [200]));
}

export async function listNetworks(docker: Docker, labels: string[]): Promise<NetworkSummary[]> {
  const filters = enc(JSON.stringify({ label: labels }));
  return json<NetworkSummary[]>(await call(docker, 'GET', `/networks?filters=${filters}`, [200]));
}

export async function imageExists(docker: Docker, image: string): Promise<boolean> {
  // Image references keep their slashes and colons in the path.
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$/.test(image)) return false;
  const res = await call(docker, 'GET', `/images/${image}/json`, [200, 404]);
  return res.status === 200;
}

export async function ping(docker: Docker): Promise<boolean> {
  try {
    const res = await docker.request('GET', '/_ping', undefined, { timeoutMs: 5000 });
    return res.status === 200;
  } catch {
    return false;
  }
}
