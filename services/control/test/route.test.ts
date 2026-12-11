// The router (D-082) against the script that computes its table. It gives
// the answers scripts/routing-table.py gives on the examples the table
// carries and refuses the asks the script refuses, and some things hold for
// every ask: no variant that is not admitted is named, an answer's variant
// comes from the table and never from the ask, the same ask on the same table
// and headroom gets the same answer, and a provider is passed over exactly
// when the ledger would refuse to hold its cap at that moment.

import assert from 'node:assert/strict';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { JsonNumber, parseJsonText } from '../src/json.js';
import { Ledger, LEDGER_FILE, LEDGER_TEXT, loadBudget, MAX_LINE_BYTES, usdToNano, type Budget } from '../src/ledger.js';
import {
  above,
  checkExamples,
  DIFFICULTIES,
  loadRoutingTable,
  MODES,
  parseAsk,
  parseRoutingTable,
  route,
  RoutingTableError,
  tag,
  WORDS,
  type Answer,
  type Ask,
  type ModelEffort,
  type RoutingTable,
} from '../src/route.js';
import { ValidationError } from '../src/validate.js';
import {
  budget as totalsBudget,
  cleanup,
  FIXTURE_MONTH_BUDGET_PATH,
  FIXTURE_ROUTING_TABLE_566_PATH,
  ROUTING_TABLE_PATH,
  routingTable,
  schemas,
  tempDir,
} from './helpers.js';

type Json = Record<string, unknown>;

const TEXT = readFileSync(ROUTING_TABLE_PATH, 'utf8');
/** The table as written from the Run log to row 566, for the cases that name particular rungs and links (D-095). */
const FROZEN_TEXT = readFileSync(FIXTURE_ROUTING_TABLE_566_PATH, 'utf8');
const LIMITS = { maxDepth: 16, maxTokens: 400_000 };

/** The table as the service reads it, every number kept with the text it was written as. A fresh copy each time. */
function data(text: string = TEXT): Json {
  const parsed = parseJsonText(text, LIMITS, { numberSource: true });
  assert.ok(parsed.ok);
  return obj(parsed.value);
}

function obj(v: unknown): Json {
  assert.ok(typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof JsonNumber));
  return v as Json;
}

function arr(v: unknown): unknown[] {
  assert.ok(Array.isArray(v));
  return v;
}

/** The table with an edit made to its data. Its examples are not checked, since the edit changes the answers. */
function edited(change: (d: Json) => void, text: string = TEXT): RoutingTable {
  const d = data(text);
  change(d);
  return parseRoutingTable(d);
}

const CAUSES = ['check_failed', 'check_timed_out', 'review_blocking', 'review_weakened_check', 'identity_leak', 'last_attempt'];
const NO_SUCH: ModelEffort = { model: 'no-such-model', effort: 'medium' };

/** Every ask a live run can make on the table: each stage, difficulty, attempt, cause and word, in both modes, naming every variant of the table and one it lacks. */
function everyAsk(t: RoutingTable): Ask[] {
  const named: ModelEffort[] = [...[...t.variants.values()].map((v) => ({ model: v.model, effort: v.effort })), NO_SUCH];
  const out: Ask[] = [];
  for (const mode of MODES) {
    for (const difficulty of [...DIFFICULTIES, null]) {
      const base = { source: 'loop', mode, difficulty, earlier: null, pull_request_writer: null } as const;
      out.push({ ...base, stage: 'plan', attempt: 1 });
      out.push({ ...base, stage: 'write', attempt: 1 });
      for (const writer of named) out.push({ ...base, stage: 'update', attempt: 1, pull_request_writer: writer });
      for (let attempt = 2; attempt <= t.attemptsMax; attempt++) {
        for (const v of named) {
          for (const cause of CAUSES) {
            for (const word of WORDS) out.push({ ...base, stage: 'write', attempt, earlier: { ...v, cause, review_next_attempt: word } });
          }
        }
      }
    }
  }
  return out;
}

function providersOf(t: RoutingTable): string[] {
  return [...new Set([...[...t.variants.values()].map((v) => v.provider).filter((p) => p !== ''), t.planner.provider])].sort();
}

/** Headroom that holds every cap, none at all, nothing at each provider in turn, and one nano-dollar short of the cap. */
function rooms(t: RoutingTable): Map<string, bigint>[] {
  const providers = providersOf(t);
  const all = (nano: bigint): Map<string, bigint> => new Map(providers.map((p) => [p, nano]));
  const out = [all(usdToNano('100', 'down')), new Map<string, bigint>(), all(0n), all(-1n), all(usdToNano('1', 'down') - 1n)];
  for (const p of providers) out.push(new Map([...all(usdToNano('100', 'down'))].map(([name, nano]) => [name, name === p ? 0n : nano])));
  return out;
}

function ask(changes: Partial<Ask> = {}): Ask {
  return { source: 'loop', mode: 'shadow', stage: 'write', difficulty: 'simple', attempt: 1, earlier: null, pull_request_writer: null, ...changes };
}

const PLENTY = (t: RoutingTable): Map<string, bigint> => new Map(providersOf(t).map((p) => [p, usdToNano('100', 'down')]));

// ------------------------------------------------------------ agreement

