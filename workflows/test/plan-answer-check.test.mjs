// The check of a planning run's answer during the run (GitHub issue 54, D-074). The workflow sends answer_check with a
// planning run, so that the runner has the control service check each answer the harness would hand over and the session
// is asked again while a check finds a fault. It copies what the run record keeps of those checks into the harness column.
// Each body sent to the runner is put through the runner's own validator, and each plan request through the control
// service's, which `npm test` compiles under dist/.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, run } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const { ok, end } = counter();

const load = async (relative) => {
  try {
    return await import(new URL(relative, import.meta.url));
  } catch (e) {
    console.log('FAIL the services are not compiled, so their validators cannot be loaded: run npm test first (' + e.message + ')');
    process.exit(1);
  }
};
const runnerCheck = await load('../../services/runner/dist/src/validate.js');
const controlCheck = await load('../../services/control/dist/src/validate.js');

const SOURCE = readFileSync(new URL('../src/issue-to-pull-request.js', import.meta.url), 'utf8');
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-05T10:52:43.597Z', replay: null };
const hosts = new Set(Object.values(config.models).map((m) => new URL(m.upstream).host));
const takes = (parse) => { try { parse(); return true; } catch (e) { return e.message; } };
const sha = (c) => c.repeat(40);
const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
const tagsOf = (...refs) => ({ statusCode: 200, body: refs.map((x) => ({ ref: 'refs/tags/' + x, object: { sha: commitOf(x), type: 'commit' } })) });
const TAG = 'tests/ROA-11/v1';
const TWO = '### 1. It works\n### 2. It is fast';
const issueOf = (text = TWO, key = 'ROA-11') => ({ id: 'uuid-' + key, key, title: 'Read the forecast', url: 'https://linear.app/x/' + key, text, labels: ['Feature', 'Maintainer'], updated_at: '2026-12-01T00:00:00Z' });
const plannedRow = () => ({ id: 1, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: 'ROA-11', tests_tag: TAG, head_sha: commitOf(TAG), run_id: 'rplan', started_at: '2026-12-04T08:00:00.000Z' });
const pickWith = ({ rows = [], tags = tagsOf(), b = base, cfg = config, issue = issueOf(), pull = null } = {}) => run(code('Pick one issue'), {
  'Parse configuration': { ...b, config: cfg }, 'Choose the issue': { issue, pull_request: pull }, 'Read the planned tests': rows.length > 0 ? rows : [{}],
}, tags)[0].json;
const replayBase = { ...base, replay: { issue_key: 'ROA-11', model: config.without_router.writer_model, stage: 'write', effort: '', cost_cap_usd: 0, set: false, expect: '' } };
const holdsOf = (pick) => run(code('Plan the spend'), { 'Parse configuration': base, 'Pick one issue': pick, 'Choose the issue': { issue: { key: pick.issue.key } } }, {}).map((i) => i.json);
// A writer's workspace is made at the commit of its agreed tests, a planner's at the default branch.
const prepare = (pick, at = sha('a')) => run(code('Prepare run'), { 'Pick one issue': pick, 'Plan the spend': holdsOf(pick) },
  { statusCode: 201, body: { workspace_id: 'w1', base_sha: at, deps: { status: 'ready' } } })[0].json;

// ---------------------------------------------------------------- the check a planning run carries

ok('the configuration gives the planner two tries and the text that asks again', config.planner.answer_tries === 2 && typeof config.prompts.planner_again === 'string'
  && config.prompts.planner_again.split('{{findings}}').length === 2);
const plan = pickWith();
const check = plan.run_body && plan.run_body.answer_check;
ok('a planning run carries the check of its answer: the issue, its criteria, the tries and the text that asks again', plan.stage === 'plan' && !!check
  && JSON.stringify(check) === JSON.stringify({ kind: 'plan', issue_key: 'ROA-11', criteria: ['1', '2'], tries: 2, again_prompt: config.prompts.planner_again }), JSON.stringify(check));
ok('with the same criteria the workflow checks the plan against after the run', !!check && JSON.stringify(check.criteria) === JSON.stringify(plan.criteria));
const prep = prepare(plan);
ok('Prepare run passes it on as it is', prep.ok === true && !!prep.start_body && JSON.stringify(prep.start_body.answer_check) === JSON.stringify(check), JSON.stringify(prep.start_body && prep.start_body.answer_check));
ok('and the runner takes the body that starts the run', takes(() => runnerCheck.parseRunRequest(prep.start_body, hosts)) === true, String(takes(() => runnerCheck.parseRunRequest(prep.start_body, hosts))));
// A replay is of a writer, of the gate or of a review and never plans, so every planning run is a live one, and each carries the check.
const replayOf = (stage) => () => run(code('Parse configuration'), { 'Replay request': { body: { issue_key: 'ROA-11', model: config.without_router.writer_model, stage } } }, { value: JSON.stringify(config) });
ok('a replay of planning is refused before anything starts, so the planner is never started without the check', takes(replayOf('plan')) === 'a replay is of the stage write, gate or review'
  && takes(replayOf('write')) === true && takes(replayOf('gate')) === true, String(takes(replayOf('plan'))));
