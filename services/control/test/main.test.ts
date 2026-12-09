// The entry point as a process: it refuses to start on a bad policy or bad
// configuration, and answers once it has started.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';

import { bindAddressProblem, chooseBindAddress } from '../src/bind.js';
import { LEDGER_FILE } from '../src/ledger.js';
import { cleanup, FIXTURE_BUDGET_PATH, FIXTURE_POLICY_PATH, FIXTURE_ROUTING_TABLE_566_PATH, ROUTING_TABLE_PATH, SCHEMA_DIR, tempDir } from './helpers.js';

const MAIN = path.resolve(import.meta.dirname, '../src/main.js');

interface Exit {
  code: number | null;
  output: string;
}

function runMain(env: Record<string, string>, ms = 5000): Promise<Exit> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [MAIN], { env: { PATH: process.env['PATH'] ?? '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d: Buffer) => (output += d.toString()));
    child.stderr.on('data', (d: Buffer) => (output += d.toString()));
    const timer = setTimeout(() => child.kill('SIGKILL'), ms);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
  });
}

async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

/** Starts the service and waits until it listens. */
async function startMain(env: Record<string, string>): Promise<{ child: ReturnType<typeof spawn>; out: string; port: number }> {
  const port = await freePort();
  const child = spawn(process.execPath, [MAIN], { env: { PATH: process.env['PATH'] ?? '', ...env, CONTROL_PORT: String(port) }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  await new Promise<void>((resolve, reject) => {
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString();
      if (out.includes('"event":"listening"')) resolve();
    });
    child.on('exit', () => reject(new Error(`exited: ${out}`)));
  });
  return { child, out, port };
}

/** The first line of a journal, which says when it was created. */
const FIRST = '{"op":"created","at":"2026-12-04T09:00:00.000Z"}\n';

function policyDir(text: string): string {
  const dir = tempDir();
  writeFileSync(path.join(dir, 'policy.yaml'), text);
  return dir;
}