describe('the routing table in the repository', () => {
  it('is read, and passes the check of its own examples', () => {
    const t = loadRoutingTable(ROUTING_TABLE_PATH);
    assert.ok(t.examples.answers.length > 0);
    assert.ok(t.examples.refused.length > 0);
    assert.match(t.version, /^[0-9]+-[0-9a-f]{12}$/);
  });

  it('gives the answer of scripts/routing-table.py to every example the table carries', () => {
    const t = routingTable();
    t.examples.answers.forEach((e, i) => {
      assert.deepEqual(route(t, parseAsk(t, e.ask), e.headroomNano), e.answer, `examples.answers[${String(i)}]`);
    });
  });

  it('refuses every ask the script refuses', () => {
    const t = routingTable();
    t.examples.refused.forEach((r, i) => {
      assert.throws(() => parseAsk(t, r), ValidationError, `examples.refused[${String(i)}]`);
    });
  });

  it('refuses an attempt written 1.0, 1e0 or true, as the script does, and takes one written 1', () => {
    const t = routingTable();
    const body = (attempt: string): unknown => {
      const parsed = parseJsonText(`{"source":"loop","mode":"on","stage":"write","difficulty":"simple","attempt":${attempt},"earlier":null,"pull_request_writer":null}`, LIMITS, { numberSource: true });
      assert.ok(parsed.ok);
      return parsed.value;
    };
    assert.equal(parseAsk(t, body('1')).attempt, 1);
    for (const attempt of ['1.0', '1e0', '1E0', '0.1e1', 'true', '"1"', '-0', '0', '1.5', '99999999999999999999']) {
      assert.throws(() => parseAsk(t, body(attempt)), ValidationError, attempt);
    }
    // A number whose text the runtime did not give cannot be told from 1.0, so it is refused.
    assert.throws(() => parseAsk(t, { ...ask(), attempt: new JsonNumber(1, undefined) }), ValidationError);
  });

  it('gives an answer the route schema accepts to every ask', () => {
    for (const t of [routingTable(), pointedAt('held_out'), pointedAt('candidate')]) {
      const asks = everyAsk(t);
      for (const room of rooms(t)) {
        for (const a of asks) assert.deepEqual(schemas.validate('route', route(t, a, room)), [], JSON.stringify(a));
      }
    }
  });
});

