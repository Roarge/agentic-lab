// The check of the agreed tests before they are tagged and before a writer starts on a default branch that moved (D-099).
// The runner's answer is read in "Assess the tests", which decides whether the path goes on and what the Run log keeps.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, paramsOf, run } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const { ok, end } = counter();
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const kinds = (extra = {}) => ({ passed: 1, assertion: 4, missing_module: 1, undefined_step: 0, ambiguous_step: 0, load: 0, skipped: 0, unclassified: 0, ...extra });
const fit = { base_sha: A, head_sha: B, duration_ms: 181000, fit: true, reasons: [], tests: 6, kinds: kinds(), outside_broken: 0, refused: [], unclassified: [] };
// A writer's check hands on what "Prepare run" made for the start of the writer, so that node has run before it.
const prepared = { ok: true, workspace_id: 'w1', provider: 'anthropic', start_body: { prompt: 'write it' } };
const assess = (stage, res) => run(code('Assess the tests'), { 'Pick one issue': { stage, issue: { key: 'ROA-11' } }, 'Prepare run': prepared }, res)[0].json;

let r = assess('plan', { statusCode: 200, body: fit });
ok('a fit set of a plan goes on', r.ok === true && r.cause === '' && r.plan === true, JSON.stringify(r));
ok('and the record keeps the commits and the counts', r.tests_before.base_sha === A && r.tests_before.head_sha === B && r.tests_before.tests === 6
  && r.tests_before.kinds.assertion === 4 && r.tests_before.kinds.missing_module === 1);

const unfit = { ...fit, fit: false, reasons: ['undefined_step', 'outside_broken'], kinds: kinds({ undefined_step: 1 }), outside_broken: 2,
  refused: [{ file: 'test/acceptance/ROA-11/a.feature', name: 'Scenario: x', kind: 'undefined_step' }, { file: 'test/b.test.mts', name: 'b works', kind: 'outside_broken' }] };
r = assess('plan', { statusCode: 200, body: unfit });
ok('a set that is not fit stops a plan as tests_unfit', r.ok === false && r.cause === 'tests_unfit', JSON.stringify(r));
ok('and the detail names the reasons and the tests', r.detail.startsWith('undefined_step, outside_broken: ') && r.detail.includes('undefined_step test/acceptance/ROA-11/a.feature > Scenario: x')
  && r.detail.includes('outside_broken test/b.test.mts > b works'), r.detail);
ok('and the record keeps no name of a test', !JSON.stringify(r.tests_before).includes('Scenario: x') && !JSON.stringify(r.tests_before).includes('b works'));

r = assess('write', { statusCode: 200, body: unfit });
ok('the same answer for a writer ends as tests_broken_by_default', r.ok === false && r.cause === 'tests_broken_by_default' && r.plan === false);
r = assess('write', { statusCode: 200, body: fit });
ok('and a fit set lets the writer start', r.ok === true && r.cause === '');

// An answer that could not be had or read never passes as fit.
r = assess('plan', { statusCode: 200, body: { base_sha: A, head_sha: B, duration_ms: 900, error: 'base_timed_out' } });
ok('a suite that did not finish is a check error', r.ok === false && r.cause === 'tests_check_error' && r.detail.includes('base_timed_out'), JSON.stringify(r));
r = assess('plan', { statusCode: 409, body: { error: 'a run is in progress on this workspace' } });
ok('a refusal by the runner is a check error', r.ok === false && r.cause === 'tests_check_error' && r.detail.startsWith('status 409'));
r = assess('plan', { statusCode: 200, body: { fit: 'yes' } });
ok('an answer whose fit is not true or false is a check error', r.ok === false && r.cause === 'tests_check_error');
r = assess('plan', {});
ok('no answer is a check error', r.ok === false && r.cause === 'tests_check_error');
r = assess('plan', { statusCode: 200, body: { ...fit, fit: 1 } });
ok('a fit that is only truthy does not pass', r.ok === false);

