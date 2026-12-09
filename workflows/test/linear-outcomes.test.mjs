// The labels that say in Linear what became of an issue the loop took (D-142): `Held for a person`, `Closed unmerged` and
// `Failed`. The loop's report puts on the one that applies and takes the others off, and a label that does not exist in
// Linear is simply not asked for. The gate, the reuse of its answer and a takeover never see them. A failed execution
// marks its issue in `When the loop fails`.
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, conditionOf, missingEdges, paramsOf, run } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const fails = codeNodes('when-the-loop-fails.js');
const { ok, end } = counter();

const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const NAMES = { held: 'Held for a person', closed: 'Closed unmerged', failed: 'Failed' };
const WORDS = /evaluat|calibrat|canary|replay|demo/i;

ok('no outcome label names what the loop measures', Object.values(NAMES).every((n) => !WORDS.test(n)));

// ---------------------------------------------------------------- the query finds the labels by name

const parsed = run(code('Parse configuration'), {}, [{ value: JSON.stringify(config) }])[0].json;
ok('the query for ready issues asks for the outcome labels by their names', JSON.stringify(parsed.find_ready.variables.outcomeNames) === JSON.stringify(Object.values(NAMES))
  && parsed.find_ready.query.includes('outcome: issueLabels(first: 50, filter: { name: { in: $outcomeNames } }) { nodes { id name team { id } } }')
  && parsed.find_ready.query.includes('labels { nodes { id name } }'), parsed.find_ready.query);
ok('and the names come with the configuration', JSON.stringify(parsed.outcome_labels) === JSON.stringify(NAMES));

const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-09T08:00:00.000Z', replay: null, outcome_labels: NAMES };
const TEAM = config.linear.team_id;
const found = [{ id: 'lb-held', name: NAMES.held, team: { id: TEAM } }, { id: 'lb-closed', name: NAMES.closed, team: null }, { id: 'lb-failed', name: NAMES.failed, team: { id: TEAM } },
  { id: 'lb-other-team', name: NAMES.failed, team: { id: 'another' } }];
const answer = (labels, outcome = found) => ({ data: { busy: { nodes: [] }, outcome: { nodes: outcome }, ready: { nodes: [{ id: 'uuid-ROA-11', identifier: 'ROA-11', number: 11, title: 'Read the forecast',
  description: 'x', url: 'https://linear.app/x/ROA-11', updatedAt: '2026-12-04T09:40:00.000Z', labels: { nodes: labels }, inverseRelations: { nodes: [] } }] } } });
const choose = (labels, outcome, b = base) => run(code('Choose the issue'), { 'Parse configuration': b, 'Choose a hand-back': { known: true, at_limit: false, pull_requests: [] }, 'Find ready issues': answer(labels, outcome) },
  { statusCode: 200, body: { limit: 1, lease_minutes: 70, state: 'ok', held: [] } })[0].json;

let c = choose([{ id: 'lb-feature', name: 'Feature' }, { id: 'lb-failed', name: NAMES.failed }, { id: 'lb-held', name: NAMES.held }]);
ok('an outcome label is left out of the issue\'s labels, so the gate reads the issue as before', JSON.stringify(c.issue.labels) === JSON.stringify(['Feature']), JSON.stringify(c.issue.labels));
ok('the ids of the labels are kept apart, a label of the team before one of another team', c.outcome.ids.held === 'lb-held' && c.outcome.ids.closed === 'lb-closed' && c.outcome.ids.failed === 'lb-failed'
  && JSON.stringify(c.outcome.on) === JSON.stringify(['lb-failed', 'lb-held']), JSON.stringify(c.outcome));
c = choose([{ id: 'lb-feature', name: 'Feature' }], []);
ok('labels that do not exist in Linear have no id', c.outcome.ids.held === '' && c.outcome.ids.closed === '' && c.outcome.ids.failed === '' && c.outcome.on.length === 0);
c = choose([{ id: 'lb-feature', name: 'Feature' }], [{ id: 'lb-x', name: NAMES.failed, team: { id: 'another' } }]);
ok('nor does a label of another team', c.outcome.ids.failed === '');

// ---------------------------------------------------------------- the report puts on the one that applies

const sha = (x) => x.repeat(40);
const writePick = { issue: { id: 'uuid-ROA-11', key: 'ROA-11', title: 'Read the forecast', url: 'https://linear.app/x/ROA-11', updated_at: '' }, stage: 'write', branch: 'issue/ROA-11-read-the-forecast',
  tests_tag: 'tests/ROA-11/v1', tests_sha: sha('e'), replay: false, model_id: config.without_router.writer_model, pseudonym: 'Ines Calder', effort: 'medium', criteria: ['1'], run_body: { caps: config.run.caps } };
