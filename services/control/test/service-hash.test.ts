import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { serviceSha256, serviceShaFor } from '../src/service-hash.js';
import { call, cleanup, issue, SCHEMA_DIR, SERVICE_SHA, startControl, tempDir, type Running } from './helpers.js';

const HEX = /^[0-9a-f]{64}$/;

function tree(): { code: string; pkg: string; schemas: string[] } {
  const dir = tempDir();
  mkdirSync(path.join(dir, 'src', 'deep'), { recursive: true });
  writeFileSync(path.join(dir, 'src', 'decisions.js'), 'export const a = 1;\n');
  writeFileSync(path.join(dir, 'src', 'deep', 'policy.js'), 'export const b = 2;\n');
  writeFileSync(path.join(dir, 'package.json'), '{"dependencies":{"ajv":"8.20.0"}}\n');
  writeFileSync(path.join(dir, 'gate-verdict.schema.json'), '{"maxLength":300}\n');
  return { code: path.join(dir, 'src'), pkg: path.join(dir, 'package.json'), schemas: [path.join(dir, 'gate-verdict.schema.json')] };
}

describe('the hash of what decides', () => {
  it('is a SHA-256 that stays the same for the same files', () => {
    const t = tree();
    const a = serviceSha256(t.code, t.pkg, t.schemas);
    assert.match(a, HEX);
    assert.equal(serviceSha256(t.code, t.pkg, t.schemas), a);
    cleanup(path.dirname(t.code));
  });

  it('changes with any byte of the compiled code, a file added, the package file or a schema', () => {
    const t = tree();
    const a = serviceSha256(t.code, t.pkg, t.schemas);
    const changes: [string, () => void][] = [
      ['code', () => writeFileSync(path.join(t.code, 'deep', 'policy.js'), 'export const b = 3;\n')],
      ['a new file', () => writeFileSync(path.join(t.code, 'extra.js'), '\n')],
      ['package.json', () => writeFileSync(t.pkg, '{"dependencies":{"ajv":"8.21.0"}}\n')],
      ['a schema', () => writeFileSync(t.schemas[0] ?? '', '{"maxLength":120}\n')],
    ];
    const seen = new Set([a]);
    for (const [label, change] of changes) {
      change();
      const next = serviceSha256(t.code, t.pkg, t.schemas);
      assert.ok(!seen.has(next), label);
      seen.add(next);
    }
    cleanup(path.dirname(t.code));
  });

  it('tells a file moved from one name to another', () => {
    const t = tree();
    const a = serviceSha256(t.code, t.pkg, t.schemas);
    const moved = readFileSync(path.join(t.code, 'deep', 'policy.js'));
    writeFileSync(path.join(t.code, 'deep', 'policy.js'), readFileSync(path.join(t.code, 'decisions.js')));
    writeFileSync(path.join(t.code, 'decisions.js'), moved);
    assert.notEqual(serviceSha256(t.code, t.pkg, t.schemas), a);
    cleanup(path.dirname(t.code));
  });

  it('covers the schemas the service reads, so a tighter gate verdict schema gives another hash', () => {
    const codeDir = path.resolve(import.meta.dirname, '../src');
    const a = serviceShaFor(codeDir, SCHEMA_DIR);
    assert.match(a, HEX);
    const dir = tempDir();
    cpSync(SCHEMA_DIR, dir, { recursive: true });
    const file = path.join(dir, 'gate-verdict.schema.json');
    const schema = JSON.parse(readFileSync(file, 'utf8')) as { properties: { reason: { maxLength: number } } };
    schema.properties.reason.maxLength = 120;
    writeFileSync(file, JSON.stringify(schema, null, 2));
    assert.notEqual(serviceShaFor(codeDir, dir), a);
    writeFileSync(path.join(dir, 'not-read.schema.json'), '{}');
    assert.equal(serviceShaFor(codeDir, SCHEMA_DIR), a);
    cleanup(dir);
  });

  it('refuses a code directory without files', () => {
    const dir = tempDir();
    assert.throws(() => serviceSha256(dir, path.join(dir, 'package.json'), []));
    cleanup(dir);
  });
});

describe('the answers of the gate', () => {
  let c: Running;
  before(async () => {
    c = await startControl();
  });
  after(async () => {
    await c.close();
    cleanup(c.dataDir);
  });

  it('carry the hash of what decides, from /gate/rules, /gate/combine and /healthz', async () => {
    assert.match(SERVICE_SHA, HEX);
    const rules = await call(`${c.url}/gate/rules`, 'POST', issue({}));
    assert.equal(rules.body['service_sha256'], SERVICE_SHA);
    const combined = await call(`${c.url}/gate/combine`, 'POST', { issue: issue({}), classifier_output: '{"outcome":"allow","concerns":[],"reason":"fine"}', classifier_refused: false });
    assert.equal(combined.status, 200);
    assert.equal(combined.body['service_sha256'], SERVICE_SHA);
    const health = await call(`${c.url}/healthz`, 'GET');
    assert.equal(health.body['service_sha256'], SERVICE_SHA);
  });
});
