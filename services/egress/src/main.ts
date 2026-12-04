// Entry point. Configuration comes from the environment. The key never does:
// it arrives through the admin listener after start.

import { networkInterfaces } from 'node:os';

import { adminBindProblem, writerBindAddress } from './bind.js';
import { createLogger, stdoutSink } from './log.js';
import { createEgressProxy } from './server.js';

const log = createLogger(stdoutSink);

function fail(message: string): never {
  log('startup_failed', { message });
  process.exit(1);
}

function port(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) fail(`${name} must be a port number`);
  return value;
}

const adminToken = process.env['ADMIN_TOKEN'];
if (adminToken === undefined || adminToken.length < 32) fail('ADMIN_TOKEN must be set to at least 32 characters');
// Nothing else in the process needs it once it is held here.
delete process.env['ADMIN_TOKEN'];

const adminBind = process.env['ADMIN_BIND'];
const bindProblem = adminBindProblem(adminBind);
if (bindProblem !== undefined || adminBind === undefined) fail(bindProblem ?? 'ADMIN_BIND must be set');

// WRITER_BIND names the address in a test. In a run it is left unset and the
// proxy's run-network address is found, so the model port never listens on out.
let writerBind = process.env['WRITER_BIND'];
if (writerBind === undefined || writerBind === '') {
  const found = writerBindAddress(networkInterfaces(), adminBind);
  if ('problem' in found) fail(found.problem);
  writerBind = found.address;
} else if (adminBindProblem(writerBind) !== undefined) {
  fail('WRITER_BIND must be one IP address that is not unspecified');
}

const hostPattern = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$/;
const allowedUpstreamHosts = new Set(
  (process.env['ALLOWED_UPSTREAM_HOSTS'] ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== ''),
);
if (allowedUpstreamHosts.size === 0) fail('ALLOWED_UPSTREAM_HOSTS must list at least one host');
for (const host of allowedUpstreamHosts) {
  if (!hostPattern.test(host)) fail('ALLOWED_UPSTREAM_HOSTS holds an entry that is not a host name');
}

let proxy;
try {
  proxy = createEgressProxy({
    adminToken,
    adminHost: adminBind,
    adminPort: port('ADMIN_PORT', 8081),
    writerHost: writerBind,
    writerPort: port('WRITER_PORT', 8080),
    allowedUpstreamHosts,
  });
} catch (err) {
  fail(err instanceof Error ? err.message : 'could not create the proxy');
}

const running = proxy;
running.listen().catch((err: unknown) => {
  fail(err instanceof Error ? `could not listen: ${(err as NodeJS.ErrnoException).code ?? err.name}` : 'could not listen');
});

const stop = (signal: string): void => {
  log('stopping', { signal });
  running
    .close()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
};
process.once('SIGTERM', () => {
  stop('SIGTERM');
});
process.once('SIGINT', () => {
  stop('SIGINT');
});