describe('a table that is malformed or disagrees with the script', () => {
  it('is refused when its shape is not what the script writes', () => {
    const v0 = (d: Json): Json => obj(arr(d['variants'])[0]);
    const simple = (d: Json): Json => obj(obj(d['difficulties'])['simple']);
    const firstAnswer = (d: Json): Json => obj(arr(obj(d['examples'])['answers'])[0]);
    const cases: [string, (d: Json) => void][] = [
      ['a key missing', (d) => delete d['planner']],
      ['a key the script does not write', (d) => (d['extra'] = 1)],
      ['another generator', (d) => (d['generated_by'] = 'by hand')],
      ['a version that is not the last row and the start of the hash', (d) => (d['version'] = '1-000000000000')],
      ['an inputs hash that is not hexadecimal', (d) => (d['inputs_sha256'] = 'x'.repeat(64))],
      ['an attempts_max of 0', (d) => (d['attempts_max'] = 0)],
      ['an attempts_max written 5.0', (d) => (d['attempts_max'] = new JsonNumber(5, '5.0'))],
      ['no variant', (d) => (d['variants'] = [])],
      ['a variant twice', (d) => arr(d['variants']).push({ ...v0(d) })],
      ['a variant with a key the script does not write', (d) => (v0(d)['notes'] = 'x')],
      ['a model id out of form', (d) => (v0(d)['model'] = 'Claude-haiku')],
      ['an effort it does not know', (d) => (v0(d)['effort'] = 'extreme')],
      ['a reason it does not know', (d) => (v0(d)['why'] = 'unknown')],
      ['a variant admitted with a reason', (d) => (v0(d)['why'] = 'held_out')],
      ['a variant not admitted without a reason', (d) => (v0(d)['admitted'] = false)],
      ['admission that is not true or false', (d) => (v0(d)['admitted'] = 'yes')],
      ['a provider for a model that is not configured', (d) => Object.assign(v0(d), { admitted: false, why: 'not_configured' })],
      ['no provider for a configured model', (d) => (v0(d)['provider'] = '')],
      ['a cap of 0', (d) => (v0(d)['cost_cap_usd'] = 0)],
      ['a cap below 0', (d) => (v0(d)['cost_cap_usd'] = -1)],
      ['a cap given as text', (d) => (v0(d)['cost_cap_usd'] = '1')],
      ['a cap below a nano-dollar', (d) => (v0(d)['cost_cap_usd'] = new JsonNumber(1e-10, '1e-10'))],
      ['a cap with a part below a nano-dollar', (d) => (v0(d)['cost_cap_usd'] = new JsonNumber(1.0000000001, '1.0000000001'))],
      ['a cap above what one reservation may hold', (d) => (v0(d)['cost_cap_usd'] = 100_001)],
      ['a reference that is not a model and an effort', (d) => (d['reference'] = { model: 'claude-opus-5-5' })],
      ['a difficulty missing', (d) => delete obj(d['difficulties'])['hard']],
      ['a rule word it does not know', (d) => (simple(d)['rule'] = 'guess')],
      // Both fields are set, so the case does not rest on the rule the table in the repository has at simple.
      ['E(reference) without the rule default', (d) => Object.assign(simple(d), { rule: 'no_choice', e_reference: 0.5 })],
      ['the rule default without E(reference)', (d) => Object.assign(simple(d), { rule: 'default', e_reference: null })],
      ['a stronger link from something that is not a model and an effort', (d) => (obj(simple(d)['stronger'])['x'] = { model: 'claude-opus-5-5', effort: 'medium' })],
      ['a stronger link to something that is not a model and an effort', (d) => (obj(simple(d)['stronger'])['claude-haiku-5-5@medium'] = { model: 'claude-opus-5-5' })],
      ['a ladder step with a pass estimate above 1', (d) => (obj(arr(simple(d)['ladder'])[0])['pass_estimate'] = 1.5)],
      ['a weakened check that does not go to a person', (d) => (obj(d['escalation'])['review_weakened_check'] = 'same_variant')],
      ['a step it does not know', (d) => (obj(d['escalation'])['check_failed'] = 'retry')],
      ['a review word missing', (d) => delete obj(obj(d['escalation'])['review_blocking'])['none']],
      ['a last attempt that does not go to the reference', (d) => (obj(d['escalation'])['last_attempt'] = 'same_variant')],
      ['a second limit on attempts', (d) => (obj(d['escalation'])['maximum_attempts'] = 3)],
      ['a planner rule other than planner_reference', (d) => (obj(d['planner'])['rule'] = 'default')],
      ['a planner without a provider', (d) => (obj(d['planner'])['provider'] = '')],
      ['no example answered', (d) => (obj(d['examples'])['answers'] = [])],
      ['no example refused', (d) => (obj(d['examples'])['refused'] = [])],
      ['an example with a key the script does not write', (d) => (firstAnswer(d)['why'] = 'x')],
      ['an example headroom below 0', (d) => (obj(firstAnswer(d)['headroom'])['anthropic'] = -1)],
      ['an example headroom at a provider name out of form', (d) => (obj(firstAnswer(d)['headroom'])['Anthropic'] = 1)],
    ];
    for (const [label, change] of cases) {
      const d = data();
      change(d);
      assert.throws(() => parseRoutingTable(d), RoutingTableError, label);
    }
    for (const value of [null, [], 'table', 1, new JsonNumber(1, '1')]) assert.throws(() => parseRoutingTable(value), RoutingTableError);
    // The table as written parses, and so does a row with either rule when E(reference) goes with the default alone.
    assert.doesNotThrow(() => parseRoutingTable(data()));
    for (const pair of [{ rule: 'no_choice', e_reference: null }, { rule: 'default', e_reference: 0.5 }]) {
      const d = data();
      Object.assign(simple(d), pair);
      assert.doesNotThrow(() => parseRoutingTable(d), pair.rule);
    }
  });

  it('is refused when it contradicts itself where no example reaches', () => {
    // Each case edits the table written from the records to row 566, whose rungs and links the cases name.
    const row = (d: Json, level: string): Json => obj(obj(d['difficulties'])[level]);
    const links = (d: Json, level: string): Json => obj(row(d, level)['stronger']);
    const ladder = (d: Json, level: string): unknown[] => arr(row(d, level)['ladder']);
    const variant = (d: Json, model: string, effort: string): Json => {
      const v = arr(d['variants']).map(obj).find((x) => x['model'] === model && x['effort'] === effort);
      assert.ok(v, `${model}@${effort}`);
      return v;
    };
    const cases: [string, (d: Json) => void][] = [
      ['a link down the ladder', (d) => (links(d, 'simple')['glm-5p3@medium'] = { model: 'kimi-k3', effort: 'medium' })],
      ['a link up the ladder to a variant with a lower figure', (d) => (links(d, 'medium')['claude-sonnet-5-5@medium'] = { model: 'claude-haiku-5-5', effort: 'medium' })],
      ['a link to itself from a variant below the reference', (d) => (links(d, 'simple')['claude-sonnet-5-5@medium'] = { model: 'claude-sonnet-5-5', effort: 'medium' })],
      ['a link to the reference from a variant above it', (d) => (links(d, 'hard')['claude-opus-5-5@high'] = { model: 'claude-opus-5-5', effort: 'medium' })],
      ['a link to a variant the table lacks', (d) => (links(d, 'hard')['claude-haiku-5-5@medium'] = { ...NO_SUCH })],
      ['a link from a variant the table lacks', (d) => (links(d, 'medium')['no-such-model@medium'] = { model: 'claude-opus-5-5', effort: 'medium' })],
      ['a link from the reference', (d) => (links(d, 'medium')['claude-opus-5-5@medium'] = { model: 'claude-opus-5-5', effort: 'high' })],
      ['a variant without a link', (d) => delete links(d, 'medium')['kimi-k3@medium']],
      // Each of these goes up to a variant above with a higher estimate, past the first such rung of the ladder.
      ['a link up past the first rung that qualifies, at simple', (d) => (links(d, 'simple')['glm-5p3-flash@medium'] = { model: 'glm-5p3', effort: 'medium' })],
      ['a link to the reference past a rung that qualifies, at hard', (d) => (links(d, 'hard')['claude-haiku-5-5@medium'] = { model: 'claude-opus-5-5', effort: 'medium' })],
      ['a link up past three rungs that qualify, at medium', (d) => (links(d, 'medium')['kimi-k3@medium'] = { model: 'kimi-k3p1-pro', effort: 'medium' })],
      ['every ladder reversed', (d) => DIFFICULTIES.forEach((l) => ladder(d, l).reverse())],
      ['two steps of a ladder swapped', (d) => ladder(d, 'hard').splice(0, 2, ladder(d, 'hard')[1], ladder(d, 'hard')[0])],
      ['a ladder step twice', (d) => ladder(d, 'simple').push({ ...obj(ladder(d, 'simple').at(-1)) })],
      ['a ladder step the table lacks', (d) => ladder(d, 'simple').push({ ...NO_SUCH, pass_estimate: 1, counted_runs: 0 })],
      ['a ladder step that is not admitted', (d) => ladder(d, 'simple').push({ model: 'qwen4-max', effort: 'medium', pass_estimate: 1, counted_runs: 0 })],
      ['one model on two providers', (d) => (variant(d, 'claude-opus-5-5', 'high')['provider'] = 'fireworks')],
      ['one model with two figures', (d) => (variant(d, 'claude-opus-5-5', 'high')['figure'] = 0.7)],
      ['a figure above 1', (d) => (variant(d, 'kimi-k3', 'medium')['figure'] = 23)],
      ['a figure given as text', (d) => (variant(d, 'kimi-k3', 'medium')['figure'] = '0.23')],
      ['a reference the table lacks', (d) => (d['reference'] = { ...NO_SUCH })],
      ['the planner on another provider than its model', (d) => (obj(d['planner'])['provider'] = 'fireworks')],
    ];
    for (const [label, change] of cases) {
      const d = data(FROZEN_TEXT);
      change(d);
      assert.throws(() => parseRoutingTable(d), RoutingTableError, label);
    }
  });

  it('takes a variant with the same estimate as no step up, so a tie on the ladder passes the link on', () => {
    // On the records to row 566, at hard, claude-sonnet-5-5 is above claude-haiku-5-5 by its figure and the next rung
    // up. Given haiku's estimate it ties with it, still after it on the ladder, since haiku comes first among the
    // variants. The rule's link from haiku then skips sonnet, which has no higher estimate, and goes to the reference.
    // kimi-k3p1-pro's link to sonnet stays, since 0.597 is below the tie. That table's own ladders have one tie,
    // claude-opus-5-5 at medium and at high, and no link rests on it.
    const tie = (link: ModelEffort) => (d: Json): void => {
      const hard = obj(obj(d['difficulties'])['hard']);
      const steps = arr(hard['ladder']).map(obj);
      const haiku = steps.find((x) => x['model'] === 'claude-haiku-5-5');
      const sonnet = steps.find((x) => x['model'] === 'claude-sonnet-5-5');
      assert.ok(haiku && sonnet && steps.indexOf(haiku) + 1 === steps.indexOf(sonnet));
      sonnet['pass_estimate'] = haiku['pass_estimate'];
      obj(hard['stronger'])['claude-haiku-5-5@medium'] = { ...link };
    };
    assert.throws(() => edited(tie({ model: 'claude-sonnet-5-5', effort: 'medium' }), FROZEN_TEXT), /has a link that is not the first variant up the ladder/);
    const t = edited(tie({ model: 'claude-opus-5-5', effort: 'medium' }), FROZEN_TEXT);
    assert.equal(tag(t.difficulties.hard.stronger.get('claude-haiku-5-5@medium') ?? NO_SUCH), 'claude-opus-5-5@medium');
  });

  it('fails its check when an example answer is not the service answer, or an ask is answered by one side only', () => {
    const firstAnswer = (d: Json): Json => obj(arr(obj(d['examples'])['answers'])[0]);
    // Another value than the one the example holds, whichever of the two that is.
    const other = (answer: Json, key: string, one: string, two: string): void => {
      answer[key] = answer[key] === one ? two : one;
    };
    const cases: [string, (d: Json) => void][] = [
      ['another model', (d) => other(obj(firstAnswer(d)['answer']), 'model', 'claude-opus-5-5', 'claude-haiku-5-5')],
      ['another rule', (d) => other(obj(firstAnswer(d)['answer']), 'rule', 'default', 'no_choice')],
      ['something passed over', (d) => (obj(firstAnswer(d)['answer'])['passed_over'] = [{ model: 'x', effort: 'low', why: 'budget' }])],
      ['another table version', (d) => (obj(firstAnswer(d)['answer'])['table'] = '1-000000000000')],
      ['a key more', (d) => (obj(firstAnswer(d)['answer'])['why'] = '')],
      ['no headroom', (d) => (firstAnswer(d)['headroom'] = {})],
      ['an ask this service refuses', (d) => (obj(firstAnswer(d)['ask'])['source'] = 'replay')],
      ['an ask the script refused and this service answers', (d) => arr(obj(d['examples'])['refused']).push(firstAnswer(d)['ask'])],
    ];
    for (const [label, change] of cases) {
      const d = data();
      change(d);
      const t = parseRoutingTable(d);
      assert.throws(() => checkExamples(t), RoutingTableError, label);
    }
    assert.doesNotThrow(() => checkExamples(parseRoutingTable(data())));
  });

  it('fails its check when read without the text of each number, since 1.0 then reads as 1', () => {
    // JSON.parse alone gives 1 for the refused attempt written 1.0, which the service would answer.
    assert.throws(() => checkExamples(parseRoutingTable(JSON.parse(TEXT))), RoutingTableError);
  });

  it('is refused from a file that is missing, not JSON or repeats a key', () => {
    const dir = tempDir();
    try {
      assert.throws(() => loadRoutingTable(path.join(dir, 'missing.json')), RoutingTableError);
      for (const [name, text] of [
        ['not-json.json', '{"version":'],
        ['repeated.json', '{"version":"1","version":"2"}'],
        ['empty.json', ''],
        ['altered.json', TEXT.replace(/"answer": \{\s*"rule": "[a-z_]+"/, '"answer": {"rule": "person"')],
      ] as const) {
        const file = path.join(dir, name);
        writeFileSync(file, text);
        assert.throws(() => loadRoutingTable(file), RoutingTableError, name);
      }
    } finally {
      cleanup(dir);
    }
  });
});

// ------------------------------------------------------------ every ask

/** The real table with every default, every stronger link and the fixed writer pointed at a variant that is not admitted, and that variant's own link at a model the table lacks. */
/**
 * The table with the first variant that is not admitted as the first writer of every difficulty and as the fixed
 * writer, so that every first write meets it, with the reason it is not admitted. No variant of the real table is a
 * candidate: qwen4-max is one in config/models.yaml, and the rules hold it out, which comes first.
 */
function pointedAt(why: 'held_out' | 'candidate'): RoutingTable {
  return edited((d) => {
    const shut = arr(d['variants']).map(obj).find((v) => v['admitted'] === false);
    assert.ok(shut, 'the table has a variant that is not admitted');
    shut['why'] = why;
    const held = { model: shut['model'], effort: shut['effort'] };
    d['fixed_writer'] = { ...held };
    for (const level of DIFFICULTIES) obj(obj(d['difficulties'])[level])['default'] = { ...held };
  });
}

describe('every ask', () => {
  it('never names a variant that is not admitted, nor a model the table lacks', () => {
    const tables: [string, RoutingTable][] = [
      ['the real table', routingTable()],
      ['a table pointed at a variant held out', pointedAt('held_out')],
      ['a table pointed at a candidate', pointedAt('candidate')],
    ];
    for (const [label, t] of tables) {
      const shut = new Set([...t.variants.values()].filter((v) => !v.admitted).map(tag));
      assert.ok(shut.size > 0, label);
      let passedOverShut = 0;
      for (const room of rooms(t)) {
        for (const a of everyAsk(t)) {
          const answer = route(t, a, room);
          passedOverShut += answer.passed_over.filter((p) => p.why !== 'budget').length;
          if (answer.model === null) continue;
          const named = `${answer.model}@${String(answer.effort)}`;
          assert.ok(!shut.has(named), `${label}: ${named}`);
          assert.notEqual(answer.model, NO_SUCH.model, label);
          if (a.stage !== 'plan') assert.equal(t.variants.get(named)?.admitted, true, `${label}: ${named}`);
        }
      }
      // The variants that are not admitted were reached, and passed over.
      assert.ok(passedOverShut > 0, label);
    }
  });

  it('passes over a variant that is not admitted with its reason, held out or a candidate, and a model the table lacks as not configured', () => {
    for (const why of ['held_out', 'candidate'] as const) {
      const t = pointedAt(why);
      const shut = [...t.variants.values()].find((v) => !v.admitted);
      assert.ok(shut);
      const me = { model: shut.model, effort: shut.effort };
      const first = route(t, ask(), PLENTY(t));
      assert.deepEqual(first.passed_over, [{ ...me, why }], why);
      // It has no seed, so its link is the reference, which is above every variant without one. The answer keeps the
      // rule of the difficulty, as the script's does, whichever rule the table has there.
      assert.deepEqual([first.rule, first.model, first.effort], [t.difficulties.simple.rule, t.reference.model, t.reference.effort], why);
      const update = route(t, ask({ stage: 'update', pull_request_writer: me }), PLENTY(t));
      assert.deepEqual([update.rule, update.model, update.passed_over], ['pull_request_writer', t.reference.model, [{ ...me, why }]], why);
    }
    const t = routingTable();
    const a = route(t, ask({ stage: 'update', pull_request_writer: NO_SUCH }), PLENTY(t));
    assert.deepEqual([a.rule, a.model, a.effort, a.passed_over], ['pull_request_writer', t.reference.model, t.reference.effort, [{ ...NO_SUCH, why: 'not_configured' }]]);
  });


  it('takes the model, effort, provider and cap from the table and never from the ask', () => {
    for (const t of [routingTable(), pointedAt('held_out'), pointedAt('candidate')]) {
      for (const room of rooms(t)) {
        for (const a of everyAsk(t)) {
          const answer = route(t, a, room);
          if (answer.model === null) {
            assert.deepEqual([answer.effort, answer.provider, answer.cost_cap_usd], [null, null, null]);
            assert.ok(answer.rule === 'person' || answer.rule === 'budget');
            continue;
          }
          const given = { model: answer.model, effort: answer.effort, provider: answer.provider, cost_cap_usd: answer.cost_cap_usd };
          if (a.stage === 'plan') {
            assert.deepEqual(given, { ...t.planner.default, provider: t.planner.provider, cost_cap_usd: t.planner.costCapUsd });
          } else {
            const v = t.variants.get(`${answer.model}@${String(answer.effort)}`);
            assert.ok(v?.admitted);
            assert.deepEqual(given, { model: v.model, effort: v.effort, provider: v.provider, cost_cap_usd: v.costCapUsd });
          }
          assert.equal(answer.table, t.version);
        }
      }
    }
  });

  it('gives the same answer to the same ask on the same table and headroom every time', () => {
    const answersOf = (t: RoutingTable): Answer[] => rooms(t).flatMap((room) => everyAsk(t).map((a) => route(t, a, room)));
    const first = answersOf(routingTable());
    assert.deepEqual(answersOf(routingTable()), first);
    assert.deepEqual(answersOf(parseRoutingTable(data())), first);
  });

  it('follows the steps of the table after a failed attempt, and sends a weakened check and any other cause to a person', () => {
    const t = routingTable();
    const writer = t.fixedWriter;
    const later = (cause: string, word: (typeof WORDS)[number], attempt = 2, difficulty: Ask['difficulty'] = 'simple'): Answer =>
      route(t, ask({ attempt, difficulty, earlier: { ...writer, cause, review_next_attempt: word } }), PLENTY(t));
    const steps: [string, (typeof WORDS)[number], string][] = [
      ['check_failed', '', t.escalation.check_failed],
      ['check_timed_out', '', t.escalation.check_timed_out],
      ['review_blocking', '', t.escalation.review_blocking.none],
      ['review_blocking', 'same_author', t.escalation.review_blocking.same_author],
      ['review_blocking', 'stronger_author', t.escalation.review_blocking.stronger_author],
      ['review_weakened_check', '', 'person'],
      ['review_weakened_check', 'stronger_author', 'person'],
      ['identity_leak', '', 'person'],
      ['last_attempt', '', 'person'],
      ['budget_month', 'same_author', 'person'],
    ];
    for (const [cause, word, step] of steps) {
      const a = later(cause, word);
      assert.equal(a.rule, step, `${cause} ${word}`);
      if (step === 'person') assert.deepEqual([a.model, a.passed_over], [null, []]);
      if (step === 'same_variant') assert.deepEqual([a.model, a.effort], [writer.model, writer.effort]);
    }
    // A stronger attempt goes where the difficulty's link goes, and without a difficulty to the reference.
    for (const difficulty of [...DIFFICULTIES, null]) {
      const a = route(t, ask({ attempt: 2, difficulty, earlier: { ...writer, cause: 'review_blocking', review_next_attempt: 'stronger_author' } }), PLENTY(t));
      if (t.escalation.review_blocking.stronger_author !== 'stronger_variant') continue;
      const link = difficulty === null ? undefined : t.difficulties[difficulty].stronger.get(tag(writer));
      assert.deepEqual({ model: a.model, effort: a.effort }, link ?? t.reference, String(difficulty));
    }
    // The last attempt goes to the reference, unless a person is due.
    const last = later('check_failed', '', t.attemptsMax);
    assert.deepEqual([last.rule, last.model, last.effort], ['reference_last', t.reference.model, t.reference.effort]);
    assert.equal(later('review_weakened_check', '', t.attemptsMax).rule, 'person');
    assert.equal(later('identity_leak', '', t.attemptsMax).rule, 'person');
  });

  it('starts a first attempt at the default of its difficulty, and without a difficulty at the fixed writer', () => {
    const t = routingTable();
    for (const difficulty of DIFFICULTIES) {
      const a = route(t, ask({ difficulty }), PLENTY(t));
      assert.deepEqual([a.rule, a.model, a.effort], [t.difficulties[difficulty].rule, t.difficulties[difficulty].default.model, t.difficulties[difficulty].default.effort]);
    }
    const none = route(t, ask({ difficulty: null }), PLENTY(t));
    assert.deepEqual([none.rule, none.model, none.effort], ['no_choice', t.fixedWriter.model, t.fixedWriter.effort]);
    const update = route(t, ask({ stage: 'update', pull_request_writer: t.reference }), PLENTY(t));
    assert.deepEqual([update.rule, update.model, update.effort], ['pull_request_writer', t.reference.model, t.reference.effort]);
    const plan = route(t, ask({ stage: 'plan', difficulty: null }), PLENTY(t));
    assert.deepEqual([plan.rule, plan.model, plan.effort, plan.provider, plan.cost_cap_usd], ['planner_reference', t.planner.default.model, t.planner.default.effort, t.planner.provider, t.planner.costCapUsd]);
  });

  it('never goes to a variant that the one it starts from is above, whatever the headroom', () => {
    for (const t of [routingTable(), pointedAt('held_out'), pointedAt('candidate')]) {
      let steps = 0;
      for (const room of rooms(t)) {
        for (const a of everyAsk(t)) {
          if (a.stage === 'plan') continue;
          const answer = route(t, a, room);
          if (answer.model === null || answer.effort === null) continue;
          const from = tag(a.earlier ?? a.pull_request_writer ?? (a.difficulty === null ? t.fixedWriter : t.difficulties[a.difficulty].default));
          const to = `${answer.model}@${answer.effort}`;
          assert.ok(!above(t, from, to), `${from} to ${to}`);
          if (above(t, to, from)) steps++;
        }
      }
      // Some answers do step up.
      assert.ok(steps > 0);
    }
  });

  it('keeps an attempt after a variant above the reference on that variant, the last one too, and passes it over once', () => {
    const t = routingTable();
    const top = [...t.variants.values()].find((v) => v.admitted && above(t, tag(v), tag(t.reference)));
    assert.ok(top, 'the table has an admitted variant above the reference');
    const me = { model: top.model, effort: top.effort };
    const short = new Map([...PLENTY(t)].map(([p, nano]) => [p, p === top.provider ? 0n : nano]));
    for (const difficulty of [...DIFFICULTIES, null]) {
      for (const attempt of [2, t.attemptsMax]) {
        for (const [cause, word, rule] of [['check_failed', '', 'same_variant'], ['review_blocking', 'stronger_author', 'stronger_variant']] as const) {
          const a = ask({ difficulty, attempt, earlier: { ...me, cause, review_next_attempt: word } });
          const label = `${String(difficulty)} ${String(attempt)} ${cause}`;
          assert.deepEqual(route(t, a, PLENTY(t)), { rule, model: top.model, effort: top.effort, provider: top.provider, cost_cap_usd: top.costCapUsd, passed_over: [], table: t.version }, label);
          assert.deepEqual(route(t, a, short), { rule: 'budget', model: null, effort: null, provider: null, cost_cap_usd: null, passed_over: [{ ...me, why: 'budget' }], table: t.version }, label);
        }
      }
    }
    // Below the reference, the last attempt goes to it.
    const below = route(t, ask({ attempt: t.attemptsMax, earlier: { ...t.fixedWriter, cause: 'check_failed', review_next_attempt: '' } }), PLENTY(t));
    assert.deepEqual([below.rule, below.model, below.effort], ['reference_last', t.reference.model, t.reference.effort]);
  });


  it('passes a provider over exactly when its headroom is below the cap, to the nano-dollar', () => {
    const t = routingTable();
    const start = t.variants.get(tag(t.difficulties.simple.default));
    assert.ok(start?.admitted);
    const room = (nano: bigint): Map<string, bigint> => new Map([...PLENTY(t)].map(([p, n]) => [p, p === start.provider ? nano : n]));
    assert.equal(route(t, ask(), room(start.costCapNano)).model, start.model);
    const short = route(t, ask(), room(start.costCapNano - 1n));
    assert.deepEqual(short.passed_over[0], { model: start.model, effort: start.effort, why: 'budget' });
    // A provider missing from the headroom has none.
    const missing = new Map([...PLENTY(t)].filter(([p]) => p !== start.provider));
    assert.deepEqual(route(t, ask(), missing).passed_over[0], { model: start.model, effort: start.effort, why: 'budget' });
    // The planner the same way.
    const plan = ask({ stage: 'plan', difficulty: null });
    const planRoom = (nano: bigint): Map<string, bigint> => new Map([[t.planner.provider, nano]]);
    assert.equal(route(t, plan, planRoom(t.planner.costCapNano)).rule, 'planner_reference');
    const refused = route(t, plan, planRoom(t.planner.costCapNano - 1n));
    assert.deepEqual([refused.rule, refused.passed_over], ['budget', [{ ...t.planner.default, why: 'budget' }]]);
  });
});

describe('an ask', () => {
  const MARKER = 'zq7marker';
  it('is refused out of turn, with a fixed text that repeats nothing of it', () => {
    const t = routingTable();
    const earlier = { ...t.fixedWriter, cause: 'check_failed', review_next_attempt: '' };
    const base: Json = { ...ask() };
    const cases: unknown[] = [
      { ...base, source: 'replay' },
      { ...base, source: 'probe' },
      { ...base, source: MARKER },
      { ...base, mode: 'off' },
      { ...base, stage: 'gate' },
      { ...base, difficulty: 'trivial' },
      { ...base, attempt: 0 },
      { ...base, attempt: t.attemptsMax + 1, earlier },
      { ...base, attempt: 2 },
      { ...base, earlier },
      { ...base, stage: 'plan', attempt: 2, earlier },
      { ...base, stage: 'update' },
      { ...base, pull_request_writer: t.fixedWriter },
      { ...base, [MARKER]: 1 },
      { ...base, issue_key: 'ROA-1' },
      { ...base, attempt: 2, earlier: { ...earlier, model: `${MARKER} Haiku` } },
      { ...base, attempt: 2, earlier: { ...earlier, effort: 'extreme' } },
      { ...base, attempt: 2, earlier: { ...earlier, effort: [] } },
      { ...base, attempt: 2, earlier: { ...earlier, cause: 'Check failed' } },
      { ...base, attempt: 2, earlier: { ...earlier, review_next_attempt: 'none' } },
      { ...base, attempt: 2, earlier: { ...earlier, [MARKER]: 1 } },
      { ...base, stage: 'update', pull_request_writer: { ...t.fixedWriter, cause: 'x' } },
      { ...base, stage: 'update', pull_request_writer: { ...t.fixedWriter, effort: { a: 1 } } },
      [],
      'ask',
      null,
    ];
    const missing: Json = { ...base };
    delete missing['pull_request_writer'];
    for (const c of [...cases, missing]) {
      assert.throws(
        () => parseAsk(t, c),
        (err: unknown) => err instanceof ValidationError && !err.message.includes(MARKER),
        JSON.stringify(c),
      );
    }
  });

  it('carries the number an attempt counts as, so the last counted attempt goes to the reference (D-085)', () => {
    const t = routingTable();
    assert.equal(t.attemptsMax, 5, 'the case below is written for attempts.max 5');
    const earlier = { ...t.fixedWriter, cause: 'check_failed', review_next_attempt: '' as const };
    const ruleAt = (attempt: number): string => {
      try {
        return route(t, parseAsk(t, { ...ask(), attempt, earlier }), PLENTY(t)).rule;
      } catch (err) {
        if (err instanceof ValidationError) return 'refused';
        throw err;
      }
    };
    // Attempts 4 to 7 of a set of agreed tests with one earlier attempt not counted, which `Pick one issue` gives as
    // attempt_counted 3 to 6 (workflows/test/set-up-fault.test.mjs). The sixth is the last counted attempt, and no writer
    // starts the seventh.
    const numbers = [4, 5, 6, 7];
    assert.deepEqual(numbers.map((n) => ruleAt(n - 1)), ['same_variant', 'same_variant', 'reference_last', 'refused']);
    // Asked with the numbers on the rows, the fifth would go to the reference and the sixth, which a writer starts, be refused.
    assert.deepEqual(numbers.map((n) => ruleAt(n)), ['same_variant', 'reference_last', 'refused', 'refused']);
  });

  it('is taken with a difficulty or none, in either mode, and keeps nothing else', () => {
    const t = routingTable();
    for (const mode of MODES) {
      for (const difficulty of [...DIFFICULTIES, null]) {
        assert.deepEqual(parseAsk(t, ask({ mode, difficulty })), ask({ mode, difficulty }));
      }
    }
  });
});

// ------------------------------------------------------------ the ledger

/** Nano-dollars written as dollars, exactly. */
function usdText(nano: bigint): string {
  const sign = nano < 0n ? '-' : '';
  const n = nano < 0n ? -nano : nano;
  return `${sign}${(n / 1_000_000_000n).toString()}.${(n % 1_000_000_000n).toString().padStart(9, '0')}`;
}

function clockAt(iso: string): { now: () => Date; set: (next: string) => void } {
  let at = Date.parse(iso);
  return {
    now: () => new Date(at),
    set: (next) => {
      at = Date.parse(next);
    },
  };
}

describe('the headroom the router reads from the ledger', () => {
  const t = routingTable();
  const first = ask();
  const start = t.variants.get(tag(t.difficulties.simple.default));
  assert.ok(start?.admitted);
  let refs = 0;

  /** Asks the router, then the ledger to hold the start's cap under a new ref, and holds the two to each other. */
  function agree(l: Ledger, label: string): boolean {
    const room = l.headroom();
    assert.ok(room.ok, label);
    const answer = route(t, first, room.nano);
    const passedOver = answer.passed_over.some((p) => p.model === start?.model && p.effort === start.effort && p.why === 'budget');
    refs += 1;
    const r = l.reserve({ ref: `route-${String(refs)}`, provider: start?.provider ?? '', usd: start?.costCapUsd ?? 0 });
    assert.ok(r.status === 200 || r.status === 409, `${label}: ${String(r.status)}`);
    assert.equal(passedOver, r.status === 409, label);
    if (!passedOver) assert.deepEqual([answer.model, answer.effort], [start?.model, start?.effort], label);
    return passedOver;
  }

  function spend(l: Ledger, provider: string, nano: bigint, ref: string): void {
    if (nano <= 0n) return;
    assert.equal(l.settle({ ref, provider, usd: usdText(nano) }).status, 200);
  }

  function hold(l: Ledger, provider: string, nano: bigint, ref: string): void {
    if (nano <= 0n) return;
    assert.equal(l.reserve({ ref, provider, usd: usdText(nano) }).status, 200);
  }

  const deltas = (cap: bigint): [string, bigint][] => [
    ['a nano-dollar more than the cap', cap + 1n],
    ['the cap exactly', cap],
    ['a nano-dollar less than the cap', cap - 1n],
    ['nothing', 0n],
    ['less than nothing', -5_000_000_000n],
  ];

  it("passes the provider over exactly when /ledger/reserve refuses the cap at the total's line", () => {
    const b = totalsBudget.providers.get(start.provider);
    assert.ok(b);
    for (const [label, room] of deltas(start.costCapNano)) {
      for (const heldShare of [0n, 2n]) {
        const dir = tempDir();
        try {
          const l = new Ledger(dir, totalsBudget, { createIfMissing: true });
          const used = b.stopLineNano - room;
          // Part of it held by an open reservation, the rest spent.
          const held = heldShare === 0n || used <= 0n ? 0n : used / heldShare;
          hold(l, start.provider, held, 'held');
          spend(l, start.provider, used - held, 'spent');
          agree(l, `${label}, ${held > 0n ? 'part held' : 'all spent'}`);
        } finally {
          cleanup(dir);
        }
      }
    }
  });

  it("passes the provider over exactly when /ledger/reserve refuses the cap at this month's line, and counts last month's spend against the total only", () => {
    const monthBudget: Budget = loadBudget(FIXTURE_MONTH_BUDGET_PATH);
    const b = monthBudget.providers.get(start.provider);
    assert.ok(b);
    for (const [label, room] of deltas(start.costCapNano)) {
      const dir = tempDir();
      try {
        const clock = clockAt('2026-11-20T10:00:00.000Z');
        const l = new Ledger(dir, monthBudget, { createIfMissing: true, now: clock.now });
        // Last month's spend stays below the total's line by more than this month's line, so the month decides.
        spend(l, start.provider, b.stopLineNano - b.monthStopLineNano - 10_000_000_000n, 'november');
        clock.set('2026-12-05T10:00:00.000Z');
        const used = b.monthStopLineNano - room;
        const held = used <= 0n ? 0n : used / 3n;
        hold(l, start.provider, held, 'held');
        spend(l, start.provider, used - held, 'december');
        const passed = agree(l, label);
        assert.equal(passed, room < start.costCapNano, label);
      } finally {
        cleanup(dir);
      }
    }
    // Last month's spend alone, up to the total's line, decides when it leaves less than this month's line.
    for (const [label, room] of deltas(start.costCapNano)) {
      const dir = tempDir();
      try {
        const clock = clockAt('2026-11-20T10:00:00.000Z');
        const l = new Ledger(dir, monthBudget, { createIfMissing: true, now: clock.now });
        spend(l, start.provider, b.stopLineNano - room, 'november');
        clock.set('2026-12-05T10:00:00.000Z');
        assert.equal(agree(l, `total, ${label}`), room < start.costCapNano, label);
      } finally {
        cleanup(dir);
      }
    }
  });

  it('gives every provider of the budget, and the smaller of its two rooms', () => {
    const monthBudget: Budget = loadBudget(FIXTURE_MONTH_BUDGET_PATH);
    const dir = tempDir();
    try {
      const l = new Ledger(dir, monthBudget, { createIfMissing: true });
      const room = l.headroom();
      assert.ok(room.ok);
      assert.deepEqual([...room.nano.keys()].sort(), [...monthBudget.providers.keys()].sort());
      for (const [name, p] of monthBudget.providers) assert.equal(room.nano.get(name), p.monthStopLineNano);
      hold(l, 'fireworks', 1_000_000_000n, 'f1');
      const after = l.headroom();
      assert.ok(after.ok);
      assert.equal(after.nano.get('fireworks'), (monthBudget.providers.get('fireworks')?.monthStopLineNano ?? 0n) - 1_000_000_000n);
    } finally {
      cleanup(dir);
    }
  });

  it('writes nothing to the journal', () => {
    const dir = tempDir();
    try {
      const l = new Ledger(dir, totalsBudget, { createIfMissing: true });
      spend(l, start.provider, 5_000_000_000n, 's');
      hold(l, start.provider, 1_000_000_000n, 'h');
      const file = path.join(dir, LEDGER_FILE);
      const before = readFileSync(file);
      const stat = statSync(file, { bigint: true });
      for (let i = 0; i < 200; i++) assert.ok(l.headroom().ok);
      assert.deepEqual(readFileSync(file), before);
      assert.equal(statSync(file, { bigint: true }).mtimeNs, stat.mtimeNs);
    } finally {
      cleanup(dir);
    }
  });

  it('is refused with the ledger answer, as /ledger/reserve is, while the ledger accepts nothing', () => {
    const dir = tempDir();
    try {
      const missing = new Ledger(dir, totalsBudget, { createIfMissing: false });
      const room = missing.headroom();
      assert.ok(!room.ok);
      assert.deepEqual([room.answer.status, room.answer.body], [503, { error: LEDGER_TEXT.missing }]);
      writeFileSync(path.join(dir, LEDGER_FILE), 'garbage\n');
      const unreadable = new Ledger(dir, totalsBudget, { createIfMissing: true }).headroom();
      assert.ok(!unreadable.ok);
      assert.deepEqual([unreadable.answer.status, unreadable.answer.body], [503, { error: LEDGER_TEXT.unreadable }]);
    } finally {
      cleanup(dir);
    }
  });

  it('is refused while /ledger/reserve refuses every amount: the clock behind the journal, too many open, the journal nearly full', () => {
    const behind = tempDir();
    try {
      const clock = clockAt('2026-12-05T10:00:00.000Z');
      const l = new Ledger(behind, totalsBudget, { createIfMissing: true, now: clock.now });
      spend(l, start.provider, 1_000_000_000n, 's');
      clock.set('2026-12-05T08:00:00.000Z');
      const room = l.headroom();
      assert.ok(!room.ok);
      assert.deepEqual([room.answer.status, room.answer.body], [503, { error: LEDGER_TEXT.clockBehind, code: 'clock_behind' }]);
      assert.equal(l.reserve({ ref: 'r', provider: start.provider, usd: 1 }).status, 503);
    } finally {
      cleanup(behind);
    }
    const open = tempDir();
    try {
      const l = new Ledger(open, totalsBudget, { createIfMissing: true, reserveHeadroomBytes: 2 * MAX_LINE_BYTES });
      hold(l, start.provider, 1_000_000_000n, 'h1');
      hold(l, start.provider, 1_000_000_000n, 'h2');
      const room = l.headroom();
      assert.ok(!room.ok);
      assert.deepEqual([room.answer.status, room.answer.body], [503, { error: LEDGER_TEXT.tooManyOpen }]);
      assert.equal(l.reserve({ ref: 'r', provider: start.provider, usd: 1 }).status, 503);
    } finally {
      cleanup(open);
    }
    const full = tempDir();
    try {
      const l = new Ledger(full, totalsBudget, { createIfMissing: true, maxJournalBytes: 8 * MAX_LINE_BYTES, reserveHeadroomBytes: 4 * MAX_LINE_BYTES });
      let i = 0;
      while (l.health === 'ok') spend(l, start.provider, 1n, `s${String(i++)}`);
      const room = l.headroom();
      assert.ok(!room.ok);
      assert.deepEqual([room.answer.status, room.answer.body], [503, { error: LEDGER_TEXT.nearlyFull }]);
      assert.equal(l.reserve({ ref: 'r', provider: start.provider, usd: 1 }).status, 503);
    } finally {
      cleanup(full);
    }
  });
});
