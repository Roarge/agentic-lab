import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { SCHEMA_FILES, type SchemaName } from '../src/schemas.js';
import { VALID } from './valid.js';
import { POLICY_SCHEMA_PATH, SCHEMA_DIR, schemas } from './helpers.js';

const INVALID: Record<SchemaName, Record<string, unknown>[]> = {
  gate_verdict: [
    { outcome: 'maybe', concerns: [], reason: 'x' },
    { outcome: 'person', concerns: ['made_up'], reason: 'x' },
    { outcome: 'person', concerns: ['licence', 'licence'], reason: 'x' },
    { outcome: 'person', concerns: [], reason: 'x'.repeat(301) },
    { outcome: 'person', concerns: [] },
  ],
  plan: [
    { ...VALID.plan, difficulty: 'trivial' },
    { ...VALID.plan, difficulty_reason: undefined },
    { ...VALID.plan, criteria: [] },
    { ...VALID.plan, steps: [] },
    { ...VALID.plan, issue_key: 'roa-12' },
    { ...VALID.plan, criteria: [{ criterion: '1', tests: [] }] },
    { ...VALID.plan, criteria: [{ criterion: '1', tests: [{ file: 'test/acceptance/ROA-12/a.test.mts', name: 'a\nb' }] }] },
    { ...VALID.plan, files_to_change: ['/etc/passwd'] },
    { ...VALID.plan, hold: { kind: 'blocked', reason: 'x' } },
    { ...VALID.plan, hold: { kind: 'needs_answer' } },
    { ...VALID.plan, hold: { kind: 'too_complex', reason: 'x'.repeat(301) } },
    { ...VALID.plan, hold: { kind: 'too_complex', reason: 'x', model: 'x' } },
    { ...VALID.plan, hold: 'needs_answer' },
    { ...VALID.plan, hold: [] },
  ],
  route: [
    { ...VALID.route, rule: 'chosen' },
    { ...VALID.route, effort: 'extreme' },
    { ...VALID.route, model: 'Claude Haiku' },
    { ...VALID.route, provider: 'Anthropic' },
    { ...VALID.route, cost_cap_usd: 0 },
    { ...VALID.route, cost_cap_usd: '1' },
    { ...VALID.route, table: undefined },
    { ...VALID.route, table: 'latest' },
    { ...VALID.route, model: null },
    { ...VALID.route, cost_cap_usd: null },
    { ...VALID.route, rule: 'person' },
    { ...VALID.route, rule: 'budget', model: null, effort: null, provider: null },
    { ...VALID.route, passed_over: [{ model: 'qwen4-max', effort: 'medium', why: 'tired' }] },
    { ...VALID.route, passed_over: [{ model: 'qwen4-max', effort: 'medium' }] },
    { ...VALID.route, passed_over: Array.from({ length: 67 }, () => ({ model: 'qwen4-max', effort: 'medium', why: 'held_out' })) },
    { ...VALID.route, decided_by: 'router' },
  ],
  review_verdict: [
    { outcome: 'fail', findings: [] },
    { outcome: 'pass', next_attempt: 'same_author', findings: [] },
    { outcome: 'fail', next_attempt: 'someone_else', findings: [] },
    { outcome: 'pass', findings: [{ severity: 'major', message: 'x' }] },
    { outcome: 'pass', findings: [{ severity: 'blocking', rests_on: { kind: 'vibes' }, message: 'x' }] },
    { outcome: 'pass', findings: [{ severity: 'blocking', rests_on: { kind: 'test', file: 'a.test.mts' }, message: 'x' }] },
    { outcome: 'pass', findings: [{ severity: 'blocking', rests_on: { kind: 'policy_rule', rule: 'never-touch', extra: 1 }, message: 'x' }] },
    { outcome: 'pass', findings: [{ severity: 'comment', message: '' }] },
    { outcome: 'pass', findings: Array.from({ length: 51 }, () => ({ severity: 'comment', message: 'x' })) },
  ],
};

// Fields that could carry which model wrote or reviewed a change.
const IDENTITY_FIELDS = ['model', 'model_id', 'vendor', 'provider', 'author', 'reviewer', 'writer', 'pseudonym', 'notes', 'metadata'];

describe('every schema follows the house rules', () => {
  const files = [...Object.values(SCHEMA_FILES).map((f) => path.join(SCHEMA_DIR, f)), POLICY_SCHEMA_PATH];

  for (const file of files) {
    it(path.basename(file), () => {
      const schema = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      assert.equal(schema['$schema'], 'https://json-schema.org/draft/2020-12/schema');
      const problems: string[] = [];
      const walk = (node: unknown, at: string): void => {
        if (Array.isArray(node)) {
          node.forEach((n, i) => {
            walk(n, `${at}/${String(i)}`);
          });
          return;
        }
        if (typeof node !== 'object' || node === null) return;
        const s = node as Record<string, unknown>;
        // A union is closed when every branch is.
        const closedUnion = Array.isArray(s['oneOf']) && (s['oneOf'] as Record<string, unknown>[]).every((b) => b['additionalProperties'] === false);
        if (s['type'] === 'object' && s['additionalProperties'] !== false && !closedUnion) problems.push(`${at}: object without additionalProperties false`);
        if (s['type'] === 'string' && typeof s['maxLength'] !== 'number') problems.push(`${at}: string without maxLength`);
        if (s['type'] === 'array' && typeof s['maxItems'] !== 'number') problems.push(`${at}: array without maxItems`);
        if (s['additionalProperties'] !== undefined && s['additionalProperties'] !== false) problems.push(`${at}: open additionalProperties`);
        if ('patternProperties' in s || 'unevaluatedProperties' in s) problems.push(`${at}: open properties`);
        for (const [k, v] of Object.entries(s)) {
          // Inside "properties" the keys are field names, not keywords.
          if (k === 'properties' && typeof v === 'object' && v !== null) {
            for (const [field, sub] of Object.entries(v)) walk(sub, `${at}/properties/${field}`);
          } else {
            walk(v, `${at}/${k}`);
          }
        }
      };
      walk(schema, '');
      assert.deepEqual(problems, []);
    });
  }

  it('has a version in every $id', () => {
    assert.deepEqual(schemas.versions, { gate_verdict: '1', plan: '2', route: '2', review_verdict: '1' });
  });

  it('names no model or vendor field in a model decision, and no free-form object', () => {
    // The route is the router's own answer, not a model's, and names the model and its provider on purpose (D-082). It
    // is no input to a review.
    for (const f of Object.values(SCHEMA_FILES).filter((file) => file !== SCHEMA_FILES.route)) {
      const text = readFileSync(path.join(SCHEMA_DIR, f), 'utf8');
      for (const field of ['vendor', 'provider', 'author', 'reviewer', 'pseudonym', 'metadata']) {
        assert.ok(!text.includes(`"${field}"`), `${f} has ${field}`);
      }
    }
    const review = readFileSync(path.join(SCHEMA_DIR, SCHEMA_FILES.review_verdict), 'utf8');
    assert.ok(!/"[a-z_]*model[a-z_]*"\s*:/.test(review));
  });
});