const outcomeOf = (on = []) => ({ outcome: { ids: { held: 'lb-held', closed: 'lb-closed', failed: 'lb-failed' }, on } });
const record = (steps, on = [], pick = writePick, b = base) => run(code('Build the record'), { 'Parse configuration': b, 'Pick one issue': pick, 'Assess the budget': { ok: true, held: [] },
  'Choose the issue': outcomeOf(on), ...steps }, {}, { executionId: 900 })[0].json;
const prepareFailed = { 'Prepare run': { ok: false, cause: 'workspace_failed', detail: 'status 502' } };

let r = record(prepareFailed, ['lb-held']);
ok('an attempt that failed puts Failed on and takes another outcome label off, in the same request as its report', r.report.variables.outcomeOn === 'lb-failed' && r.report.variables.outcomeOff0 === 'lb-held'
  && r.report.query.includes('outcomeOn: issueAddLabel(id: $id, labelId: $outcomeOn) { success }') && r.report.query.includes('outcomeOff0: issueRemoveLabel(id: $id, labelId: $outcomeOff0) { success }')
  && r.report.query.startsWith('mutation Report($id: String!, $state: String!, $label: String!, $body: String!, $outcomeOff0: String!, $outcomeOn: String!) { commentCreate('), r.report.query);
ok('and keeps the rest of the report as it was', r.report.variables.state === config.linear.states['Backlog'] && r.report.variables.label === config.linear.label_ready
  && r.report.query.includes('issueRemoveLabel(id: $id, labelId: $label) { success }') && r.report.query.includes('issueUpdate(id: $id, input: { stateId: $state }) { success }'));
r = record(prepareFailed, ['lb-failed']);
ok('a label already on is neither put on again nor taken off', !r.report.query.includes('outcomeOn') && !r.report.query.includes('outcomeOff'));
r = run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': writePick, 'Assess the budget': { ok: true, held: [] }, 'Choose the issue': { outcome: { ids: { held: '', closed: '', failed: '' }, on: [] } }, ...prepareFailed }, {}, { executionId: 900 })[0].json;
ok('without the label in Linear the report is sent as before', !r.report.query.includes('outcome') && Object.keys(r.report.variables).join() === 'id,state,label,body', r.report.query);
const plain = record(prepareFailed, []);
ok('the row and the cause are the same with or without the label', plain.cause === r.cause && plain.row.cause === r.row.cause);
r = record({ 'Assess the gate': { ok: false, retry: false, cause: 'gate_person', note: 'A person looks first.', gate: { outcome: 'person' } } }, ['lb-failed']);
ok('an issue the gate holds for a person gets Held for a person', r.report.variables.outcomeOn === 'lb-held' && r.report.variables.outcomeOff0 === 'lb-failed', JSON.stringify(r.report.variables));
r = record({ 'Assess the gate': { ok: false, retry: false, cause: 'gate_person', note: 'A person looks first.', gate: { outcome: 'person' } } }, ['lb-failed'], { ...writePick, replay: true }, { ...base, replay: { issue_key: 'ROA-11', model: 'm', stage: 'write' } });
ok('a replay says nothing of the labels', r.report === null || !JSON.stringify(r.report).includes('outcome'));
// The row's message about a report that did not go through reads the ready label from its own field, never from an outcome label's.
const checkRow = code('Check the row');
ok('the message about a report by hand reads the ready label from its own field', checkRow.includes("query.includes('labelId: $label)')") && !checkRow.includes("query.includes('issueRemoveLabel')"));

// ---------------------------------------------------------------- a failed execution marks its issue

const look = { look: true, why: '', execution: 'e900', control: 'http://control-api:8091', runner: 'http://runner-api:8090', linear: { team_id: 'team-1', label_ready: 'lb-ready', in_progress: 'st-progress', backlog: 'st-backlog' } };
const settled = (more = {}) => ({ any: true, too_old: false, source: 'loop', issue_key: 'ABC-7', ...more });
const ask = (s, l = look) => run(fails('Ask about the issue'), { 'Plan the look': l, 'Read the settles': s }, {})[0].json;
let a = ask(settled());
ok('the issue of a live attempt that stopped is asked about, with the outcome labels by name', a.ask === true && a.query.variables.key === 'ABC-7' && JSON.stringify(a.query.variables.names) === JSON.stringify(Object.values(NAMES)));
for (const [label, s, l] of [['a replay', settled({ source: 'replay' }), look], ['a probe', settled({ source: 'probe' }), look], ['an execution that held nothing', settled({ any: false }), look],
  ['holds that are too old', settled({ too_old: true }), look], ['a key that is no key', settled({ issue_key: 'abc 7' }), look], ['a configuration without Linear', settled(), { ...look, linear: null }]]) {
  ok(label + ' asks nothing', ask(s, l).ask === false);
}
const issueAnswer = (more = {}, outcome = [{ id: 'lb-held', name: NAMES.held, team: { id: 'team-1' } }, { id: 'lb-failed', name: NAMES.failed, team: null }]) => ({ data: { issue: { id: 'uuid-ABC-7', identifier: 'ABC-7',
  team: { id: 'team-1' }, state: { id: 'st-progress' }, labels: { nodes: [{ id: 'lb-ready' }, { id: 'lb-held' }, { id: 'lb-feature' }] }, ...more }, outcome: { nodes: outcome } } });
