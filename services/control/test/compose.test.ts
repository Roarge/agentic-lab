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

  it('sets the limit on runs at once, 2 unless the environment says otherwise, and below the limit of the runner', () => {
    const env = control['environment'] as Record<string, string>;
    assert.equal(env['CONTROL_RUNS_AT_ONCE'], '${CONTROL_RUNS_AT_ONCE:-2}');
    const runner = (compose.services['runner'] ?? {})['environment'] as Record<string, string>;
    const defaultOf = (value: string | undefined, name: string): number => {
      const m = new RegExp(`^\\$\\{${name}:-([0-9]+)\\}$`).exec(value ?? '');
      assert.ok(m?.[1] !== undefined, `${name} has a default in compose.yaml`);
      return Number(m[1]);
    };
    const slots = defaultOf(env['CONTROL_RUNS_AT_ONCE'], 'CONTROL_RUNS_AT_ONCE');
    const runs = defaultOf(runner['RUNNER_MAX_CONCURRENT_RUNS'], 'RUNNER_MAX_CONCURRENT_RUNS');
    assert.equal(slots, 2);
    // An execution that holds a slot runs one run at a time, writer then reviewer, so a run under a slot never waits
    // in the runner's queue while it holds its reservation. The workflow takes slots (the second part of GitHub issue
    // 174), and the runner has one place more than the slots, as room for a probe or a recording, which take no slot.
    assert.ok(runs >= slots + 1, `RUNNER_MAX_CONCURRENT_RUNS ${String(runs)} is not above CONTROL_RUNS_AT_ONCE ${String(slots)}`);
  });

  it('gives the runner a verify slot for every run slot and one more, so that no execution\'s check waits for another\'s (D-160)', () => {
    // On 11 December 2026 two executions under two slots shared one verify slot. The check of one planning waited for the
    // other's suite and gave up its type check after 90 seconds (Run log row 837), and the other's recheck waited past the
    // 780 seconds n8n gives it (row 838). Each execution runs its checks one after the other, so one verify slot for each
    // run slot means none waits, and the place above is for a check whose execution gave up on it and that still runs.
    const env = control['environment'] as Record<string, string>;
    const runner = (compose.services['runner'] ?? {})['environment'] as Record<string, string>;
    const defaultOf = (value: string | undefined, name: string): number => {
      const m = new RegExp(`^\\$\\{${name}:-([0-9]+)\\}$`).exec(value ?? '');
      assert.ok(m?.[1] !== undefined, `${name} has a default in compose.yaml`);
      return Number(m[1]);
    };
    const slots = defaultOf(env['CONTROL_RUNS_AT_ONCE'], 'CONTROL_RUNS_AT_ONCE');
    const verify = defaultOf(runner['RUNNER_MAX_CONCURRENT_VERIFY'], 'RUNNER_MAX_CONCURRENT_VERIFY');
    assert.ok(verify >= slots + 1, `RUNNER_MAX_CONCURRENT_VERIFY ${String(verify)} is not above CONTROL_RUNS_AT_ONCE ${String(slots)}`);
  });
});
