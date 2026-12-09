// A provider that hangs (GitHub issue 167, D-150). A planner, writer or update whose provider hangs instead of refusing is
// cut off by the run's wall clock before the proxy's timeouts and the harness's retries run out. Such a run counts as one
// without an answer, as one that ended early does under D-146, when it made no commit and the last request in the proxy's
// log was refused or timed out. A run that committed is judged on its work, and one whose last request was answered is
// judged as before, whatever the clock did.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { cases as counter, codeNodes, run } from './lib.mjs';

const F = 'issue-to-pull-request.js';
const code = codeNodes(F);
const { ok, end } = counter();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = (v) => JSON.stringify(v);

const generated = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const config = { ...generated, provider_pause: generated.provider_pause || { after_executions: 3, minutes: 30 } };
const RUNBOOK = readFileSync(new URL('../../docs/runbook.md', import.meta.url), 'utf8');
const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-09T10:00:00.000Z', replay: null };
const states = config.linear.states;
const sha = (c) => c.repeat(40);
const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');

// ---------------------------------------------------------------- what the runner and the proxy give

// The proxy arms with upstream_timeout_ms 90000. A request that got no headers in that time is logged with no status,
// as upstream_failed, flagged upstream_timeout. One whose stream stalled after its headers keeps its status and is
// incomplete, flagged the same way. A refusal by the provider is an answered request with its status.
const timedOut = (id) => ({ id, status: null, duration_ms: 90000, outcome: 'upstream_failed', flags: ['upstream_timeout'] });
const stalled = (id) => ({ id, status: 200, duration_ms: 90000, outcome: 'incomplete', flags: ['upstream_timeout', 'stream_incomplete'] });
const status = (id, s) => ({ id, status: s, duration_ms: 400, outcome: 'completed', flags: [] });
const usageOf = (log, extra = {}) => ({
  state: 'armed', totals: { cost_usd: '0.02', tokens: {} },
  requests: { forwarded: log.length, in_flight: 0, upstream_failures: log.filter((e) => e.status === null).length, unmetered_success_responses: 0, incomplete_streams: 0 },
  log, log_entries_dropped: 0, ...extra,
});
// The runner stops the agent at its wall clock and records the exit so. The harness was killed, so it wrote no result.
const WALL = { code: 137, timed_out: true, oom_killed: false, stopped: true };
const EARLY = { code: 1, timed_out: false, oom_killed: false, stopped: false };
const NOTHING = { applied: false, head_sha: null, no_change: true };
const COMMITTED = { applied: true, head_sha: sha('b'), no_change: false };
const body = (exit, made, log, extra = {}) => ({ status: 'done', findings: [], summary_findings: [], result: exit === WALL ? null : { outcome: 'error', final_message: '' },
  usage: usageOf(log), cost_usd: '0.02', exit, ...made, ...extra });
const hangs = [status(1, 200), status(2, 200), timedOut(3), timedOut(4), timedOut(5)];

const live = { issue: { key: 'ROA-11' }, stage: 'write', ask_gate: true, model_id: 'claude-haiku-5-5', provider: 'anthropic', replay: false, no_criteria: false, attempts_used: false, tests_not_agreed: false };
const assess = (b, pick = live) => run(code('Assess run'), { 'Note the run': { started: true, run_id: 'r1' }, 'Pick one issue': { ...pick, branch: 'b', pr_title: 't' }, 'Parse configuration': base },
  { statusCode: 200, body: b })[0].json;

// ---------------------------------------------------------------- a wall clock run with no commit and an unanswered last request

let a = assess(body(WALL, NOTHING, hangs));
ok('a run cut off by its wall clock, with no commit and its last request timed out, ends as run_no_answer', a.ok === false && a.cause === 'run_no_answer' && a.no_answer === true && a.answered === true,
  shown([a.cause, a.detail, a.no_answer, a.answered]));
ok('its detail says the time limit was reached and what the last request got, and names no provider', /time limit/.test(a.detail) && /no response/.test(a.detail) && !/anthropic|fireworks/i.test(a.detail), a.detail);
ok('a run with no request answered at all says none was', assess(body(WALL, NOTHING, [timedOut(1), timedOut(2)])).answered === false);
a = assess(body(WALL, NOTHING, [status(1, 200), stalled(2)]));
ok('a stream that stalled after its headers and timed out at the proxy counts as no answer', a.cause === 'run_no_answer' && /status 200 and then ran out of time at the proxy/.test(a.detail), shown([a.cause, a.detail]));
for (const s of [529, 429, 503, 500, 408]) {
  a = assess(body(WALL, NOTHING, [status(1, 200), timedOut(2), status(3, s)]));
  ok('a last request refused with ' + s + ' counts as no answer', a.cause === 'run_no_answer' && a.no_answer === true && new RegExp('status ' + s).test(a.detail), shown([a.cause, a.detail]));
}
a = assess(body(WALL, NOTHING, [timedOut(4), status(5, 200), timedOut(6)].reverse()));
ok('the last request is taken by its id, whatever the order of the log', a.cause === 'run_no_answer', shown([a.cause]));
a = assess(body(WALL, NOTHING, hangs, { usage: usageOf([timedOut(10001), timedOut(10002)], { log_entries_dropped: 4, requests: { forwarded: 10002, in_flight: 1, upstream_failures: 2, unmetered_success_responses: 0, incomplete_streams: 0 } }) }));
ok('a request still in flight when the clock struck does not hide a last logged one that timed out', a.cause === 'run_no_answer', shown([a.cause]));
for (const stage of ['plan', 'update']) {
  a = assess(body(WALL, NOTHING, hangs), { ...live, stage });
  ok((stage === 'plan' ? 'a planning' : 'an update') + ' run cut off the same way ends the same way', a.cause === 'run_no_answer' && a.no_answer === true, shown([a.cause]));
}
ok('a run with an empty head and nothing applied is one with no commit', assess(body(WALL, { applied: false, head_sha: '', no_change: true }, hangs)).cause === 'run_no_answer');

