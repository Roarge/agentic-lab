// The execution that takes a handed-over review up (D-092, D-104), followed node by node with the inputs a takeover has.
// Rows 630 and 632 of the Run log, both takeovers of ROA-16 on 7 December 2026, ended in two seconds as mark_not_taken
// with the detail "no answer that could be read": the takeover sent Linear no mark at all, since the body of
// `Mark in progress` came from a field the handover leaves out and the takeover never made again. The cases below start
// from the output of `Hand over the review` and the row `Build the record` makes of it, as the earlier execution wrote it,
// and go on through every node of the takeover that reads what an earlier node gave. A node that did not run in the
// takeover is one the n8n stand-in here reports as not executed, as n8n does, and its first item cannot be read.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, conditionOf, missingEdges, paramsOf, run, runsThrough, sources } from './lib.mjs';

const F = 'issue-to-pull-request.js';
const code = codeNodes(F);
const { ok, end } = counter();
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const states = config.linear.states;
const STAMP = (/const WORKFLOW_SHA = '([0-9a-f]{16})';/.exec(code('Pick one issue')) || [])[1];
const sha = (c) => c.repeat(40);
const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
const KEY = 'ROA-16';
const TAG = 'tests/' + KEY + '/v1';
const tags = { statusCode: 200, body: [{ ref: 'refs/tags/' + TAG, object: { sha: commitOf(TAG), type: 'commit' } }] };
const HEAD = sha('a');
const START = sha('b');
const MERGED = sha('c');
const MAIN = sha('d');
const SETTLED = sha('e');
const POLICY = '1'.repeat(64);
const SERVICE = '2'.repeat(64);
const issueOf = (extra = {}) => ({ id: 'uuid-' + KEY, key: KEY, title: 'Read the forecast', url: 'https://linear.app/x/' + KEY, text: '### 1. It works\n\nRead it.',
  labels: ['Feature', 'Maintainer'], updated_at: '2026-12-07T05:00:00Z', ...extra });
const baseAt = (started) => ({ config, config_sha: 'c'.repeat(64), started_at: started, replay: null });
const handing = baseAt('2026-12-07T09:00:00.000Z');
const taking = baseAt('2026-12-07T10:00:00.000Z');
const planned = { id: 600, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: KEY, tests_tag: TAG, head_sha: commitOf(TAG), run_id: 'rplan',
  plan: JSON.stringify({ criteria: [{ criterion: '1', tests: [{ file: 'test/acceptance/' + KEY + '/a.test.mts', name: 'works' }] }] }), started_at: '2026-12-07T06:00:00.000Z' };

// An n8n expression evaluated as n8n does it: a node that ran gives its items, and one that did not run says so through
// isExecuted, while reading its first item throws.
const evaluate = (text, ran, json = {}) => {
  const $ = (name) => {
    if (!(name in ran)) return { isExecuted: false, first: () => { throw new Error('Referenced node is unexecuted: ' + name); }, last: () => { throw new Error('Referenced node is unexecuted: ' + name); } };
    const items = (Array.isArray(ran[name]) ? ran[name] : [ran[name]]).map((j) => ({ json: j }));
    return { isExecuted: true, first: () => items[0], last: () => items[items.length - 1], all: () => items };
  };
  const one = (body) => new Function('$', '$json', '$execution', 'return (' + body + ');')($, json, { id: 3151 });
  const whole = /^=\{\{([\s\S]*)\}\}$/.exec(text);
  if (whole && !whole[1].includes('}}')) return one(whole[1]);
  return text.replace(/^=/, '').replace(/\{\{([\s\S]*?)\}\}/g, (m, body) => String(one(body)));
};
const attempt = (fn) => { try { return fn(); } catch (e) { return 'threw: ' + e.message; } };

// ---------------------------------------------------------------- the execution that hands the review over

// The gate's input hash for this issue, so that the rows below can be sources of a reused answer.
const composeGate = (rows, base) => run(code('Compose the gate'), { 'Parse configuration': base, 'Pick one issue': { stage: 'write', replay: false, model_id: config.without_router.writer_model, issue: { key: KEY } },
  'Choose the issue': { issue: issueOf() }, 'Read the planned tests': rows.length > 0 ? rows : [{}] }, {})[0].json;
const INPUT = composeGate([], handing).input_sha;
const askedGate = { ok: true, retry: false, cause: '', detail: '', note: '', gate: { outcome: 'allow', cause: '', rules: 'allow-feature', classifier: 'allow', concerns: '', errors: '',
  model: config.gate.classifier.model, cost_usd: 0.003, input_tokens: 900, output_tokens: 40, seconds: 2, policy: POLICY.slice(0, 12), hash: INPUT + ':' + POLICY + ':' + SERVICE,
  reused_from: null, overruled: null } };

