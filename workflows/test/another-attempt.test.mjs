// The way back for an attempt that did not pass (GitHub issues 26 and 16): what the check printed is kept in the Run log,
// attempts are counted, a failed check or a review that fails the change sends the issue round again under a cap, and the
// next writer is told what ended the earlier attempt. The check's output comes from code a writer wrote, so the cases also
// follow where it may go and where it must not. Each body sent to the runner is put through the runner's own validator,
// and each scan is answered by the runner's own scan, which `npm test` compiles under dist/.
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
const identity = await load('../../services/runner/dist/src/identity.js');

const SOURCE = readFileSync(new URL('../src/issue-to-pull-request.js', import.meta.url), 'utf8');
const RUNBOOK = readFileSync(new URL('../../docs/runbook.md', import.meta.url), 'utf8');
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-04T10:52:43.597Z', replay: null };
const lineOf = (s) => s.replace(/\s+/g, ' ');
const takes = (parse) => { try { parse(); return true; } catch (e) { return e.message; } };
const sha = (c) => c.repeat(40);
const ESC = String.fromCharCode(27);

// What the runner's /identity-scan answers for a body, after its validator has taken the body.
const scanOf = (body) => {
  runnerCheck.parseIdentityScanRequest(body);
  const matcher = identity.compileTerms(body.terms);
  const findings = Object.entries(body.texts).flatMap(([name, text]) => identity.scanText(matcher, text).map((h) => ({ name, line: h.line, term_index: h.term_index })));
  const mixed = Object.entries(body.texts).flatMap(([name, text]) => identity.scanUnusualLetters(text).map((line) => ({ name, line })));
  return { statusCode: 200, body: { findings, mixed_script: mixed } };
};

// ---------------------------------------------------------------- what the check printed

const assessRun = { ok: true, cause: '', head_sha: sha('a'), summary: 'Adds the client.', verify_body: { command: ['npm', 'run', 'check'], timeout_s: 900 },
  scan_body: { terms: config.identity_terms, texts: { branch: 'issue/ROA-11-read-the-forecast', title: 'Read the forecast (ROA-11)', summary: 'Adds the client.' } } };
const verified = (body, statusCode = 200) => ({ statusCode, body: { exit_code: 1, timed_out: false, duration_ms: 6000, head_sha: sha('a'), output_truncated: false, ...body } });
const readOutput = (verify) => run(code('Read the check output'), { 'Assess run': assessRun }, verify)[0].json;
const failing = [
  '> n8n-nodes-metno@0.1.0 check',
  ESC + ']0;npm run check' + String.fromCharCode(7) + ESC + '[1m' + ESC + '[31mFAIL' + ESC + '[39m' + ESC + '[22m test/forecast.test.ts > reads the forecast',
  'AssertionError: expected 3 to be 4\r',
  'tab\there' + String.fromCharCode(0) + String.fromCharCode(8) + String.fromCharCode(0x9b) + '2Kdone' + String.fromCharCode(0x202e) + 'txet' + String.fromCharCode(0x2028) + 'end',
  ESC + '(B' + ESC + '7plain line' + ESC + '[?25h',
].join('\n');
let read = readOutput(verified({ output: failing }));
ok('the escape sequences of a terminal are taken out, colour, title and cursor alike', !read.check_output.includes(ESC) && read.check_output.includes('FAIL test/forecast.test.ts > reads the forecast')
  && !read.check_output.includes('0;npm run check') && read.check_output.includes('plain line') && !read.check_output.includes('?25h'), JSON.stringify(read.check_output));
ok('so is every control character but the line break and the tab, and every character that turns or hides text',
  !/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/.test(read.check_output) && read.check_output.includes('tab\there') && read.check_output.includes('donetxetend')
  && read.check_output.split('\n').length === 5, JSON.stringify(read.check_output));
const long = Array.from({ length: 600 }, (_, i) => 'line ' + i + ' of what the check printed').join('\n');
read = readOutput(verified({ output: long }));
ok('the end is kept, at most about 4,000 characters of it, from the start of a line', read.check_output.length <= 4000 && read.check_output.length > 3800
  && read.check_output.endsWith('line 599 of what the check printed') && read.check_output.startsWith('line '), String(read.check_output.length));
