import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { inspect } from 'node:util';

import { parseArm, type ArmOptions } from '../src/arm.js';
import { adminBindProblem } from '../src/bind.js';
import { REAL_KEY } from './helpers.js';

const OPTIONS: ArmOptions = {
  allowedUpstreamHosts: new Set(['api.anthropic.com', 'api.fireworks.ai']),
  allowInsecureUpstream: false,
};

// Published prices for Claude Opus 5.5 and Claude Haiku 5.5 on 3 December 2026.
const PRICES = { input: 4, output: 20, cache_read: 0.2, cache_write_5m: 5, cache_write_1h: 8 };
const HAIKU = {
  input: 0.1,
  output: 0.5,
  cache_read: 0.01,
  cache_write_5m: 0.125,
  cache_write_1h: 0.2,
  long_prompt: { threshold_tokens: 100000, input: 0.5, output: 2.5, cache_read: 0.05, cache_write_5m: 0.625, cache_write_1h: 1 },
};

function valid(): Record<string, unknown> {
  return {
    upstream: 'https://api.anthropic.com',
    auth_header: 'x-api-key',
    key: REAL_KEY,
    models: { 'claude-opus-5-5': { ...PRICES } },
    caps: { cost_usd: 2.5, requests: 200, max_in_flight: 4 },
    allowed_betas: [],
  };
}

function errorsFor(body: unknown, options: ArmOptions = OPTIONS): string[] {
  const result = parseArm(body, options);
  assert.equal(result.ok, false, 'expected the arm body to be refused');
  if (result.ok) return [];
  for (const message of result.errors) assert.ok(!message.includes(REAL_KEY), 'an error repeated the key');
  return result.errors;
}