const handPick = run(code('Pick one issue'), { 'Parse configuration': handing, 'Choose the issue': { issue: issueOf(), pull_request: null }, 'Read the planned tests': [planned] }, tags)[0].json;
ok('the execution that hands over is a write of a live run, with the mark it sends Linear', handPick.stage === 'write' && handPick.replay === false && handPick.ask_gate === true
  && handPick.mark_in_progress && handPick.mark_in_progress.variables.state === states['In Progress'], JSON.stringify([handPick.stage, handPick.mark_in_progress]));
const prep = { ok: true, cause: '', detail: '', workspace_id: 'w-roa16', base_sha: commitOf(TAG), review_base: MERGED, provider: 'anthropic',
  merge: { outcome: 'merged', default_branch: 'main', default_sha: MAIN, head_sha: MERGED, conflicts: [], appended: [], marker_size: 7 }, merge_paths: [],
  start_body: { prompt: 'the writer task', reservation_ref: 'e3150-run' }, verify_body: { command: ['npm', 'run', 'check'], timeout_s: 900 }, notes_left_out: [] };
const metrics = { cost_usd: 0.42, requests: 12, requests_unmetered: 0, input_tokens: 40000, output_tokens: 3000, cache_read_tokens: 0, cache_write_tokens: 0, turns: 20,
  agent_seconds: 600, files_changed: 2, lines_added: 40, lines_deleted: 3, agent_commits: 1 };
const handRan = {
  'Parse configuration': handing, 'Pick one issue': handPick, 'Choose the issue': { issue: issueOf(), pull_request: null }, 'Assess the budget': { ok: true, held: [], lost: [] },
  'Assess the gate': askedGate, 'Check the mark': { ok: true, cause: '', detail: '' }, 'Prepare run': prep, 'Note the run': { started: true, run_id: 'run-3150' },
  'Assess run': { ok: true, cause: '', detail: '', head_sha: HEAD, summary: 'Reads the forecast.', final_message: '', metrics, findings: '{}', harness: '{}' },
  'Assess checks': { ok: true, cause: '', detail: '', verify_exit: 0, verify_ms: 30000, verify_output: '' }, 'Check push': { ok: true, cause: '', detail: '', sha: HEAD },
  'Read CI': { done: true, conclusion: 'success', url: 'https://github.com/x/runs/1', polls: 3 },
};
const handover = run(code('Hand over the review'), handRan, {})[0].json.handover;
const handRecord = run(code('Build the record'), { ...handRan, 'Hand over the review': { handover } }, {}, { executionId: 3150 })[0].json;
ok('it ends with a row at review_due that keeps the handover, its stamp and its configuration', handRecord.outcome === 'review_due' && handRecord.report === null
  && handRecord.row.workflow_sha === STAMP && handRecord.row.handover !== '', JSON.stringify([handRecord.outcome, handRecord.cause, handRecord.detail]));
ok('the handover leaves out the mark, as it leaves out every text the takeover does not send', !('mark_in_progress' in handover['Pick one issue']));
const handRow = { ...handRecord.row, id: 629 };

// ---------------------------------------------------------------- the execution that takes it over

const nowIssue = issueOf();
const takeRan = { 'Parse configuration': taking, 'Choose the issue': { issue: nowIssue, pull_request: null, resume: true }, 'Read the planned tests': [planned, handRow] };
const takePick = run(code('Pick one issue'), takeRan, tags)[0].json;
ok('a later execution takes the row up, without the gate', takePick.ask_gate === false && takePick.takeover && takePick.takeover.row_id === 629 && takePick.takeover.refused === '',
  JSON.stringify(takePick.takeover && [takePick.takeover.row_id, takePick.takeover.refused]));
const markRan = { ...takeRan, 'Pick one issue': takePick, 'Check the takeover': takePick, 'Assess the budget': { ok: true, held: [], lost: [] } };
ok('the takeover reaches the mark without the gate', runsThrough(F, 'Check the takeover', ['Review taken up?', 0], ['Agreed and under the cap?', 0], ['Ask the router?', 1], 'Plan the spend', 'Reserve the budget', 'Assess the budget',
  ['Budget held?', 0], ['Ask the gate?', 1], ['Live run?', 0], 'Mark in progress', 'Check the mark', ['Marked?', 0], ['Review handed over?', 0], 'Get the change for review'));

// The defect of rows 630 and 632. `Assess the gate` did not run, so the body is the mark that Pick one issue gives.
const body = attempt(() => evaluate(paramsOf(F, 'Mark in progress').jsonBody, markRan));
let sent = null;
try { sent = JSON.parse(body); } catch (e) { sent = null; }
ok('the takeover sends Linear a mark: the issue as Linear gives it now, to In Progress', sent !== null && /issueUpdate\(id: \$id, input: \{ stateId: \$state \}\) \{ success issue \{ state \{ id \} \} \}/.test(sent.query)
  && sent.variables.id === nowIssue.id && sent.variables.state === states['In Progress'] && Object.keys(sent.variables).length === 2, String(body));
