// Two attempts in a row that fail the same agreed tests the same way end the attempts at those tests (GitHub issue 57,
// D-138). ROA-30's five attempts failed the same three examples with the same messages, since no change could pass its
// agreed tests, and attempts 3 to 5 told nobody anything new. Pick one issue hands Build the record the output of the
// attempt just before, and Build the record compares it with what this attempt's check printed.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, run } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const { ok, end } = counter();
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const RUNBOOK = readFileSync(new URL('../../docs/runbook.md', import.meta.url), 'utf8');
const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-09T10:00:00.000Z', replay: null };
const sha = (c) => c.repeat(40);
const states = config.linear.states;
const MAX = config.attempts.max;

const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
const TAG = 'tests/ROA-30/v1';
const tags = { statusCode: 200, body: [{ ref: 'refs/tags/' + TAG, object: { sha: commitOf(TAG), type: 'commit' } }] };
const issue = { id: 'uuid-ROA-30', key: 'ROA-30', title: 'Air Quality Get', url: 'https://linear.app/x/ROA-30', text: '### 1. By coordinates', labels: ['Feature', 'Maintainer'], updated_at: '2026-12-05T00:00:00Z' };
const planned = { id: 1, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: 'ROA-30', tests_tag: TAG, head_sha: commitOf(TAG), run_id: 'rplan', started_at: '2026-12-05T08:00:00.000Z' };
let nextId = 547;
let minute = 0;
const attemptRow = (extra = {}) => ({ id: nextId++, source: 'loop', stage: 'write', outcome: 'failed', cause: 'check_failed', detail: 'exit 1', issue_key: 'ROA-30', tests_tag: TAG,
  base_sha: commitOf(TAG), run_id: 'r' + nextId, branch: 'issue/ROA-30-air-quality-get', head_sha: sha('1'), pr_number: null, ci_conclusion: '', verify_output: OUTPUT, review_outcome: '',
  review_next_attempt: '', review_findings: '', started_at: '2026-12-05T09:' + String(10 + minute++).padStart(2, '0') + ':00.000Z', ...extra });
const pickWith = (rows, cfg = config) => run(code('Pick one issue'), {
  'Parse configuration': { ...base, config: cfg }, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': [planned, ...rows],
}, tags)[0].json;

// The end of a check's output in the shape Vitest prints it, with the times of a run.
const failing = (examples, ms, clock) => [
  ...examples.map((e) => ' FAIL  test/acceptance/ROA-30/air-quality.feature > Air Quality > Request by coordinates > Example #' + e),
  "AssertionError: expected 'grunnkrets' to be 'fylke'",
  ' Test Files  1 failed | 40 passed (41)',
  '      Tests  3 failed | 1200 passed (1203)',
  '   Start at  ' + clock,
  '   Duration  ' + ms + 's (transform 1.20s, setup 0ms, collect 2.31s, tests ' + ms + 's)',
].join('\n');
const OUTPUT = failing([1, 2, 3], '4.21', '10:02:33');
const SAME = failing([1, 2, 3], '5.87', '10:31:09');
const OTHER = failing([1, 2], '4.21', '10:02:33');

const ranOk = { 'Assess run': { ok: true, cause: '', head_sha: sha('b'), summary: '', final_message: '{}', metrics: { cost_usd: 0.2 }, findings: '{}', harness: '{}' },
  'Note the run': { started: true, run_id: 'r9' }, 'Prepare run': { ok: true, workspace_id: 'w1', base_sha: commitOf(TAG), merge: null } };
const failedWith = (output, cause = 'check_failed') => ({ ...ranOk, 'Assess checks': { ok: false, cause, detail: 'exit 1', verify_output: output, verify_exit: 1, verify_ms: 6000 } });
const rec = (p, steps) => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': p, 'Assess the budget': { ok: true, held: [] }, 'Assess the gate': { ok: true, gate: { outcome: 'allow' } }, ...steps }, {}, { executionId: 903 })[0].json;
const goesRound = (r) => r.report !== null && !/issueRemoveLabel/.test(r.report.query) && r.report.variables.state === states['Todo'];
const goesBack = (r) => r.report !== null && /issueRemoveLabel/.test(r.report.query) && r.report.variables.state === states['Backlog'] && r.report.variables.label === config.linear.label_ready;

