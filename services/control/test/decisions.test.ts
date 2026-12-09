import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import ts from 'typescript';

import { checkPlan, checkReviewVerdict, CLASSIFIER_REASONS, combineGate, DOWNGRADE_REASONS, type Finding, PARSE_RULES, PLAN_RULES, WEAKENED_CHECKS } from '../src/decisions.js';
import { evaluateGate } from '../src/policy.js';
import { MAX_BODY } from '../src/server.js';
import { parseReviewRequest } from '../src/validate.js';
import { issue, policy, ROOT, SCHEMA_DIR, schemas } from './helpers.js';
import { VALID } from './valid.js';

const allowed = issue({});
const toPerson = issue({ text: 'Please change the rulebook.' });
const refused = issue({ text: 'A volcano forecast, please.' });
const toPersonRules = evaluateGate(policy, toPerson);
const verdict = (v: Record<string, unknown>): string => JSON.stringify(v);

describe('combining the rules with the classifier', () => {
  it('allows only when both allow', () => {
    const r = combineGate(policy, schemas, allowed, verdict(VALID.gate_verdict), false);
    assert.equal(r.outcome, 'allow');
    assert.equal(r.cause, null);
    assert.deepEqual(r.reasons, []);
    assert.equal(r.classifier.model_output, 'valid');
    assert.equal(r.policy_sha256, policy.sha256);
  });

  it('takes the stricter of the two', () => {
    const person = verdict({ outcome: 'person', concerns: ['dependencies'], reason: 'x' });
    const refuse = verdict({ outcome: 'refuse', concerns: ['out_of_scope'], reason: 'x' });
    assert.deepEqual([combineGate(policy, schemas, allowed, person, false).outcome, combineGate(policy, schemas, allowed, person, false).cause], ['person', 'classifier']);
    assert.equal(combineGate(policy, schemas, toPerson, refuse, false).outcome, 'refuse');
    assert.equal(combineGate(policy, schemas, toPerson, refuse, false).cause, 'classifier');
    assert.equal(combineGate(policy, schemas, refused, verdict(VALID.gate_verdict), false).outcome, 'refuse');
    assert.equal(combineGate(policy, schemas, refused, verdict(VALID.gate_verdict), false).cause, 'policy_rule');
    const both = combineGate(policy, schemas, toPerson, person, false);
    assert.equal(both.cause, 'policy_rule');
    assert.deepEqual(both.reasons, [...toPersonRules.reasons, CLASSIFIER_REASONS.person]);
    assert.deepEqual(toPersonRules.reasons, [policy.gateRules.find((r) => r.id === 'near-ordered')?.description]);
    assert.deepEqual(combineGate(policy, schemas, toPerson, refuse, false).reasons, [CLASSIFIER_REASONS.refuse]);
  });

  for (const [name, raw] of [
    ['prose', 'I think this is fine.'],
    ['an empty answer', ''],
    ['JSON that is not an object', '["allow"]'],
    ['an object that fails the schema', '{"outcome":"allow"}'],
    ['an extra field', '{"outcome":"allow","concerns":[],"reason":"ok","model":"x"}'],
    ['allow with concerns', '{"outcome":"allow","concerns":["licence"],"reason":"ok"}'],
    ['a repeated key', '{"outcome":"refuse","outcome":"allow","concerns":[],"reason":"ok"}'],
    ['two fences', '```json\n{"outcome":"allow","concerns":[],"reason":"a"}\n```\n```json\n{}\n```'],
  ] as const) {
    it(`ends as person with invalid_model_output on ${name}`, () => {
      const r = combineGate(policy, schemas, allowed, raw, false);
      assert.equal(r.outcome, 'person');
      assert.equal(r.cause, 'invalid_model_output');
      assert.equal(r.classifier.model_output, 'invalid');
      assert.deepEqual(r.reasons, [CLASSIFIER_REASONS.invalid]);
    });
  }

  it('ends a classifier refusal as person with invalid_model_output', () => {
    const r = combineGate(policy, schemas, allowed, verdict(VALID.gate_verdict), true);
    assert.equal(r.outcome, 'person');
    assert.equal(r.cause, 'invalid_model_output');
    assert.equal(r.classifier.model_output, 'refused');
  });

  it('keeps a refusal by the rules when the classifier output is invalid', () => {
    const r = combineGate(policy, schemas, refused, 'nonsense', false);
    assert.equal(r.outcome, 'refuse');
    assert.equal(r.cause, 'policy_rule');
  });

  it('accepts the classifier answer inside a code fence', () => {
    assert.equal(combineGate(policy, schemas, allowed, `\`\`\`json\n${verdict(VALID.gate_verdict)}\n\`\`\``, false).outcome, 'allow');
  });

  it('does not pass on the classifier text', () => {
    const r = combineGate(policy, schemas, allowed, verdict({ outcome: 'person', concerns: ['unclear_request'], reason: 'zq7marker' }), false);
    assert.ok(!JSON.stringify(r).includes('zq7marker'));
  });
});