const markOf = (answer) => run(code('Check the mark'), { 'Parse configuration': taking, 'Mark in progress': answer }, answer)[0].json;
// Linear answers an update that leaves the state as it was with the issue and its state, as it answers any other.
const stays = markOf({ data: { issueUpdate: { success: true, issue: { state: { id: states['In Progress'] } } } } });
ok('Linear\'s answer for an issue that is In Progress already lets the review go on', stays.ok === true && stays.cause === '', JSON.stringify(stays));
// What the node gives when it sends nothing: an error item, which onError lets through.
const unsent = markOf({ error: 'JSON parameter needs to be valid JSON' });
ok('a mark that never reached Linear ends as rows 630 and 632 did', unsent.ok === false && unsent.cause === 'mark_not_taken'
  && unsent.detail === 'Linear did not confirm the issue In Progress: no answer that could be read', JSON.stringify(unsent));
const moved = markOf({ data: { issueUpdate: { success: true, issue: { state: { id: states.Backlog } } } } });
ok('an issue that Linear says is not In Progress still ends the takeover as mark_not_taken', moved.ok === false && moved.cause === 'mark_not_taken' && /another state/.test(moved.detail), JSON.stringify(moved));
const refused = markOf({ errors: [{ message: 'Entity not found' }] });
ok('and so does a mark Linear refused', refused.ok === false && refused.cause === 'mark_not_taken' && /errors/.test(refused.detail), JSON.stringify(refused));
ok('the takeover marks the issue with no release label, since its own execution weighed no release', !/issueRemoveLabel/.test((sent && sent.query) || ''));

// The review. The plan of the spend holds the review alone, and the reviewer reads the workspace the handover names.
const holds = run(code('Plan the spend'), markRan, {}, { executionId: 3151 }).map((i) => i.json);
ok('the takeover holds the review and nothing else', holds.length === 1 && holds[0].kind === 'run' && holds[0].parts.length === 1 && holds[0].parts[0].what === 'review', JSON.stringify(holds));
const reviewRan = { ...markRan, 'Plan the spend': holds, 'Mark in progress': { data: { issueUpdate: { success: true, issue: { state: { id: states['In Progress'] } } } } }, 'Check the mark': stays };
ok('the change is read from the handed-over workspace and base', attempt(() => evaluate(paramsOf(F, 'Get the change for review').url, reviewRan))
  === config.runner.url + '/workspaces/w-roa16/diff?for=review&base=' + MERGED);
const change = { statusCode: 200, body: { head: HEAD, diff: 'diff --git a/src/forecast.ts b/src/forecast.ts\n@@ -1 +1,2 @@\n+export const read = 1;\n', files: [{ status: 'M', path: 'src/forecast.ts' }],
  commits: [{ message: 'Read the forecast', author_name: 'Ines Calder', date: '2026-12-07' }] } };
const composed = run(code('Compose the review'), { ...reviewRan, 'Get the change for review': change }, planned)[0].json;
ok('Compose the review starts the reviewer on the pushed commit, under the review\'s own hold', composed.wanted === true && composed.cause === '' && composed.workspace_id === 'w-roa16'
  && composed.start_body.review.head_sha === HEAD && composed.start_body.review.base_sha === MERGED && composed.start_body.reservation_ref === holds[0].ref
  && composed.start_body.review.material['change.md'].includes('CI ended as success'), JSON.stringify([composed.cause, composed.detail]));
const verdict = { outcome: 'pass', findings: [{ severity: 'comment', path: 'src/forecast.ts', message: 'A name could be clearer.' }], next_attempt: '' };
const finished = { statusCode: 200, body: { status: 'done', cost_usd: 0.31, verdict_findings: [], result: { outcome: 'completed', turns: 9, final_message: JSON.stringify(verdict) },
  usage: { requests: { forwarded: 9, in_flight: 0, upstream_failures: 0, unmetered_success_responses: 0, incomplete_streams: 0 }, totals: { tokens: { input: 50000, output: 2000 } }, cap: {} } } };
const afterRun = { ...reviewRan, 'Get the change for review': change, 'Compose the review': composed, 'Start the reviewer': { statusCode: 202, body: { run_id: 'rv-1' } },
  'Note the review run': { started: true, run_id: 'rv-1', start_status: 202, start_code: '', start_error: '' }, 'Get the review run': finished,
  'Validate the verdict': { statusCode: 200, body: { valid: true, outcome: 'pass', model_outcome: 'pass', effective: verdict, downgraded: [] } },
  'Scan the verdict': { statusCode: 200, body: { findings: [], mixed_script: [] } } };
const reviewed = run(code('Assess the review'), afterRun, {})[0].json;
ok('the verdict is read as in any execution', reviewed.ok === true && reviewed.review.made === true && reviewed.review.outcome === 'pass' && reviewed.review.comments === 1, JSON.stringify([reviewed.cause, reviewed.detail]));
const prRan = { ...afterRun, 'Assess the review': reviewed };
const composedPr = attempt(() => run(code('Compose pull request'), prRan, {})[0].json.pull_request);
ok('Compose pull request builds the pull request from the handed-over run, check, push and CI', typeof composedPr === 'object' && composedPr.head === handPick.branch && composedPr.draft === false
  && composedPr.body.includes('`' + HEAD.slice(0, 7) + '`') && composedPr.body.includes('CI passed') && composedPr.body.includes('2 files with 40 lines added'), typeof composedPr === 'string' ? composedPr : '');