// ---------------------------------------------------------------- a wall clock run with no commit whose last request was answered

a = assess(body(WALL, NOTHING, [timedOut(1), timedOut(2), status(3, 200)]));
ok('a wall clock run with no commit whose last request was answered is no_change, as before', a.cause === 'no_change' && a.no_answer === false && a.answered === true, shown([a.cause, a.no_answer]));
a = assess(body(WALL, NOTHING, [status(1, 200)], { usage: usageOf([status(1, 200)], { requests: { forwarded: 2, in_flight: 1, upstream_failures: 0, unmetered_success_responses: 0, incomplete_streams: 0 } }) }));
ok('and so is one whose last logged request was answered while another was still in flight', a.cause === 'no_change', shown([a.cause]));
for (const s of [400, 401, 403, 404, 413]) {
  a = assess(body(WALL, NOTHING, [status(1, 200), status(2, s)]));
  ok('a last request refused with ' + s + ', a fault of the request or the key, is no_change as before', a.cause === 'no_change' && a.no_answer === false, shown([a.cause]));
}

// ---------------------------------------------------------------- a proxy log with no requests at all

a = assess(body(WALL, NOTHING, []));
ok('a wall clock run whose proxy forwarded nothing is no_change, as before', a.cause === 'no_change' && a.no_answer === false && a.answered === false, shown([a.cause]));
a = assess(body(WALL, NOTHING, [], { usage: usageOf([], { requests: { forwarded: 1, in_flight: 1, upstream_failures: 0, unmetered_success_responses: 0, incomplete_streams: 0 } }) }));
ok('and so is one whose only request was still in flight and never logged', a.cause === 'no_change', shown([a.cause]));
ok('and so is one with no usage at all', assess(body(WALL, NOTHING, [], { usage: null })).cause === 'no_change');

// ---------------------------------------------------------------- a wall clock run with a commit is judged on its work

a = assess(body(WALL, COMMITTED, hangs));
ok('a wall clock run that committed and then timed out is judged on its work', a.ok === true && a.cause === '' && a.no_answer === false && a.head_sha === sha('b'), shown([a.cause, a.no_answer]));
a = assess(body(WALL, COMMITTED, [status(1, 200), status(2, 529)]));
ok('and so is one that committed and then was refused', a.ok === true && a.cause === '' && a.no_answer === false, shown([a.cause]));
ok('its change is still refused when it named a model', assess(body(WALL, COMMITTED, hangs, { findings: [{ rule: 'identity_term' }] })).cause === 'identity_leak');
ok('or when it held what is not allowed', assess(body(WALL, COMMITTED, hangs, { findings: [{ rule: 'forbidden_path' }] })).cause === 'change_not_allowed');
ok('and a run with no commit whose summary named a model ends as identity_leak, whatever its last request got', assess(body(WALL, NOTHING, hangs, { summary_findings: [{ rule: 'identity_term' }] })).cause === 'identity_leak');

// ---------------------------------------------------------------- a stop of its own besides the clock wins

for (const [label, extra] of [
  ['also ran out of memory', { exit: { ...WALL, oom_killed: true } }],
  ['also reached its disk limit', { exit: { ...WALL, cause: 'disk_limit' } }],
  ['also reached its cost cap', { usage: { ...usageOf(hangs), cap: { cost_cap_reached: true, request_cap_reached: false } } }],
  ['also reached its cap on requests', { usage: { ...usageOf(hangs), cap: { cost_cap_reached: false, request_cap_reached: true } } }],
  ['names a cause of its own', { cause: 'disk_limit' }],
]) {
  a = assess(body(WALL, NOTHING, hangs, extra));
  ok('a wall clock run that ' + label + ' is not one without an answer', a.cause !== 'run_no_answer' && a.no_answer === false, shown([a.cause]));
}
ok('a run the runner failed is run_failed, as before', assess(body(WALL, NOTHING, hangs, { status: 'failed', error: 'x' })).cause === 'run_failed');
ok('a run stopped for any other reason than the clock is not one without an answer', assess(body({ code: 1, timed_out: false, oom_killed: false, stopped: true }, NOTHING, hangs)).cause === 'no_change');