for (const name of Object.keys(SCHEMA_FILES) as SchemaName[]) {
  describe(`the ${name} schema`, () => {
    it('accepts a valid value', () => {
      assert.deepEqual(schemas.validate(name, VALID[name]), []);
    });

    INVALID[name].forEach((value, i) => {
      it(`refuses invalid case ${String(i + 1)}`, () => {
        const v = JSON.parse(JSON.stringify(value)) as unknown;
        assert.ok(schemas.validate(name, v).length > 0);
      });
    });

    // The router's answer has a model and a provider of its own.
    for (const field of IDENTITY_FIELDS.filter((f) => !(name === 'route' && (f === 'model' || f === 'provider')))) {
      it(`refuses an extra field named ${field} at the top`, () => {
        const issues = schemas.validate(name, { ...VALID[name], [field]: 'claude-opus-5-5' });
        assert.ok(issues.some((e) => e.pointer === '/(field)' && e.rule === 'additionalProperties'));
        assert.ok(!JSON.stringify(issues).includes('claude'));
      });
    }

    it('never repeats a value in an error', () => {
      const marker = 'zq7marker-claude-opus';
      const issues = schemas.validate(name, { ...VALID[name], outcome: marker, model: marker, [`${marker}`]: marker, effort: marker, difficulty: marker });
      assert.ok(issues.length > 0);
      assert.ok(!JSON.stringify(issues).includes('zq7marker'));
    });
  });
}

describe('nested model fields', () => {
  it('refuses a model field inside a finding and inside rests_on', () => {
    const base = VALID.review_verdict;
    const findings = base['findings'] as Record<string, unknown>[];
    const withModel = { ...base, findings: [{ ...findings[0], model: 'x' }] };
    assert.ok(schemas.validate('review_verdict', withModel).some((e) => e.pointer === '/findings/0/(field)'));
    const inBasis = { ...base, findings: [{ ...findings[0], rests_on: { kind: 'acceptance_criterion', criterion: '1', model: 'x' } }] };
    assert.ok(schemas.validate('review_verdict', inBasis).length > 0);
  });
  it('accepts a plan with a hold of each of the two kinds, and no other kind', () => {
    const schema = JSON.parse(readFileSync(path.join(SCHEMA_DIR, SCHEMA_FILES.plan), 'utf8')) as { properties: { hold: { properties: { kind: { enum: string[] } } } } };
    assert.deepEqual(schema.properties.hold.properties.kind.enum, ['needs_answer', 'too_complex']);
    for (const kind of ['needs_answer', 'too_complex']) assert.deepEqual(schemas.validate('plan', { ...VALID.plan, hold: { kind, reason: 'The issue leaves the unit open.' } }), []);
  });

  it('refuses a model field inside a planned test, and a field more inside a variant passed over', () => {
    const plan = { ...VALID.plan, criteria: [{ criterion: '1', tests: [{ file: 'test/acceptance/ROA-12/a.test.mts', name: 'a', model: 'x' }] }] };
    assert.ok(schemas.validate('plan', plan).some((e) => e.pointer === '/criteria/0/tests/0/(field)'));
    const route = { ...VALID.route, passed_over: [{ model: 'qwen4-max', effort: 'medium', why: 'held_out', provider: 'x' }] };
    assert.ok(schemas.validate('route', route).some((e) => e.pointer === '/passed_over/0/(field)'));
  });
});

describe('the route schema and the router', () => {
  it('accepts an answer without a variant exactly when the rule is person or budget', () => {
    const none = { ...VALID.route, model: null, effort: null, provider: null, cost_cap_usd: null };
    assert.deepEqual(schemas.validate('route', { ...none, rule: 'person' }), []);
    assert.deepEqual(schemas.validate('route', { ...none, rule: 'budget', passed_over: [{ model: 'claude-haiku-5-5', effort: 'medium', why: 'budget' }] }), []);
    for (const rule of ['default', 'no_choice', 'same_variant', 'stronger_variant', 'reference_last', 'pull_request_writer', 'planner_reference']) {
      assert.deepEqual(schemas.validate('route', { ...VALID.route, rule }), [], rule);
      assert.ok(schemas.validate('route', { ...none, rule }).length > 0, rule);
    }
  });
});