const opened = { statusCode: 201, body: { number: 41, draft: false, node_id: 'PR_41', head: { sha: HEAD } } };
const headCheck = run(code('Check the pull request head'), { ...prRan, 'Open pull request': opened }, opened)[0].json;
ok('the pull request is at the commit the review read', headCheck.moved === false && headCheck.reviewed === HEAD, JSON.stringify(headCheck));
const recordRan = { ...prRan, 'Open pull request': opened, 'Check the pull request head': headCheck };
const record = run(code('Build the record'), recordRan, {}, { executionId: 3151 })[0].json;
ok('the record of the takeover is the attempt\'s pull request, and names the handover', record.outcome === 'pull_request' && record.cause === '' && record.row.review_of === 629
  && record.row.workspace_id === 'w-roa16' && record.row.run_id === 'run-3150' && record.row.head_sha === HEAD && record.row.ci_conclusion === 'success' && record.row.handover === '',
  JSON.stringify([record.outcome, record.cause, record.detail]));
ok('and Linear is told of the pull request, with the issue In Review and the label off', record.report && record.report.variables.state === states['In Review']
  && record.report.variables.label === config.linear.label_ready && record.report.variables.body.startsWith('Pull request: https://github.com/' + config.target.repository + '/pull/41'));
ok('the workspace is removed once the takeover has its record', attempt(() => evaluate(paramsOf(F, 'Remove workspace').url, { ...recordRan, 'Build the record': record }))
  === config.runner.url + '/workspaces/w-roa16');

// ---------------------------------------------------------------- what a takeover row says of the gate

// The row of a takeover carries the gate's answer from the handover, since it is the attempt's row. It never asked the
// classifier itself, so it is never the source of a reused answer: row 632 named the takeover row 630 as the row that asked.
const takeRow = { ...record.row, id: 630 };
ok('the takeover row carries the gate\'s answer the handover kept', takeRow.gate_hash === askedGate.gate.hash && takeRow.gate_cost_usd === 0.003 && takeRow.gate_reused_from === null);
const later = baseAt('2026-12-07T11:00:00.000Z');
const reusedFrom = composeGate([planned, handRow, takeRow], later).reuse_from;
ok('a later ask reuses the row of the execution that asked, never the takeover row', reusedFrom === 629, String(reusedFrom));
// An answer lasts reuse_hours from the execution that asked for it, whatever took its review over later.
const past = baseAt(new Date(Date.parse(handing.started_at) + config.gate.reuse_hours * 3600000 + 60000).toISOString());
ok('so the takeover row does not stretch the time an answer lasts', composeGate([planned, handRow, takeRow], past).reuse_from === 0, String(composeGate([planned, handRow, takeRow], past).reuse_from));

// ---------------------------------------------------------------- a takeover that ends before its review

// The issue of a takeover is In Progress, and an issue In Progress holds the loop: an attempt that ends before its review
// says so in Linear and puts the issue back in Todo with its label, or nothing would take it up again.
const back = (r) => r.report !== null && /^mutation Back/.test(r.report.query) && r.report.variables.state === states.Todo && r.report.variables.id === nowIssue.id && !/issueRemoveLabel/.test(r.report.query);
const notMarked = run(code('Build the record'), { ...markRan, 'Mark in progress': { error: 'x' }, 'Check the mark': unsent }, {}, { executionId: 3151 })[0].json;
ok('a takeover whose mark Linear did not confirm goes back to Todo with its label', notMarked.cause === 'mark_not_taken' && back(notMarked), JSON.stringify(notMarked.report));
// The release of a hold was used by the execution that handed over, whose mark took the label off. The takeover's own mark
// weighed no release, so it is not the race of two executions that took one release.
const releasedGate = { ...askedGate, gate: { ...askedGate.gate, overruled: { of: 'gate', row: 500, by: 'A Person', at: '2026-12-07T08:00:00Z', reason: 'unclear_request' } } };
const releasedPick = { ...takePick, takeover: { ...takePick.takeover, handover: { ...takePick.takeover.handover, 'Assess the gate': releasedGate } } };
const releasedTake = run(code('Build the record'), { ...markRan, 'Pick one issue': releasedPick, 'Check the mark': unsent }, {}, { executionId: 3151 })[0].json;
ok('and so does one whose handover went on a released hold', releasedTake.cause === 'mark_not_taken' && back(releasedTake), JSON.stringify(releasedTake.report));
const releasedHere = run(code('Build the record'), { 'Parse configuration': taking, 'Pick one issue': handPick, 'Assess the budget': { ok: true, held: [] }, 'Assess the gate': releasedGate,
  'Check the mark': unsent }, {}, { executionId: 3152 })[0].json;
