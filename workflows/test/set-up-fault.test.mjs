// An attempt that a fault in the repository's test set-up stopped does not count against attempts.max (D-080, D-085). The
// rows are named by findings in records/agreed-tests/findings.yaml, which the loop cannot read, and reach it as row ids in
// attempts.not_counted of the generated configuration. These cases hold the count, the bound, the number and the branch of
// the next attempt, and the comments, to what D-085 says.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodeMap, codeNodes, run } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const { ok, end } = counter();

const SOURCE = readFileSync(new URL('../src/issue-to-pull-request.js', import.meta.url), 'utf8');
const RUNBOOK = readFileSync(new URL('../../docs/runbook.md', import.meta.url), 'utf8');
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-05T12:00:00.000Z', replay: null };
const takes = (f) => { try { f(); return true; } catch (e) { return e.message; } };
const sha = (c) => c.repeat(40);
const tick = String.fromCharCode(96);
const plain = (text) => typeof text === 'string' && text.length > 0 && !/[—;]/.test(text)
  && !/\b(evaluation|calibration|canary|replay|demo|benchmark|measur\w*|the owner)\b/i.test(text);

const MAX = config.attempts.max;
const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
const tagsOf = (...refs) => ({ statusCode: 200, body: refs.map((x) => ({ ref: 'refs/tags/' + x, object: { sha: commitOf(x), type: 'commit' } })) });
const TAG = 'tests/ROA-20/v1';
const NAMED = 'issue/ROA-20-forecast-by-place';
const issue = { id: 'uuid-ROA-20', key: 'ROA-20', title: 'Forecast by place', url: 'https://linear.app/x/ROA-20', text: '### 1. It works', labels: ['Feature'], updated_at: '2026-12-01T00:00:00Z' };
const plannedRow = { id: 500, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: 'ROA-20', tests_tag: TAG, head_sha: commitOf(TAG), run_id: 'rplan', started_at: '2026-12-04T08:00:00.000Z' };
const attemptRow = (id, extra = {}) => ({ id, source: 'loop', stage: 'write', outcome: 'failed', cause: 'check_failed', detail: 'exit 1', issue_key: 'ROA-20', tests_tag: TAG,
  base_sha: commitOf(TAG), run_id: 'r' + id, branch: NAMED, head_sha: sha('1'), pr_number: null, ci_conclusion: '', verify_output: 'FAIL', review_outcome: '',
  review_next_attempt: '', review_findings: '', started_at: '2026-12-05T0' + (id % 10) + ':00:00.000Z', ...extra });
const withList = (list) => ({ ...config, attempts: { ...config.attempts, not_counted: list } });
const pickWith = (rows, cfg = config, b = base) => run(code('Pick one issue'), {
  'Parse configuration': { ...b, config: cfg }, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': [plannedRow, ...rows],
}, tagsOf(TAG))[0].json;

// ROA-20 as it stands: three attempts whose reviews or checks failed, and a fourth, row 563, stopped by the fault.
const reviewed = (id, branch) => attemptRow(id, { cause: 'review_blocking', branch, head_sha: sha('2'), review_outcome: 'fail' });
const roa20 = [reviewed(530, NAMED), reviewed(531, NAMED + '-2'), reviewed(532, NAMED + '-3'), attemptRow(563, { branch: NAMED + '-4' })];

ok('the configuration carries the rows, 563 among them, as whole numbers and nothing else', Array.isArray(config.attempts.not_counted)
  && config.attempts.not_counted.includes(563) && config.attempts.not_counted.every((x) => Number.isInteger(x) && x > 0), JSON.stringify(config.attempts));
ok('the workflow keeps the bound as a constant of its own, 2', /\nconst MOST_NOT_COUNTED = 2;\n/.test(SOURCE));

// ---------------------------------------------------------------- the count

let p = pickWith(roa20, withList([]));
ok('with no row listed, row 563 counts: the fifth attempt is the last', p.attempt === 5 && p.attempts_not_counted === 0 && p.may_return === false && p.attempts_used === false,
  JSON.stringify([p.attempt, p.attempts_not_counted, p.may_return]));
p = pickWith(roa20, withList([563]));
ok('listed, it does not: the next attempt keeps the number 5, counts as the fourth and may go round again',
  p.attempt === 5 && p.attempts_not_counted === 1 && p.may_return === true && p.attempts_used === false, JSON.stringify([p.attempt, p.attempts_not_counted, p.may_return]));
