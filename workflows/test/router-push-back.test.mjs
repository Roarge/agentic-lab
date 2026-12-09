// The planner's push-back in shadow mode (D-052, D-151, piece 4 of the plan on GitHub issue 24, GitHub issue 48). In shadow
// mode the planner is told that it may add a hold to its plan, with a kind and a reason, and that it still hands over the
// tests and the plan as usual. The plan is checked, its tests are run and tagged, and the row is a planned row as before,
// with the hold in route_hold and route_hold_reason. Nothing else changes: the issue goes to Todo with the comment that the
// tests are agreed, the next execution writes against them, and no writer, reviewer or comment reads the hold. Moving a held
// issue to Backlog, the comment that says why, and the label Go ahead come with piece 5, when mode on is built (D-145).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, graphOf, run } from './lib.mjs';

const F = 'issue-to-pull-request.js';
const code = codeNodes(F);
const { ok, end } = counter();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = (v) => JSON.stringify(v);
const attempt = (fn) => { try { return fn(); } catch (e) { return 'threw: ' + e.message; } };

const load = async (relative) => {
  try {
    return await import(new URL(relative, import.meta.url));
  } catch (e) {
    console.log('FAIL the services are not compiled, so their code cannot be loaded: run npm test first (' + e.message + ')');
    process.exit(1);
  }
};
const { checkPlan } = await load('../../services/control/dist/src/decisions.js');
const { loadSchemas } = await load('../../services/control/dist/src/schemas.js');
const schemas = loadSchemas(new URL('../../schemas/', import.meta.url).pathname);

const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const withMode = (mode, cfg = config) => ({ ...cfg, router: { mode } });
const OFF = withMode('off');
const SHADOW = withMode('shadow');
const baseOf = (cfg, extra = {}) => ({ config: cfg, config_sha: 'c'.repeat(64), started_at: '2026-12-09T10:00:00.000Z', replay: null, stop_form: null, ...extra });
const sha = (c) => c.repeat(40);
const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');

const KEY = 'ROA-41';
const TAG = 'tests/' + KEY + '/v1';
const tags = { statusCode: 200, body: [{ ref: 'refs/tags/' + TAG, object: { sha: commitOf(TAG), type: 'commit' } }] };
const noTags = { statusCode: 200, body: [] };
const issue = { id: 'uuid-' + KEY, key: KEY, title: 'Give the wind in knots', url: 'https://linear.app/x/' + KEY, text: '### 1. Knots\n\nGive the wind speed in knots.',
  labels: ['Feature'], updated_at: '2026-12-08T05:00:00Z' };

const pickOf = (rows, { cfg = SHADOW, given = noTags, base = {} } = {}) => run(code('Pick one issue'), {
  'Parse configuration': baseOf(cfg, base), 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': rows.length > 0 ? rows : [{}],
}, given)[0].json;

// ---------------------------------------------------------------- 1. what the planner is told

const HOLD_PROMPT = typeof config.prompts.planner_hold === 'string' ? config.prompts.planner_hold : '';
ok('the configuration carries the sentence on a hold as prompts.planner_hold', typeof HOLD_PROMPT === 'string' && HOLD_PROMPT.trim() !== '', shown(Object.keys(config.prompts)));
const planShadow = pickOf([], { cfg: SHADOW });
const planOff = pickOf([], { cfg: OFF });
ok('a planning run in shadow mode is told of the hold after the planner\'s own brief', planShadow.stage === 'plan'
  && planShadow.run_body.system_prompt === config.prompts.planner_system + '\n' + HOLD_PROMPT, shown(planShadow.run_body && planShadow.run_body.system_prompt.slice(-400)));
ok('with the router off it is told nothing of a hold, as before', planOff.stage === 'plan' && planOff.run_body.system_prompt === config.prompts.planner_system,
  shown(planOff.run_body && planOff.run_body.system_prompt.slice(-200)));