read = readOutput(verified({ output: 'x'.repeat(3999) + String.fromCharCode(0xd83d, 0xde00) + 'y'.repeat(50) }));
ok('a character cut in two at the start is left out', read.check_output.length <= 4000 && !/^[\udc00-\udfff]/.test(read.check_output), String(read.check_output.charCodeAt(0)));
ok('nothing is kept when the check passed', readOutput(verified({ exit_code: 0, output: 'all 120 tests passed' })).check_output === '');
ok('the output of a check that did not finish in time is kept', readOutput(verified({ exit_code: null, timed_out: true, output: 'still running test 7' })).check_output === 'still running test 7');
ok('nothing is kept when the runner did not check', readOutput(verified({ output: 'x' }, 500)).check_output === '' && readOutput({ error: 'no answer' }).check_output === '');
read = readOutput(verified({ output: failing }));
ok('it is scanned with the branch, the title and the summary, in a body the runner takes', read.scan_body.texts.check_output === read.check_output
  && read.scan_body.texts.branch === assessRun.scan_body.texts.branch && read.scan_body.texts.summary === 'Adds the client.' && read.scan_body.terms === config.identity_terms
  && takes(() => runnerCheck.parseIdentityScanRequest(read.scan_body)) === true);
ok('the check comes before the scan, and the scan sends what the node before it built',
  lineOf(SOURCE).includes('verifyChange.to(readTheCheckOutput).to(scanTexts).to(assessChecks)')
  && /jsonBody: expr\('\{\{ JSON\.stringify\(\$json\.scan_body\) \}\}'\)/.test(SOURCE.slice(SOURCE.indexOf("name: 'Scan texts'"), SOURCE.indexOf("name: 'Scan texts'") + 900)));

// A line of the output that names a model or a vendor, or holds a letter from outside the alphabets, is not kept, so that
// nothing the scan would stop can reach the Run log or a later writer through it.
const assessChecks = (verify, scan) => run(code('Assess checks'), { 'Verify change': verify, 'Assess run': assessRun, 'Read the check output': readOutput(verify), 'Pick one issue': { branch: 'issue/ROA-11-read-the-forecast' } }, scan)[0].json;
const named = ['FAIL test/a.test.ts', 'written by ' + config.identity_terms[0] + ' for this', 'expected 3 to be 4', 'the letter \u03b1 is here', 'done'].join('\n');
let v = verified({ output: named });
let checks = assessChecks(v, scanOf(readOutput(v).scan_body));
ok('a failed check keeps its cause, and the output without the lines the scan flagged', checks.ok === false && checks.cause === 'check_failed'
  && checks.verify_output === ['FAIL test/a.test.ts', '[line left out]', 'expected 3 to be 4', '[line left out]', 'done'].join('\n'), JSON.stringify(checks.verify_output));
ok('a name in the output does not count as one in the change', checks.cause === 'check_failed' && !checks.detail.includes('texts'));
checks = assessChecks(v, { statusCode: 502, body: {} });
ok('without the scan\'s answer none of the output is kept', checks.cause === 'check_failed' && checks.verify_output === '');
v = verified({ exit_code: 0, output: 'all passed' });
checks = assessChecks(v, scanOf(readOutput(v).scan_body));
ok('a check that passed keeps nothing', checks.ok === true && checks.verify_output === '');
const leakyRun = { ...assessRun, scan_body: { ...assessRun.scan_body, texts: { ...assessRun.scan_body.texts, summary: 'Written with ' + config.identity_terms[0] + '.' } } };
checks = run(code('Assess checks'), { 'Verify change': v, 'Assess run': leakyRun, 'Read the check output': run(code('Read the check output'), { 'Assess run': leakyRun }, v)[0].json, 'Pick one issue': { branch: 'b' } },
  scanOf(run(code('Read the check output'), { 'Assess run': leakyRun }, v)[0].json.scan_body))[0].json;
ok('a name in the summary of a change that passed is still a leak', checks.cause === 'identity_leak' && checks.detail === JSON.stringify({ texts: ['summary'] }), checks.detail);