const full = [...roa20, attemptRow(570), attemptRow(571)];
p = pickWith(full, withList([563]));
ok('after attempts.max counted attempts no writer starts, however many there were', p.attempt === MAX + 2 && p.attempts_used === true && p.may_return === false,
  JSON.stringify([p.attempt, p.attempts_used]));
ok('one fewer, and the last counted attempt starts', pickWith(full.slice(0, -1), withList([563])).attempts_used === false
  && pickWith(full.slice(0, -1), withList([563])).may_return === false);

// Attempts 4 to 7 with one earlier row not counted: each counts as one fewer, the number the router's ask carries, and the
// sixth is the last counted attempt.
const seven = [reviewed(530, NAMED), reviewed(531, NAMED + '-2'), attemptRow(563, { branch: NAMED + '-3' }), attemptRow(570, { branch: NAMED + '-4' }),
  attemptRow(571, { branch: NAMED + '-5' }), attemptRow(572, { branch: NAMED + '-6' })];
const byNumber = [4, 5, 6, 7].map((n) => pickWith(seven.slice(0, n - 1), withList([563])));
ok('attempts 4 to 7 with one row not counted count as 3 to 6, and the router is asked with that number',
  byNumber.map((x) => [x.attempt, x.attempt_counted, x.attempts_not_counted].join('/')).join(' ') === '4/3/1 5/4/1 6/5/1 7/6/1', JSON.stringify(byNumber.map((x) => [x.attempt, x.attempt_counted])));
ok('the sixth is the last counted attempt, and the seventh starts no writer',
  byNumber.map((x) => [x.may_return, x.attempts_used].join('/')).join(' ') === 'true/false true/false false/false false/true', JSON.stringify(byNumber.map((x) => [x.may_return, x.attempts_used])));
ok('with nothing listed the number counted is the attempt', pickWith(seven.slice(0, 3), withList([])).attempt_counted === 4);

// ---------------------------------------------------------------- only rows the repository names, and only so many

const many = [...roa20, attemptRow(570), attemptRow(571), attemptRow(572)];
p = pickWith(many, withList([530, 531, 563, 570]));
ok('at most 2 rows of one set are left out, whatever the list holds', p.attempts_not_counted === 2 && p.attempts_used === true, JSON.stringify([p.attempts_not_counted, p.attempts_used]));
ok('a listed row of another issue, another tag, another commit, a replay or a planning leaves the count as it is',
  [attemptRow(563, { issue_key: 'ROA-23' }), attemptRow(563, { tests_tag: 'tests/ROA-20/v2' }), attemptRow(563, { base_sha: sha('9') }), attemptRow(563, { source: 'replay' }),
    attemptRow(563, { stage: 'plan', outcome: 'planned' }), attemptRow(563, { run_id: '' })]
    .every((row) => pickWith([...roa20.slice(0, 3), row], withList([563])).attempts_not_counted === 0));
// What a writer, a planner, a reviewer or the gate's classifier writes reaches a row only in its text fields. None of them
// leaves a row out: only an id in the configuration does.
const said = attemptRow(563, { cause: 'set_up_fault', detail: 'set_up_fault not_counted 563', verify_output: 'set_up_fault attempts.not_counted [563]',
  review_findings: '{"kind":"set_up_fault"}', review_next_attempt: 'same_author', outcome: 'set_up_fault' });
ok('nothing in a row but its id leaves it out', pickWith([...roa20.slice(0, 3), said], withList([])).attempts_not_counted === 0
  && pickWith([...roa20.slice(0, 3), said], withList([563])).attempts_not_counted === 1);
ok('an id written as text is no id, and the list is refused', takes(() => pickWith(roa20, withList(['563']))) !== true);
ok('a list that is not whole numbers above 0 stops before anything is held', [{}, '563', [0], [-1], [1.5], [null], [true]]
  .every((list) => takes(() => pickWith(roa20, withList(list))) !== true));
const old = { ...config, attempts: { max: MAX } };
ok('a stored configuration from before the list counts every attempt, which never gives one more', pickWith(roa20, old).attempts_not_counted === 0
  && pickWith(roa20, old).attempt === 5);
ok('a replay is attempt 1 and is never sent round, whatever the list', pickWith(roa20, withList([563]), { ...base, replay: { issue_key: 'ROA-20', model: config.without_router.writer_model, stage: 'write', effort: '', cost_cap_usd: 0, set: false, expect: '' } }).attempt === 1);