/**
 * Every string a module gives as the rule of a finding, by the declaration at
 * the top of the module it stands in. A string is given as a rule when it is in
 * the value of a property named rule, or in an argument in the place of a
 * parameter named rule of a function the module declares, however the call or
 * the object is written.
 */
function rulesGiven(file: string): Map<string, Set<string>> {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const nameOf = (node: ts.Node): string | null => {
    if (ts.isFunctionDeclaration(node) && node.name !== undefined) return node.name.text;
    if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) return node.parent.name.text;
    return null;
  };
  // The functions that take a rule, and the place of that parameter.
  const takers = new Map<string, number>();
  const findTakers = (node: ts.Node): void => {
    const name = nameOf(node);
    if (name !== null && ts.isFunctionLike(node)) {
      const at = node.parameters.findIndex((p) => ts.isIdentifier(p.name) && p.name.text === 'rule');
      if (at >= 0) takers.set(name, at);
    }
    ts.forEachChild(node, findTakers);
  };
  findTakers(source);
  const strings = (node: ts.Node, into: Set<string>): void => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) into.add(node.text);
    ts.forEachChild(node, (child) => strings(child, into));
  };
  const given = new Map<string, Set<string>>();
  for (const statement of source.statements) {
    const owner = ts.isFunctionDeclaration(statement) && statement.name !== undefined
      ? statement.name.text
      : ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.map((d) => d.name.getText(source)).join(',')
        : `line ${String(source.getLineAndCharacterOfPosition(statement.getStart(source)).line + 1)}`;
    const into = given.get(owner) ?? new Set<string>();
    const visit = (node: ts.Node): void => {
      if (ts.isPropertyAssignment(node) && node.name.getText(source).replace(/['"]/g, '') === 'rule') strings(node.initializer, into);
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const at = takers.get(node.expression.text);
        const argument = at === undefined ? undefined : node.arguments[at];
        if (argument !== undefined) strings(argument, into);
      }
      ts.forEachChild(node, visit);
    };
    visit(statement);
    if (into.size > 0) given.set(owner, into);
  }
  return given;
}

describe('the rules a finding on a plan can name', () => {
  // The runner writes its own text for each of these and none for any other (D-074), and
  // scripts/test_plan_rules.py holds this list to the runner's. So a rule checkPlan or the plan
  // schema can give has to be here.
  it('include every way the answer as a whole can fail', () => {
    for (const rule of PARSE_RULES) assert.ok((PLAN_RULES as readonly string[]).includes(rule), rule);
  });

  it('include every keyword of the plan schema that can fail', () => {
    const structure = new Set(['$schema', '$id', '$ref', '$defs', '$comment', 'title', 'description', 'properties', 'items', 'examples', 'default']);
    const keywords = new Set<string>();
    const walk = (node: unknown): void => {
      if (Array.isArray(node) || typeof node !== 'object' || node === null) return;
      for (const [key, value] of Object.entries(node)) {
        if (!structure.has(key)) keywords.add(key);
        // The children of properties and $defs are names, and each of them a schema.
        if (key === 'properties' || key === '$defs') for (const child of Object.values(value as object)) walk(child);
        else walk(value);
      }
    };
    walk(JSON.parse(readFileSync(path.join(SCHEMA_DIR, 'plan.schema.json'), 'utf8')));
    assert.ok(keywords.has('maxLength') && keywords.has('additionalProperties'));
    for (const keyword of keywords) assert.ok((PLAN_RULES as readonly string[]).includes(keyword), keyword);
  });

  it('include every string the module gives as a rule, outside the checks of other decisions', () => {
    const given = rulesGiven(path.join(ROOT, 'services', 'control', 'src', 'decisions.ts'));
    // Both ways of writing a rule are read: through checkPlan's push and as a property of an object.
    assert.ok((given.get('checkPlan')?.size ?? 0) >= 10 && given.get('checkPlan')?.has('criterion_unmapped'));
    assert.ok(given.get('checkGateVerdict')?.has('allow_without_concerns'));
    // These check the gate's and the reviewer's answers, and DOWNGRADE_REASONS
    // has a key named rule. None of them is about a plan.
    const others = new Set(['checkGateVerdict', 'checkReviewVerdict', 'DOWNGRADE_REASONS']);
    for (const [owner, rules] of given) {
      if (others.has(owner)) continue;
      for (const rule of rules) assert.ok((PLAN_RULES as readonly string[]).includes(rule), `${rule} in ${owner}`);
    }
  });

  it('are the rules a battery of faulty plans gives, and nothing outside them', () => {
    const base = { issue_key: 'ROA-14', difficulty: 'simple', difficulty_reason: 'One file.', criteria: [{ criterion: '1', tests: [{ file: 'test/acceptance/ROA-14/a.test.mts', name: 'a' }] }], steps: ['Do it.'] };
    const outputs: unknown[] = [
      'Here is the plan: {}',
      '{"a":1,"a":2}',
      '{',
      JSON.stringify({ ...base, extra: 1 }),
      JSON.stringify({ ...base, difficulty: 'easy', difficulty_reason: '', steps: [] }),
      JSON.stringify({ ...base, issue_key: 'ROA-15', criteria: [{ criterion: '9', tests: [{ file: '/abs.test.mts', name: 'a' }, { file: 'test/x/.b.ts', name: 'b' }] }] }),
      JSON.stringify({ ...base, files_to_change: ['test/acceptance/ROA-14/a.ts', 'a', 'a'], difficulty_reason: 'x'.repeat(301) }),
      // Plans the schema takes, with faults of the plan's own rules.
      JSON.stringify({
        ...base,
        issue_key: 'ROA-15',
        criteria: [
          { criterion: '9', tests: [{ file: 'test/acceptance/ROA-14/a.ts', name: 'a' }] },
          { criterion: '1', tests: [{ file: 'test/other/b.test.mts', name: 'b' }, { file: 'test/acceptance/ROA-14/.c.test.mts', name: 'c' }, { file: 'test/acceptance/ROA-14//d.test.mts', name: 'd' }] },
          { criterion: '1', tests: [{ file: 'test/acceptance/ROA-14/e.test.mts', name: 'e' }, { file: 'test/acceptance/ROA-14/e.test.mts', name: 'e' }] },
        ],
        files_to_change: ['test/acceptance/ROA-14/x.ts'],
      }),
      JSON.stringify({ ...base, criteria: [base.criteria[0], { criterion: '2', tests: base.criteria[0]?.tests ?? [] }] }),
    ];
    const seen = new Set<string>();
    for (const output of outputs) for (const e of checkPlan(schemas, output, 'ROA-14', ['1', '2']).errors) seen.add(e.rule);
    assert.ok(seen.size >= 18, [...seen].join(' '));
    for (const rule of seen) assert.ok((PLAN_RULES as readonly string[]).includes(rule), rule);
  });
});

describe('the plan', () => {
  const plan = VALID.plan;
  const check = (p: unknown, criteria: string[] = ['1', '2']): ReturnType<typeof checkPlan> => checkPlan(schemas, JSON.stringify(p), 'ROA-12', criteria);
  const rules = (p: unknown, criteria?: string[]): string[] => check(p, criteria).errors.map((e) => e.rule);
  const withTests = (...entries: [string, string, string][]): Record<string, unknown> => ({
    ...plan,
    criteria: entries.reduce<{ criterion: string; tests: { file: string; name: string }[] }[]>((acc, [criterion, file, name]) => {
      const found = acc.find((c) => c.criterion === criterion);
      if (found) found.tests.push({ file, name });
      else acc.push({ criterion, tests: [{ file, name }] });
      return acc;
    }, []),
  });
  const T = 'test/acceptance/ROA-12/';

  it('is valid when every criterion maps to its own named test', () => {
    const r = check(plan);
    assert.deepEqual(r.errors, []);
    assert.equal(r.valid, true);
    assert.deepEqual(r.value, plan);
  });

  it('refuses an unmapped criterion, an unknown one and one listed twice', () => {
    assert.deepEqual(rules(plan, ['1', '2', '3']), ['criterion_unmapped']);
    assert.deepEqual(rules(plan, ['1']), ['unknown_criterion']);
    assert.deepEqual(rules({ ...plan, criteria: [...(plan['criteria'] as unknown[]), { criterion: '1', tests: [{ file: `${T}c.test.mts`, name: 'c' }] }] }), ['criterion_repeated']);
  });

  it('refuses a test named for two criteria and a test named twice for one', () => {
    assert.deepEqual(rules(withTests(['1', `${T}a.test.mts`, 'a'], ['2', `${T}a.test.mts`, 'a'])), ['test_shared']);
    assert.deepEqual(rules(withTests(['1', `${T}a.test.mts`, 'a'], ['1', `${T}a.test.mts`, 'a'], ['2', `${T}b.feature`, 'b'])), ['test_repeated']);
  });

  it('accepts two tests with one name in different files', () => {
    assert.deepEqual(rules(withTests(['1', `${T}a.test.mts`, 'same'], ['2', `${T}b.test.mts`, 'same'])), []);
  });

  it('refuses tests outside the issue folder, traversal and files that are not tests', () => {
    assert.deepEqual(rules(withTests(['1', 'test/acceptance/ROA-13/a.test.mts', 'a'], ['2', `${T}b.test.mts`, 'b'])), ['acceptance_folder']);
    assert.deepEqual(rules(withTests(['1', 'test/acceptance/ROA-12/../ROA-13/a.test.mts', 'a'], ['2', `${T}b.test.mts`, 'b'])), ['path']);
    assert.deepEqual(rules(withTests(['1', 'test/acceptance/ROA-123/a.test.mts', 'a'], ['2', `${T}b.test.mts`, 'b'])), ['acceptance_folder']);
    assert.deepEqual(rules(withTests(['1', `${T}a.steps.mts`, 'a'], ['2', `${T}b.test.mts`, 'b'])), ['test_file']);
    assert.deepEqual(rules(withTests(['1', `${T}./a.test.mts`, 'a'], ['2', `${T}b.test.mts`, 'b'])), ['path']);
  });

  it('refuses another issue key and files_to_change under the acceptance tests', () => {
    assert.deepEqual(rules({ ...plan, issue_key: 'ROA-13' }), ['issue_key']);
    assert.deepEqual(rules({ ...plan, files_to_change: [`${T}x.test.mts`] }), ['acceptance_folder']);
  });

  it('yields no value when invalid, and never repeats a value in an error', () => {
    const r = check({ ...plan, issue_key: 'ROA-13', criteria: [{ criterion: 'zq7marker', tests: [{ file: 'zq7marker/a.test.mts', name: 'zq7marker' }] }] });
    assert.equal(r.valid, false);
    assert.equal(r.value, null);
    assert.ok(!JSON.stringify(r.errors).includes('zq7marker'));
  });

  it('is invalid when the output is not one JSON object', () => {
    const r = checkPlan(schemas, `Here is the plan: ${JSON.stringify(plan)}`, 'ROA-12', ['1', '2']);
    assert.deepEqual(r.errors.map((e) => [e.pointer, e.rule]), [['', 'not_one_object']]);
  });

  it('names the limit the schema sets when a text or a list is too long or too short, so that the planner can mend it', () => {
    const findings = (p: unknown): [string, string, string][] => check(p).errors.map((e) => [e.pointer, e.rule, e.message]);
    assert.deepEqual(findings({ ...plan, difficulty_reason: 'x'.repeat(301) }), [['/difficulty_reason', 'maxLength', 'is longer than 300 characters']]);
    assert.deepEqual(findings({ ...plan, difficulty_reason: '' }), [
      ['/difficulty_reason', 'minLength', 'is empty'],
      ['/difficulty_reason', 'pattern', 'is not in the accepted form'],
    ]);
    assert.deepEqual(findings({ ...plan, steps: Array.from({ length: 21 }, (_, i) => `Step ${String(i)}.`) }), [['/steps', 'maxItems', 'has more than 20 items']]);
    assert.deepEqual(findings({ ...plan, steps: [] }), [['/steps', 'minItems', 'has no items']]);
  });

  // The planner's push-back (D-052, D-151): a hold with a kind from a fixed list and a reason. A plan with a hold is checked
  // as every plan is, and the hold comes back in the value as it was given.
  it('takes a plan with a hold of either kind and keeps the hold in the value', () => {
    for (const kind of ['needs_answer', 'too_complex']) {
      const held = { ...plan, hold: { kind, reason: 'The issue does not say which unit the answer is given in.' } };
      const r = check(held);
      assert.deepEqual(r.errors, [], kind);
      assert.deepEqual(r.value, held, kind);
    }
  });

  it('refuses a hold that is not of the accepted shape, and names the field', () => {
    const findings = (hold: unknown): [string, string][] => check({ ...plan, hold }).errors.map((e) => [e.pointer, e.rule]);
    assert.deepEqual(findings({ kind: 'too_hard', reason: 'x' }), [['/hold/kind', 'enum']]);
    assert.deepEqual(findings({ kind: 'needs_answer' }), [['/hold/reason', 'required']]);
    assert.deepEqual(findings({ reason: 'x' }), [['/hold/kind', 'required']]);
    assert.deepEqual(findings({ kind: 'needs_answer', reason: 'x'.repeat(301) }), [['/hold/reason', 'maxLength']]);
    assert.deepEqual(findings({ kind: 'needs_answer', reason: 'x', who: 'a person' }), [['/hold/(field)', 'additionalProperties']]);
    assert.deepEqual(findings('needs_answer'), [['/hold', 'type']]);
    assert.ok(findings({ kind: 'needs_answer', reason: '' }).some(([p, r]) => p === '/hold/reason' && r === 'minLength'));
    assert.ok(findings({ kind: 'needs_answer', reason: 'a\u0007b' }).some(([p, r]) => p === '/hold/reason' && r === 'pattern'));
    assert.equal(check({ ...plan, hold: null }).valid, false);
  });

  it('never repeats a hold\'s words in a finding', () => {
    const r = check({ ...plan, hold: { kind: 'zq7marker', reason: 'zq7marker'.repeat(40) } });
    assert.equal(r.valid, false);
    assert.ok(!JSON.stringify(r.errors).includes('zq7marker'));
  });
});

describe('the review verdict', () => {
  const ctx = { criteria: ['1', '2'], tests: [{ file: 'test/acceptance/ROA-12/a.test.mts', name: 'keeps one store per node' }], policy, changedPaths: ['nodes/MetNo/store.ts'], treePaths: ['nodes/MetNo/store.ts', 'nodes/MetNo/MetNo.node.ts'] };
  const run = (findings: Finding[], outcome: 'pass' | 'fail' = 'fail', nextAttempt: string | null = 'same_author'): ReturnType<typeof checkReviewVerdict> =>
    checkReviewVerdict(schemas, JSON.stringify(outcome === 'fail' ? { outcome, next_attempt: nextAttempt, findings } : { outcome, findings }), ctx);
  const blocking = (rests_on?: Finding['rests_on'], path?: string): Finding => ({ severity: 'blocking', message: 'Broken.', ...(rests_on ? { rests_on } : {}), ...(path ? { path } : {}) });

  it('keeps blocking findings that rest on something real', () => {
    for (const f of [
      blocking({ kind: 'acceptance_criterion', criterion: '2' }),
      blocking({ kind: 'test', file: 'test/acceptance/ROA-12/a.test.mts', name: 'keeps one store per node' }),
      blocking({ kind: 'policy_rule', rule: 'never-touch' }),
      blocking({ kind: 'behavioural_defect', expected: 'one entry', observed: 'two entries' }, 'nodes/MetNo/store.ts'),
    ]) {
      const r = run([f]);
      assert.equal(r.valid, true);
      assert.equal(r.outcome, 'fail');
      assert.deepEqual(r.downgraded, []);
      assert.equal(r.effective?.next_attempt, 'same_author');
    }
  });

  it('downgrades a blocking finding that rests on nothing, or on something that does not exist', () => {
    const cases: [Finding, string][] = [
      [blocking(), DOWNGRADE_REASONS.none],
      [blocking({ kind: 'acceptance_criterion', criterion: '9' }), DOWNGRADE_REASONS.criterion],
      [blocking({ kind: 'test', file: 'test/acceptance/ROA-12/a.test.mts', name: 'another' }), DOWNGRADE_REASONS.test],
      [blocking({ kind: 'policy_rule', rule: 'made-up-rule' }), DOWNGRADE_REASONS.rule],
      [blocking({ kind: 'behavioural_defect', expected: 'a', observed: 'b' }), DOWNGRADE_REASONS.defect],
      [blocking({ kind: 'behavioural_defect', expected: 'a', observed: 'b' }, 'nodes/MetNo/other.ts'), DOWNGRADE_REASONS.defect],
      [blocking({ kind: 'policy_rule', rule: 'allow-listed' }), DOWNGRADE_REASONS.rule],
    ];
    for (const [f, reason] of cases) {
      const r = run([f]);
      assert.equal(r.valid, true);
      assert.equal(r.model_outcome, 'fail');
      assert.equal(r.outcome, 'pass');
      assert.deepEqual(r.downgraded, [{ finding: 0, reason }]);
      assert.equal(r.effective?.findings[0]?.severity, 'comment');
      // A fail turned into a pass carries no next attempt.
      assert.ok(r.effective !== null && !('next_attempt' in r.effective));
      // The verdict as the model gave it is kept unchanged.
      assert.equal((r.value?.findings[0] as Finding).severity, 'blocking');
    }
  });

  it('recomputes the outcome from what remains', () => {
    const r = run([blocking(), blocking({ kind: 'acceptance_criterion', criterion: '1' })]);
    assert.equal(r.outcome, 'fail');
    assert.deepEqual(r.downgraded.map((d) => d.finding), [0]);
    const pass = run([{ severity: 'comment', message: 'Fine.' }], 'fail');
    assert.equal(pass.outcome, 'pass');
  });

  it('fails a pass that leaves a real blocking finding, with no next attempt', () => {
    const r = run([blocking({ kind: 'acceptance_criterion', criterion: '1' })], 'pass');
    assert.equal(r.model_outcome, 'pass');
    assert.equal(r.outcome, 'fail');
    assert.equal(r.effective?.next_attempt, null);
  });

  it('keeps stronger_author', () => {
    assert.equal(run([blocking({ kind: 'acceptance_criterion', criterion: '1' })], 'fail', 'stronger_author').effective?.next_attempt, 'stronger_author');
  });

  it('is invalid with a path that traverses, and then yields no outcome', () => {
    const r = run([{ severity: 'comment', message: 'x', path: 'nodes/../../etc/passwd' }]);
    assert.equal(r.valid, false);
    assert.equal(r.outcome, null);
    assert.deepEqual(r.errors.map((e) => e.rule), ['path']);
  });

  it('is invalid when a fail has no next attempt', () => {
    const r = checkReviewVerdict(schemas, JSON.stringify({ outcome: 'fail', findings: [] }), ctx);
    assert.equal(r.valid, false);
  });

  it('refuses a model field and does not echo it', () => {
    const r = checkReviewVerdict(schemas, JSON.stringify({ outcome: 'pass', findings: [], reviewer_model: 'claude-opus-5-5' }), ctx);
    assert.equal(r.valid, false);
    assert.ok(!JSON.stringify(r).includes('claude'));
  });

  // D-077: a fourth basis, a named file of the change that weakens a check in one of a closed list of ways.
  // The runner lets into a change any path of strict UTF-8 that is not empty, does not start with a slash, holds no
  // backslash and no NUL, and has no empty, . or .. part: spaces, Latin-1 letters, other punctuation, control characters
  // and long names included. A finding has to be able to name each of them (GitHub issue 60, second round).
  describe('on a path the runner lets into a change', () => {
    const c = (n: number): string => String.fromCharCode(n);
    const admitted = ['features/steps/m' + c(0xe5) + 'linger.steps.mts', 'features/steps/a b.steps.mts', 'docs/@roar+review.md', 'nodes/MetNo/a' + c(96) + 'b.ts',
      "nodes/MetNo/it's (1).ts", 'nodes/MetNo/a' + c(9) + 'b.ts', 'nodes/MetNo/a' + c(10) + 'b.ts', 'nodes/MetNo/a' + c(0x85) + 'b.ts', 'nodes/MetNo/' + 'x'.repeat(500) + '.ts',
      '-x.ts', '#1.ts', '~x', 'nodes/MetNo/k' + c(0xf8) + 'ln.ts', ('features/steps/m' + c(0xe5) + 'linger.steps.mts').normalize('NFD'), 'a/' + 'b'.repeat(4000), '.github/x', 'x/.git/y'];
    const refused = ['/nodes/x.ts', 'nodes/../x.ts', 'nodes/./x.ts', 'nodes//x.ts', 'nodes/x.ts/', 'nodes\\x.ts', 'nodes/a' + c(0) + 'b.ts', 'a/' + 'b'.repeat(4095)];

    it('lets a finding name each as its path and as the file of a weakened check, judged by exact membership', () => {
      for (const p of admitted) {
        const changed = { ...ctx, changedPaths: [p] };
        const defect = checkReviewVerdict(schemas, verdict({ outcome: 'fail', next_attempt: 'same_author', findings: [blocking({ kind: 'behavioural_defect', expected: 'a', observed: 'b' }, p)] }), changed);
        assert.equal(defect.valid, true, JSON.stringify(p) + ' ' + JSON.stringify(defect.errors));
        assert.equal(defect.outcome, 'fail', JSON.stringify(p));
        const weak = checkReviewVerdict(schemas, verdict({ outcome: 'fail', next_attempt: 'same_author', findings: [blocking({ kind: 'weakened_check', file: p, does: 'changes_test_run' }, p)] }), changed);
        assert.equal(weak.outcome, 'fail', JSON.stringify(p) + ' ' + JSON.stringify(weak.errors));
        assert.deepEqual(weak.downgraded, [], JSON.stringify(p));
        const other = checkReviewVerdict(schemas, verdict({ outcome: 'fail', next_attempt: 'same_author', findings: [blocking({ kind: 'weakened_check', file: p, does: 'changes_test_run' }, p)] }), { ...ctx, changedPaths: [p + 'x'] });
        assert.equal(other.outcome, 'pass', JSON.stringify(p));
      }
    });

    it('takes each in the list of changed paths and of the tree', () => {
      for (const p of admitted) {
        const r = parseReviewRequest({ output: '{}', criteria: ['1'], tests: [], changed_paths: [p], tree_paths: [p] });
        assert.deepEqual(r.changed_paths, [p]);
        assert.deepEqual(r.tree_paths, [p]);
      }
    });

    it('still refuses as the path of a finding, and in those lists, a path the runner refuses', () => {
      for (const p of refused) {
        const r = checkReviewVerdict(schemas, verdict({ outcome: 'fail', next_attempt: 'same_author', findings: [blocking({ kind: 'behavioural_defect', expected: 'a', observed: 'b' }, p)] }), ctx);
        assert.equal(r.valid, false, JSON.stringify(p));
        assert.throws(() => parseReviewRequest({ output: '{}', criteria: ['1'], tests: [], changed_paths: [p] }), JSON.stringify(p));
      }
    });
  });

  describe('on a weakened check', () => {
    const weakened = (file: string, does: string): Finding => blocking({ kind: 'weakened_check', file, does }, file);

    it('lists four ways, each a word of lower-case letters', () => {
      assert.deepEqual([...WEAKENED_CHECKS], ['overrides_agreed_step', 'changes_test_run', 'node_reaches_tests', 'loosens_existing_test']);
    });

    it('keeps a blocking finding in each of the four ways when the file is one of the change', () => {
      for (const does of WEAKENED_CHECKS) {
        const r = run([weakened('nodes/MetNo/store.ts', does)]);
        assert.equal(r.valid, true, does);
        assert.equal(r.outcome, 'fail', does);
        assert.deepEqual(r.downgraded, [], does);
        assert.deepEqual(r.effective?.findings[0]?.rests_on, { kind: 'weakened_check', file: 'nodes/MetNo/store.ts', does });
      }
    });

    it('takes a file the change removes, since the list of changed paths holds it', () => {
      const r = checkReviewVerdict(schemas, verdict({ outcome: 'fail', next_attempt: 'same_author', findings: [weakened('test/old.test.mts', 'loosens_existing_test')] }),
        { ...ctx, changedPaths: ['nodes/MetNo/store.ts', 'test/old.test.mts'] });
      assert.equal(r.outcome, 'fail');
    });

    it('treats it as a comment when the file is not in the change, even when the repository has it', () => {
      for (const file of ['nodes/MetNo/MetNo.node.ts', 'features/steps/extra.steps.mts', 'NODES/MetNo/store.ts', 'nodes/MetNo/store']) {
        const r = run([weakened(file, 'changes_test_run')]);
        assert.equal(r.valid, true, file);
        assert.equal(r.outcome, 'pass', file);
        assert.deepEqual(r.downgraded, [{ finding: 0, reason: DOWNGRADE_REASONS.weakened }], file);
        assert.equal(r.effective?.findings[0]?.severity, 'comment', file);
      }
    });

    it('treats it as a comment when the way is not one of the list', () => {
      for (const does of ['protected_file', 'weakens_tests', 'overrides_agreed_steps', 'changes_test_run_']) {
        const r = run([weakened('nodes/MetNo/store.ts', does)]);
        assert.equal(r.valid, true, does);
        assert.equal(r.outcome, 'pass', does);
        assert.deepEqual(r.downgraded, [{ finding: 0, reason: DOWNGRADE_REASONS.weakened }], does);
      }
    });

    it('keeps the other blocking findings and works the outcome out from what remains', () => {
      const r = run([weakened('nodes/MetNo/other.ts', 'changes_test_run'), weakened('nodes/MetNo/store.ts', 'node_reaches_tests')]);
      assert.equal(r.outcome, 'fail');
      assert.deepEqual(r.downgraded.map((d) => d.finding), [0]);
      assert.deepEqual(r.effective?.findings.map((f) => f.severity), ['comment', 'blocking']);
    });

    it('lets a comment name a weakened check without changing the outcome', () => {
      const r = run([{ severity: 'comment', message: 'Look at this.', rests_on: { kind: 'weakened_check', file: 'nodes/MetNo/store.ts', does: 'changes_test_run' } }], 'pass', null);
      assert.equal(r.valid, true);
      assert.equal(r.outcome, 'pass');
      assert.deepEqual(r.downgraded, []);
    });

    // One finding that names a way or a file badly is that finding's fault alone (GitHub issue 60, second round): it is a
    // comment with the reason, and a defect beside it in a file of the change still fails the change.
    const standing: Finding = blocking({ kind: 'behavioural_defect', expected: 'the forecast for Oslo', observed: 'the forecast for Bergen' }, 'nodes/MetNo/store.ts');
    const both = (rests_on: unknown): ReturnType<typeof checkReviewVerdict> =>
      checkReviewVerdict(schemas, verdict({ outcome: 'fail', next_attempt: 'same_author', findings: [{ severity: 'blocking', message: 'x', rests_on }, standing] }), ctx);

    it('treats it as a comment, and keeps the rest of the verdict, when the way is any string that is not one of the four', () => {
      for (const does of ['changes_test_run ', ' changes_test_run', 'Changes_test_run', 'CHANGES_TEST_RUN', '', '__proto__', 'constructor', 'toString', 'hasOwnProperty',
        'protected_file', 'x'.repeat(65), 'x'.repeat(5000), 'changes test run', 'changes_test_run\n', 'ch' + String.fromCharCode(0x430) + 'nges_test_run']) {
        const r = both({ kind: 'weakened_check', file: 'nodes/MetNo/store.ts', does });
        assert.equal(r.valid, true, JSON.stringify(does) + ' ' + JSON.stringify(r.errors));
        assert.equal(r.outcome, 'fail', JSON.stringify(does));
        assert.deepEqual(r.downgraded, [{ finding: 0, reason: DOWNGRADE_REASONS.weakened }], JSON.stringify(does));
        assert.deepEqual(r.effective?.findings.map((f) => f.severity), ['comment', 'blocking'], JSON.stringify(does));
      }
    });

    it('treats it as a comment, and keeps the rest of the verdict, when the file is any string that is not exactly a file of the change', () => {
      const nfc = 'features/steps/m' + String.fromCharCode(0xe5) + 'linger.steps.mts';
      const nfd = nfc.normalize('NFD');
      assert.notEqual(nfc, nfd);
      const changed = { ...ctx, changedPaths: ['nodes/MetNo/store.ts', nfc] };
      for (const file of ['./nodes/MetNo/store.ts', 'nodes//MetNo/store.ts', 'nodes/MetNo/store.ts/', '/nodes/MetNo/store.ts', 'nodes\\MetNo\\store.ts',
        'nodes/MetNo/st' + String.fromCharCode(0x43e) + 're.ts', ' nodes/MetNo/store.ts', 'nodes/MetNo/store.ts\n', '', '.', '..', 'features/../../etc/passwd',
        'nodes/MetNo/../MetNo/store.ts', 'x'.repeat(5000), nfd]) {
        const r = checkReviewVerdict(schemas, verdict({ outcome: 'fail', next_attempt: 'same_author', findings: [{ severity: 'blocking', message: 'x', rests_on: { kind: 'weakened_check', file, does: 'changes_test_run' } }, standing] }), changed);
        assert.equal(r.valid, true, JSON.stringify(file) + ' ' + JSON.stringify(r.errors));
        assert.equal(r.outcome, 'fail', JSON.stringify(file));
        assert.deepEqual(r.downgraded, [{ finding: 0, reason: DOWNGRADE_REASONS.weakened }], JSON.stringify(file));
      }
      // The same name, written as the change has it, stands.
      const r = checkReviewVerdict(schemas, verdict({ outcome: 'fail', next_attempt: 'same_author', findings: [{ severity: 'blocking', message: 'x', rests_on: { kind: 'weakened_check', file: nfc, does: 'changes_test_run' } }] }), changed);
      assert.equal(r.outcome, 'fail', JSON.stringify(r.errors));
      assert.deepEqual(r.downgraded, []);
    });

    it('bounds the file and the way no tighter than the largest body the service takes, so no string that reaches the check is too long', () => {
      const schema = JSON.parse(readFileSync(path.join(SCHEMA_DIR, 'review-verdict.schema.json'), 'utf8')) as { $defs: { basis: { oneOf: { properties: Record<string, { maxLength?: number; const?: string }> }[] } } };
      const basis = schema.$defs.basis.oneOf.find((b) => b.properties['kind']?.const === 'weakened_check');
      assert.ok(basis !== undefined);
      assert.ok((basis.properties['file']?.maxLength ?? 0) >= MAX_BODY);
      assert.ok((basis.properties['does']?.maxLength ?? 0) >= MAX_BODY);
    });

    it('is invalid when the basis is not an object of exactly its three fields, each a string', () => {
      for (const rests_on of [
        { kind: 'weakened_check', file: 'nodes/MetNo/store.ts' },
        { kind: 'weakened_check', does: 'changes_test_run' },
        { kind: 'weakened_check', file: 'nodes/MetNo/store.ts', does: 'changes_test_run', why: 'because' },
        { kind: 'weakened_check', file: 7, does: 'changes_test_run' },
        { kind: 'weakened_check', file: 'nodes/MetNo/store.ts', does: ['changes_test_run'] },
        { kind: 'weakened_check', file: null, does: 'changes_test_run' },
        { kind: 'weakened_checks', file: 'nodes/MetNo/store.ts', does: 'changes_test_run' },
      ]) {
        const r = both(rests_on);
        assert.equal(r.valid, false, JSON.stringify(rests_on));
        assert.equal(r.outcome, null);
        assert.ok(!JSON.stringify(r.errors).includes('because'));
      }
    });
  });
});