const record = (pick, steps) => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': pick, 'Assess the budget': { ok: true, held: [] }, ...steps }, {}, { executionId: 900 })[0].json;
const writePick = { issue: { id: 'uuid-ROA-11', key: 'ROA-11', title: 'Read the forecast', url: 'https://linear.app/x/ROA-11', updated_at: '' }, stage: 'write', branch: 'issue/ROA-11-read-the-forecast',
  tests_tag: 'tests/ROA-11/v1', tests_sha: sha('e'), replay: false, model_id: config.without_router.writer_model, pseudonym: 'Ines Calder', effort: 'medium', criteria: ['1'], run_body: { caps: config.run.caps } };
v = verified({ output: named });
const failedChecks = assessChecks(v, scanOf(readOutput(v).scan_body));
let r = record(writePick, { 'Assess run': { ...assessRun, metrics: {}, findings: '{}', harness: '{}' }, 'Note the run': { started: true, run_id: 'r1' }, 'Assess checks': failedChecks });
ok('the row of a failed check holds what the check printed', r.cause === 'check_failed' && r.row.verify_output === failedChecks.verify_output && r.row.verify_exit === 1, JSON.stringify(r.row.verify_output));
ok('and the comment on the issue holds none of it', !r.report.variables.body.includes('expected 3 to be 4'));
r = record(writePick, { 'Prepare run': { ok: false, cause: 'workspace_failed', detail: 'status 502' } });
ok('a row without a check has the column, empty', r.row.verify_output === '');
const section = RUNBOOK.slice(RUNBOOK.indexOf('## An attempt did not pass'), RUNBOOK.indexOf('## A pull request no longer merges'));
ok('the runbook says what the column holds and what is taken out of it', section.includes('`verify_output`') && section.includes('`Read the check output`') && section.includes('4,000 characters')
  && section.includes('`[line left out]`'));

// ---------------------------------------------------------------- the count of attempts

const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
const tagsOf = (...refs) => ({ statusCode: 200, body: refs.map((x) => ({ ref: 'refs/tags/' + x, object: { sha: commitOf(x), type: 'commit' } })) });
const TAG = 'tests/ROA-11/v1';
const issueOf = (key = 'ROA-11', title = 'Read the forecast') => ({ id: 'uuid-' + key, key, title, url: 'https://linear.app/x/' + key, text: '### 1. It works\n### 2. It is fast', labels: ['Feature', 'Maintainer'], updated_at: '2026-12-01T00:00:00Z' });
const plannedRow = (tag = TAG) => ({ id: 1, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: 'ROA-11', tests_tag: tag, head_sha: commitOf(tag), run_id: 'rplan', started_at: '2026-12-04T08:00:00.000Z' });
// The row of an earlier attempt at writing, as the Run log holds it.
let nextId = 10;
const attemptRow = (extra = {}) => ({ id: nextId++, source: 'loop', stage: 'write', outcome: 'failed', cause: 'check_failed', detail: 'exit 1', issue_key: 'ROA-11', tests_tag: TAG,
  run_id: 'r' + nextId, branch: 'issue/ROA-11-read-the-forecast', head_sha: sha('1'), pr_number: null, ci_conclusion: '', verify_output: 'FAIL test/a.test.ts', review_outcome: '',
  review_next_attempt: '', review_findings: '', started_at: '2026-12-04T09:00:00.000Z', ...extra });
const pickWith = ({ rows = [], tags = tagsOf(TAG), b = base, cfg = config, issue = issueOf(), pull = null } = {}) => run(code('Pick one issue'), {
  'Parse configuration': { ...b, config: cfg }, 'Choose the issue': { issue, pull_request: pull }, 'Read the planned tests': rows.length > 0 ? rows : [{}],
}, tags)[0].json;
const replayBase = { ...base, replay: { issue_key: 'ROA-11', model: config.without_router.writer_model, stage: 'write', effort: '', cost_cap_usd: 0, set: false, expect: '' } };