// ---------------------------------------------------------------- the number and the branch stay unambiguous

p = pickWith(roa20, withList([563]));
ok('the next attempt takes number 5 and a branch no earlier row holds', p.attempt === 5 && p.branch === NAMED + '-5'
  && !roa20.some((r) => r.branch === p.branch), p.branch);
const recordOf = (pk, steps = {}) => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': pk, 'Assess the budget': { ok: true, held: [] },
  'Assess the gate': { ok: true, gate: { outcome: 'allow' } }, ...steps }, {}, { executionId: 910 })[0].json;
const ranOk = { 'Assess run': { ok: true, cause: '', head_sha: sha('a'), summary: 'x', metrics: { cost_usd: 0.2 }, findings: '{}', harness: '{}' }, 'Note the run': { started: true, run_id: 'r9' },
  'Prepare run': { ok: true, workspace_id: 'w1', base_sha: commitOf(TAG), merge: null } };
const failedCheck = { ...ranOk, 'Assess checks': { ok: false, cause: 'check_failed', detail: 'exit 1', verify_output: 'FAIL', verify_exit: 1, verify_ms: 6000 } };
let r = recordOf(p, failedCheck);
ok('its row carries 5, so two rows never hold the same number for one set', r.row.attempt === 5, String(r.row.attempt));

// ---------------------------------------------------------------- what Linear is told

ok('a failed check of the fourth counted attempt goes round, and its comment counts as the loop counts', r.returned === true
  && r.report.variables.body.includes('It was attempt 4 of at most ' + MAX + ' against these tests. An earlier attempt, which a fault in the repository' + String.fromCharCode(39) + 's test set-up stopped, does not count.')
  && plain(r.report.variables.body), r.report.variables.body);
const usedPick = pickWith(full, withList([563]));
const usedRec = run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': usedPick }, {}, { executionId: 911 })[0].json;
ok('at the cap the comment gives the attempts made and the one that does not count', usedRec.cause === 'attempts_used'
  && usedRec.report.variables.body.startsWith('This issue was not started again. ' + (MAX + 1) + ' attempts have been made at it against the agreed tests in ' + tick + TAG + tick
    + ', and the loop makes at most ' + MAX + '. An earlier attempt, which a fault in the repository' + String.fromCharCode(39) + 's test set-up stopped, does not count.')
  && plain(usedRec.report.variables.body), usedRec.report.variables.body);
ok('and the row says so for a person', usedRec.row.detail === (MAX + 1) + ' attempts against ' + TAG + ', 1 not counted, and attempts.max is ' + MAX, usedRec.row.detail);
const plainPick = pickWith(full, withList([]));
const plainRec = run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': pickWith([...roa20, attemptRow(570)], withList([])) }, {}, { executionId: 912 })[0].json;
ok('without a row left out, the comment and the row read as before', plainRec.cause === 'attempts_used' && !plainRec.report.variables.body.includes('does not count')
  && plainRec.row.detail === MAX + ' attempts against ' + TAG + ', and attempts.max is ' + MAX && plainPick.attempts_used === true, plainRec.row.detail);

// ---------------------------------------------------------------- the budget is not touched

const readers = [...codeNodeMap('issue-to-pull-request.js')].filter(([, js]) => /not_counted/.test(js)).map(([name]) => name).sort();
// The router's ask reads the list as well, to name the attempt before as the latest that counts (D-145). It holds nothing.
ok('the attempt that does not count is held, capped and settled as every other: only Pick one issue and the router\'s ask read the list, and only the record uses the count',
  JSON.stringify(readers) === JSON.stringify(['Build the record', 'Compose the route ask', 'Pick one issue']) && (SOURCE.match(/config\.attempts\.not_counted/g) || []).length === 2
  && !['Plan the spend', 'Assess the budget', 'Close the budget'].some((name) => /not_counted/.test(code(name))), JSON.stringify(readers));

const section = RUNBOOK.slice(RUNBOOK.indexOf('## An attempt did not pass'), RUNBOOK.indexOf('## A pull request no longer merges'));
ok('the runbook says which attempts do not count, where the rows come from and the bound', section.includes('`set_up_fault`') && section.includes('`attempts.not_counted`')
  && section.includes('D-085') && /at most 2/.test(section));

end();