ok('and nothing else of the run differs between off and shadow', same({ ...planOff.run_body, system_prompt: '' }, { ...planShadow.run_body, system_prompt: '' })
  && same({ ...planOff, run_body: null }, { ...planShadow, run_body: null }));
const planned = { id: 500, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: KEY, tests_tag: TAG, head_sha: commitOf(TAG), run_id: 'rplan500',
  plan: JSON.stringify({ issue_key: KEY, difficulty: 'medium', criteria: [{ criterion: '1', tests: [{ file: 'test/acceptance/' + KEY + '/a.test.mts', name: 'knots' }] }] }),
  started_at: '2026-12-08T06:00:00.000Z', route_mode: 'shadow', route_rule: 'planner_reference' };
const writeShadow = pickOf([planned], { given: tags });
ok('a writer is told nothing of a hold, in shadow mode as with the router off', writeShadow.stage === 'write' && writeShadow.run_body.system_prompt === config.prompts.writer_system
  && HOLD_PROMPT !== '' && !JSON.stringify(writeShadow).includes(HOLD_PROMPT.trim()), shown(writeShadow.stage));
const withoutPrompt = { ...SHADOW, prompts: { ...SHADOW.prompts } };
delete withoutPrompt.prompts.planner_hold;
const stale = attempt(() => pickOf([], { cfg: withoutPrompt }));
ok('a planning run in shadow mode stops before anything is held when the stored configuration has no sentence on a hold', typeof stale === 'string'
  && stale.includes('prompts.planner_hold'), shown(stale));
ok('the router off, or a write, needs no such sentence', attempt(() => pickOf([], { cfg: { ...withoutPrompt, router: { mode: 'off' } } })).stage === 'plan'
  && attempt(() => pickOf([planned], { cfg: withoutPrompt, given: tags })).stage === 'write');

// What the sentence says: the two kinds of the plan schema and the limit of the reason, that the tests and the plan are still
// handed over, and nothing of what follows a hold, since in shadow mode nothing does.
const schema = JSON.parse(readFileSync(new URL('../../schemas/plan.schema.json', import.meta.url), 'utf8'));
const KINDS = schema.properties.hold ? schema.properties.hold.properties.kind.enum : [];
ok('the plan schema has a hold of two kinds, needs_answer and too_complex', same(KINDS, ['needs_answer', 'too_complex']), shown(KINDS));
const said = String(HOLD_PROMPT).toLowerCase();
ok('the sentence names each kind, the field and the limit of the reason', KINDS.every((k) => said.includes('`' + k + '`')) && said.includes('`hold`') && said.includes('300'), said);
ok('it says that the tests and the plan are handed over as usual', /as usual/.test(said) && /commit/.test(said) && /plan/.test(said), said);
const promised = ['backlog', 'linear', 'label', 'router', 'route', 'model', 'review', '`go ahead`', 'will be', 'is held', 'held for', 'stopped', 'paused', 'escalat', 'measur', 'score', 'evaluat', 'experiment', 'record'];
ok('it promises nothing of what follows a hold, and names no part of the loop', promised.every((w) => !said.includes(w)), shown(promised.filter((w) => said.includes(w))));

// ---------------------------------------------------------------- 2. a malformed hold is refused

const PLAN = { issue_key: KEY, difficulty: 'medium', difficulty_reason: 'One conversion and its tests.', criteria: [{ criterion: '1', tests: [{ file: 'test/acceptance/' + KEY + '/a.test.mts', name: 'knots' }] }],
  steps: ['Convert the wind speed.'] };
const REASON = 'The issue does not say whether gusts are given in knots too, and the tests cannot avoid the choice.';
const HELD = { ...PLAN, hold: { kind: 'needs_answer', reason: REASON } };
const checked = (plan) => checkPlan(schemas, JSON.stringify(plan), KEY, ['1']);
ok('the control service takes a plan with a hold, and one without', checked(HELD).valid === true && same(checked(HELD).value, HELD) && checked(PLAN).valid === true,
  shown(checked(HELD).errors));