let pick = pickWith({ rows: [plannedRow()] });
ok('a first attempt at writing is attempt 1', pick.stage === 'write' && pick.attempt === 1, String(pick.attempt));
pick = pickWith({ rows: [plannedRow(), attemptRow(), attemptRow({ cause: 'review_blocking' })] });
ok('each earlier write of the loop for the issue and the tag in which a run was started counts', pick.attempt === 3, String(pick.attempt));
for (const [label, row] of [['a row in which no run was started', attemptRow({ run_id: '', cause: 'workspace_failed' })], ['a row whose run id is missing', attemptRow({ run_id: null, cause: 'gate_person' })],
  ['a row of a replay', attemptRow({ source: 'replay' })], ['a row of a probe', attemptRow({ source: 'probe' })], ['a row for another tag', attemptRow({ tests_tag: 'tests/ROA-11/v2' })],
  ['a row of another issue', attemptRow({ issue_key: 'ROA-12' })], ['a row of the planning', attemptRow({ stage: 'plan', outcome: 'planned' })], ['a row of an update', attemptRow({ stage: 'update' })]]) {
  ok(label + ' does not count', pickWith({ rows: [plannedRow(), row] }).attempt === 1);
}
ok('a replay is attempt 1 whatever the Run log holds', pickWith({ rows: [plannedRow(), attemptRow(), attemptRow()], b: replayBase }).attempt === 1);
ok('so is a planning', pickWith({ rows: [attemptRow({ tests_tag: '' })], tags: tagsOf() }).attempt === 1);
const recordOf = (p) => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': p, 'Assess the budget': { ok: false, cause: 'budget_stop', held: [] } }, {}, { executionId: 901 })[0].json;
ok('the row carries the count', recordOf(pickWith({ rows: [plannedRow(), attemptRow(), attemptRow()] })).row.attempt === 3);
ok('and a row of another stage is attempt 1', recordOf(pickWith({ rows: [], tags: tagsOf() })).row.attempt === 1);
const counting = RUNBOOK.slice(RUNBOOK.indexOf('## An attempt did not pass'), RUNBOOK.indexOf('## A pull request no longer merges'));
ok('the runbook says what counts', counting.includes('`attempt`') && counting.includes('in which a run was started') && counting.includes('`run_id`'));

// ---------------------------------------------------------------- another attempt, under a cap

const states = config.linear.states;
const tick = String.fromCharCode(96);
const plain = (text) => typeof text === 'string' && text.length > 0 && !/[—;]/.test(text)
  && !/\b(evaluation|calibration|canary|replay|demo|benchmark|measur\w*|the owner)\b/i.test(text);
ok('the cap is in the configuration, 3 to begin with', config.attempts && config.attempts.max === 3, JSON.stringify(config.attempts));
const first = pickWith({ rows: [plannedRow()] });
const second = pickWith({ rows: [plannedRow(), attemptRow()] });
const third = pickWith({ rows: [plannedRow(), attemptRow(), attemptRow({ cause: 'review_blocking' })] });
ok('a write of a live run may go round again while its attempts are under the cap', first.may_return === true && second.may_return === true && third.may_return === false
  && first.attempts_max === 3 && third.attempts_max === 3, JSON.stringify([first.may_return, second.may_return, third.may_return]));
ok('a replay, a planning and an update never do', pickWith({ rows: [plannedRow()], b: replayBase }).may_return === false && pickWith({ tags: tagsOf() }).may_return === false
  && pickWith({ rows: [plannedRow()], pull: { number: 7, head_ref: 'issue/ROA-11-read-the-forecast', head_sha: sha('2'), url: 'https://github.com/x/pull/7', draft: false } }).may_return === false);
ok('a stored configuration without the cap stops before anything is held', takes(() => pickWith({ rows: [plannedRow()], cfg: { ...config, attempts: undefined } })) !== true
  && takes(() => pickWith({ rows: [plannedRow()], cfg: { ...config, attempts: { max: 0 } } })) !== true);

const ranOk = { 'Assess run': { ...assessRun, metrics: { cost_usd: 0.4 }, findings: '{}', harness: '{}' }, 'Note the run': { started: true, run_id: 'r9' }, 'Prepare run': { ok: true, workspace_id: 'w1', base_sha: sha('e'), merge: null } };
const checkFailed = (cause = 'check_failed') => ({ ...ranOk, 'Assess checks': { ok: false, cause, detail: 'exit 1', verify_output: 'FAIL', verify_exit: 1, verify_ms: 6000 } });
const reviewFailed = (extra = {}) => ({ ...ranOk, 'Assess checks': { ok: true, cause: '', verify_output: '', verify_exit: 0, verify_ms: 6000 }, 'Check push': { ok: true, sha: sha('a') },
  'Read CI': { done: true, conclusion: 'success', url: 'https://github.com/x/runs/1' },
  'Assess the review': { ok: false, cause: 'review_blocking', detail: '2 blocking', note: 'A review of the change against the issue found 2 blocking findings.', returned: true,
    review: { made: true, outcome: 'fail', model: 'claude-opus-5-5', effort: 'high', blocking: 2, comments: 0, next_attempt: 'Read the forecast from the cache.', findings: [] } }, ...extra });