// ---------------------------------------------------------------- what Pick one issue hands on

const first = pickWith([]);
ok('a first attempt has no earlier failure', first.earlier_failure === '' && first.earlier_failure_row === null);
const earlierRow = attemptRow();
const second = pickWith([earlierRow]);
ok('a second attempt after a failed check gets that check\'s output and its row', second.earlier_failure === OUTPUT && second.earlier_failure_row === earlierRow.id && second.may_return === true);
ok('the output of the attempt just before, not of an earlier one', pickWith([attemptRow({ verify_output: OTHER }), attemptRow()]).earlier_failure === OUTPUT);
for (const [label, row] of [['a check that ran out of time', attemptRow({ cause: 'check_timed_out' })], ['a review that failed the change', attemptRow({ cause: 'review_blocking', verify_output: '' })],
  ['a check whose output was not kept', attemptRow({ verify_output: '' })], ['a check whose output is only white space', attemptRow({ verify_output: ' \n ' })]]) {
  ok('nothing is handed on after ' + label, pickWith([row]).earlier_failure === '');
}
const notCounted = attemptRow();
ok('nor after an attempt that does not count against the cap (D-085)', pickWith([notCounted], { ...config, attempts: { ...config.attempts, not_counted: [notCounted.id] } }).earlier_failure === '');

// ---------------------------------------------------------------- what Build the record does with it

let r = rec(second, failedWith(SAME));
ok('a second failed check with the same output, times aside, ends the attempts under the cap: back in the backlog without the label', r.cause === 'check_failed' && goesBack(r) && second.attempt < MAX, JSON.stringify([r.cause, r.report && r.report.variables.state]));
ok('the row keeps its cause and says in its detail which row failed the same way', r.row.cause === 'check_failed' && r.row.detail === 'exit 1, the same failure as row ' + earlierRow.id + ', so the attempts at these tests end', r.row.detail);
const body = r.report.variables.body;
ok('the comment says that it failed as the attempt before did, that the agreed tests may be at fault, and how to go on',
  body.includes('It failed the same tests in the same way as the attempt before it, so the loop makes no further attempt at this issue against these tests on its own. The agreed tests may be at fault, and a person can see whether they or the change are.')
  && body.includes('For another attempt, a person puts the ready label back or has new tests agreed.') && body.includes('2 attempts have been made at this issue against these tests'), body);
ok('in plain words, with nothing of the output in it', !/[;]/.test(body) && !body.includes(String.fromCharCode(0x2014)) && !body.includes('grunnkrets') && !body.includes('FAIL'), body);
ok('another failure goes round as before', goesRound(rec(second, failedWith(OTHER))));
ok('so does a check that ran out of time after a failed one', goesRound(rec(second, failedWith(SAME, 'check_timed_out'))));
ok('and a check whose output was not kept', goesRound(rec(second, failedWith(''))));
ok('a first attempt goes round whatever it printed', goesRound(rec(first, failedWith(OUTPUT))));