for (const [label, hold] of [['an unknown kind', { kind: 'later', reason: REASON }], ['no reason', { kind: 'too_complex' }], ['no kind', { reason: REASON }],
  ['a reason over 300 characters', { kind: 'too_complex', reason: 'x'.repeat(301) }], ['a field more', { kind: 'too_complex', reason: REASON, for: 'a person' }],
  ['a text in place of the object', 'needs_answer'], ['an empty reason', { kind: 'needs_answer', reason: '' }]]) {
  ok('the control service refuses a hold with ' + label, checked({ ...PLAN, hold }).valid === false, shown(checked({ ...PLAN, hold }).errors));
}
const assessed = { ok: true, cause: '', head_sha: sha('a'), final_message: '' };
const theTests = { statusCode: 200, body: { head: sha('a'), diff: 'diff --git a/test/acceptance/' + KEY + '/a.test.mts b/test/acceptance/' + KEY + '/a.test.mts\n--- /dev/null\n+++ b/test/acceptance/' + KEY + '/a.test.mts\n@@ -0,0 +1 @@\n+it(\'knots\', () => {});\n',
  files: [{ status: 'A', path: 'test/acceptance/' + KEY + '/a.test.mts' }] } };
const checkOf = (validation) => run(code('Check the plan'), { 'Pick one issue': planShadow, 'Assess run': assessed, 'Validate the plan': validation }, theTests)[0].json;
const refused = checked({ ...PLAN, hold: { kind: 'later', reason: REASON } });
const refusedCheck = checkOf({ statusCode: 200, body: { valid: refused.valid, errors: refused.errors, value: refused.value } });
ok('a plan whose hold the control service refuses is not taken, and nothing is tagged', refusedCheck.ok === false && refusedCheck.cause === 'plan_invalid' && refusedCheck.plan === '',
  shown(refusedCheck));
const heldCheck = checkOf({ statusCode: 200, body: { valid: true, errors: [], value: HELD } });
ok('a plan with a hold the control service took is taken whole, and its tests go on to the tag', heldCheck.ok === true && same(JSON.parse(heldCheck.plan), HELD)
  && heldCheck.tag_body.tag === planShadow.tag_next, shown(heldCheck));

// ---------------------------------------------------------------- 3. the row of a planning with and without a hold

const plainCheck = checkOf({ statusCode: 200, body: { valid: true, errors: [], value: PLAN } });
const weighed = { route_mode: 'shadow', route_rule: 'planner_reference', route_model: config.planner.model, route_effort: config.planner.effort, route_cost_cap_usd: 3,
  route_difficulty: '', route_ask: JSON.stringify({ source: 'loop', mode: 'shadow', stage: 'plan', difficulty: null, attempt: 1, earlier: null, pull_request_writer: null }),
  route_passed_over: '[]', route_table: '808-0123456789ab', route_detail: '' };
