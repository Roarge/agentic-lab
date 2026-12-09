import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Ledger, loadBudget, type Budget, type LedgerOptions } from '../src/ledger.js';
import { silentLogger, type Logger } from '../src/log.js';
import { compilePolicy, loadPolicy, type Issue, type Policy } from '../src/policy.js';
import { loadRoutingTable, type RoutingTable } from '../src/route.js';
import { loadSchemas, type Schemas } from '../src/schemas.js';
import { createControlServer, type ServerLimits } from '../src/server.js';
import { serviceShaFor } from '../src/service-hash.js';
import { RunSlots } from '../src/slots.js';
import { StopSwitch } from '../src/stop.js';

/** The repository root, found from this file upwards by its schemas directory. */
export function repoRoot(): string {
  let dir = import.meta.dirname;
  for (let i = 0; i < 8; i++) {
    if (existsSync(path.join(dir, 'schemas', 'policy.schema.json')) && existsSync(path.join(dir, 'schemas', 'plan.schema.json'))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error('repository root not found');
}

export const ROOT = repoRoot();
export const SCHEMA_DIR = path.join(ROOT, 'schemas');
export const POLICY_SCHEMA_PATH = path.join(SCHEMA_DIR, 'policy.schema.json');
/** The real safety policy. Only the tests under test/policy/ read it. */
export const REAL_POLICY_PATH = path.join(ROOT, 'policy', 'policy.yaml');

// Compiled tests run from dist/test, and the fixtures stay in test/fixtures.
export const FIXTURES = path.resolve(import.meta.dirname, '../../test/fixtures');
/** A small policy that exercises every matcher and outcome. The mechanics tests use it. */
export const FIXTURE_POLICY_PATH = path.join(FIXTURES, 'policy.yaml');

/** The budget the tests run on, in a file of its own. Its totals and fractions are those config/loop.yaml held on 4 December 2026. */
export const FIXTURE_BUDGET_PATH = path.join(FIXTURES, 'budget.yaml');
/** The budget the tests of the month's line run on, with each month well below its total. */
export const FIXTURE_MONTH_BUDGET_PATH = path.join(FIXTURES, 'month-budget.yaml');
/**
 * The real loop configuration, whose budget section the image bakes in. The
 * tests hold it only to what any valid budget must be, so that its figures
 * can change without a test changing.
 */
export const REAL_LOOP_CONFIG_PATH = path.join(ROOT, 'config', 'loop.yaml');
/** The real list of models, whose providers the budget must name. The control image's test stage does not hold it. */
export const REAL_MODELS_PATH = path.join(ROOT, 'config', 'models.yaml');
/** The routing table scripts/routing-table.py writes, which the image bakes in. The test stage holds it too. */
export const ROUTING_TABLE_PATH = path.join(ROOT, 'config', 'generated', 'routing-table.json');
/**
 * The routing table as it was written from the Run log to row 566, version
 * 566-e17015081a3e, frozen (D-095). The cases that name particular rungs and
 * links edit this one, so they test the rule on a ladder that does not move
 * when the records grow. A change to the table's form is made to it by hand.
 */
export const FIXTURE_ROUTING_TABLE_566_PATH = path.join(FIXTURES, 'routing-table-566.json');

let realTable: RoutingTable | undefined;
/** The routing table in the repository, read and checked against its examples once. */
export function routingTable(): RoutingTable {
  realTable ??= loadRoutingTable(ROUTING_TABLE_PATH);
  return realTable;
}

export const policy: Policy = loadPolicy(FIXTURE_POLICY_PATH, POLICY_SCHEMA_PATH);
/**
 * A budget with each month's lines lifted onto its total's, so that a test of
 * the totals crosses the total's lines alone. The configuration refuses such
 * a budget, since a month must be below its total. Only the ledger sees it.
 */
export function monthAsTotal(b: Budget): Budget {
  const providers = new Map([...b.providers].map(([name, p]) => [name, { ...p, monthlyUsd: p.usd, monthNano: p.budgetNano, monthStopLineNano: p.stopLineNano, monthNoticeLineNano: p.noticeLineNano }]));
  return { ...b, providers };
}

export const budget: Budget = monthAsTotal(loadBudget(FIXTURE_BUDGET_PATH));
export const schemas: Schemas = loadSchemas(SCHEMA_DIR);
/** The hash of what decides for the compiled service beside these tests, as main computes it. */
export const SERVICE_SHA: string = serviceShaFor(path.resolve(import.meta.dirname, '../src'), SCHEMA_DIR);
export const policySchema: unknown = JSON.parse(readFileSync(POLICY_SCHEMA_PATH, 'utf8'));

export function policyFromText(text: string): Policy {
  return compilePolicy(Buffer.from(text, 'utf8'), policySchema);
}

export const BASE_ISSUE: Issue = {
  key: 'ROA-99',
  kind: 'Feature',
  requester: 'Maintainer',
  title: 'Add a sunrise operation',
  text: 'Return sunrise and sunset times for a point.',
};

export function issue(changes: Partial<Issue>): Issue {
  return { ...BASE_ISSUE, ...changes };
}

export function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'control-test-'));
}

export interface Running {
  url: string;
  dataDir: string;
  stop: StopSwitch;
  ledger: Ledger;
  slots: RunSlots;
  close(): Promise<void>;
}

export async function startControl(
  dataDir = tempDir(),
  limits: ServerLimits = {},
  ledgerOptions: LedgerOptions & { budget?: Budget } = {},
  extra: { log?: Logger; routing?: RoutingTable; runsAtOnce?: number; slotsNow?: () => Date } = {},
): Promise<Running> {
  const stop = new StopSwitch(dataDir);
  // A fresh test directory has no journal, so the test server may create one
  // unless the test says otherwise.
  const ledger = new Ledger(dataDir, ledgerOptions.budget ?? budget, { createIfMissing: true, ...ledgerOptions });
  const slots = new RunSlots(dataDir, extra.runsAtOnce ?? 1, extra.slotsNow === undefined ? {} : { now: extra.slotsNow });
  const server = createControlServer({ policy, schemas, serviceSha256: SERVICE_SHA, stop, ledger, slots, routing: extra.routing ?? routingTable(), log: extra.log ?? silentLogger, ...limits });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    dataDir,
    stop,
    ledger,
    slots,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export function cleanup(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

export interface Answer {
  status: number;
  body: Record<string, unknown>;
  text: string;
}

export async function call(url: string, method: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const init: RequestInit = { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers } };
  if (body !== undefined) init.body = typeof body === 'string' ? body : JSON.stringify(body);
  const res = await fetch(url, init);
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) as Record<string, unknown>, text };
}

/** Sends raw bytes with node:http, for bodies fetch would not send. */
export function rawCall(url: string, method: string, body: Buffer, headers: Record<string, string>): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) as Record<string, unknown>, text });
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}
