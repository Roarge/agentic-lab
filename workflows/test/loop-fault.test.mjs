// A fault of the loop itself is written to the table Notices once the row is in the Run log (GitHub issue 26, D-147), so
// that scripts/file-findings.py can open an issue in this repository. A cause listed in findings.loop_causes, a reservation
// left open and two failed checks alike are noted. A cause of the writer, of the gate or of the budget is not. The notice
// holds the event, the cause, the stage, the issue, the row and the execution, and never the row's detail.
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, conditionOf, graphOf, missingEdges, run, targets, sources } from './lib.mjs';

const F = 'issue-to-pull-request.js';
const code = codeNodes(F);
const { ok, end } = counter();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = (v) => JSON.stringify(v);

const generated = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const FINDINGS = generated.findings || { found_label: 'Found in other work', found_per_row: 3, found_note_chars: 600, loop_causes: ['run_lost', 'verify_error'], events: ['loop_fault'], harmless_drop: 1, from_notice: 0 };
const config = { ...generated, findings: FINDINGS };
const parsed = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-10T08:00:00.000Z', replay: null };
const FIXTURE = JSON.parse(readFileSync(new URL('../../scripts/fixtures/fault-notices.json', import.meta.url), 'utf8'));
const TOKEN = 'ghs_' + 'Q1w2E3r4'.repeat(5);

// ---------------------------------------------------------------- where it sits

ok('the check of the report leads to the question, and both of its answers to the set of replays', missingEdges(F, [
  ['Check the report', 0, 'Fault in the loop?'], ['Fault in the loop?', 0, 'Note the fault'], ['Note the fault', 0, 'Write the fault notice'],
  ['Write the fault notice', 0, 'From a replay set?'], ['Fault in the loop?', 1, 'From a replay set?'],
]) === '', missingEdges(F, [['Check the report', 0, 'Fault in the loop?']]));
ok('nothing else leads to the set of replays', same(sources(F, 'From a replay set?').sort(), [['Fault in the loop?', 1], ['Write the fault notice', 0]]), shown(sources(F, 'From a replay set?')));
ok('the check of the report leads nowhere else', same(targets(F, 'Check the report', 0), ['Fault in the loop?']));
const write = graphOf(F).node('Write the fault notice');
ok('the notice is an insert into Notices, and one that fails goes on to the set of replays', write.parameters.operation === 'insert' && write.parameters.dataTableId.cachedResultName === 'Notices'
  && write.onError === 'continueRegularOutput' && write.alwaysOutputData === true && write.parameters.columns.mappingMode === 'autoMapInputData', shown(write));
ok('the three nodes have a place in the Log lane', ['Fault in the loop?', 'Note the fault', 'Write the fault notice'].every((n) => Array.isArray(graphOf(F).node(n).position)));

// ---------------------------------------------------------------- what is noted

const pick = { issue: { id: 'uuid-ROA-12', key: 'ROA-12' }, stage: 'write', replay: false, tests_tag: 'tests/ROA-12/v1' };
const recordOf = (cause, extra = {}) => ({ outcome: cause ? 'failed' : 'pull_request', cause, ended_alike: false, report: null, returned: false, row: { cause, detail: 'held the key ' + TOKEN } , ...extra });
const rowOf = (extra = {}) => ({ source: 'loop', stage: 'write', issue_key: 'ROA-12', tests_tag: 'tests/ROA-12/v1', cause: '', detail: 'held the key ' + TOKEN, budget_open: '', ...extra });
const ranWith = (record, row, p = pick, conf = parsed) => ({ 'Parse configuration': conf, 'Pick one issue': p, 'Build the record': record, 'Run log row': row, 'Write run log': { id: 812 } });
const evaluate = (text, ranNodes) => {
  const $ = (name) => {
    if (!(name in ranNodes)) return { isExecuted: false, first: () => { throw new Error('Referenced node is unexecuted: ' + name); } };
    const items = [{ json: ranNodes[name] }];
    return { isExecuted: true, first: () => items[0], last: () => items[0], all: () => items };
  };
  return new Function('$', '$json', 'return (' + text + ');')($, {});
};
const decide = (nodes) => evaluate(conditionOf(F, 'Fault in the loop?'), nodes);
const note = (nodes) => run(code('Note the fault'), nodes, {}, { executionId: 4410 }).map((i) => i.json);

let at = ranWith(recordOf('run_lost'), rowOf({ cause: 'run_lost' }));
let n = note(at);
ok('a listed cause of the loop is a fault', decide(at) === true && n.length === 1 && n[0].event === 'loop_fault', shown(n));
ok('its notice has the form the filing script reads', n[0].text === FIXTURE.find((f) => f.id === 101).text && n[0].workflow === 'Issue to pull request' && n[0].execution_id === '4410'
  && n[0].sent === false && n[0].seen === false && typeof n[0].at === 'string', shown(n[0]));