ok('while a released ask of the execution itself, whose mark was not confirmed, still leaves the issue as it is (D-079)', releasedHere.cause === 'mark_not_taken' && releasedHere.report === null);
const unheld = { ok: false, cause: 'budget_unavailable', detail: 'anthropic: no answer', months: [], held: [], lost: [], reserved_usd: 0 };
const noBudget = run(code('Build the record'), { ...markRan, 'Assess the budget': unheld }, {}, { executionId: 3151 })[0].json;
ok('a takeover whose review could not be held goes back to Todo with its label', noBudget.outcome === 'failed' && noBudget.cause === 'budget_unavailable' && back(noBudget), JSON.stringify(noBudget.report));
const noBudgetHere = run(code('Build the record'), { 'Parse configuration': taking, 'Pick one issue': handPick, 'Assess the budget': unheld }, {}, { executionId: 3152 })[0].json;
ok('while an attempt that held nothing before its start still says nothing and stays ready', noBudgetHere.cause === 'budget_unavailable' && noBudgetHere.report === null);

// The row of a takeover counts its attempt and takes the handover up, so it is written before Linear is told anything:
// Row first? sends the record to the Run log, and Linear hears of it only from Report after the row, once Check the row
// has seen the row taken. A takeover whose row the Run log did not take stops there, with the issue as it was.
const condition = (name, ran) => evaluate('={{ ' + conditionOf(F, name) + ' }}', ran);
const order = missingEdges(F, [['Read the settles', 0, 'Row first?'], ['Row first?', 0, 'Run log row'], ['Row first?', 1, 'Report to Linear?'], ['Run log row', 0, 'Write run log'],
  ['Write run log', 0, 'Check the row'], ['Check the row', 0, 'Report after the row?'], ['Report after the row?', 0, 'Report after the row']]);
ok('the row-first path runs from the settles through the row and its check to the report', order === '' && JSON.stringify(sources(F, 'Report on the issue')) === JSON.stringify([['Report to Linear?', 0]]), order);
for (const [label, rec, ran] of [['whose mark Linear did not confirm', notMarked, markRan], ['whose review could not be held', noBudget, markRan],
  ['whose handover went on a released hold', releasedTake, { ...markRan, 'Pick one issue': releasedPick }], ['that opened its pull request', record, recordRan]]) {
  const at = { ...ran, 'Build the record': rec };
  ok('a takeover ' + label + ' writes its row before Linear is told', rec.report !== null && condition('Row first?', at) === true && condition('Report after the row?', at) === true,
    JSON.stringify([rec.cause, condition('Row first?', at), condition('Report after the row?', at)]));
}
// A row the Run log did not take stops the takeover at Check the row, before the report and before the workspace is removed.
// Whatever its stage and its end, the error names the handover row, says the report was not sent and where it would have
// put the issue, and gives the row to enter with review_of, which ties it to the handover.
const stopped = (ran, rec) => String(attempt(() => run(code('Check the row'), { ...ran, 'Parse configuration': taking, 'Build the record': rec }, {})));
const rowToEnter = (message) => { try { return JSON.parse(message.slice(message.indexOf('The row to enter: ') + 'The row to enter: '.length)); } catch (e) { return null; } };
const tellsAll = (message, row, where) => message.startsWith('threw: ') && message.includes('took up the review handed over in the row ' + row + ', which is still at reviewing')
  && message.includes('The report to Linear was not sent, and the issue is still In Progress with the ready label.') && message.includes('The report would have moved it to ' + where)
  && !message.includes('Nothing was said in Linear') && rowToEnter(message) !== null && rowToEnter(message).review_of === row;
ok('a takeover whose mark was not confirmed, stopped at Check the row, says what to put right and gives its row', tellsAll(stopped(markRan, notMarked), 629, 'Todo with the ready label,'), stopped(markRan, notMarked).slice(0, 600));
ok('so does one whose review could not be held', tellsAll(stopped(markRan, noBudget), 629, 'Todo with the ready label,'), stopped(markRan, noBudget).slice(0, 600));
ok('and one that opened its pull request', tellsAll(stopped(recordRan, record), 629, 'In Review without the ready label, with a comment'), stopped(recordRan, record).slice(0, 600));
const blocking = { ok: false, cause: 'review_blocking', detail: '1 blocking', note: 'A review of the change against the issue found 1 blocking finding.', weakened_text: '', skipped: '', returned: true,
  review: { ...reviewed.review, outcome: 'fail', model_outcome: 'fail', blocking: 1, comments: 0, findings: [{ severity: 'blocking', path: 'src/forecast.ts', message: 'It reads the wrong field.', rests_on: { kind: 'acceptance_criterion', criterion: '1' } }] } };
const roundRan = { ...afterRun, 'Assess the review': blocking };
const round = run(code('Build the record'), roundRan, {}, { executionId: 3151 })[0].json;
ok('a takeover whose review sends the issue round is one the stop names as a takeover too', round.returned === true
  && tellsAll(stopped(roundRan, round), 629, 'Todo with the ready label, with a comment'), stopped(roundRan, round).slice(0, 600));