const replayed = pickWith({ b: replayBase, rows: [plannedRow()], tags: tagsOf(TAG) });
ok('a replay of a writer carries none, and the runner takes its start', replayed.stage === 'write' && replayed.replay === true && !('answer_check' in replayed.run_body)
  && takes(() => runnerCheck.parseRunRequest(prepare(replayed, commitOf(TAG)).start_body, hosts)) === true, JSON.stringify([replayed.stage, replayed.replay]));

// ---------------------------------------------------------------- what carries none

const write = pickWith({ rows: [plannedRow()], tags: tagsOf(TAG) });
ok('a write carries none', write.stage === 'write' && !!write.run_body && !('answer_check' in write.run_body), JSON.stringify(write.stage));
const pull = { number: 7, head_ref: 'issue/ROA-11-read-the-forecast', head_sha: sha('2'), url: 'https://github.com/x/pull/7', draft: false };
const update = pickWith({ rows: [plannedRow()], tags: tagsOf(TAG), pull });
ok('an update carries none', update.stage === 'update' && !('answer_check' in update.run_body), update.stage);
const lineOfCode = (name) => SOURCE.slice(SOURCE.indexOf("name: '" + name + "'"), SOURCE.indexOf("name: '" + name + "'") + 200000);
const pickCode = code('Pick one issue');
const reviewCode = code('Compose the review');
ok('only Pick one issue names a plan check, and only Compose the review a check of the verdict, so a settling run carries none (D-092)', (SOURCE.match(/answer_check\b/g) || []).length === (pickCode.match(/answer_check\b/g) || []).length + (reviewCode.match(/answer_check\b/g) || []).length
  && (pickCode.match(/answer_check\b/g) || []).length > 0 && !pickCode.includes("kind: 'review'") && reviewCode.includes("answer_check: { kind: 'review'") && !reviewCode.includes("kind: 'plan'"));
for (const [label, cfg] of [['no tries', { ...config, planner: { ...config.planner, answer_tries: 0 } }], ['a stored configuration from before the check', { ...config, planner: { ...config.planner, answer_tries: undefined } }],
  ['tries that are not a whole number', { ...config, planner: { ...config.planner, answer_tries: 1.5 } }], ['tries given as text', { ...config, planner: { ...config.planner, answer_tries: '2' } }]]) {
  const p = pickWith({ cfg });
  ok('a planning run with ' + label + ' carries none, and the runner takes it', p.stage === 'plan' && !('answer_check' in p.run_body) && takes(() => runnerCheck.parseRunRequest(prepare(p).start_body, hosts)) === true);
}