// The comparison.
const alike = (a, b) => goesBack(rec({ ...second, earlier_failure: a }, failedWith(b)));
ok('the same output is alike, and white space at the ends of lines and blank lines do not matter', alike(OUTPUT, OUTPUT) && alike(OUTPUT, OUTPUT.split('\n').join('  \n\n')));
ok('durations and the time of day do not matter', alike('took 12ms at 08:01:02', 'took 3.5 s at 17:59:00.123'));
ok('any other difference does', !alike(OUTPUT, OUTPUT.replace("'fylke'", "'kommune'")) && !alike('exit 3', 'exit 4') && !alike(OUTPUT, OUTPUT + '\nmore'));
// A row keeps the last 4,000 characters from the start of a line, so two outputs cut at the bound may start a line apart.
const long = (n, ms) => Array.from({ length: n }, (x, i) => 'line ' + i + ' of the output, ' + ms + 'ms').join('\n');
const cutAt = (t) => { const s = t.slice(t.length - 4000); return s.slice(s.indexOf('\n') + 1); };
const a = cutAt(long(200, 5));
const b = cutAt(long(200, 12345));
ok('two outputs cut at the bound that start a few lines apart are alike', a.split('\n').length !== b.split('\n').length && alike(a, b) && alike(b, a), a.split('\n').length + ' and ' + b.split('\n').length);
ok('but a short output is not alike to the end of a long one', !alike(long(3, 5), a.split('\n').slice(-5).join('\n')) && !alike(a.split('\n').slice(-3).join('\n'), a));
ok('a replay is never ended this way', rec({ ...second, replay: true, may_return: false }, failedWith(SAME)).row.detail === 'exit 1');

// A row of an execution that the gate held, with no run started, is not an attempt, so it does not stand between two.
const beforeHold = attemptRow();
const hold = attemptRow({ outcome: 'gate_person', cause: 'gate_person', detail: '', run_id: '', head_sha: '', verify_output: '' });
const afterHold = pickWith([beforeHold, hold]);
ok('a gate hold between two attempts does not break the row: the attempt before it is still the one just before', afterHold.earlier_failure === OUTPUT
  && afterHold.earlier_failure_row === beforeHold.id && afterHold.attempt === 2, JSON.stringify([afterHold.earlier_failure_row, afterHold.attempt]));
r = rec(afterHold, failedWith(SAME));
ok('and a failure the same way after it ends the attempts', goesBack(r) && r.row.detail === 'exit 1, the same failure as row ' + beforeHold.id + ', so the attempts at these tests end', r.row.detail);

// At the cap the attempts end whatever the check printed, and a ready label put back alone ends as attempts_used, so the comment
// does not say that it gives another attempt.
const atCap = pickWith(Array.from({ length: MAX - 1 }, () => attemptRow()));
ok('the last attempt under the cap gets the output of the attempt before it and may not go round', atCap.attempt === MAX && atCap.may_return === false && atCap.earlier_failure === OUTPUT);
r = rec(atCap, failedWith(SAME));
const capBody = r.report.variables.body;
ok('a failure the same way at the cap ends the attempts and names the row', goesBack(r) && r.row.detail === 'exit 1, the same failure as row ' + atCap.earlier_failure_row + ', so the attempts at these tests end', r.row.detail);
ok('its comment says that the cap has to be raised or new tests agreed before the label is put back',
  capBody.includes('It failed the same tests in the same way as the attempt before it')
  && capBody.includes('For another attempt, a person raises `attempts.max` in the configuration of the loop, or has new tests agreed, and then puts the ready label back.')
  && !capBody.includes('a person puts the ready label back or has new tests agreed') && capBody.includes(MAX + ' attempts have been made at this issue against these tests, and the loop makes at most ' + MAX + '.'), capBody);
ok('a different failure at the cap says nothing of a failure alike', goesBack(rec(atCap, failedWith(OTHER))) && !rec(atCap, failedWith(OTHER)).report.variables.body.includes('the same way'));

// A person puts the label back after a stop under the cap. The next attempt is told what the stopped one printed, and a third
// failure the same way ends the attempts again, naming the row of the stop.
const firstFail = attemptRow();
const stopRow = attemptRow({ verify_output: SAME, detail: 'exit 1, the same failure as row ' + firstFail.id + ', so the attempts at these tests end' });
const third = pickWith([firstFail, stopRow]);
ok('after a stop and the label put back, the next attempt gets the output of the stopped one', third.attempt === 3 && third.may_return === true && third.earlier_failure === SAME && third.earlier_failure_row === stopRow.id);
r = rec(third, failedWith(failing([1, 2, 3], '6.02', '11:45:12')));
ok('a third failure the same way ends the attempts again and names the row of the stop', goesBack(r) && r.row.cause === 'check_failed'
  && r.row.detail === 'exit 1, the same failure as row ' + stopRow.id + ', so the attempts at these tests end'
  && r.report.variables.body.includes('For another attempt, a person puts the ready label back or has new tests agreed.'), r.row.detail);