const ranPlan = (cfg, planCheck, extra = {}) => ({
  'Parse configuration': baseOf(cfg), 'Pick one issue': cfg === OFF ? planOff : planShadow, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': [{}],
  'Assess the budget': { ok: true, held: [] }, 'Assess the gate': { ok: true, retry: false, cause: '', detail: '', gate: { outcome: 'allow', cause: '', rules: 'allow-feature', classifier: 'allow' } },
  'Check the mark': { ok: true, cause: '', detail: '' }, 'Prepare run': { ok: true, workspace_id: 'w-plan', base_sha: sha('b'), merge: null }, 'Note the run': { started: true, run_id: 'rplan' },
  'Assess run': { ok: true, cause: '', detail: '', head_sha: sha('a'), summary: 'Tests for knots.', final_message: '', metrics: { cost_usd: 0.9 }, findings: '{}', harness: '{}' },
  'Check the plan': planCheck, 'Assess the tests': { ok: true, cause: '', detail: '', plan: true, tests_before: { fit: true } },
  'Check the tag': { ok: true, cause: '', detail: '', tag: planShadow.tag_next },
  ...(cfg === SHADOW ? { 'Weigh the route': weighed } : {}),
  ...extra,
});
const recordOf = (ran) => run(code('Build the record'), ran, {}, { executionId: 4151 })[0].json;
const heldRecord = recordOf(ranPlan(SHADOW, heldCheck));
const plainRecord = recordOf(ranPlan(SHADOW, plainCheck));
ok('a plan with a hold is a planned row whose tests were tagged, as any plan', heldRecord.outcome === 'planned' && heldRecord.cause === '' && heldRecord.row.outcome === 'planned'
  && heldRecord.row.tests_tag === planShadow.tag_next, shown([heldRecord.outcome, heldRecord.cause, heldRecord.row.tests_tag]));
ok('its row names the kind of hold and the planner\'s reason', heldRecord.row.route_hold === 'needs_answer' && heldRecord.row.route_hold_reason === REASON,
  shown([heldRecord.row.route_hold, heldRecord.row.route_hold_reason]));
// A planned row in shadow mode says none when its plan has no hold, so that the page can tell a plan whose planner was told
// of the hold from one made before the sentence, which has the column empty or lacks it.
ok('a plan without a hold made in shadow mode says none, with no reason', 'route_hold' in plainRecord.row && 'route_hold_reason' in plainRecord.row
  && plainRecord.row.route_hold === 'none' && plainRecord.row.route_hold_reason === '', shown([plainRecord.row.route_hold, plainRecord.row.route_hold_reason]));
ok('none is no kind of the schema, so it cannot be taken for a hold', !KINDS.includes('none'));
const without = (r, ...keys) => { const out = { ...r, row: { ...r.row } }; delete out.row.finished_at; for (const k of keys) delete out.row[k]; return out; };
ok('apart from the plan it holds and the two columns, the row and the report of a held plan are those of a plan without one',
  same(without(heldRecord, 'plan', 'route_hold', 'route_hold_reason'), without(plainRecord, 'plan', 'route_hold', 'route_hold_reason')), shown([heldRecord.report, plainRecord.report]));
ok('Linear is told that the tests are agreed and the issue goes to Todo with its label, as for any plan', heldRecord.report && heldRecord.report.variables.state === config.linear.states.Todo
  && /are agreed as tag/.test(heldRecord.report.variables.body) && !/issueRemoveLabel/.test(heldRecord.report.query), shown(heldRecord.report));
ok('the report holds neither the hold nor its reason', !/needs_answer|too_complex|hold/i.test(JSON.stringify(heldRecord.report)) && !JSON.stringify(heldRecord.report).includes('gusts'),
  shown(heldRecord.report));
const tooComplex = recordOf(ranPlan(SHADOW, checkOf({ statusCode: 200, body: { valid: true, errors: [], value: { ...PLAN, hold: { kind: 'too_complex', reason: 'Two operations and a cache that spans runs.' } } } })));
ok('the other kind is recorded as given', tooComplex.row.route_hold === 'too_complex' && tooComplex.row.route_hold_reason === 'Two operations and a cache that spans runs.', shown(tooComplex.row.route_hold));
const hidden = 'Which unit​ is meant‮ for gusts?⁦';
const cleaned = recordOf(ranPlan(SHADOW, checkOf({ statusCode: 200, body: { valid: true, errors: [], value: { ...PLAN, hold: { kind: 'needs_answer', reason: hidden } } } })));
ok('the reason is kept without the characters that hide or turn text', cleaned.row.route_hold_reason === 'Which unit is meant for gusts?', shown(cleaned.row.route_hold_reason));
const offRecord = recordOf(ranPlan(OFF, heldCheck));
const offPlain = recordOf(ranPlan(OFF, plainCheck));
ok('with the router off a plan without a hold leaves both columns empty, not none', offPlain.outcome === 'planned' && offPlain.row.route_hold === '' && offPlain.row.route_hold_reason === '',
  shown([offPlain.row.route_hold, offPlain.row.route_hold_reason]));
