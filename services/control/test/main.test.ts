// The entry point as a process: it refuses to start on a bad policy or bad
// configuration, and answers once it has started.

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';

import { bindAddressProblem, chooseBindAddress } from '../src/bind.js';
import { cleanup, FIXTURE_POLICY_PATH, SCHEMA_DIR, tempDir } from './helpers.js';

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

function policyDir(text: string): string {
  const dir = tempDir();
  writeFileSync(path.join(dir, 'policy.yaml'), text);
  return dir;
}

describe('starting the service', () => {
  it('refuses to start on a policy that does not match its schema', async () => {
    const dir = policyDir(readFileSync(FIXTURE_POLICY_PATH, 'utf8').replace('outcome: refuse', 'outcome: perhaps'));
    try {
      const r = await runMain({ CONTROL_POLICY_PATH: path.join(dir, 'policy.yaml'), CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' });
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
      const base = { CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1' };
      assert.match((await runMain({ ...base, CONTROL_POLICY_PATH: '' })).output, /CONTROL_POLICY_PATH must be set/);
      assert.match((await runMain({ ...base, CONTROL_BIND: '0.0.0.0' })).output, /unspecified address/);
      assert.match((await runMain({ ...base, CONTROL_DATA_DIR: path.join(dir, 'missing') })).output, /CONTROL_DATA_DIR is not a writable directory/);
      assert.match((await runMain({ ...base, CONTROL_SCHEMA_DIR: dir })).output, /policy schema cannot be read/);
    } finally {
      cleanup(dir);
    }
  });

  it('starts on a valid policy and answers with its hash', async () => {
    const dir = tempDir();
    const port = await freePort();
    const child = spawn(process.execPath, [MAIN], {
      env: { PATH: process.env['PATH'] ?? '', CONTROL_POLICY_PATH: FIXTURE_POLICY_PATH, CONTROL_SCHEMA_DIR: SCHEMA_DIR, CONTROL_DATA_DIR: dir, CONTROL_BIND: '127.0.0.1', CONTROL_PORT: String(port) },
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