// ---------------------------------------------------------------- the handover and the runbook

const handover = run(code('Hand over the review'), { 'Pick one issue': { ...second, run_body: {} }, 'Choose the issue': { issue: { ...issue } } }, {})[0].json.handover;
ok('a review handover does not carry the earlier output', !('earlier_failure' in handover['Pick one issue']) && !JSON.stringify(handover).includes('grunnkrets'));
const section = RUNBOOK.slice(RUNBOOK.indexOf('## An attempt did not pass'), RUNBOOK.indexOf('## A review was handed over'));
ok('the runbook says when two failed checks end the attempts and what to do then', section.includes('the same failure as row') && section.includes('agreed tests may be at fault'));
// ---------------------------------------------------------------- an attempt whose provider gave no answer

// An attempt whose model's provider gave no answer is not the attempt just before: the check before it is (D-146). The rows
// below are timed apart from those above, since the minutes of the shared helper run past the hour.
let hour = 0;
// Their ids are past those in attempts.not_counted, so that none of them is listed by chance.
const laterRow = (extra = {}) => attemptRow({ id: 900 + hour, started_at: '2026-12-06T' + String(10 + hour++).padStart(2, '0') + ':00:00.000Z', ...extra });
const beforeOutage = laterRow();
const afterOutage = pickWith([beforeOutage, laterRow({ cause: 'run_no_answer', verify_output: '' })]);
ok('an attempt that got no answer is passed over for the one before it', afterOutage.earlier_failure === OUTPUT && afterOutage.earlier_failure_row === beforeOutage.id,
  JSON.stringify([afterOutage.earlier_failure_row]));
const thirdOutage = pickWith([beforeOutage, ...[1, 2, 3].map(() => laterRow({ cause: 'run_no_answer', verify_output: '' }))]);
ok('a third such attempt counts, so it is the attempt just before, and no failure is handed on', thirdOutage.attempts_no_answer === 2 && thirdOutage.earlier_failure === '' && thirdOutage.earlier_failure_row === null,
  JSON.stringify([thirdOutage.attempts_no_answer, thirdOutage.earlier_failure_row]));

// ---------------------------------------------------------------- rows listed past the bound of D-085

// Pick one issue leaves out at most 2 listed rows of a set, the earliest. The attempt just before is the latest of the rest,
// so a listed row past the bound counts and is compared, and the comparison never reaches past it to an earlier row.
const listedRows = [laterRow(), laterRow(), laterRow({ verify_output: OTHER })];
const withListed = { ...config, attempts: { ...config.attempts, not_counted: listedRows.map((r) => r.id) } };
const pastBound = pickWith(listedRows, withListed);
ok('with 3 rows listed, 2 are left out and the third counts as the attempt just before', pastBound.attempts_not_counted === 2 && pastBound.earlier_failure_row === listedRows[2].id
  && pastBound.earlier_failure === OTHER, JSON.stringify([pastBound.attempts_not_counted, pastBound.earlier_failure_row]));
const twoListed = [laterRow(), laterRow({ verify_output: OTHER })];
const leftBoth = pickWith([laterRow(), ...twoListed], { ...config, attempts: { ...config.attempts, not_counted: twoListed.map((r) => r.id) } });
ok('with the 2 latest listed and left out, the one before them is the attempt just before', leftBoth.earlier_failure === OUTPUT && leftBoth.attempts_not_counted === 2, JSON.stringify([leftBoth.earlier_failure_row]));

end();