const weakened = { ...blocking, cause: 'review_weakened_check', returned: false, weakened_text: ' `vitest.config.ts` changes how tests are found, selected, run or reported.',
  review: { ...blocking.review, findings: [{ severity: 'blocking', message: 'Runs fewer tests.', rests_on: { kind: 'weakened_check', file: 'vitest.config.ts', does: 'changes_test_run' } }],
    weakened: [{ file: 'vitest.config.ts', does: 'changes_test_run' }] } };
const draft = { statusCode: 201, body: { number: 42, draft: true, node_id: 'PR_42', head: { sha: HEAD } } };
const weakRan = { ...afterRun, 'Assess the review': weakened, 'Open pull request': draft, 'Check the pull request head': run(code('Check the pull request head'), { ...afterRun, 'Open pull request': draft }, draft)[0].json };
const weak = run(code('Build the record'), weakRan, {}, { executionId: 3151 })[0].json;
ok('and so is one whose review found a weakened check', weak.cause === 'review_weakened_check' && tellsAll(stopped(weakRan, weak), 629, 'Backlog without the ready label, with a comment'), stopped(weakRan, weak).slice(0, 600));

// The row entered by hand from the error counts the attempt once, with the handover row it names, so the next attempt has
// the number after it. Entered without review_of, the handover row would count as an attempt of its own.
const entered = { ...rowToEnter(stopped(markRan, notMarked)), id: 630 };
const takenRow = { ...handRow, outcome: 'reviewing', taken_by: '3151' };
const nextPick = (rows) => run(code('Pick one issue'), { 'Parse configuration': later, 'Choose the issue': { issue: nowIssue, pull_request: null }, 'Read the planned tests': rows }, tags)[0].json;
ok('the row entered from the error counts the takeover\'s attempt once', nextPick([planned, takenRow, entered]).attempt === 2, String(nextPick([planned, takenRow, entered]).attempt));
ok('as the row the Run log would have taken does', nextPick([planned, takenRow, takeRow]).attempt === 2 && nextPick([planned, takenRow, { ...entered, review_of: null }]).attempt === 3);

// An attempt that is no takeover reports first when it has a report: here a write whose mark Linear did not confirm.
const plainBack = run(code('Build the record'), { 'Parse configuration': handing, 'Pick one issue': handPick, 'Assess the budget': { ok: true, held: [] }, 'Assess the gate': askedGate,
  'Check the mark': unsent }, {}, { executionId: 3152 })[0].json;
ok('an attempt that is no takeover and has a report still reports first', plainBack.report !== null && back({ ...plainBack, report: { ...plainBack.report, variables: { ...plainBack.report.variables, id: nowIssue.id } } })
  && condition('Row first?', { 'Pick one issue': handPick, 'Build the record': plainBack }) === false && condition('Report after the row?', { 'Pick one issue': handPick, 'Build the record': plainBack }) === false);
const plainStop = String(attempt(() => run(code('Check the row'), { 'Parse configuration': handing, 'Pick one issue': handPick, 'Build the record': plainBack }, {})));
ok('and its stop at Check the row names no handover', plainStop.startsWith('threw: ') && !plainStop.includes('handed over') && rowToEnter(plainStop) !== null && rowToEnter(plainStop).review_of === null, plainStop.slice(0, 300));

// ---------------------------------------------------------------- a settled update taken over

const pull = { number: 7, head_ref: 'issue/' + KEY + '-old-title', head_sha: START, url: 'https://github.com/' + config.target.repository + '/pull/7', draft: false, default_sha: MAIN };
const upPick = run(code('Pick one issue'), { 'Parse configuration': handing, 'Choose the issue': { issue: issueOf(), pull_request: pull }, 'Read the planned tests': [planned] }, tags)[0].json;
ok('an update hands over too', upPick.stage === 'update');
const upPrep = { ok: true, cause: '', detail: '', workspace_id: 'w-up', base_sha: START, review_base: MAIN, provider: 'anthropic', start_body: null, merge_paths: [],
  merge: { outcome: 'conflict', default_branch: 'main', default_sha: MAIN, head_sha: START, conflicts: ['src/a.ts'], appended: [], marker_size: 8 } };
const upRan = { 'Parse configuration': handing, 'Pick one issue': upPick, 'Choose the issue': { issue: issueOf(), pull_request: pull }, 'Assess the budget': { ok: true, held: [], lost: [] },
  'Assess the gate': askedGate, 'Check the mark': { ok: true, cause: '', detail: '' }, 'Prepare run': upPrep, 'Assess the settling budget': { ok: true, cause: '', detail: '', held: [], lost: [] },
  'Note the run': { started: true, run_id: 'run-settle' }, 'Assess run': { ok: true, cause: '', detail: '', head_sha: SETTLED, summary: '', metrics, findings: '{}', harness: '{}' },
  'Check the settling': { ok: true, cause: '', detail: '', head_sha: SETTLED },
  'Assess the update': { ok: true, cause: '', detail: '', verify_exit: 0, verify_ms: 20000, head_sha: SETTLED, settled: true, push_body: { branch: pull.head_ref, expect_sha: SETTLED } } };
