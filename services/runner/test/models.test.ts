// The table of models baked into the runner image: its check against the
// map of upstream hosts to providers, which decides whether the runner
// starts, and the prices a run is armed with.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadConfig } from '../src/config.js';
import { armPrices, ModelTable } from '../src/models.js';
import { DEFAULT_PROVIDERS, TEST_PRICES, tableJson, testTable } from './table.js';

const ENV = {
  RUNNER_BIND: '127.0.0.1',
  RUNNER_DATA_DIR: '/data',
  RUNNER_DATA_VOLUME: 'unused',
  RUNNER_OUT_NETWORK: 'unused',
  RUNNER_HARNESS_IMAGE: 'unused',
  RUNNER_EGRESS_IMAGE: 'unused',
  RUNNER_NPM_IMAGE: 'unused',
};

/** A file of the repository, found upwards from the compiled test, as in the image's test stage. */
function rootFile(name: string): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8');
    dir = path.dirname(dir);
  }
  throw new Error(`${name} not found`);
}

const providersOf = (env: Record<string, string>): ReadonlyMap<string, string> => loadConfig({ ...ENV, ...env }).upstreamProviders;

describe('the host map against the model table, when the runner starts', () => {
  it('refuses to start when the map bills a host to another provider than the table does', () => {
    // The two providers swapped, which loadConfig alone takes.
    const swapped = providersOf({ RUNNER_UPSTREAM_PROVIDERS: 'api.anthropic.com=fireworks,api.fireworks.ai=anthropic' });
    assert.throws(() => testTable(tableJson(), swapped), /RUNNER_UPSTREAM_PROVIDERS bills api\.anthropic\.com to fireworks, and the runner's model table bills it to anthropic/);
    const one = providersOf({ RUNNER_UPSTREAM_PROVIDERS: 'api.anthropic.com=anthropic,api.fireworks.ai=lab' });
    assert.throws(() => testTable(tableJson(), one), /bills api\.fireworks\.ai to lab/);
  });

  it('refuses to start when the map names a host that no model in the table is served from', () => {
    const extra = providersOf({ RUNNER_ALLOWED_UPSTREAM_HOSTS: 'api.anthropic.com,api.example.com', RUNNER_UPSTREAM_PROVIDERS: 'api.anthropic.com=anthropic,api.example.com=anthropic' });
    assert.throws(() => testTable(tableJson(), extra), /names api\.example\.com, and no model in the runner's model table is served from it/);
    // A port makes it another host, as it does for the allowed hosts.
    const port = providersOf({ RUNNER_ALLOWED_UPSTREAM_HOSTS: 'api.anthropic.com:8443', RUNNER_UPSTREAM_PROVIDERS: 'api.anthropic.com:8443=anthropic' });
    assert.throws(() => testTable(tableJson(), port), /names api\.anthropic\.com:8443/);
  });

  it('starts with a map that agrees, also one that allows fewer hosts than the table has', () => {
    assert.ok(testTable(tableJson(), DEFAULT_PROVIDERS) instanceof ModelTable);
    assert.ok(testTable(tableJson(), providersOf({ RUNNER_ALLOWED_UPSTREAM_HOSTS: 'api.anthropic.com', RUNNER_UPSTREAM_PROVIDERS: 'api.anthropic.com=anthropic' })) instanceof ModelTable);
    // Upper-case letters in the map are read as the lower-case host.
    assert.ok(testTable(tableJson(), providersOf({ RUNNER_UPSTREAM_PROVIDERS: 'API.ANTHROPIC.COM=anthropic,api.fireworks.ai=fireworks' })) instanceof ModelTable);
  });

  it('refuses to start on a table that is not in the generated form', () => {
    const cases: [string, (json: ReturnType<typeof tableJson>) => unknown, RegExp][] = [
      ['no models', () => ({}), /has no models/],
      ['no model at all', () => ({ models: {} }), /from 1 to 200 models/],
      ['a negative price', (j) => ((j.models['kimi-k3'] as { prices: Record<string, number> }).prices['input'] = -1, j), /prices\.input must be a number above 0/],
      ['a negative cache price', (j) => ((j.models['kimi-k3'] as { prices: Record<string, number> }).prices['cache_read'] = -1, j), /prices\.cache_read must be a number from 0/],
      ['a price as text', (j) => ((j.models['kimi-k3'] as { prices: Record<string, unknown> }).prices['output'] = '5', j), /prices\.output must be a number/],
      ['a price missing', (j) => (delete (j.models['kimi-k3'] as { prices: Record<string, unknown> }).prices['cache_write_1h'], j), /prices\.cache_write_1h/],
      ['a long prompt without a threshold', (j) => ((j.models['kimi-k3'] as Record<string, unknown>)['long_prompt'] = { ...TEST_PRICES }, j), /long_prompt\.threshold_tokens/],
      ['an upstream over http', (j) => ((j.models['kimi-k3'] as Record<string, unknown>)['upstream'] = 'http://api.fireworks.ai/inference', j), /upstream must be an https URL/],
      ['no provider', (j) => (delete (j.models['kimi-k3'] as Record<string, unknown>)['provider'], j), /provider is not a provider name/],
      ['no api_model', (j) => (delete (j.models['kimi-k3'] as Record<string, unknown>)['api_model'], j), /api_model is not a model id/],
      ['one api_model twice', (j) => ((j.models['kimi-k3'] as Record<string, unknown>)['api_model'] = 'claude-haiku-5-5', j), /two models the api_model claude-haiku-5-5/],
      ['one host billed to two providers', (j) => ((j.models['kimi-k3'] as Record<string, unknown>)['upstream'] = 'https://api.anthropic.com', j), /bills api\.anthropic\.com to both anthropic and fireworks/],
    ];
    for (const [name, change, expected] of cases) assert.throws(() => testTable(change(tableJson())), expected, name);
    assert.throws(() => ModelTable.read('/nonexistent/loop-config.json', DEFAULT_PROVIDERS), /could not be read/);
  });

  it('refuses a table with an input or output price that is not above 0, as scripts/build-loop-config.py does', () => {
    const withPrice = (block: 'prices' | 'long_prompt', field: string, value: unknown): unknown => {
      const j = tableJson();
      const kimi = j.models['kimi-k3'] as Record<string, unknown>;
      if (block === 'long_prompt') kimi['long_prompt'] = { ...TEST_PRICES, threshold_tokens: 200_000, [field]: value };
      else kimi['prices'] = { ...TEST_PRICES, [field]: value };
      return j;
    };
    for (const block of ['prices', 'long_prompt'] as const) {
      for (const field of ['input', 'output']) {
        for (const value of [0, -0, -1, Number.POSITIVE_INFINITY, Number.NaN, null, '1']) {
          assert.throws(() => testTable(withPrice(block, field, value)), new RegExp(`${block}\\.${field} must be a number above 0 and at most 1000000$`), `${block} ${field} ${String(value)}`);
        }
      }
      // A cache price may be 0, and must still be a finite number of zero or more.
      for (const field of ['cache_read', 'cache_write_5m', 'cache_write_1h']) {
        assert.ok(testTable(withPrice(block, field, 0)) instanceof ModelTable, `${block} ${field} 0`);
        for (const value of [-1, Number.POSITIVE_INFINITY, Number.NaN, null]) {
          assert.throws(() => testTable(withPrice(block, field, value)), new RegExp(`${block}\\.${field} must be a number from 0 to 1000000$`), `${block} ${field} ${String(value)}`);
        }
      }
    }
    // The file itself can hold no infinity or NaN, since JSON has neither, and json.dumps writes them as words JSON.parse refuses.
    assert.throws(() => JSON.parse('{"input": Infinity}') as unknown, SyntaxError);
    assert.throws(() => JSON.parse('{"input": NaN}') as unknown, SyntaxError);
  });

  it('agrees with the generated table in the repository, and the defaults of compose.yaml and config.ts', () => {
    const json = JSON.parse(rootFile('config/generated/loop-config.json')) as { models: Record<string, { api_model: string; upstream: string; provider: string }> };
    const compose = rootFile('compose.yaml');
    const env = (name: string): string => {
      const m = new RegExp(`${name}: \\$\\{${name}:-([^}]*)\\}`).exec(compose);
      assert.ok(m?.[1] !== undefined, name);
      return m[1];
    };
    const fromCompose = providersOf({ RUNNER_ALLOWED_UPSTREAM_HOSTS: env('RUNNER_ALLOWED_UPSTREAM_HOSTS'), RUNNER_UPSTREAM_PROVIDERS: env('RUNNER_UPSTREAM_PROVIDERS') });
    const table = ModelTable.parse(json, fromCompose);
    ModelTable.parse(json, providersOf({}));
    // A run names a model by its api_model, which is what the workflow sends as `model`, at the host of its upstream.
    for (const [id, m] of Object.entries(json.models)) {
      const found = table.modelFor({ model: m.api_model, upstream_host: new URL(m.upstream).host });
      assert.equal(found?.id, id);
      assert.equal(found?.provider, m.provider);
    }
  });
});

describe('the prices a run is armed with', () => {
  const table = testTable({
    models: {
      ...tableJson().models,
      long: { provider: 'anthropic', upstream: 'https://api.anthropic.com', api_model: 'long-model', prices: { input: 1, output: 5, cache_read: 0.1, cache_write_5m: 1.25, cache_write_1h: 2 }, long_prompt: { threshold_tokens: 200_000, input: 2, output: 7.5, cache_read: 0.2, cache_write_5m: 2.5, cache_write_1h: 4 } },
    },
  });
  const model = (name: string, host = 'api.anthropic.com') => {
    const m = table.modelFor({ model: name, upstream_host: host });
    assert.ok(m !== undefined, name);
    return m;
  };
  const ZERO = { input: 0, output: 0, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 };

  it('takes the larger of the request\'s figure and the table\'s for each price, so prices of 0 do not lower the count', () => {
    assert.deepEqual(armPrices({ prices: ZERO }, model('claude-haiku-5-5')), { prices: TEST_PRICES });
    assert.deepEqual(armPrices({ prices: { input: 0, output: 50, cache_read: 0.1, cache_write_5m: 0, cache_write_1h: 9 } }, model('claude-haiku-5-5')), {
      prices: { input: 1, output: 50, cache_read: 0.1, cache_write_5m: 1.25, cache_write_1h: 9 },
    });
  });

  it('keeps the table\'s long-prompt prices when the request leaves them out or names lower ones', () => {
    const long = { threshold_tokens: 200_000, input: 2, output: 7.5, cache_read: 0.2, cache_write_5m: 2.5, cache_write_1h: 4 };
    assert.deepEqual(armPrices({ prices: ZERO }, model('long-model')), { prices: TEST_PRICES, long_prompt: long });
    // A later threshold and lower figures in the request change nothing.
    assert.deepEqual(armPrices({ prices: ZERO, long_prompt: { ...ZERO, threshold_tokens: 900_000 } }, model('long-model')), { prices: TEST_PRICES, long_prompt: long });
  });

  it('applies a long-prompt set from the lower threshold, at no less than any figure either side charges for the field', () => {
    // The request's long prompt starts earlier, and its base output is above the table's long-prompt output.
    const req = { prices: { ...TEST_PRICES, output: 10 }, long_prompt: { threshold_tokens: 100_000, input: 3, output: 6, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 } };
    assert.deepEqual(armPrices(req, model('long-model')), {
      prices: { ...TEST_PRICES, output: 10 },
      long_prompt: { threshold_tokens: 100_000, input: 3, output: 10, cache_read: 0.2, cache_write_5m: 2.5, cache_write_1h: 4 },
    });
    // A long-prompt set from the request alone is kept, raised to the base figures.
    assert.deepEqual(armPrices({ prices: ZERO, long_prompt: { ...ZERO, input: 4, threshold_tokens: 50_000 } }, model('claude-haiku-5-5')), {
      prices: TEST_PRICES,
      long_prompt: { ...TEST_PRICES, input: 4, threshold_tokens: 50_000 },
    });
  });

  it('finds a model by the id a request carries, at the request\'s upstream host only', () => {
    assert.equal(table.modelFor({ model: 'accounts/fireworks/models/kimi-k3', upstream_host: 'api.fireworks.ai' })?.id, 'kimi-k3');
    // The table's own key is not what a request carries.
    assert.equal(table.modelFor({ model: 'kimi-k3', upstream_host: 'api.fireworks.ai' }), undefined);
    assert.equal(table.modelFor({ model: 'accounts/fireworks/models/kimi-k3', upstream_host: 'api.anthropic.com' }), undefined);
    assert.equal(table.modelFor({ model: 'claude-opus-5-5', upstream_host: 'api.anthropic.com' }), undefined);
  });
});