// ---------------------------------------------------------------- early-ending runs are unchanged

ok('an early end with its last request refused is run_no_answer, with no commit', assess(body(EARLY, NOTHING, [status(1, 200), status(2, 529)])).cause === 'run_no_answer');
ok('and with a commit, as D-146 has it', assess(body(EARLY, COMMITTED, [status(1, 200), status(2, 529)])).cause === 'run_no_answer');
ok('an early end with its last request timed out is run_no_answer', assess(body(EARLY, NOTHING, [timedOut(1)])).cause === 'run_no_answer');
ok('its detail does not speak of a time limit', !/time limit/.test(assess(body(EARLY, NOTHING, [timedOut(1)])).detail));
ok('an early end with its last request answered is judged as before', assess(body(EARLY, COMMITTED, [status(1, 529), status(2, 200)])).cause === ''
  && assess(body(EARLY, NOTHING, [status(1, 529), status(2, 200)])).cause === 'no_change');
ok('an early end with no request is no_change', assess(body(EARLY, NOTHING, [])).cause === 'no_change');
ok('a run that completed is judged as before', assess(body(EARLY, NOTHING, [status(1, 529)], { result: { outcome: 'completed', final_message: '' } })).cause === 'no_change');

// ---------------------------------------------------------------- the same effect on the row, the pause and the attempt count

const TAG = 'tests/ROA-11/v1';
const writePick = { ...live, issue: { id: 'uuid-ROA-11', key: 'ROA-11', title: 'Read the forecast', url: 'u', updated_at: '' }, attempt: 1, attempts_max: 5, attempt_counted: 1, attempts_not_counted: 0,
  attempts_no_answer: 0, no_answer_back: true, may_return: true, tests_tag: TAG, tests_sha: commitOf(TAG), branch: 'issue/ROA-11-read-the-forecast', pseudonym: 'A Name', effort: 'medium', left_branches: [] };
const gate = { ok: true, retry: false, cause: '', detail: '', note: '', gate: { outcome: 'allow', cause: '', model: config.gate.classifier.model, asked: true, asked_status: 200 } };
const record = (assessed, pick = writePick) => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': pick, 'Assess the budget': { ok: true, held: [] },
  'Assess the gate': gate, 'Note the run': { started: true, run_id: 'r1' }, 'Prepare run': { ok: true, workspace_id: 'w1', base_sha: commitOf(TAG), merge: null }, 'Assess run': assessed }, {}, { executionId: 4400 })[0].json;
const hung = record(assess(body(WALL, NOTHING, hangs), writePick), writePick);
const early = record(assess(body(EARLY, NOTHING, hangs), writePick), writePick);
ok('the row of a hung run names its provider as away, which the pause counts', hung.cause === 'run_no_answer' && hung.row.provider_away === 'anthropic', shown([hung.cause, hung.row.provider_away]));
ok('it sends the issue back to Todo with its label and says nothing, as an early end does', hung.report !== null && hung.report.query.startsWith('mutation Back(') && hung.report.variables.state === states['Todo']
  && !/commentCreate/.test(hung.report.query), shown(hung.report));
// The run's exit, its finish time and its detail differ. What the row and the report do with the attempt does not.
const effect = (r) => ({ cause: r.cause, outcome: r.row.outcome, attempt: r.row.attempt, provider_away: r.row.provider_away, providers_answered: r.row.providers_answered,
  returned: r.returned, report: r.report });
ok('its row and report are those of an early end without an answer', same(effect(hung), effect(early)), shown([effect(hung), effect(early)]));
const third = record(assess(body(WALL, NOTHING, hangs), writePick), { ...writePick, no_answer_back: false });
ok('a third such end goes to Backlog as a third early end does, saying the model gave no answer', third.report.variables.state === states['Backlog'] && third.report.query.includes('issueRemoveLabel')
  && /gave no answer/.test(third.report.variables.body), shown(third.report));
const judged = record(assess(body(WALL, COMMITTED, hangs), writePick), writePick);
ok('a hung run that committed names nobody away', judged.cause !== 'run_no_answer' && judged.row.provider_away === '', shown([judged.cause, judged.row.provider_away]));

// ---------------------------------------------------------------- the runbook

const pauseSection = RUNBOOK.slice(RUNBOOK.indexOf('## A provider does not answer'), RUNBOOK.indexOf('\n## ', RUNBOOK.indexOf('## A provider does not answer') + 5));
ok('the runbook says that a run cut off by its wall clock with no commit and its last request unanswered ends as run_no_answer', /wall clock/.test(pauseSection) && /D-150/.test(pauseSection)
  && !/booked as before/.test(pauseSection), pauseSection.slice(0, 200));

end();
