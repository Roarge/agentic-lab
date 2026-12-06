// The control service as compose.yaml runs it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { parse } from 'yaml';

import { ROOT } from './helpers.js';

const compose = parse(readFileSync(path.join(ROOT, 'compose.yaml'), 'utf8')) as {
  services: Record<string, Record<string, unknown>>;
  volumes: Record<string, unknown>;
};
const control = compose.services['control'] ?? {};

describe('control in compose.yaml', () => {
  it('publishes no port and joins the loop network only, under the alias control-api', () => {
    assert.equal(control['ports'], undefined);
    assert.deepEqual(control['networks'], { loop: { aliases: ['control-api'] } });
    assert.equal((control['environment'] as Record<string, string>)['CONTROL_BIND'], 'control-api');
  });

  it('runs read-only, without capabilities or new privileges', () => {
    assert.equal(control['read_only'], true);
    assert.deepEqual(control['cap_drop'], ['ALL']);
    assert.deepEqual(control['security_opt'], ['no-new-privileges']);
  });

  it('has limits on memory, processor and processes', () => {
    assert.equal(control['mem_limit'], '256m');
    assert.equal(control['cpus'], 1.0);
    assert.equal(control['pids_limit'], 64);
  });

  it('mounts its data directory and nothing else', () => {
    assert.deepEqual(control['volumes'], ['control_data:/data']);
    assert.ok('control_data' in compose.volumes);
    assert.equal((control['environment'] as Record<string, string>)['CONTROL_DATA_DIR'], '/data');
  });

  it('reads the budget from the loop configuration baked into the image', () => {
    const env = control['environment'] as Record<string, string>;
    assert.equal(env['CONTROL_BUDGET_PATH'], '/app/config/loop.yaml');
    // A missing journal is refused unless the person starting the service says otherwise.
    assert.equal(env['CONTROL_LEDGER_NEW'], '${CONTROL_LEDGER_NEW:-no}');
    const dockerfile = readFileSync(path.join(ROOT, 'services', 'control', 'Dockerfile'), 'utf8');
    const runtime = dockerfile.slice(dockerfile.indexOf('AS runtime'));
    assert.match(runtime, /^COPY config\/loop\.yaml \/app\/config\/$/m);
    assert.match(runtime, /CONTROL_BUDGET_PATH=\/app\/config\/loop\.yaml/);
    const ignore = readFileSync(path.join(ROOT, 'services', 'control', 'Dockerfile.dockerignore'), 'utf8');
    assert.match(ignore, /^!config\/loop\.yaml$/m);
  });

  it('reads the routing table baked into the image, which its test stage holds as well', () => {
    const env = control['environment'] as Record<string, string>;
    assert.equal(env['CONTROL_ROUTING_PATH'], '/app/config/generated/routing-table.json');
    const dockerfile = readFileSync(path.join(ROOT, 'services', 'control', 'Dockerfile'), 'utf8');
    const runtime = dockerfile.slice(dockerfile.indexOf('AS runtime'));
    assert.match(runtime, /^COPY config\/generated\/routing-table\.json \/app\/config\/generated\/$/m);
    assert.match(runtime, /CONTROL_ROUTING_PATH=\/app\/config\/generated\/routing-table\.json/);
    const testStage = dockerfile.slice(dockerfile.indexOf('AS test'), dockerfile.indexOf('AS prod-deps'));
    assert.match(testStage, /^COPY config\/generated\/routing-table\.json config\/generated\/$/m);
    const ignore = readFileSync(path.join(ROOT, 'services', 'control', 'Dockerfile.dockerignore'), 'utf8');
    assert.match(ignore, /^!config\/generated\/routing-table\.json$/m);
  });

  it('reads the policy and schemas baked into the image, and has a health check', () => {
    const env = control['environment'] as Record<string, string>;
    assert.equal(env['CONTROL_POLICY_PATH'], '/app/policy/policy.yaml');
    assert.equal(env['CONTROL_SCHEMA_DIR'], '/app/schemas');
    assert.ok(control['healthcheck']);
    assert.ok(!JSON.stringify(control).toLowerCase().includes('docker.sock'));
  });
});
