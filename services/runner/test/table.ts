// A model table in the form of config/generated/loop-config.json, for tests
// that make a Runner. It agrees with the default map of upstream hosts to
// providers, and its prices are those of the tests' run requests, so a run
// is armed with the request's prices unless a test says otherwise.

import { ModelTable } from '../src/models.js';

export const TEST_PRICES = { input: 1, output: 5, cache_read: 0.1, cache_write_5m: 1.25, cache_write_1h: 2 };

export function tableJson(): { models: Record<string, Record<string, unknown>> } {
  return {
    models: {
      'claude-haiku-5-5': { provider: 'anthropic', upstream: 'https://api.anthropic.com', api_model: 'claude-haiku-5-5', prices: { ...TEST_PRICES } },
      'kimi-k3': { provider: 'fireworks', upstream: 'https://api.fireworks.ai/inference', api_model: 'accounts/fireworks/models/kimi-k3', prices: { ...TEST_PRICES } },
    },
  };
}

export const DEFAULT_PROVIDERS: ReadonlyMap<string, string> = new Map([
  ['api.anthropic.com', 'anthropic'],
  ['api.fireworks.ai', 'fireworks'],
]);

export function testTable(json: unknown = tableJson(), providers: ReadonlyMap<string, string> = DEFAULT_PROVIDERS): ModelTable {
  return ModelTable.parse(json, providers);
}