ok('with the router off a hold is not recorded, since the planner was not told of it', offRecord.outcome === 'planned' && offRecord.row.route_hold === '' && offRecord.row.route_hold_reason === '',
  shown([offRecord.row.route_hold, offRecord.row.route_hold_reason]));
const strange = recordOf(ranPlan(SHADOW, { ...heldCheck, plan: JSON.stringify({ ...PLAN, hold: { kind: 'later', reason: REASON } }) }));
ok('a kind outside the two is not recorded', strange.row.route_hold === '' && strange.row.route_hold_reason === '', shown(strange.row.route_hold));
const untagged = recordOf(ranPlan(SHADOW, heldCheck, { 'Check the tag': { ok: false, cause: 'tag_refused', detail: 'status 409', tag: '' } }));
const untaggedPlain = recordOf(ranPlan(SHADOW, plainCheck, { 'Check the tag': { ok: false, cause: 'tag_refused', detail: 'status 409', tag: '' } }));
ok('nor none, when it had no hold', untaggedPlain.outcome === 'failed' && untaggedPlain.row.route_hold === '', shown(untaggedPlain.row.route_hold));
ok('a planning that did not end planned records no hold', untagged.outcome === 'failed' && untagged.row.route_hold === '' && untagged.row.route_hold_reason === '',
  shown([untagged.outcome, untagged.row.route_hold]));

// ---------------------------------------------------------------- 4. the next execution writes as it would without the hold

const heldRow = { ...planned, plan: JSON.stringify(HELD), route_hold: 'needs_answer', route_hold_reason: REASON };
const afterHeld = pickOf([heldRow], { given: tags });
const afterPlain = pickOf([planned], { given: tags });
ok('after a held plan the next execution takes the agreed tests and writes, as after any plan', afterHeld.stage === 'write' && afterHeld.tests_not_agreed === false
  && same(afterHeld, afterPlain), shown([afterHeld.stage, afterHeld.tests_not_agreed]));
const composeOf = (rows, pick) => run(code('Compose the route ask'), {
  'Parse configuration': baseOf(SHADOW), 'Pick one issue': pick, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': rows,
}, pick)[0].json;
ok('and asks the router as it would', same(composeOf([heldRow], afterHeld), composeOf([planned], afterPlain)), shown(composeOf([heldRow], afterHeld)));

// ---------------------------------------------------------------- 5. who reads the hold

const PARAMS = graphOf(F).nodes.map((n) => [n.name, JSON.stringify(n.parameters || {})]);
const naming = (re) => PARAMS.filter(([, p]) => re.test(p)).map(([name]) => name).sort();
ok('only Build the record names the two columns', same(naming(/route_hold/), ['Build the record']), shown(naming(/route_hold/)));
ok('only Pick one issue names the sentence on a hold', same(naming(/planner_hold/), ['Pick one issue']), shown(naming(/planner_hold/)));
// A stored plan is read whole only by Build the record. Compose the review takes its criteria and Compose the route ask its
// difficulty, so the hold reaches no reviewer, writer or router.
ok('a stored plan is read for its criteria and its difficulty alone', same(naming(/JSON\.parse\(planRow\.plan\)/), ['Compose the review'])
  && /JSON\.parse\(planRow\.plan\)\.criteria/.test(code('Compose the review')) && !/\.hold\b/.test(code('Compose the review')) && !/\.hold\b/.test(code('Compose the route ask'))
  && !/\.hold\b/.test(code('Pick one issue')), shown(naming(/\.plan\)/)));

end();