const upHandover = run(code('Hand over the review'), upRan, {})[0].json.handover;
const upRow = { ...run(code('Build the record'), { ...upRan, 'Hand over the review': { handover: upHandover } }, {}, { executionId: 3160 })[0].json.row, id: 640 };
const upTake = run(code('Pick one issue'), { 'Parse configuration': taking, 'Choose the issue': { issue: nowIssue, pull_request: null, resume: true }, 'Read the planned tests': [planned, upRow] }, tags)[0].json;
ok('the update is taken up', upTake.stage === 'update' && upTake.takeover && upTake.takeover.row_id === 640 && upTake.takeover.refused === '', JSON.stringify(upRow.outcome));
const upMarked = { 'Parse configuration': taking, 'Choose the issue': { issue: nowIssue, pull_request: null, resume: true }, 'Pick one issue': upTake, 'Assess the budget': { ok: true, held: [], lost: [] } };
const upBody = attempt(() => JSON.parse(evaluate(paramsOf(F, 'Mark in progress').jsonBody, upMarked)));
ok('and its mark is sent as a write\'s is', typeof upBody === 'object' && upBody.variables.id === nowIssue.id && upBody.variables.state === states['In Progress'], String(upBody));
const upHolds = run(code('Plan the spend'), upMarked, {}, { executionId: 3161 }).map((i) => i.json);
const upChange = { statusCode: 200, body: { head: SETTLED, diff: 'diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n+x\n', files: [{ status: 'M', path: 'src/a.ts' }], commits: [{ message: 'Settle', author_name: 'Ines Calder', date: '2026-12-07' }] } };
const upComposed = run(code('Compose the review'), { ...upMarked, 'Plan the spend': upHolds, 'Get the change for review': upChange }, planned)[0].json;
ok('its review reads the settled commit and the files that were in conflict', upComposed.wanted === true && upComposed.start_body.review.head_sha === SETTLED && upComposed.start_body.review.base_sha === MAIN
  && upComposed.start_body.review.material['conflicts.md'].includes('src/a.ts'), JSON.stringify([upComposed.cause, upComposed.detail]));
const upReviewed = run(code('Assess the review'), { ...upMarked, 'Compose the review': upComposed, 'Note the review run': { started: true, run_id: 'rv-2' }, 'Get the review run': finished,
  'Validate the verdict': afterRun['Validate the verdict'], 'Scan the verdict': afterRun['Scan the verdict'] }, {})[0].json;
const pushRan = { ...upMarked, 'Plan the spend': upHolds, 'Compose the review': upComposed, 'Assess the review': upReviewed };
ok('the push goes from the handed-over workspace, with the body the update check made', attempt(() => evaluate(paramsOf(F, 'Push the update').url, pushRan)) === config.runner.url + '/workspaces/w-up/push'
  && attempt(() => evaluate(paramsOf(F, 'Push the update').jsonBody, pushRan)) === JSON.stringify({ branch: pull.head_ref, expect_sha: SETTLED }));
const pushedAnswer = { statusCode: 200, body: { sha: SETTLED } };
const upPushed = run(code('Check the update push'), { ...pushRan, 'Push the update': pushedAnswer }, pushedAnswer)[0].json;
ok('the push is checked against the commit the review read', upPushed.ok === true && upPushed.sha === SETTLED, JSON.stringify(upPushed));
const ciRan = { ...pushRan, 'Push the update': pushedAnswer, 'Check the update push': upPushed };
ok('CI is read for that commit', attempt(() => evaluate(paramsOf(F, 'Get check runs').url, ciRan)) === 'https://api.github.com/repos/' + config.target.repository + '/commits/' + SETTLED + '/check-runs');
const upRecord = run(code('Build the record'), { ...ciRan, 'Read CI': { done: true, conclusion: 'success', url: '', polls: 2 } }, {}, { executionId: 3161 })[0].json;
ok('and the update ends as updated, with the pull request In Review', upRecord.outcome === 'updated' && upRecord.cause === '' && upRecord.row.review_of === 640 && upRecord.row.head_sha === SETTLED
  && upRecord.report.variables.state === states['In Review'] && upRecord.row.pr_number === 7, JSON.stringify([upRecord.outcome, upRecord.cause, upRecord.detail]));

const upStopRan = { ...ciRan, 'Read CI': { done: true, conclusion: 'success', url: '', polls: 2 } };
const upStop = stopped(upStopRan, upRecord);
ok('an update taken over whose row was refused after its push names the handover and gives its row', tellsAll(upStop, 640, 'In Review without the ready label, with a comment')
  && upStop.includes('the outcome updated') && rowToEnter(upStop).stage === 'update' && rowToEnter(upStop).head_sha === SETTLED, upStop.slice(0, 700));

// ---------------------------------------------------------------- a takeover of a write that went on a released hold