// An issue whose criteria the runner would refuse in a check still runs as it does today, and its plan's check after the run
// ends with plan_check_error, since the control service refuses the same criteria.
const many = Array.from({ length: 51 }, (_, i) => '### ' + (i + 1) + '. Criterion ' + (i + 1)).join('\n');
const fifty = Array.from({ length: 50 }, (_, i) => '### ' + (i + 1) + '. Criterion ' + (i + 1)).join('\n');
for (const [label, text] of [['a criterion twice', '### 1. It works\n### 1. It works again\n### 2. It is fast'], ['51 criteria', many]]) {
  const p = pickWith({ issue: issueOf(text) });
  const start = prepare(p).start_body;
  ok('an issue with ' + label + ': the planning run carries no check and the runner takes it, so it does not end as run_not_started', p.stage === 'plan' && !('answer_check' in p.run_body)
    && takes(() => runnerCheck.parseRunRequest(start, hosts)) === true, String(takes(() => runnerCheck.parseRunRequest(start, hosts))));
  ok('the runner would refuse a check with those criteria', takes(() => runnerCheck.parseRunRequest({ ...start, answer_check: { kind: 'plan', issue_key: 'ROA-11', criteria: p.criteria, tries: 2, again_prompt: config.prompts.planner_again } }, hosts)) !== true);
  ok('and the control service refuses them after the run, which ends as plan_check_error', takes(() => controlCheck.parsePlanRequest({ output: '{}', issue_key: 'ROA-11', criteria: p.criteria })) !== true);
}
const atFifty = pickWith({ issue: issueOf(fifty) });
ok('fifty criteria are still checked', !!atFifty.run_body.answer_check && atFifty.run_body.answer_check.criteria.length === 50 && takes(() => runnerCheck.parseRunRequest(prepare(atFifty).start_body, hosts)) === true);
const checkPlanCode = code('Check the plan');
ok('a plan request the control service refuses still ends as plan_check_error', /if \(res\.statusCode !== 200\) \{ cause = 'plan_check_error'/.test(checkPlanCode));

// ---------------------------------------------------------------- what the Run log keeps of the checks

const note = { started: true, run_id: 'r1', start_status: 202 };
const runRecord = (extra) => ({ statusCode: 200, body: { status: 'done', findings: [], summary_findings: [], result: { outcome: 'completed', final_message: '{}' }, exit: { code: 0, timed_out: false, oom_killed: false }, usage: {}, stats: {}, applied: true, head_sha: sha('b'), ...extra } });
const harnessOf = (record) => JSON.parse(run(code('Assess run'), { 'Pick one issue': plan, 'Note the run': note, 'Parse configuration': base }, record)[0].json.harness);
const checked = [
  { n: 1, at: '2026-12-05T10:00:00.000Z', valid: false, findings: 2, rules: ['maxLength', 'not_one_object'], detail: 'the text of a finding' },
  { n: 2, at: '2026-12-05T10:01:00.000Z', valid: true, findings: 0, rules: [] },
];
let h = harnessOf(runRecord({ answer_checks: checked }));
ok('the harness column gains answer_checks: the number of each answer, whether it was taken and the rules that failed', JSON.stringify(h.answer_checks)
  === JSON.stringify([{ n: 1, valid: false, rules: ['maxLength', 'not_one_object'] }, { n: 2, valid: true, rules: [] }]), JSON.stringify(h.answer_checks));
ok('and keeps what it held before', h.outcome === 'completed' && 'cost_cap_reached' in h && 'exit' in h);
ok('nothing else of the run record\'s checks reaches the Run log', !JSON.stringify(h).includes('the text of a finding') && !JSON.stringify(h).includes('2026-12-05T10:00') && !JSON.stringify(h).includes('"findings"'));
ok('a run with none has null', harnessOf(runRecord({})).answer_checks === null && harnessOf(runRecord({ answer_checks: [] })).answer_checks === null
  && harnessOf(runRecord({ answer_checks: 'x' })).answer_checks === null);
h = harnessOf(runRecord({ answer_checks: [{ n: 1, valid: null, findings: 0, rules: [], detail: 'the control service gave no answer' }] }));
ok('a check that could not be made keeps valid null, without its detail', JSON.stringify(h.answer_checks) === JSON.stringify([{ n: 1, valid: null, rules: [] }]), JSON.stringify(h.answer_checks));
h = harnessOf(runRecord({ answer_checks: [{ n: 1.5, valid: 'no', rules: ['ok_rule', 'not a rule', '9starts_with_a_digit', 'x'.repeat(65), 5, ...Array.from({ length: 30 }, (_, i) => 'r' + i)] }, 'not an object', null, { n: 4 }, { n: 5 }] }));
ok('each entry holds an integer or null, a boolean or null, and at most 20 rules of the runner\'s form, and at most 3 entries are kept', Array.isArray(h.answer_checks) && h.answer_checks.length === 3
  && h.answer_checks[0].n === null && h.answer_checks[0].valid === null && h.answer_checks[0].rules.length === 20 && h.answer_checks[0].rules[0] === 'ok_rule'
  && h.answer_checks[0].rules.every((r) => /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(r))
  && JSON.stringify(h.answer_checks[1]) === JSON.stringify({ n: null, valid: null, rules: [] }) && JSON.stringify(h.answer_checks[2]) === JSON.stringify({ n: null, valid: null, rules: [] }), JSON.stringify(h.answer_checks));
ok('the keys of an entry are those three alone', Array.isArray(h.answer_checks) && h.answer_checks.length > 0 && h.answer_checks.every((e) => Object.keys(e).join() === 'n,valid,rules'));
const writeHarness = JSON.parse(run(code('Assess run'), { 'Pick one issue': write, 'Note the run': note, 'Parse configuration': base }, runRecord({}))[0].json.harness);
ok('a writer\'s run has null as well', writeHarness.answer_checks === null);

// ---------------------------------------------------------------- the skill set of a run (D-087)
const tree = 'c'.repeat(40);
h = harnessOf(runRecord({ skills: { tree, names: ['code-review', 'tdd'], extra: 'not kept' } }));
ok('the harness column gains skills: the tree id of .claude/skills and the skills the runner read at the run\'s commit', JSON.stringify(h.skills) === JSON.stringify({ tree, names: ['code-review', 'tdd'] }), JSON.stringify(h.skills));
const writerSkills = JSON.parse(run(code('Assess run'), { 'Pick one issue': write, 'Note the run': note, 'Parse configuration': base }, runRecord({ skills: { tree, names: ['tdd'] } }))[0].json.harness);
ok('a writer\'s run records its skill set the same way', JSON.stringify(writerSkills.skills) === JSON.stringify({ tree, names: ['tdd'] }), JSON.stringify(writerSkills.skills));
ok('a commit without the folder keeps a tree of null and no names', JSON.stringify(harnessOf(runRecord({ skills: { tree: null, names: [] } })).skills) === JSON.stringify({ tree: null, names: [] }));
ok('a record without a skill set, or with null, has null', harnessOf(runRecord({})).skills === null && harnessOf(runRecord({ skills: null })).skills === null && harnessOf(runRecord({ skills: 'x' })).skills === null);
h = harnessOf(runRecord({ skills: { tree: 'not a tree id', names: ['ok-name', 'Not OK', 'x'.repeat(65), 7, '../up', ...Array.from({ length: 40 }, (_, i) => 's' + i)] } }));
ok('a tree that is no id is null, and only names of the harness\'s form are kept, at most 32 of what was given', h.skills.tree === null && h.skills.names[0] === 'ok-name'
  && h.skills.names.every((s) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(s)) && h.skills.names.length <= 32 && !h.skills.names.includes('../up'), JSON.stringify(h.skills));

// ---------------------------------------------------------------- what Linear is told of a plan that cannot be taken

const plain = (text) => typeof text === 'string' && text.length > 0 && !text.includes(String.fromCharCode(0x2014)) && !text.includes(';')
  && !/\b(evaluation|calibration|canary|replay|demo|benchmark|measur\w*|the owner|JSON object in the agreed)\b/i.test(text);
const record = (steps) => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': plan, 'Assess the budget': { ok: true, held: [] }, 'Assess the gate': { ok: true, gate: { outcome: 'allow' } },
  'Note the run': { started: true, run_id: 'r1' }, 'Prepare run': { ok: true, workspace_id: 'w1', base_sha: sha('a'), merge: null },
  'Assess run': { ok: true, cause: '', head_sha: sha('b'), summary: '', final_message: '{}', metrics: {}, findings: '{}', harness: '{}' }, ...steps }, {}, { executionId: 940 })[0].json;
