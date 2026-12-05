// A valid value for each schema, shared by the tests: the three model
// decisions and the router's answer.

import type { SchemaName } from '../src/schemas.js';

export const VALID: Record<SchemaName, Record<string, unknown>> = {
  gate_verdict: { outcome: 'allow', concerns: [], reason: 'A plain request for a new operation.' },
  plan: {
    issue_key: 'ROA-12',
    difficulty: 'medium',
    difficulty_reason: 'Two operations and a store, with recorded responses to match.',
    criteria: [
      { criterion: '1', tests: [{ file: 'test/acceptance/ROA-12/store.feature', name: 'The store records body, status and timing' }] },
      { criterion: '2', tests: [{ file: 'test/acceptance/ROA-12/store.test.mts', name: 'keeps one store per node' }] },
    ],
    files_to_change: ['nodes/MetNo/store.ts'],
    steps: ['Add the store module.', 'Call it from the Forecast operation.'],
  },
  route: { rule: 'no_choice', model: 'claude-haiku-5-5', effort: 'medium', provider: 'anthropic', cost_cap_usd: 1, passed_over: [], table: '566-ea0e4eddeb5b' },
  review_verdict: {
    outcome: 'fail',
    next_attempt: 'same_author',
    findings: [
      { severity: 'blocking', rests_on: { kind: 'acceptance_criterion', criterion: '1' }, message: 'The entry has no receipt time.' },
      { severity: 'comment', path: 'nodes/MetNo/store.ts', line: 12, message: 'This name could be clearer.' },
    ],
  },
};
