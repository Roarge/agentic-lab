// Entry point. Configuration comes from the environment. The service holds
// no secret and needs none.
//
//   CONTROL_POLICY_PATH   the policy file
//   CONTROL_SCHEMA_DIR    the directory with the policy's schema, the three model decision schemas and the route schema
//   CONTROL_BUDGET_PATH   a YAML file with a budget section, the loop configuration in the image
//   CONTROL_ROUTING_PATH  the routing table scripts/routing-table.py writes, config/generated/routing-table.json in the image
//   CONTROL_DATA_DIR      where the stop switch and the ledger journal are kept
//   CONTROL_LEDGER_NEW    yes to let the ledger create a journal that is not there, no otherwise
//   CONTROL_RUNS_AT_ONCE  how many executions may hold a run slot at once, 1 to 16, 1 when unset (D-152)
//   CONTROL_BIND          an IP address, or a name only the loop network resolves
//   CONTROL_PORT          default 8091

import { accessSync, constants } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveBindAddress } from './bind.js';
import { Ledger, loadBudget } from './ledger.js';
import { createLogger, stdoutSink } from './log.js';
import { loadPolicy } from './policy.js';
import { loadRoutingTable } from './route.js';
import { loadSchemas } from './schemas.js';
import { createControlServer } from './server.js';
import { serviceShaFor } from './service-hash.js';
import { parseRunsAtOnce, RunSlots } from './slots.js';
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
const budgetPath = required('CONTROL_BUDGET_PATH');
const routingPath = required('CONTROL_ROUTING_PATH');
const ledgerNew = process.env['CONTROL_LEDGER_NEW'] ?? '';
if (ledgerNew !== '' && ledgerNew !== 'yes' && ledgerNew !== 'no') fail('CONTROL_LEDGER_NEW must be yes or no');
const dataDir = required('CONTROL_DATA_DIR');
let runsAtOnce: number;
try {
  runsAtOnce = parseRunsAtOnce(process.env['CONTROL_RUNS_AT_ONCE']);
} catch (err) {
  fail(err instanceof Error ? err.message : 'CONTROL_RUNS_AT_ONCE could not be read');
}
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

// The hash of what decides: this service's compiled files, its package.json and the schemas it reads.
let serviceSha256: string;
try {
  serviceSha256 = serviceShaFor(path.dirname(fileURLToPath(import.meta.url)), schemaDir);
} catch (err) {
  fail(err instanceof Error ? `the service could not be hashed: ${err.message}` : 'the service could not be hashed');
}

let budget;
try {
  budget = loadBudget(budgetPath);
} catch (err) {
  fail(err instanceof Error ? `the budget could not be loaded: ${err.message}` : 'the budget could not be loaded');
}

// The table is checked against the answers and refusals of the script that
// wrote it, and a service that would answer otherwise does not start.
let routing;
try {
  routing = loadRoutingTable(routingPath);
} catch (err) {
  fail(err instanceof Error ? `the routing table could not be loaded: ${err.message}` : 'the routing table could not be loaded');
}

try {
  accessSync(dataDir, constants.W_OK);
} catch {
  fail('CONTROL_DATA_DIR is not a writable directory');
}
const stop = new StopSwitch(dataDir);
// A journal that cannot be read, or is not there when a new one was not
// allowed, does not stop the start: the service answers, the stop switch and
// the gates work, and the ledger refuses everything until a person has seen to
// it. A missing journal is refused because a lost volume looks the same as a
// first start.
const ledger = new Ledger(dataDir, budget, {
  createIfMissing: ledgerNew === 'yes',
  onProblem: (problem, detail) => {
    log('ledger_unusable', { problem, detail });
  },
});
if (ledger.problem !== undefined) log('ledger_unusable', { problem: ledger.problem, detail: ledger.detail ?? '' });
if (ledger.created) log('ledger_created', {});
else if (ledgerNew === 'yes' && ledger.problem === undefined) log('ledger_new_ignored', { message: 'a journal is already there and was used. Remove CONTROL_LEDGER_NEW=yes.' });
if (ledger.tornBytesDropped > 0) log('ledger_torn_line_dropped', { bytes: ledger.tornBytesDropped });
if (ledger.lineBreakAdded) log('ledger_line_break_added', {});

// A file of slots that cannot be read does not stop the start either: every take is refused until a person has looked.
const slots = new RunSlots(dataDir, runsAtOnce);
if (slots.problem !== undefined) log('slots_unusable', { problem: slots.problem });

let address: string;
try {
  address = await resolveBindAddress(bind);
} catch (err) {
  fail(err instanceof Error ? err.message : 'CONTROL_BIND could not be used');
}

const server = createControlServer({ policy, schemas, serviceSha256, stop, ledger, slots, routing, log });
server.on('error', (err: NodeJS.ErrnoException) => {
  fail(`could not listen: ${err.code ?? err.name}`);
});
server.listen(listenPort, address, () => {
  log('listening', { address, port: listenPort, policy_sha256: policy.sha256, service_sha256: serviceSha256, policy_version: policy.version, routing_table: routing.version, stopped: stop.stopped, ledger: ledger.health, runs_at_once: slots.limit, slots: slots.state });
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