const mark = (res) => run(fails('Plan the mark'), { 'Plan the look': look, 'Read the settles': settled() }, res)[0].json;
let m = mark(issueAnswer());
ok('an issue left In Progress goes to the backlog, loses the ready label and the other outcome label, and gets Failed', m.mark === true && m.report.variables.state === 'st-backlog' && m.report.variables.off0 === 'lb-ready'
  && m.report.variables.off1 === 'lb-held' && !('off2' in m.report.variables) && m.report.variables.failed === 'lb-failed' && m.label === true, JSON.stringify(m.report));
ok('with a comment in plain words that holds nothing of the error', m.report.query.includes('commentCreate(input: { issueId: $id, body: $body }) { success }') && m.report.variables.body.startsWith('An attempt at this issue stopped before it finished')
  && m.report.variables.body.includes('puts the ready label back') && !WORDS.test(m.report.variables.body));
m = mark(issueAnswer({}, []));
ok('without the label in Linear the issue is still moved and told', m.mark === true && m.label === false && !m.report.query.includes('issueAddLabel'));
m = mark(issueAnswer({ state: { id: 'st-review' } }));
ok('an issue that is no longer In Progress is left as it is', m.mark === false && m.said.includes('not In Progress'));
m = mark(issueAnswer({ team: { id: 'another' } }));
ok('so is an issue of another team', m.mark === false);
m = mark({ errors: [{ message: 'x' }] });
ok('an issue Linear does not give is not marked', m.mark === false && m.said.includes('did not give'));

const notice = (marked, answerOf) => run(fails('Compose the notice'), {
  'Describe the failure': { at: 'now', event: 'execution_failed', text: 'It failed.', workflow: 'Issue to pull request', execution_id: '900' },
  'Plan the look': look, 'Read the holds': { statusCode: 200, body: { execution: 'e900', refs: [] } }, 'Plan the settles': { none: true },
  'Read the settles': settled({ known: true, settled_now: 1, metered: 0, no_run: 0, settled_usd: 1, reserved_usd: 1, open: '', more: false }), 'Run log row': { write: true, readable: true, has: false }, 'Write the row': [{ id: 77 }], 'Plan the mark': marked, ...(answerOf ? { 'Mark the issue': answerOf } : {}),
}, {})[0].json;
const planned = mark(issueAnswer());
let n;
try { n = notice(planned, { data: { issueUpdate: { success: true }, off0: { success: true }, off1: { success: true }, failed: { success: true }, commentCreate: { success: true } } }); } catch (e) { n = { error: e.message }; }
ok('the notice says what Linear was told', JSON.stringify(n).includes('back in the backlog without the ready label, with the label Failed and a comment'), JSON.stringify(n).slice(0, 400));
try { n = notice(planned, { data: { issueUpdate: { success: true }, failed: { success: false } } }); } catch (e) { n = { error: e.message }; }
ok('and when Linear did not confirm all of it', JSON.stringify(n).includes('Linear did not confirm all of the move'), JSON.stringify(n).slice(0, 400));

ok('the marking comes after the row, and every way ends at the notice', missingEdges('when-the-loop-fails.js', [
  ['Write the row?', 1, 'Ask about the issue'], ['Write the row', 0, 'Ask about the issue'], ['Ask about the issue', 0, 'Mark the issue?'], ['Mark the issue?', 0, 'Read the issue'],
  ['Mark the issue?', 1, 'Compose the notice'], ['Read the issue', 0, 'Plan the mark'], ['Plan the mark', 0, 'Mark it?'], ['Mark it?', 0, 'Mark the issue'], ['Mark it?', 1, 'Compose the notice'],
  ['Mark the issue', 0, 'Compose the notice'],
]) === '');
ok('the IF nodes test what their names say', conditionOf('when-the-loop-fails.js', 'Mark the issue?') === '$json.ask === true' && conditionOf('when-the-loop-fails.js', 'Mark it?') === '$json.mark === true');
ok('the issue is read and marked with the Linear credential', paramsOf('when-the-loop-fails.js', 'Read the issue').nodeCredentialType === 'linearApi' && paramsOf('when-the-loop-fails.js', 'Mark the issue').jsonBody === '={{ JSON.stringify($json.report) }}');
end();