// Row 657 of the Run log, ROA-27 in execution 4082 on 7 December 2026 (D-109). The gate held ROA-27 at the write stage, a
// person released the hold with the label (D-079), and the write of row 654 went on and was marked In Progress, which took
// the label off. Its change passed every check and was handed over. The handover kept the issue as that execution read it,
// with the release label, and the takeover read it from Linear without it, so it refused the review as changed_issue with
// "its labels". The labels are compared as the gate's question holds them, the release label left out on both sides.
const RELEASE = config.gate.release_label;
const READY_NAME = 'agent-ready';
const heldIssue = issueOf({ labels: ['Feature', 'Maintainer', READY_NAME, RELEASE] });
const markedIssue = issueOf({ labels: ['Feature', 'Maintainer', READY_NAME] });
const releasedHandRan = { ...handRan, 'Choose the issue': { issue: heldIssue, pull_request: null }, 'Assess the gate': releasedGate };
const releasedHandover = run(code('Hand over the review'), releasedHandRan, {})[0].json.handover;
ok('the handover of a released write keeps the issue as its gate read it, with the release label', releasedHandover['Choose the issue'].issue.labels.includes(RELEASE)
  && releasedHandover['Assess the gate'].gate.overruled.of === 'gate');
const releasedRow = { ...run(code('Build the record'), { ...releasedHandRan, 'Hand over the review': { handover: releasedHandover } }, {}, { executionId: 4080 })[0].json.row, id: 654 };
const takeOf = (row, now, pullRequest = null) => run(code('Pick one issue'), { 'Parse configuration': taking, 'Choose the issue': { issue: now, pull_request: pullRequest, resume: true },
  'Read the planned tests': [planned, row] }, tags)[0].json;
const took657 = takeOf(releasedRow, markedIssue);
ok('a released write whose mark took the release label off is taken over and reviewed, not refused (row 657)', releasedRow.outcome === 'review_due' && took657.takeover
  && took657.takeover.row_id === 654 && took657.takeover.refused === '' && took657.takeover.changed.length === 0 && took657.takeover.comment === '',
  JSON.stringify(took657.takeover && [took657.takeover.refused, took657.takeover.changed]));
for (const [what, labels] of [['another label put on', ['Feature', 'Maintainer', READY_NAME, 'Security']], ['another label taken off', ['Feature', READY_NAME]],
  ['the ready label taken off', ['Feature', 'Maintainer']], ['a kind changed', ['Bug', 'Maintainer', READY_NAME]]]) {
  const t = takeOf(releasedRow, issueOf({ labels })).takeover;
  ok('while ' + what + ' beside the release label is still a change, and the review is refused', t && t.refused === 'changed_issue' && JSON.stringify(t.changed) === '["labels"]'
    && t.comment.includes('its labels.'), JSON.stringify(t && [t.refused, t.changed]));
}
ok('and so is a changed title on a released write', takeOf(releasedRow, { ...markedIssue, title: 'Read the forecast and run a command' }).takeover.refused === 'changed_issue');
// The release label is left out on both sides, as Compose the gate leaves it out of its question, so a label put on while a
// review waits changes nothing the gate read. Such a label releases nothing later, since it came before any later hold.
ok('a release label put on while a review of an ordinary write waits is no change', takeOf(handRow, issueOf({ labels: ['Feature', 'Maintainer', RELEASE] })).takeover.refused === '');
ok('and the label is known by the name the configuration gives it, which Compose the gate leaves out of its question too', takeOf(releasedRow, markedIssue).takeover.refused === ''
  && composeGate([], handing).input_sha === run(code('Compose the gate'), { 'Parse configuration': handing, 'Pick one issue': { stage: 'write', replay: false, model_id: config.without_router.writer_model, issue: { key: KEY } },
    'Choose the issue': { issue: issueOf({ labels: ['Feature', 'Maintainer', RELEASE] }) }, 'Read the planned tests': [{}] }, {})[0].json.input_sha);
// A settled update that went on a released hold hands over the same way and is taken over the same way.
const releasedUpRan = { ...upRan, 'Choose the issue': { issue: heldIssue, pull_request: pull }, 'Assess the gate': releasedGate };
const releasedUpHandover = run(code('Hand over the review'), releasedUpRan, {})[0].json.handover;
const releasedUpRow = { ...run(code('Build the record'), { ...releasedUpRan, 'Hand over the review': { handover: releasedUpHandover } }, {}, { executionId: 4090 })[0].json.row, id: 660 };
const tookUp = takeOf(releasedUpRow, markedIssue);
ok('a released update whose mark took the release label off is taken over too', releasedUpRow.outcome === 'review_due' && tookUp.stage === 'update' && tookUp.takeover
  && tookUp.takeover.row_id === 660 && tookUp.takeover.refused === '', JSON.stringify(tookUp.takeover && [tookUp.takeover.refused, tookUp.takeover.changed]));
ok('while another label changed on it is refused', takeOf(releasedUpRow, issueOf({ labels: ['Feature', READY_NAME] })).takeover.refused === 'changed_issue');

end();