// What the runner wrote is held to its form before it reaches the record.
r = assess('plan', { statusCode: 200, body: { ...fit, base_sha: 'not a commit', reasons: ['Bad Reason', 'no_tests'], kinds: { assertion: -3, passed: 1.5 } } });
ok('a commit, a reason or a count out of form is left out', r.tests_before.base_sha === '' && JSON.stringify(r.tests_before.reasons) === '["no_tests"]'
  && r.tests_before.kinds.assertion === 0 && r.tests_before.kinds.passed === 0, JSON.stringify(r.tests_before));
ok('the unclassified tests are named apart and do not stop the path', assess('plan', { statusCode: 200, body: { ...fit, kinds: kinds({ unclassified: 1 }),
  unclassified: [{ file: 'test/acceptance/ROA-11/c.test.mts', name: 'c', kind: 'unclassified' }] } }).ok === true);

// ---------------------------------------------------------------- what the record and Linear are given

const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-06T10:52:43.597Z', replay: null };
const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
const TAG = 'tests/ROA-11/v1';
const issue = { id: 'uuid-ROA-11', key: 'ROA-11', title: 'Read the forecast', url: 'https://linear.app/x/ROA-11', text: '### 1. It works', labels: ['Feature', 'Maintainer'], updated_at: '2026-12-01T00:00:00Z' };
const plannedRow = { id: 1, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: 'ROA-11', tests_tag: TAG, head_sha: commitOf(TAG), run_id: 'rplan', started_at: '2026-12-04T08:00:00.000Z' };
const pickWith = (rows, tags) => run(code('Pick one issue'), { 'Parse configuration': base, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': rows }, { statusCode: 200, body: tags })[0].json;
const planPick = pickWith([{}], []);
const writePick = pickWith([plannedRow], [{ ref: 'refs/tags/' + TAG, object: { sha: commitOf(TAG), type: 'commit' } }]);
const gated = { 'Assess the gate': { ok: true, gate: { outcome: 'allow' } } };
const record = (pick, steps) => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': pick, 'Assess the budget': { ok: true, held: [] }, ...gated, ...steps }, {}, { executionId: 950 })[0].json;
const said = (rec) => (rec.report && rec.report.variables ? String(rec.report.variables.body || '') : '');
const assessed = (pick, body) => run(code('Assess the tests'), { 'Pick one issue': pick, 'Prepare run': prepared }, { statusCode: 200, body })[0].json;

// A planning run whose set is not fit: the planner ran, the plan held, and the tests were not tagged.
const planUnfit = record(planPick, {
  'Note the run': { started: true, run_id: 'r1' }, 'Prepare run': { ok: true, workspace_id: 'w1', base_sha: 'a'.repeat(40), merge: null },
  'Assess run': { ok: true, cause: '', head_sha: 'b'.repeat(40), summary: '', final_message: '{}', metrics: {}, findings: '{}', harness: '{"skills":null}' },
  'Check the plan': { ok: true, plan: '{}' }, 'Assess the tests': assessed(planPick, unfit),
});
ok('planning with a set that is not fit ends as tests_unfit, and nothing is tagged', planUnfit.cause === 'tests_unfit' && planUnfit.row.tests_tag === '', JSON.stringify([planUnfit.cause, planUnfit.row.tests_tag]));
const h = JSON.parse(planUnfit.row.harness);
ok('its harness keeps what the run had and the check, with no name of a test', h.skills === null && h.tests_before.kinds.undefined_step === 1 && h.tests_before.outside_broken === 2
  && !planUnfit.row.harness.includes('Scenario: x'), planUnfit.row.harness);
ok('the names are in the detail of the row', planUnfit.row.detail.includes('test/acceptance/ROA-11/a.feature > Scenario: x'), planUnfit.row.detail);
ok('the issue goes back to the backlog without the label, and Linear is told why with no test named', planUnfit.report !== null && /issueRemoveLabel/.test(planUnfit.report.query)
  && said(planUnfit).includes('the agreed tests did not fail only for want of the change') && !said(planUnfit).includes('Scenario: x') && !said(planUnfit).includes('test/b.test.mts'), said(planUnfit));

// A writer whose set the default branch broke: no model was started, and the attempt is not counted.
const writeBroken = record(writePick, {
  'Prepare run': { ok: true, workspace_id: 'w1', base_sha: commitOf(TAG), merge: { outcome: 'merged', default_sha: 'd'.repeat(40), head_sha: 'e'.repeat(40), conflicts: [], appended: [] } },
  'Assess the tests': assessed(writePick, unfit),
});
ok('a writer on a default branch that broke the set ends as tests_broken_by_default', writeBroken.cause === 'tests_broken_by_default', writeBroken.cause);
ok('with no run, so the attempt is not counted', writeBroken.row.run_id === '', JSON.stringify(writeBroken.row.run_id));
ok('and the issue goes back to the backlog with the reason said', writeBroken.report !== null && /issueRemoveLabel/.test(writeBroken.report.query)
  && said(writeBroken).includes('since the default branch moved'), said(writeBroken));
const counted = run(code('Pick one issue'), { 'Parse configuration': base, 'Choose the issue': { issue, pull_request: null },
  'Read the planned tests': [plannedRow, { id: 2, source: 'loop', stage: 'write', outcome: 'failed', cause: writeBroken.cause, issue_key: 'ROA-11', tests_tag: TAG, base_sha: commitOf(TAG), run_id: writeBroken.row.run_id, started_at: '2026-12-06T08:00:00.000Z' }] },
  { statusCode: 200, body: [{ ref: 'refs/tags/' + TAG, object: { sha: commitOf(TAG), type: 'commit' } }] })[0].json;
ok('the next pick of the issue makes its first attempt again', counted.attempt === 1, String(counted.attempt));
// The cause alone keeps such a row out of the count, even with a run recorded, as a row written by mistake might have.
const withRun = run(code('Pick one issue'), { 'Parse configuration': base, 'Choose the issue': { issue, pull_request: null },
  'Read the planned tests': [plannedRow, { id: 2, source: 'loop', stage: 'write', outcome: 'failed', cause: 'tests_broken_by_default', issue_key: 'ROA-11', tests_tag: TAG, base_sha: commitOf(TAG), run_id: 'r-mistaken', started_at: '2026-12-06T08:00:00.000Z' },
    { id: 3, source: 'loop', stage: 'write', outcome: 'failed', cause: 'check_failed', issue_key: 'ROA-11', tests_tag: TAG, base_sha: commitOf(TAG), run_id: 'r3', started_at: '2026-12-06T09:00:00.000Z' }] },
  { statusCode: 200, body: [{ ref: 'refs/tags/' + TAG, object: { sha: commitOf(TAG), type: 'commit' } }] })[0].json;
ok('a row of tests_broken_by_default is never an attempt, even with a run, while a failed check beside it is', withRun.attempt === 2, String(withRun.attempt));

// ---------------------------------------------------------------- the time each check is given

const p = paramsOf('issue-to-pull-request.js', 'Check the tests');
const evalExpr = (text, stage) => new Function('$', 'return ' + text.replace(/^=\{\{|\}\}$/g, ''))((name) => ({ first: () => ({ json: name === 'Pick one issue' ? { stage, issue: { key: 'ROA-11' } } : { config } }) }));
ok('a plan\'s check asks for the longer time for each run of the suite', JSON.parse(evalExpr(p.jsonBody, 'plan')).timeout_s === config.tests_before.timeout_s && evalExpr(p.options.timeout, 'plan') === config.tests_before.request_timeout_ms.plan, p.jsonBody);
ok('a writer\'s recheck asks for its own short time, and waits no longer than two runs, the clones and the type check (D-108)', JSON.parse(evalExpr(p.jsonBody, 'write')).timeout_s === 300
  && evalExpr(p.options.timeout, 'write') === (2 * 300 + 60 + 120) * 1000, String(evalExpr(p.options.timeout, 'write')));
ok('the writer\'s attempt with its recheck, the check and CI leaves two minutes of the hour', config.run.caps.wall_clock_s + config.tests_before.request_timeout_ms.write / 1000 + 900 + 600 + 120 <= 3600);

end();