describe('starting the service', () => {
  it('refuses to start on a policy that does not match its schema', async () => {
    const dir = policyDir(readFileSync(FIXTURE_POLICY_PATH, 'utf8').replace('outcome: refuse', 'outcome: perhaps'));
    try {
      const r = await runMain({ CONTROL_POLICY_PATH: path.join(dir, 'policy.yaml'), CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_LEDGER_NEW: 'yes', CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' });
      assert.equal(r.code, 1);
      assert.match(r.output, /"event":"startup_failed"/);
      assert.match(r.output, /does not match its schema/);
    } finally {
      cleanup(dir);
    }
  });

  it('refuses to start without a policy path, on an unspecified bind address or without a writable data directory', async () => {
    const dir = tempDir();
    try {
      const base = { CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_LEDGER_NEW: 'yes', CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' };
      assert.match((await runMain({ ...base, CONTROL_POLICY_PATH: '' })).output, /CONTROL_POLICY_PATH must be set/);
      assert.match((await runMain({ ...base, CONTROL_BIND: '0.0.0.0' })).output, /unspecified address/);
      assert.match((await runMain({ ...base, CONTROL_DATA_DIR: path.join(dir, 'missing') })).output, /CONTROL_DATA_DIR is not a writable directory/);
      assert.match((await runMain({ ...base, CONTROL_SCHEMA_DIR: dir })).output, /policy schema cannot be read/);
    } finally {
      cleanup(dir);
    }
  });

  it('refuses to start with a limit on runs at once that is not a whole number from 1 to 16', async () => {
    const dir = tempDir();
    try {
      const base = { CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_LEDGER_NEW: 'yes', CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' };
      for (const bad of ['0', '17', 'two', '1.5']) {
        const r = await runMain({ ...base, CONTROL_RUNS_AT_ONCE: bad });
        assert.equal(r.code, 1, bad);
        assert.match(r.output, /CONTROL_RUNS_AT_ONCE must be a whole number from 1 to 16/, bad);
      }
    } finally {
      cleanup(dir);
    }
  });

  it('takes 1 run at once when unset, names the limit in /healthz and its start log, and keeps the slots in the data directory', async () => {
    for (const [value, expected] of [[undefined, 1], ['3', 3]] as const) {
      const dir = tempDir();
      const env: Record<string, string> = { CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_LEDGER_NEW: 'yes', CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' };
      if (value !== undefined) env['CONTROL_RUNS_AT_ONCE'] = value;
      const started = await startMain(env);
      try {
        const health = (await (await fetch(`http://127.0.0.1:${String(started.port)}/healthz`)).json()) as Record<string, unknown>;
        assert.equal(health['runs_at_once'], expected);
        assert.equal(health['slots'], 'ok');
        assert.match(started.out, new RegExp(`"runs_at_once":${String(expected)}`));
        const take = await fetch(`http://127.0.0.1:${String(started.port)}/slots/take`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ holder: 'e5-20261209T100000', issue_key: 'ROA-1', stage: 'write', source: 'loop' }) });
        assert.equal(take.status, 200);
        assert.ok(existsSync(path.join(dir, 'slots.json')));
      } finally {
        started.child.kill('SIGTERM');
        cleanup(dir);
      }
    }
  });

  it('starts on a valid policy and answers with its hash', async () => {
    const dir = tempDir();
    const port = await freePort();
    const child = spawn(process.execPath, [MAIN], {
      env: { PATH: process.env['PATH'] ?? '', CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_LEDGER_NEW: 'yes', CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1', CONTROL_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        let out = '';
        child.stdout.on('data', (d: Buffer) => {
          out += d.toString();
          if (out.includes('"event":"listening"')) resolve();
        });
        child.on('exit', () => reject(new Error(`exited: ${out}`)));
      });
      const r = await fetch(`http://127.0.0.1:${String(port)}/healthz`);
      const body = (await r.json()) as Record<string, unknown>;
      assert.equal(r.status, 200);
      assert.match(String(body['policy_sha256']), /^[0-9a-f]{64}$/);
      assert.equal(body['ledger'], 'ok');
      const ledger = await fetch(`http://127.0.0.1:${String(port)}/ledger`);
      assert.equal(ledger.status, 200);
      // The router answers from the table it read at start.
      const ask = { source: 'loop', mode: 'shadow', stage: 'write', difficulty: 'simple', attempt: 1, earlier: null, pull_request_writer: null };
      const routed = await fetch(`http://127.0.0.1:${String(port)}/route`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ask) });
      assert.equal(routed.status, 200);
      assert.equal(((await routed.json()) as Record<string, unknown>)['table'], (JSON.parse(readFileSync(ROUTING_TABLE_PATH, 'utf8')) as Record<string, unknown>)['version']);
    } finally {
      child.kill('SIGTERM');
      cleanup(dir);
    }
  });

  it('names the version of the routing table it loaded in /healthz and once in its start log', async () => {
    // Two tables with different versions, so a version taken from anywhere
    // but the file named by CONTROL_ROUTING_PATH fails one of the two.
    for (const file of [ROUTING_TABLE_PATH, FIXTURE_ROUTING_TABLE_566_PATH]) {
      const version = (JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>)['version'];
      assert.match(String(version), /^[0-9]+-[0-9a-f]{12}$/, file);
      const dir = tempDir();
      const started = await startMain({ CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: file, CONTROL_LEDGER_NEW: 'yes', CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' });
      try {
        const health = await fetch(`http://127.0.0.1:${String(started.port)}/healthz`);
        assert.equal(health.status, 200, file);
        assert.equal(((await health.json()) as Record<string, unknown>)['routing_table'], version, file);
        const listening = started.out.split('\n').filter((line) => line.includes('"event":"listening"'));
        assert.equal(listening.length, 1, file);
        assert.equal((JSON.parse(listening[0] ?? '') as Record<string, unknown>)['routing_table'], version, file);
        assert.equal(started.out.split(String(version)).length - 1, 1, `${file}: the start log names the version once`);
        // The router answers from the same table.
        const ask = { source: 'loop', mode: 'shadow', stage: 'write', difficulty: 'simple', attempt: 1, earlier: null, pull_request_writer: null };
        const routed = await fetch(`http://127.0.0.1:${String(started.port)}/route`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ask) });
        assert.equal(routed.status, 200, file);
        assert.equal(((await routed.json()) as Record<string, unknown>)['table'], version, file);
      } finally {
        started.child.kill('SIGTERM');
        cleanup(dir);
      }
    }
    assert.notEqual(
      (JSON.parse(readFileSync(ROUTING_TABLE_PATH, 'utf8')) as Record<string, unknown>)['version'],
      (JSON.parse(readFileSync(FIXTURE_ROUTING_TABLE_566_PATH, 'utf8')) as Record<string, unknown>)['version'],
    );
  });

  it('refuses to start without a budget, or on a budget that is not a finite positive number with fractions in range', async () => {
    const dir = tempDir();
    try {
      const base = { CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_LEDGER_NEW: 'yes', CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' };
      assert.match((await runMain({ ...base, CONTROL_BUDGET_PATH: '' })).output, /CONTROL_BUDGET_PATH must be set/);
      const missing = await runMain({ ...base, CONTROL_BUDGET_PATH: path.join(dir, 'missing.yaml') });
      assert.equal(missing.code, 1);
      assert.match(missing.output, /the budget could not be loaded: the budget file cannot be read/);
      const cases: [string, RegExp][] = [
        ['target: {}\n', /no budget section/],
        ['budget:\n  stop_fraction: 0.95\n  notice_fraction: 0.5\n  providers:\n    anthropic:\n      usd: .inf\n', /usd must be a finite number above 0/],
        ['budget:\n  stop_fraction: 0.95\n  notice_fraction: 0.5\n  providers:\n    anthropic:\n      usd: "240"\n', /usd must be a finite number above 0/],
        ['budget:\n  stop_fraction: 0.95\n  notice_fraction: 0.5\n  providers:\n    anthropic:\n      usd: -1\n', /usd must be a finite number above 0/],
        ['budget:\n  stop_fraction: 1.5\n  notice_fraction: 0.5\n  providers:\n    anthropic:\n      usd: 1\n', /stop_fraction must be a number above 0 and at most 1/],
        ['budget:\n  stop_fraction: 0.5\n  notice_fraction: 0.6\n  providers:\n    anthropic:\n      usd: 1\n', /notice_fraction must not be above budget.stop_fraction/],
      ];
      for (const [text, message] of cases) {
        const file = path.join(dir, 'loop.yaml');
        writeFileSync(file, text);
        const r = await runMain({ ...base, CONTROL_BUDGET_PATH: file });
        assert.equal(r.code, 1, text);
        assert.match(r.output, /"event":"startup_failed"/, text);
        assert.match(r.output, message, text);
      }
    } finally {
      cleanup(dir);
    }
  });

  it('refuses to start without a routing table, on one it cannot read, and on one whose answers are not those of the script', async () => {
    const dir = tempDir();
    try {
      const base = { CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_LEDGER_NEW: 'yes', CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' };
      const unset = await runMain({ ...base, CONTROL_ROUTING_PATH: '' });
      assert.equal(unset.code, 1);
      assert.match(unset.output, /CONTROL_ROUTING_PATH must be set/);
      const missing = await runMain({ ...base, CONTROL_ROUTING_PATH: path.join(dir, 'missing.json') });
      assert.equal(missing.code, 1);
      assert.match(missing.output, /"event":"startup_failed".*the routing table could not be loaded: the routing table cannot be read/);
      const real = readFileSync(ROUTING_TABLE_PATH, 'utf8');
      const cases: [string, string, RegExp][] = [
        ['not JSON', '{"version":', /the routing table is not JSON/],
        ['an empty object', '{}', /the routing table could not be loaded/],
        // An example answer altered: the service answers otherwise, so it does not start.
        ['an altered answer', real.replace(/"answer": \{\s*"rule": "[a-z_]+"/, '"answer": {"rule": "person"'), /examples\.answers\[0\]/],
        // The refused attempt written 1.0 rewritten as 1: the script refused it, and the service would answer it.
        ['a refused ask made acceptable', real.replace('"attempt": 1.0', '"attempt": 1'), /examples\.refused\[[0-9]+\]/],
      ];
      for (const [label, text, message] of cases) {
        assert.notEqual(text, real, label);
        const file = path.join(dir, 'routing-table.json');
        writeFileSync(file, text);
        const r = await runMain({ ...base, CONTROL_ROUTING_PATH: file });
        assert.equal(r.code, 1, label);
        assert.match(r.output, /"event":"startup_failed"/, label);
        assert.match(r.output, message, label);
        assert.doesNotMatch(r.output, /"event":"listening"/, label);
      }
    } finally {
      cleanup(dir);
    }
  });

  it('refuses to start on a CONTROL_LEDGER_NEW that is not yes or no', async () => {
    const dir = tempDir();
    try {
      const base = { CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' };
      for (const value of ['YES', 'true', '1', 'yes ']) {
        const r = await runMain({ ...base, CONTROL_LEDGER_NEW: value });
        assert.equal(r.code, 1, value);
        assert.match(r.output, /CONTROL_LEDGER_NEW must be yes or no/, value);
      }
    } finally {
      cleanup(dir);
    }
  });

  for (const value of [undefined, 'no']) {
    it(`starts without a journal and CONTROL_LEDGER_NEW ${value ?? 'unset'}, says so, creates nothing and allows no reservation`, async () => {
      const dir = tempDir();
      const env: Record<string, string> = { CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' };
      if (value !== undefined) env['CONTROL_LEDGER_NEW'] = value;
      const started = await startMain(env);
      try {
        assert.match(started.out, /"event":"ledger_unusable","problem":"missing"/);
        assert.match(started.out, /"event":"listening".*"ledger":"missing"/);
        const r = await fetch(`http://127.0.0.1:${String(started.port)}/ledger/reserve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref: 'r', provider: 'anthropic', usd: 1 }) });
        assert.equal(r.status, 503);
        assert.equal(existsSync(path.join(dir, LEDGER_FILE)), false);
      } finally {
        started.child.kill('SIGTERM');
        cleanup(dir);
      }
    });
  }

  it('uses an existing journal when CONTROL_LEDGER_NEW is yes, and says the variable should go', async () => {
    const dir = tempDir();
    const whole = `${FIRST}{"op":"settle","ref":"s1","provider":"anthropic","at":"2026-12-04T10:00:00.000Z","nano":"5"}\n`;
    writeFileSync(path.join(dir, LEDGER_FILE), whole);
    const started = await startMain({ CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_LEDGER_NEW: 'yes', CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' });
    try {
      assert.match(started.out, /"event":"ledger_new_ignored"/);
      assert.doesNotMatch(started.out, /"event":"ledger_created"/);
      const r = await fetch(`http://127.0.0.1:${String(started.port)}/ledger`);
      const body = (await r.json()) as { providers: Record<string, { spent_usd: number }> };
      assert.equal(body.providers['anthropic']?.spent_usd, 0.000000005);
      assert.equal(readFileSync(path.join(dir, LEDGER_FILE), 'utf8'), whole);
    } finally {
      started.child.kill('SIGTERM');
      cleanup(dir);
    }
  });

  it('creates the journal when CONTROL_LEDGER_NEW is yes and there is none', async () => {
    const dir = tempDir();
    const started = await startMain({ CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_LEDGER_NEW: 'yes', CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' });
    try {
      assert.match(started.out, /"event":"ledger_created"/);
      assert.match(started.out, /"event":"listening".*"ledger":"ok"/);
      assert.match(readFileSync(path.join(dir, LEDGER_FILE), 'utf8'), /^\{"op":"created","at":"[0-9T:.Z-]+"\}\n$/);
    } finally {
      started.child.kill('SIGTERM');
      cleanup(dir);
    }
  });

  for (const value of ['yes', 'no']) {
    it(`takes an empty journal file for a lost history unless CONTROL_LEDGER_NEW is yes, here ${value}`, async () => {
      const dir = tempDir();
      writeFileSync(path.join(dir, LEDGER_FILE), '');
      const started = await startMain({ CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_LEDGER_NEW: value, CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' });
      try {
        const text = readFileSync(path.join(dir, LEDGER_FILE), 'utf8');
        if (value === 'yes') {
          assert.match(started.out, /"event":"ledger_created"/);
          assert.match(started.out, /"event":"listening".*"ledger":"ok"/);
          assert.match(text, /^\{"op":"created","at":"[0-9T:.Z-]+"\}\n$/);
        } else {
          assert.match(started.out, /"event":"ledger_unusable","problem":"unreadable"/);
          assert.match(started.out, /"event":"listening".*"ledger":"unreadable"/);
          assert.equal(text, '');
        }
      } finally {
        started.child.kill('SIGTERM');
        cleanup(dir);
      }
    });
  }

  it('drops a torn last line of the journal at start and logs it', async () => {
    const dir = tempDir();
    const whole = `${FIRST}{"op":"settle","ref":"s1","provider":"anthropic","nano":"5","at":"2026-12-04T10:00:00.000Z"}\n`;
    writeFileSync(path.join(dir, LEDGER_FILE), `${whole}{"op":"sett`);
    const port = await freePort();
    const child = spawn(process.execPath, [MAIN], {
      env: { PATH: process.env['PATH'] ?? '', CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_LEDGER_NEW: 'yes', CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1', CONTROL_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      let out = '';
      await new Promise<void>((resolve, reject) => {
        child.stdout.on('data', (d: Buffer) => {
          out += d.toString();
          if (out.includes('"event":"listening"')) resolve();
        });
        child.on('exit', () => reject(new Error(`exited: ${out}`)));
      });
      assert.match(out, /"event":"ledger_torn_line_dropped","bytes":11/);
      assert.match(out, /"event":"listening".*"ledger":"ok"/);
      assert.equal(readFileSync(path.join(dir, LEDGER_FILE), 'utf8'), whole);
    } finally {
      child.kill('SIGTERM');
      cleanup(dir);
    }
  });

  it('starts with a journal it cannot read, says so, and allows no reservation', async () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, LEDGER_FILE), 'garbage\n');
    const port = await freePort();
    const child = spawn(process.execPath, [MAIN], {
      env: { PATH: process.env['PATH'] ?? '', CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_BUDGET_PATH: FIXTURE_BUDGET_PATH, CONTROL_ROUTING_PATH: ROUTING_TABLE_PATH, CONTROL_LEDGER_NEW: 'yes', CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1', CONTROL_PORT: String(port) },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      let out = '';
      await new Promise<void>((resolve, reject) => {
        child.stdout.on('data', (d: Buffer) => {
          out += d.toString();
          if (out.includes('"event":"listening"')) resolve();
        });
        child.on('exit', () => reject(new Error(`exited: ${out}`)));
      });
      assert.match(out, /"event":"ledger_unusable","problem":"unreadable"/);
      assert.match(out, /"event":"listening".*"ledger":"unreadable"/);
      const r = await fetch(`http://127.0.0.1:${String(port)}/ledger/reserve`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ref: 'r', provider: 'anthropic', usd: 1 }) });
      assert.equal(r.status, 503);
      assert.equal(readFileSync(path.join(dir, LEDGER_FILE), 'utf8'), 'garbage\n');
    } finally {
      child.kill('SIGTERM');
      cleanup(dir);
    }
  });
});

describe('the bind address', () => {
  it('refuses unspecified addresses and names that are not one local address', () => {
    assert.equal(bindAddressProblem('10.0.0.2'), undefined);
    assert.ok(bindAddressProblem('0.0.0.0'));
    assert.ok(bindAddressProblem('::'));
    assert.ok(bindAddressProblem('::ffff:0:0'));
    assert.deepEqual(chooseBindAddress(['10.0.0.2', '8.8.8.8'], ['127.0.0.1', '10.0.0.2']), { address: '10.0.0.2' });
    assert.ok('problem' in chooseBindAddress(['8.8.8.8'], ['10.0.0.2']));
    assert.ok('problem' in chooseBindAddress(['10.0.0.2', '10.0.0.3'], ['10.0.0.2', '10.0.0.3']));
  });
});