const goesRound = (rec) => rec.report !== null && /commentCreate/.test(rec.report.query) && /issueUpdate/.test(rec.report.query) && !/issueRemoveLabel/.test(rec.report.query)
  && rec.report.variables.state === states['Todo'] && !('label' in rec.report.variables) && rec.report.variables.id === 'uuid-ROA-11';
const goesBack = (rec) => rec.report !== null && /issueRemoveLabel/.test(rec.report.query) && rec.report.variables.state === states['Backlog'] && rec.report.variables.label === config.linear.label_ready;
const rec = (p, steps) => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': p, 'Assess the budget': { ok: true, held: [] }, 'Assess the gate': { ok: true, gate: { outcome: 'allow' } }, ...steps }, {}, { executionId: 902 })[0].json;
let roundRec = rec(first, checkFailed());
ok('a failed check under the cap: the issue keeps its label and goes back to Todo, where the next execution takes it', roundRec.outcome === 'failed' && roundRec.cause === 'check_failed' && goesRound(roundRec), roundRec.report && roundRec.report.query);
ok('and the comment says the attempt did not pass, which attempt it was, and that another follows',
  roundRec.report.variables.body === 'An attempt at this issue did not pass: ' + tick + 'npm run check' + tick + ' failed on a clean copy. It was attempt 1 of at most 3 against these tests. The issue keeps its ready label and is back in Todo, so the loop makes another attempt.'
  && plain(roundRec.report.variables.body), roundRec.report.variables.body);
ok('and holds nothing the check printed', !roundRec.report.variables.body.includes('FAIL'));
ok('a check that did not finish in time goes round as well', goesRound(rec(second, checkFailed('check_timed_out'))));
roundRec = rec(first, reviewFailed());
ok('a review that fails the change under the cap: no pull request, and the issue goes round', roundRec.cause === 'review_blocking' && goesRound(roundRec), JSON.stringify([roundRec.cause, roundRec.report && roundRec.report.query]));
ok('its comment names what the review found, in numbers, and which attempt it was',
  roundRec.report.variables.body.startsWith('An attempt at this issue did not pass: a review of the change against the issue found 2 blocking findings. It was attempt 1 of at most 3 against these tests.')
  && !roundRec.report.variables.body.includes('cache') && plain(roundRec.report.variables.body), roundRec.report.variables.body);
const assessReview = (p, cause) => {
  const outcome = cause === '' ? 'pass' : 'fail';
  const verdict = { statusCode: 200, body: { valid: true, outcome, model_outcome: outcome, downgraded: [], effective: { outcome, next_attempt: '', findings: cause === '' ? [] : [{ severity: 'blocking', message: 'm', rests_on: { kind: 'acceptance_criterion', criterion: '1' } }] } } };
  return run(code('Assess the review'), { 'Parse configuration': base, 'Pick one issue': p, 'Compose the review': { wanted: true, cause: '', detail: '', skipped: '', reviewer: { model: 'claude-opus-5-5', effort: 'high' }, started_ms: Date.now() },
    'Scan the review request': { statusCode: 200, body: { findings: [], mixed_script: [] } }, 'Ask the reviewer': { statusCode: 200, body: { stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } } },
    'Validate the verdict': verdict, 'Scan the verdict': { statusCode: 200, body: { findings: [], mixed_script: [] } } }, {})[0].json;
};
ok('the review says when its failure sends the issue round, and the lane then opens no pull request', assessReview(first, 'review_blocking').returned === true && assessReview(third, 'review_blocking').returned === false
  && assessReview(first, '').returned === false && assessReview(pickWith({ rows: [plannedRow()], b: replayBase }), 'review_blocking').returned === false
  && /leftValue: expr\('\{\{ \$\("Pick one issue"\)\.first\(\)\.json\.replay === false && \$\("Assess the review"\)\.first\(\)\.json\.returned !== true \}\}'\)/.test(SOURCE.slice(SOURCE.indexOf("name: 'Open a pull request?'"), SOURCE.indexOf("name: 'Open a pull request?'") + 700)));