ok('and holds nothing of the detail, and no key', !JSON.stringify(n).includes(TOKEN) && !JSON.stringify(n).includes('held the key'));
ok('the listed causes are the configuration\'s', FINDINGS.loop_causes.includes('run_lost'));
for (const cause of ['check_failed', 'check_timed_out', 'review_blocking', 'identity_leak', 'gate_person', 'gate_refuse', 'gate_unavailable', 'gate_gave_up', 'budget_stop', 'budget_month', 'run_no_answer', '']) {
  at = ranWith(recordOf(cause), rowOf({ cause }));
  ok('the cause ' + (cause || 'none') + ' is no fault of the loop', decide(at) === false, cause);
}
at = ranWith(recordOf('check_failed'), rowOf({ cause: 'check_failed', budget_open: 'e4410-run status 503' }));
n = note(at);
ok('a reservation left open is a fault, whatever the cause', decide(at) === true && n.length === 1 && n[0].event === 'loop_fault' && n[0].text === FIXTURE.find((f) => f.id === 102).text, shown(n));
ok('and the open references are not in it', !n[0].text.includes('e4410-run'));
at = ranWith(recordOf('run_lost'), rowOf({ cause: 'run_lost', budget_open: 'e4410-run no answer' }));
ok('a fault with a reservation left open gives both notices', same(note(at).map((x) => x.event), ['loop_fault', 'loop_fault']));
at = { ...ranWith(recordOf('check_failed', { ended_alike: true }), rowOf({ cause: 'check_failed' })), 'Write run log': { id: 813 } };
n = note(at);
ok('two failed checks alike are a suspicion of the tests', decide(at) === true && n.length === 1 && n[0].event === 'tests_suspect' && n[0].text === FIXTURE.find((f) => f.id === 103).text, shown(n));
at = { ...ranWith(recordOf('verify_error'), rowOf({ source: 'replay', stage: 'plan', issue_key: 'ROA-7', cause: 'verify_error' }), { ...pick, replay: true, stage: 'plan', issue: { key: 'ROA-7' } }), 'Write run log': { id: 820 } };
n = note(at);
ok('a fault in a replay says so', decide(at) === true && n.length === 1 && n[0].text === FIXTURE.find((f) => f.id === 104).text, shown(n));
const noFindings = { ...parsed, config: { ...config, findings: undefined } };
at = ranWith(recordOf('run_lost', { ended_alike: true }), rowOf({ cause: 'run_lost', budget_open: 'x' }), pick, noFindings);
ok('without the findings section nothing is noted', decide(at) === false);
// The question and the code agree, so that an item always reaches the set of replays.
for (const [label, record, row] of [['nothing', recordOf(''), rowOf()], ['a writer\'s cause', recordOf('check_failed'), rowOf({ cause: 'check_failed' })],
  ['a fault', recordOf('run_lost'), rowOf({ cause: 'run_lost' })], ['an open hold', recordOf(''), rowOf({ budget_open: 'x' })], ['two alike', recordOf('check_failed', { ended_alike: true }), rowOf({ cause: 'check_failed' })]]) {
  at = ranWith(record, row);
  ok('the question and the note agree on ' + label, decide(at) === (note(at).length > 0));
}

// ---------------------------------------------------------------- Build the record says when two failed checks were alike

const sha = (c) => c.repeat(40);
const OUTPUT = 'FAIL test/acceptance/a.test.mts > reads the forecast\nAssertionError: expected 1 to be 2\nTests 1 failed';
const writePick = { issue: { id: 'uuid-ROA-12', key: 'ROA-12', title: 't', url: 'u', updated_at: '' }, stage: 'write', branch: 'issue/ROA-12-t', tests_tag: 'tests/ROA-12/v1', tests_sha: sha('e'), replay: false,
  model_id: config.without_router.writer_model, provider: 'anthropic', pseudonym: 'A Name', effort: 'medium', criteria: ['1'], attempt: 2, attempts_max: 5, may_return: true, left_branches: [],
  earlier_failure: OUTPUT, earlier_failure_row: 800, run_body: { caps: config.run.caps } };
const failed = (output) => run(code('Build the record'), { 'Parse configuration': parsed, 'Pick one issue': writePick, 'Assess the budget': { ok: true, held: [] },
  'Assess the gate': { ok: true, gate: { outcome: 'allow' } }, 'Note the run': { started: true, run_id: 'r1' }, 'Prepare run': { ok: true, workspace_id: 'w1', base_sha: sha('e'), merge: null },
  'Assess run': { ok: true, cause: '', head_sha: sha('b'), metrics: {}, findings: '{}', harness: '{}', summary: '' },
  'Assess checks': { ok: false, cause: 'check_failed', detail: 'exit 1', verify_output: output, verify_exit: 1, verify_ms: 1 } }, {}, { executionId: 4415 })[0].json;
ok('a second failure alike is said to have ended alike', failed(OUTPUT).ended_alike === true, shown(failed(OUTPUT).ended_alike));
ok('another failure is not', failed('FAIL something else').ended_alike === false);

end();