const invalid = record({ 'Check the plan': { ok: false, cause: 'plan_invalid', detail: '[{"pointer":"","rule":"not_one_object"}]' } });
const said = invalid.report && invalid.report.variables.body;
ok('a plan that cannot be taken still goes to the backlog without the label', invalid.cause === 'plan_invalid' && invalid.report !== null && /issueRemoveLabel/.test(invalid.report.query), invalid.cause);
ok('its comment says the plan could not be taken, and no longer that it did not hold up', typeof said === 'string' && said.includes('ended without a pull request: the plan could not be taken.')
  && !said.includes('did not hold up'), said);
// Each rule that can give plan_invalid, and the words of the comment that ask for what it found missing.
const asked = [
  ['not_one_object, not_json, too_long, too_deep, too_many_tokens', 'A plan is asked for as one JSON object and nothing else, in the form set for a plan and within its limits'],
  ['duplicate_key', 'with no field twice'],
  ['the schema: required, additionalProperties, type, enum, pattern, maxLength, minItems, maxItems, uniqueItems', 'in the form set for a plan and within its limits'],
  ['issue_key', 'It is for this issue'],
  ['unknown_criterion, criterion_repeated, criterion_unmapped', 'names every acceptance criterion of the issue once and no other'],
  ['acceptance_folder and test_file for a test', 'gives each a test file in the acceptance directory of the issue, ending in `.test.mts` or `.feature`'],
  ['test_repeated, test_shared', 'with no test named twice'],
  ['path and dot_segment', 'Every file it names is a plain relative path with no hidden file or folder'],
  ['acceptance_folder for a file to change', 'no file to change is under the acceptance tests'],
];
for (const [rules, words] of asked) ok('the comment asks for what ' + rules + ' finds missing', typeof said === 'string' && said.includes(words), said);
ok('in plain words, with nothing of the plan or the findings in it', plain(said) && !said.includes('not_one_object') && !said.includes('pointer'), said);
const sourceRules = [...new Set([...readFileSync(new URL('../../services/control/src/decisions.ts', import.meta.url), 'utf8')
  .slice(0, readFileSync(new URL('../../services/control/src/decisions.ts', import.meta.url), 'utf8').indexOf('// ------------------------------------------------------------------ route'))
  .matchAll(/push\([^,]+, '([a-z_]+)'/g)].map((m) => m[1]))].sort();
ok('the rules of the check of a plan are the ones the comment was worded for', JSON.stringify(sourceRules) === JSON.stringify(['acceptance_folder', 'criterion_repeated', 'criterion_unmapped', 'dot_segment', 'issue_key', 'path', 'test_file', 'test_repeated', 'test_shared', 'unknown_criterion']), JSON.stringify(sourceRules));

end();
