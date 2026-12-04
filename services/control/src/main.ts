// Entry point. Configuration comes from the environment. The service holds
// no secret and needs none.
//
//   CONTROL_POLICY_PATH   the policy file
//   CONTROL_SCHEMA_DIR    the directory with the policy's schema and the four model decision schemas
//   CONTROL_DATA_DIR      where the stop switch is kept
//   CONTROL_BIND          an IP address, or a name only the loop network resolves
//   CONTROL_PORT          default 8091

import { accessSync, constants } from 'node:fs';
import path from 'node:path';

import { resolveBindAddress } from './bind.js';
import { createLogger, stdoutSink } from './log.js';
import { loadPolicy } from './policy.js';
import { loadSchemas } from './schemas.js';
import { createControlServer } from './server.js';
import { StopSwitch } from './stop.js';

const log = createLogger(stdoutSink);

function fail(message: string): never {
  log('startup_failed', { message });
  process.exit(1);
}

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') fail(`${name} must be set`);
  return value;
}

function port(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 65535) fail(`${name} must be a port number`);
  return value;
}

const policyPath = required('CONTROL_POLICY_PATH');
const schemaDir = required('CONTROL_SCHEMA_DIR');
const dataDir = required('CONTROL_DATA_DIR');
const bind = required('CONTROL_BIND');
const listenPort = port('CONTROL_PORT', 8091);

let policy;
try {
  policy = loadPolicy(policyPath, path.join(schemaDir, 'policy.schema.json'));
} catch (err) {
  fail(err instanceof Error ? err.message : 'the policy could not be loaded');
}

let schemas;
try {
  schemas = loadSchemas(schemaDir);
} catch (err) {
  fail(err instanceof Error ? `the schemas could not be loaded: ${err.message}` : 'the schemas could not be loaded');
}

try {
  accessSync(dataDir, constants.W_OK);
} catch {
  fail('CONTROL_DATA_DIR is not a writable directory');
}
const stop = new StopSwitch(dataDir);

let address: string;
try {
  address = await resolveBindAddress(bind);
} catch (err) {
  fail(err instanceof Error ? err.message : 'CONTROL_BIND could not be used');
}

const server = createControlServer({ policy, schemas, stop, log });
server.on('error', (err: NodeJS.ErrnoException) => {
  fail(`could not listen: ${err.code ?? err.name}`);
});
server.listen(listenPort, address, () => {
  log('listening', { address, port: listenPort, policy_sha256: policy.sha256, policy_version: policy.version, stopped: stop.stopped });
});

const shutdown = (signal: string): void => {
  log('stopping', { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.once('SIGTERM', () => {
  shutdown('SIGTERM');
});
process.once('SIGINT', () => {
  shutdown('SIGINT');
});