// At the cap the issue goes back as before, and the comment says how many attempts were made and how the last ended.
let capRec = rec(third, checkFailed());
ok('a failed check at the cap: back in the backlog without the label', capRec.cause === 'check_failed' && goesBack(capRec));
ok('with the count and the last cause in the comment', capRec.report.variables.body === 'An attempt at this issue ended without a pull request: ' + tick + 'npm run check' + tick + ' failed on a clean copy. 3 attempts have been made at this issue against these tests, and the loop makes at most 3. The issue is back in the backlog and is no longer marked as ready.'
  && plain(capRec.report.variables.body), capRec.report.variables.body);
const prAnswer = { statusCode: 201, body: { number: 41 } };
capRec = rec(third, reviewFailed({ 'Assess the review': { ...reviewFailed()['Assess the review'], returned: false }, 'Open pull request': prAnswer }));
ok('a review that fails the change at the cap: a draft, back in the backlog, with the count', capRec.cause === 'review_blocking' && goesBack(capRec) && capRec.row.pr_number === 41
  && capRec.report.variables.body === 'Pull request, opened as a draft: https://github.com/' + config.target.repository + '/pull/41\n\nA review of the change against the issue found 2 blocking findings. 3 attempts have been made at this issue against these tests, and the loop makes at most 3. The issue is back in the backlog and is no longer marked as ready.', capRec.report.variables.body);
// Causes a further attempt cannot help stay as they were.
for (const [label, steps] of [
  ['the gate holding the issue', { 'Assess the gate': { ok: false, retry: false, cause: 'gate_person', note: 'A person looks first.', gate: { outcome: 'person' } } }],
  ['a refusal by the budget', { 'Assess the budget': { ok: false, cause: 'budget_stop', held: [] } }],
  ['a merge the runner refused', { 'Prepare run': { ok: false, cause: 'merge_closed_path', detail: 'paths', merge: null, merge_paths: ['test/acceptance/ROA-11/a.test.ts'] } }],
  ['a merge in conflict', { 'Prepare run': { ok: false, cause: 'merge_conflict', detail: '1 file', merge: { outcome: 'conflict', conflicts: ['src/a.ts'], appended: [], default_sha: sha('b') } } }],
  ['a name in the change', { ...ranOk, 'Assess checks': { ok: false, cause: 'identity_leak', detail: '{}', verify_output: '' } }],
  ['a letter from outside the alphabets', { ...ranOk, 'Assess checks': { ok: false, cause: 'letters_not_allowed', detail: '{}', verify_output: '' } }],
  ['a change the runner refused', { ...ranOk, 'Assess run': { ...ranOk['Assess run'], ok: false, cause: 'change_not_allowed' } }],
  ['a run that changed nothing', { ...ranOk, 'Assess run': { ...ranOk['Assess run'], ok: false, cause: 'no_change' } }],
  ['a run that failed', { ...ranOk, 'Assess run': { ...ranOk['Assess run'], ok: false, cause: 'run_failed' } }],
  ['a push the runner refused', { ...ranOk, 'Assess checks': { ok: true, cause: '' }, 'Check push': { ok: false, cause: 'merge_not_fast_forward', detail: 'status 409' } }],
  ['a review that could not be made', reviewFailed({ 'Assess the review': { ...reviewFailed()['Assess the review'], cause: 'review_error', returned: false, review: { made: false, findings: [] } }, 'Open pull request': prAnswer })],
]) {
  const other = rec(first, steps);
  ok(label + ' does not send the issue round', other.report === null || !goesRound(other), JSON.stringify([other.cause, other.report && other.report.variables.state]));
}
const goingRound = RUNBOOK.slice(RUNBOOK.indexOf('## An attempt did not pass'), RUNBOOK.indexOf('## A pull request no longer merges'));
ok('the runbook says which causes send an issue round, and why the others do not', goingRound.includes('`attempts.max`') && ['check_failed', 'check_timed_out', 'review_blocking', 'identity_leak', 'change_not_allowed', 'no_change', 'run_failed', 'gate_', 'budget_', 'merge_']
  .every((c) => goingRound.includes('`' + c)));

end();