describe('arm validation', () => {
  it('accepts a complete body and applies defaults', () => {
    const result = parseArm(valid(), OPTIONS);
    assert.ok(result.ok);
    const c = result.config;
    assert.equal(c.upstream.host, 'api.anthropic.com');
    assert.equal(c.upstream.port, 443);
    assert.equal(c.upstream.pathPrefix, '');
    assert.equal(c.key.reveal(), REAL_KEY);
    assert.equal(JSON.stringify(c.key), '"[redacted]"');
    assert.equal(String(c.key), '[redacted]');
    assert.equal(inspect(c, { depth: 10 }).includes(REAL_KEY), false);
    assert.deepEqual([...c.allowedPaths], ['/v1/messages', '/v1/messages/count_tokens']);
    assert.equal(c.costCapMicro, 2_500_000n);
    assert.equal(c.requestCap, 200);
    assert.equal(c.maxInFlight, 4);
    assert.equal(c.models.get('claude-opus-5-5')?.base.cache_read, 200_000n);
    assert.equal(c.models.get('claude-opus-5-5')?.longPrompt, undefined);
  });

  it('accepts a Fireworks upstream with a path prefix and bearer auth', () => {
    const result = parseArm(
      {
        ...valid(),
        upstream: 'https://api.fireworks.ai/inference/',
        auth_header: 'bearer',
        allowed_paths: ['/v1/messages'],
        models: { 'accounts/fireworks/models/example-open-model': { ...PRICES } },
        caps: { cost_usd: 1, requests: 50, max_in_flight: 16 },
        upstream_timeout_ms: 120000,
        max_request_bytes: 1048576,
      },
      OPTIONS,
    );
    assert.ok(result.ok);
    assert.equal(result.config.upstream.pathPrefix, '/inference');
    assert.equal(result.config.auth, 'bearer');
    assert.equal(result.config.requestCap, 50);
  });

  it('accepts a long prompt price set and reads its threshold', () => {
    const result = parseArm({ ...valid(), models: { 'claude-haiku-5-5': HAIKU } }, OPTIONS);
    assert.ok(result.ok);
    const pricing = result.config.models.get('claude-haiku-5-5');
    assert.equal(pricing?.longPrompt?.thresholdTokens, 100000);
    assert.equal(pricing.longPrompt.prices.output, 2_500_000n);
    assert.equal(pricing.base.cache_read, 10_000n);
  });

  it('refuses a long prompt price set that is incomplete or has unknown fields', () => {
    const { long_prompt: longPrompt, ...base } = HAIKU;
    errorsFor({ ...valid(), models: { m: { ...base, long_prompt: { ...longPrompt, threshold_tokens: 0 } } } });
    errorsFor({ ...valid(), models: { m: { ...base, long_prompt: { ...longPrompt, threshold_tokens: undefined } } } });
    errorsFor({ ...valid(), models: { m: { ...base, long_prompt: { ...longPrompt, output: undefined } } } });
    errorsFor({ ...valid(), models: { m: { ...base, long_prompt: { ...longPrompt, extra: 1 } } } });
    errorsFor({ ...valid(), models: { m: { ...base, long_prompt: 5 } } });
    errorsFor({ ...valid(), models: { m: { ...PRICES, web_search_per_1000: 10 } } });
  });

  it('refuses unknown fields at every level', () => {
    assert.ok(errorsFor({ ...valid(), extra: 1 }).some((e) => e.includes('unknown')));
    assert.ok(errorsFor({ ...valid(), caps: { cost_usd: 1, tokens: 5 } }).some((e) => e.includes('unknown')));
    assert.ok(
      errorsFor({ ...valid(), models: { m: { ...PRICES, cache_write: 3 } } }).some((e) => e.includes('unknown')),
    );
  });

  it('refuses plain http unless the factory option allows it', () => {
    errorsFor({ ...valid(), upstream: 'http://api.anthropic.com' });
    const result = parseArm({ ...valid(), upstream: 'http://api.anthropic.com' }, { ...OPTIONS, allowInsecureUpstream: true });
    assert.ok(result.ok);
  });

  it('refuses upstreams that are not allowed or carry more than a host and a path', () => {
    for (const upstream of [
      'https://example.com',
      'https://api.anthropic.com.example.com',
      'https://api.anthropic.com:8443',
      'https://user:pw@api.anthropic.com',
      'https://api.anthropic.com/?x=1',
      'https://api.anthropic.com/#x',
      'https://api.anthropic.com/a/../b',
      'https://api.anthropic.com/a%2e%2e/b',
      'https://api.anthropic.com/a b',
      'ftp://api.anthropic.com',
      'api.anthropic.com',
      'https://api.anthropic.com\\@evil.example',
      42,
    ]) {
      errorsFor({ ...valid(), upstream });
    }
  });

  it('refuses bad keys and auth forms', () => {
    errorsFor({ ...valid(), key: 'short' });
    errorsFor({ ...valid(), key: 'has a space in it' });
    errorsFor({ ...valid(), key: 'line\r\nbreak-in-the-key' });
    errorsFor({ ...valid(), key: undefined });
    errorsFor({ ...valid(), auth_header: 'authorization' });
  });

  it('refuses bad prices', () => {
    errorsFor({ ...valid(), models: {} });
    errorsFor({ ...valid(), models: { m: { ...PRICES, input: -1 } } });
    errorsFor({ ...valid(), models: { m: { ...PRICES, input: 0.1234567 } } });
    errorsFor({ ...valid(), models: { m: { ...PRICES, input: '4' } } });
    errorsFor({ ...valid(), models: { m: { input: 4, output: 20, cache_read: 0.4, cache_write_5m: 5 } } });
    errorsFor({ ...valid(), models: { 'bad id with spaces': PRICES } });
    errorsFor({ ...valid(), models: { __proto__x: PRICES } });
  });

  it('refuses bad caps, limits and paths', () => {
    errorsFor({ ...valid(), caps: { cost_usd: 0, requests: 1, max_in_flight: 1 } });
    errorsFor({ ...valid(), caps: {} });
    errorsFor({ ...valid(), caps: { cost_usd: 1, max_in_flight: 1 } });
    errorsFor({ ...valid(), caps: { cost_usd: 1, requests: 10 } });
    errorsFor({ ...valid(), caps: { cost_usd: 1, requests: 0, max_in_flight: 1 } });
    errorsFor({ ...valid(), caps: { cost_usd: 1, requests: 1.5, max_in_flight: 1 } });
    errorsFor({ ...valid(), caps: { cost_usd: 1, requests: 10, max_in_flight: 0 } });
    errorsFor({ ...valid(), caps: { cost_usd: 1, requests: 10, max_in_flight: 17 } });
    errorsFor({ ...valid(), upstream_timeout_ms: 10 });
    errorsFor({ ...valid(), max_request_bytes: 10 });
    errorsFor({ ...valid(), allowed_paths: [] });
    errorsFor({ ...valid(), allowed_paths: ['/v1/../v1/models'] });
    errorsFor({ ...valid(), allowed_paths: ['/v2/messages'] });
    errorsFor({ ...valid(), allowed_paths: ['/v1/messages', '/v1/messages'] });
    errorsFor({ ...valid(), allowed_paths: ['/v1/messages?x=1'] });
  });

  it('requires allowed_betas, which may be empty, and reads its names', () => {
    const result = parseArm({ ...valid(), allowed_betas: ['interleaved-thinking-2025-05-14', 'context-1m-2025-08-07'] }, OPTIONS);
    assert.ok(result.ok);
    assert.deepEqual([...result.config.allowedBetas], ['interleaved-thinking-2025-05-14', 'context-1m-2025-08-07']);
    const empty = parseArm(valid(), OPTIONS);
    assert.ok(empty.ok);
    assert.equal(empty.config.allowedBetas.size, 0);
    const without = valid();
    delete without['allowed_betas'];
    errorsFor(without);
    errorsFor({ ...valid(), allowed_betas: 'a' });
    errorsFor({ ...valid(), allowed_betas: ['Upper-Case'] });
    errorsFor({ ...valid(), allowed_betas: ['a,b'] });
    errorsFor({ ...valid(), allowed_betas: ['a b'] });
    errorsFor({ ...valid(), allowed_betas: [''] });
    errorsFor({ ...valid(), allowed_betas: ['a', 'a'] });
    errorsFor({ ...valid(), allowed_betas: Array.from({ length: 65 }, (_, i) => `beta-${String(i)}`) });
  });

  it('reads the system blocks to drop and the structural token limit, with defaults', () => {
    const defaults = parseArm(valid(), OPTIONS);
    assert.ok(defaults.ok);
    assert.equal(defaults.config.dropSystemBlocks.size, 0);
    assert.equal(defaults.config.maxStructuralTokens, 250_000);
    assert.equal(defaults.config.maxRequestBytes, 16 * 1024 * 1024);
    const set = parseArm({ ...valid(), drop_system_blocks: ['  A line. ', 'B'], max_structural_tokens: 5000 }, OPTIONS);
    assert.ok(set.ok);
    assert.deepEqual([...set.config.dropSystemBlocks], ['A line.', 'B']);
    assert.equal(set.config.maxStructuralTokens, 5000);
    errorsFor({ ...valid(), drop_system_blocks: 'A' });
    errorsFor({ ...valid(), drop_system_blocks: [''] });
    errorsFor({ ...valid(), drop_system_blocks: ['   '] });
    errorsFor({ ...valid(), drop_system_blocks: [5] });
    errorsFor({ ...valid(), drop_system_blocks: ['x'.repeat(501)] });
    errorsFor({ ...valid(), drop_system_blocks: Array.from({ length: 17 }, (_, i) => `line ${String(i)}`) });
    errorsFor({ ...valid(), max_structural_tokens: 999 });
    errorsFor({ ...valid(), max_structural_tokens: 1.5 });
  });

  it('refuses a body that is not an object', () => {
    errorsFor(null);
    errorsFor([]);
    errorsFor('x');
  });
});

describe('admin bind address', () => {
  it('accepts one specific address', () => {
    for (const address of ['127.0.0.1', '172.18.0.3', '::1', 'fd00::5']) assert.equal(adminBindProblem(address), undefined, address);
  });

  it('refuses a missing value, a host name and every unspecified address', () => {
    for (const address of [undefined, '', 'localhost', '0.0.0.0', '::', '::0', '0:0:0:0:0:0:0:0', '::ffff:0.0.0.0', 'fe80::1%eth0']) {
      assert.notEqual(adminBindProblem(address), undefined, String(address));
    }
  });
});
