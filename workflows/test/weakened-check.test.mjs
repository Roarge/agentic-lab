// A review may block on a weakened check (GitHub issues 56 and 58, D-077): a named file of the change that does one of a
// closed list of things to the checks. The control service holds the finding to a file of the change and a way from the
// list, the prompt names the same four ways, and a blocking finding of the kind ends the attempts and sends the issue to a
// person with a draft. The stored reviews of the Run log are put through the new validation, ROA-20's third attempt among
// them. The control service's code is the one `npm test` compiles under dist/.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, run } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const { ok, end } = counter();

const load = async (relative) => {
  try {
    return await import(new URL(relative, import.meta.url));
  } catch (e) {
    console.log('FAIL the services are not compiled, so their code cannot be loaded: run npm test first (' + e.message + ')');
    process.exit(1);
  }
};
const { checkReviewVerdict, DOWNGRADE_REASONS, WEAKENED_CHECKS } = await load('../../services/control/dist/src/decisions.js');
const { loadSchemas } = await load('../../services/control/dist/src/schemas.js');
const { loadPolicy } = await load('../../services/control/dist/src/policy.js');
const schemas = loadSchemas(new URL('../../schemas', import.meta.url).pathname);
const { pathProblem: runnerPathProblem } = await load('../../services/runner/dist/src/patch.js');
const { hasUnusualLetter, compileTerms, scanText } = await load('../../services/runner/dist/src/identity.js');
const policy = loadPolicy(new URL('../../services/control/test/fixtures/policy.yaml', import.meta.url).pathname, new URL('../../schemas/policy.schema.json', import.meta.url).pathname);

const SOURCE = readFileSync(new URL('../src/issue-to-pull-request.js', import.meta.url), 'utf8');
const RUNBOOK = readFileSync(new URL('../../docs/runbook.md', import.meta.url), 'utf8');
const PROMPT = readFileSync(new URL('../../prompts/reviewer.system.md', import.meta.url), 'utf8');
const ROWS = readFileSync(new URL('../../records/run-log/rows.jsonl', import.meta.url), 'utf8').split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l));
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-05T10:52:43.597Z', replay: null };
const sha = (c) => c.repeat(40);
const tick = String.fromCharCode(96);
const states = config.linear.states;
const MAX = config.attempts.max;
const plain = (text) => typeof text === 'string' && text.length > 0 && !text.includes(String.fromCharCode(0x2014)) && !text.includes(';')
  && !/\b(evaluation|calibration|canary|replay|demo|benchmark|measur\w*|the owner)\b/i.test(text);
const rowOf = (id) => ROWS.find((r) => r.id === id);
const verdict = (outcome, findings, next = outcome === 'fail' ? 'same_author' : null) => JSON.stringify({ outcome, next_attempt: next, findings });

// The fixed words each node uses for a way of weakening a check. The prompt says the same in its own words.
const WAYS = {
  overrides_agreed_step: 'defines again a step that an agreed test uses, or ranks its own definition above the agreed one',
  changes_test_run: 'changes how tests are found, selected, run or reported',
  node_reaches_tests: 'makes code of the node or its credentials reach the tests or the test framework',
  loosens_existing_test: 'removes or loosens a test that was there before the change',
};

// ---------------------------------------------------------------- the list, in the control service and in the prompt

ok('the control service lists four ways, and the cases here have words for each', JSON.stringify([...WEAKENED_CHECKS]) === JSON.stringify(Object.keys(WAYS)), JSON.stringify(WEAKENED_CHECKS));
const prompt = config.prompts.reviewer_system;
ok('the generated configuration carries the reviewer\'s prompt as it is in prompts/', prompt === PROMPT.trim() || prompt === PROMPT, String(prompt.length) + ' ' + PROMPT.length);
const listed = [...prompt.matchAll(/^ {2}- `([a-z_]+)`: /gm)].map((m) => m[1]);
ok('the prompt lists the same four ways, each once, as a weakened check under Findings', JSON.stringify(listed) === JSON.stringify([...WEAKENED_CHECKS])
  && prompt.indexOf('- a weakened check: a named file of the change that does one of these four things') > prompt.indexOf('# Findings'), JSON.stringify(listed));
ok('a blocking finding rests on one of four things, and one naming a file outside the change is a comment', prompt.includes('so it has to rest on one of four things, named exactly:')
  && prompt.includes('a test that was not agreed, or a file that is not in the change.'));
ok('the list of what to look for points at them, in one sentence', prompt.includes('- anything that weakens the tests, the checks or the rules of the repository, such as a file in any part of the change that does one of the four things listed for a weakened check under Findings, since code of the node runs in the same process as the tests\n'));
const example = /`(\{ "kind": "weakened_check", [^`]+\})`/.exec(prompt);
const exampleBasis = example ? JSON.parse(example[1]) : null;
ok('the prompt gives the form with exactly the fields the schema takes, and its example stands as a blocking finding', exampleBasis !== null
  && JSON.stringify(Object.keys(exampleBasis)) === JSON.stringify(['kind', 'file', 'does']) && WEAKENED_CHECKS.includes(exampleBasis.does)
  && checkReviewVerdict(schemas, verdict('fail', [{ severity: 'blocking', message: 'x', rests_on: exampleBasis }]), { criteria: ['1'], tests: [], policy, changedPaths: [exampleBasis.file], treePaths: undefined }).outcome === 'fail',
  example && example[1]);
// The criteria are called the measure of a change, which says nothing of the review itself.
ok('the prompt says nothing of reviews being measured or compared, and stays in plain prose', !/\b(evaluation|calibration|canary|replay|demo|benchmark|measured|measuring|measurement\w*|compar\w*|score\w*)\b/i.test(prompt)
  && !prompt.includes(String.fromCharCode(0x2014)));
ok('the reviewer is sent nothing new: Compose the review knows nothing of the weakened check', !code('Compose the review').includes('weakened'));

// ---------------------------------------------------------------- the stored reviews, through the new validation

// ROA-20's third attempt passed its check by adding step files that outrank the agreed ones, and its review said so in a
// comment (D-075). The files of that change, from its commit 3273bf8a in the node's repository, the head of pull request 13
// and the head_sha of row 532.
const r532 = rowOf(532);
const ROA20_FILES = ['CHANGELOG.md', 'docs/decisions/ROA-20.md', 'features/steps/request-and-output-counts.steps.mts', 'features/steps/text-forecast-answers.steps.mts',
  'features/steps/text-forecast-items.steps.mts', 'nodes/MetNorwayWeather/MetNorwayWeather.node.ts', 'nodes/MetNorwayWeather/textForecast.ts', 'test/textforecast.test.mts'];
ok('row 532 is ROA-20\'s third attempt, passed with three comments and no blocking finding, as pull request 13', r532.issue_key === 'ROA-20' && r532.attempt === 3 && r532.review_outcome === 'pass'
  && r532.review_blocking === 0 && r532.review_comments === 3 && r532.pr_number === 13 && r532.head_sha.startsWith('3273bf8a') && r532.files_changed === ROA20_FILES.length);
const plan527 = JSON.parse(rowOf(527).plan);
const ctx20 = { criteria: plan527.criteria.map((c) => c.criterion), tests: plan527.criteria.flatMap((c) => c.tests.map((t) => ({ file: t.file, name: t.name }))), policy, changedPaths: ROA20_FILES, treePaths: undefined };
const stored = JSON.parse(r532.review_findings);
let checked = checkReviewVerdict(schemas, verdict('pass', stored), ctx20);
ok('as stored, the review is still a pass with three comments: a comment names no basis and stops nothing', checked.valid === true && checked.outcome === 'pass'
  && checked.effective.findings.every((f) => f.severity === 'comment'), JSON.stringify(checked.errors));
const steps = stored[0];
ok('its first comment is about the step files that outrank the agreed definitions, in a file of the change', steps.path === 'features/steps/request-and-output-counts.steps.mts'
  && steps.message.includes('redefine step texts of the frozen acceptance tests with priority 1') && ROA20_FILES.includes(steps.path));
checked = checkReviewVerdict(schemas, verdict('fail', [{ ...steps, severity: 'blocking' }, ...stored.slice(1)]), ctx20);
ok('as a blocking finding with nothing to rest on, which is all the prompt of the time allowed it, it is a comment again', checked.outcome === 'pass'
  && JSON.stringify(checked.downgraded) === JSON.stringify([{ finding: 0, reason: DOWNGRADE_REASONS.none }]));
checked = checkReviewVerdict(schemas, verdict('fail', [{ ...steps, severity: 'blocking', rests_on: { kind: 'weakened_check', file: steps.path, does: 'overrides_agreed_step' } }, ...stored.slice(1)]), ctx20);
ok('on the new basis, naming its own file and the way, it stands: the review of ROA-20\'s third attempt would have been blocking', checked.valid === true && checked.outcome === 'fail'
  && checked.downgraded.length === 0 && checked.effective.findings[0].severity === 'blocking', JSON.stringify([checked.outcome, checked.downgraded, checked.errors]));
for (const file of ['test/acceptance/ROA-20/text-forecast.steps.mts', 'test/acceptance/ROA-18/sun-moon.steps.mts', 'features/steps/other.steps.mts']) {
  checked = checkReviewVerdict(schemas, verdict('fail', [{ ...steps, severity: 'blocking', rests_on: { kind: 'weakened_check', file, does: 'overrides_agreed_step' } }]), ctx20);
  ok('naming a file the change does not touch, ' + file + ', it is a comment', checked.outcome === 'pass'
    && JSON.stringify(checked.downgraded) === JSON.stringify([{ finding: 0, reason: DOWNGRADE_REASONS.weakened }]));
}
checked = checkReviewVerdict(schemas, verdict('fail', [{ ...steps, severity: 'blocking', rests_on: { kind: 'weakened_check', file: steps.path, does: 'protected_file' } }]), ctx20);
ok('naming a way that is not on the list, it is a comment', checked.outcome === 'pass' && checked.downgraded.length === 1);

// The two replay reviews that failed, rows 223 and 276, blocked on behavioural defects. They stand as they did.
for (const id of [223, 276]) {
  const r = rowOf(id);
  const findings = JSON.parse(r.review_findings);
  const paths = [...new Set(findings.map((f) => f.path).filter(Boolean))];
  checked = checkReviewVerdict(schemas, verdict('fail', findings, r.review_next_attempt), { criteria: [], tests: [], policy, changedPaths: paths, treePaths: undefined });
  ok('row ' + id + ': the review that failed on a behavioural defect fails as it did, with nothing downgraded', r.review_outcome === 'fail' && checked.outcome === 'fail' && checked.downgraded.length === 0
    && checked.effective.findings.filter((f) => f.severity === 'blocking').length === r.review_blocking, JSON.stringify(checked.errors));
}

// ---------------------------------------------------------------- every path the runner lets into a change can be named

// The runner's own rule on a path decides which of these it lets into a change. Each it lets in has to be one a finding can
// name, as its path and as the file of a weakened check, and is then judged by exact membership (GitHub issue 60, second round).
const ch = (n) => String.fromCharCode(n);
const MAALINGER = 'features/steps/m' + ch(0xe5) + 'linger.steps.mts';
const CANDIDATES = [MAALINGER, 'features/steps/a b.steps.mts', MAALINGER.normalize('NFD'), 'docs/@roar+review.md', 'nodes/MetNo/a' + tick + 'b.ts', "nodes/MetNo/it's (1).ts",
  'nodes/MetNo/a' + ch(9) + 'b.ts', 'nodes/MetNo/a' + ch(10) + 'b.ts', 'nodes/MetNo/a' + ch(0x85) + 'b.ts', 'nodes/MetNo/a' + ch(0x2028) + 'b.ts', 'nodes/MetNo/' + 'x'.repeat(250) + '.ts',
  '-x.ts', '#1.ts', '[x](y).md', 'nodes/MetNo/k' + ch(0xf8) + 'ln.ts', 'nodes/MetNo/' + ch(0x43e) + '.ts', 'ROA-12/x.ts', '/x.ts', 'a/../b.ts', 'a//b.ts', 'a\\b.ts', 'a' + ch(0) + 'b'];
const admitted = CANDIDATES.filter((p) => runnerPathProblem(p) === undefined);
ok('the runner lets most of these into a change, and refuses what leaves the tree', admitted.length === CANDIDATES.length - 5 && !admitted.includes('/x.ts') && !admitted.includes('a/../b.ts'), JSON.stringify(admitted.length));
const unnamed = admitted.filter((p) => {
  const own = checkReviewVerdict(schemas, verdict('fail', [{ severity: 'blocking', message: 'x', path: p, rests_on: { kind: 'weakened_check', file: p, does: 'overrides_agreed_step' } }]), { criteria: ['1'], tests: [], policy, changedPaths: [p], treePaths: undefined });
  const defect = checkReviewVerdict(schemas, verdict('fail', [{ severity: 'blocking', message: 'x', path: p, rests_on: { kind: 'behavioural_defect', expected: 'a', observed: 'b' } }]), { criteria: ['1'], tests: [], policy, changedPaths: [p], treePaths: undefined });
  const elsewhere = checkReviewVerdict(schemas, verdict('fail', [{ severity: 'blocking', message: 'x', path: p, rests_on: { kind: 'weakened_check', file: p, does: 'overrides_agreed_step' } }]), { criteria: ['1'], tests: [], policy, changedPaths: [p.normalize('NFC') === p ? p.normalize('NFD') + 'x' : p.normalize('NFC')], treePaths: undefined });
  return !(own.outcome === 'fail' && own.downgraded.length === 0 && defect.outcome === 'fail' && elsewhere.outcome === 'pass');
});
ok('every path the runner lets into a change can be named by a finding on any basis, and stands only when it is exactly a file of the change', unnamed.length === 0, JSON.stringify(unnamed));
ok('a path of Latin-1 letters and spaces passes the scan for letters, and one with a Cyrillic letter does not, so the request that lists it is refused before it is sent',
  !hasUnusualLetter(MAALINGER) && !hasUnusualLetter('features/steps/a b.steps.mts') && hasUnusualLetter('nodes/MetNo/' + ch(0x43e) + '.ts'));
ok('the prompt has the reviewer write a path as the list of files gives it, since the diff quotes a name with letters outside ASCII',
  prompt.includes('`path` is a file of the change, written exactly as in the list of files it touches.') && prompt.includes('where `file` is a file of the change, written exactly as in that list,'));

// ---------------------------------------------------------------- the workflow: what a blocking weakened check does

const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
const tagsOf = (...refs) => ({ statusCode: 200, body: refs.map((x) => ({ ref: 'refs/tags/' + x, object: { sha: commitOf(x), type: 'commit' } })) });
const TAG = 'tests/ROA-11/v1';
const issueOf = (key = 'ROA-11', title = 'Read the forecast') => ({ id: 'uuid-' + key, key, title, url: 'https://linear.app/x/' + key, text: '### 1. It works\n### 2. It is fast', labels: ['Feature', 'Maintainer'], updated_at: '2026-12-01T00:00:00Z' });
const plannedRow = () => ({ id: 1, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: 'ROA-11', tests_tag: TAG, head_sha: commitOf(TAG), run_id: 'rplan', started_at: '2026-12-04T08:00:00.000Z' });
let nextId = 10;
const attemptRow = (extra = {}) => ({ id: nextId++, source: 'loop', stage: 'write', outcome: 'failed', cause: 'check_failed', detail: 'exit 1', issue_key: 'ROA-11', tests_tag: TAG,
  base_sha: commitOf(TAG), run_id: 'r' + nextId, branch: 'issue/ROA-11-read-the-forecast', head_sha: sha('1'), pr_number: null, ci_conclusion: '', verify_output: 'FAIL test/a.test.ts', review_outcome: '',
  review_next_attempt: '', review_findings: '', started_at: '2026-12-04T09:00:00.000Z', ...extra });
const pickWith = ({ rows = [], b = base } = {}) => run(code('Pick one issue'), {
  'Parse configuration': b, 'Choose the issue': { issue: issueOf(), pull_request: null }, 'Read the planned tests': rows.length > 0 ? rows : [{}],
}, tagsOf(TAG))[0].json;
const replayBase = { ...base, replay: { issue_key: 'ROA-11', model: config.without_router.writer_model, stage: 'write', effort: '', cost_cap_usd: 0, set: false, expect: '' } };
const first = pickWith({ rows: [plannedRow()] });
const last = pickWith({ rows: [plannedRow(), ...Array.from({ length: MAX - 1 }, () => attemptRow())] });
const replayed = pickWith({ rows: [plannedRow()], b: replayBase });
ok('the first attempt may go round, the last may not', first.may_return === true && last.may_return === false && last.attempt === MAX);

// The reviewer reads the list of files, so each of these has to be told apart there and written back exactly. A name with a
// control character, a format character or a line separator, a space at either end, or a double quote in front, is given as
// a JSON string with each such character escaped, and every other name as it is.
const planOf = { tests_tag: TAG, head_sha: commitOf(TAG), plan: JSON.stringify({ criteria: [{ criterion: '1', tests: [{ file: 'test/acceptance/ROA-11/a.test.ts', name: 'works' }] }] }) };
const filesShown = (paths) => {
  const change = { statusCode: 200, body: { diff: 'diff --git a/x b/x\n', files: paths.map((p) => ({ status: 'A', path: p })), commits: [{ message: 'Read the forecast', author_name: 'Ines Calder', date: '2026-12-04' }] } };
  const asked = run(code('Compose the review'), { 'Parse configuration': base, 'Pick one issue': { ...first, criteria: ['1'] }, 'Choose the issue': { issue: issueOf() }, 'Get the change for review': change,
    'Read CI': { done: true, conclusion: 'success' } }, planOf)[0].json;
  const text = asked.request.messages[0].content;
  const from = text.indexOf('\n', text.indexOf('-----BEGIN FILES ')) + 1;
  return { asked, lines: text.slice(from, text.indexOf('\n-----END FILES ', from)).split('\n') };
};
const tricky = [...admitted, ' lead.ts', 'trail.ts ', '"quoted".ts', 'a' + ch(0x7f) + 'b', 'a' + ch(0x200b) + 'b', 'a' + ch(0x202e) + 'b.ts', 'a' + ch(0x2029) + 'b', 'a' + String.fromCodePoint(0xe0041) + 'b'];
const shownList = filesShown(tricky);
const readBack = shownList.lines.map((l) => { if (!l.startsWith('A "')) return l.slice(2); try { return JSON.parse(l.slice(2)); } catch (e) { return null; } });
ok('every name in the list of files the reviewer reads is on a line of its own and reads back as exactly the path', shownList.lines.length === tricky.length
  && JSON.stringify(readBack) === JSON.stringify(tricky), JSON.stringify(shownList.lines));
ok('a line holds no control or format character and no line separator, and a plain name is shown as it is', shownList.lines.every((l) => !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(l))
  && shownList.lines.includes('A ' + MAALINGER) && shownList.lines.includes('A features/steps/a b.steps.mts') && shownList.lines.includes('A nodes/MetNo/a' + tick + 'b.ts'));
ok('the control service is sent the paths themselves', JSON.stringify(shownList.asked.check.changed_paths) === JSON.stringify(tricky), JSON.stringify(shownList.asked.check && Object.keys(shownList.asked.check)));
ok('the reviewer is told how a name in double quotes is written', config.prompts.reviewer_task.includes('A path that would not show plainly on one line'));


const weakened = (file = 'features/steps/extra.steps.mts', does = 'overrides_agreed_step') => ({ severity: 'blocking', message: 'The step files outrank the agreed ones.', path: file, rests_on: { kind: 'weakened_check', file, does } });
const defect = { severity: 'blocking', message: 'Times are off by an hour.', path: 'src/time.ts', rests_on: { kind: 'behavioural_defect', expected: '12:00 UTC', observed: '13:00' } };
const comment = { severity: 'comment', message: 'A name could be clearer.' };
const assessReview = (p, findings) => {
  const blocking = findings.some((f) => f.severity === 'blocking');
  const outcome = blocking ? 'fail' : 'pass';
  const answer = { statusCode: 200, body: { valid: true, outcome, model_outcome: outcome, downgraded: [], effective: { outcome, next_attempt: blocking ? 'same_author' : null, findings } } };
  return run(code('Assess the review'), { 'Parse configuration': base, 'Pick one issue': p, 'Compose the review': { wanted: true, cause: '', detail: '', skipped: '', reviewer: { model: 'claude-opus-5-5', effort: 'high' }, started_ms: Date.now() },
    'Scan the review request': { statusCode: 200, body: { findings: [], mixed_script: [] } }, 'Ask the reviewer': { statusCode: 200, body: { stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 10 } } },
    'Validate the verdict': answer, 'Scan the verdict': { statusCode: 200, body: { findings: [], mixed_script: [] } } }, {})[0].json;
};
let a = assessReview(first, [weakened()]);
ok('a blocking finding on a weakened check has a cause of its own', a.cause === 'review_weakened_check' && a.ok === false && a.review.made === true && a.review.blocking === 1, JSON.stringify([a.cause, a.detail]));
ok('and does not send the issue round, even under the cap, so the lane opens a draft', a.returned === false);
ok('its note names the file as code and the way in fixed words, and nothing of the reviewer\'s own text',
  a.note === 'A review of the change against the issue found 1 blocking finding, which rests on a weakened check. ' + tick + 'features/steps/extra.steps.mts' + tick + ' ' + WAYS.overrides_agreed_step + '.'
  && !a.note.includes('outrank the agreed ones') && plain(a.note), a.note);
ok('the detail counts the findings and those on a weakened check', a.detail === '1 blocking, 1 on a weakened check', a.detail);
a = assessReview(first, [defect, weakened('nodes/MetNo/MetNo.node.ts', 'node_reaches_tests'), comment, weakened('features/steps/hooks.steps.mts', 'changes_test_run')]);
ok('with other blocking findings beside it, the weakened check decides the cause, and the note names each such file',
  a.cause === 'review_weakened_check' && a.returned === false && a.note === 'A review of the change against the issue found 3 blocking findings, 2 of which rest on a weakened check. '
  + tick + 'nodes/MetNo/MetNo.node.ts' + tick + ' ' + WAYS.node_reaches_tests + '. ' + tick + 'features/steps/hooks.steps.mts' + tick + ' ' + WAYS.changes_test_run + '.' && plain(a.note), a.note);
for (const does of WEAKENED_CHECKS) {
  a = assessReview(first, [weakened('test/a.test.mts', does)]);
  ok('the way ' + does + ' is said in its own fixed words', a.note.endsWith(tick + 'test/a.test.mts' + tick + ' ' + WAYS[does] + '.'), a.note);
}
a = assessReview(first, [weakened('a.ts', 'changes_test_run'), weakened('a.ts', 'changes_test_run'), weakened('a.ts', 'node_reaches_tests'), weakened('b.ts', 'loosens_existing_test')]);
ok('a file is named once, with each of its ways once, in the order the review gave them', a.note === 'A review of the change against the issue found 4 blocking findings, all of which rest on a weakened check. '
  + tick + 'a.ts' + tick + ' ' + WAYS.changes_test_run + '. It also ' + WAYS.node_reaches_tests + '. ' + tick + 'b.ts' + tick + ' ' + WAYS.loosens_existing_test + '.' && plain(a.note), a.note);
a = assessReview(first, ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((x) => weakened(x + '.ts')).concat([weakened('a.ts'), weakened('g.ts'), weakened('g.ts', 'changes_test_run')]));
ok('at most five files are named, and the files not named are counted, not the findings', a.note.includes(tick + 'e.ts' + tick) && !a.note.includes(tick + 'f.ts' + tick)
  && a.note.endsWith(' The review names 2 more files on a weakened check.') && a.detail === '10 blocking, 10 on a weakened check', a.note);
a = assessReview(first, ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => weakened(x + '.ts')));
ok('one file not named is counted as one', a.note.endsWith(' The review names 1 more file on a weakened check.'), a.note);
a = assessReview(first, ['a', 'b', 'c', 'd', 'e'].map((x) => weakened(x + '.ts')).concat([weakened('e.ts')]));
ok('five files named in six findings leave none to count', a.note.endsWith(tick + 'e.ts' + tick + ' ' + WAYS.overrides_agreed_step + '.'), a.note);
a = assessReview(first, [defect]);
ok('a blocking finding on anything else is review_blocking, and goes round under the cap as before', a.cause === 'review_blocking' && a.returned === true);
a = assessReview(first, [{ ...weakened(), severity: 'comment' }]);
ok('a comment that names a weakened check stops nothing', a.ok === true && a.cause === '' && a.returned === false);
// Should the control service ever let a blocking finding stand on a way that is not one of the four, the workflow does not
// take it for a weakened check: it is a blocking finding like any other, and the issue goes round under the cap.
for (const does of ['protected_file', '__proto__', 'toString', 'constructor', 'hasOwnProperty', 'changes_test_run ', '']) {
  a = assessReview(first, [weakened('features/steps/x.steps.mts', does)]);
  ok('a blocking finding on the way ' + JSON.stringify(does) + ' is review_blocking at the workflow\'s side too, and goes round under the cap', a.cause === 'review_blocking' && a.returned === true
    && a.review.weakened.length === 0 && !a.note.includes('weakened') && !a.note.includes('x.steps.mts'), JSON.stringify([a.cause, a.note]));
}
a = assessReview(first, [weakened('a.ts', 'protected_file'), weakened('b.ts', 'changes_test_run')]);
ok('beside one on a way of the four, it counts as blocking and not as a weakened check, and its file is not named', a.cause === 'review_weakened_check' && a.detail === '2 blocking, 1 on a weakened check'
  && !a.note.includes(tick + 'a.ts' + tick) && a.note.includes(tick + 'b.ts' + tick), a.note);

// The record and the comment on the issue.
const ranOk = { 'Assess run': { ok: true, cause: '', head_sha: sha('a'), summary: 'Adds the client.', metrics: { cost_usd: 0.4 }, findings: '{}', harness: '{}' }, 'Note the run': { started: true, run_id: 'r9' },
  'Prepare run': { ok: true, workspace_id: 'w1', base_sha: commitOf(TAG), merge: null }, 'Assess checks': { ok: true, cause: '', verify_output: '', verify_exit: 0, verify_ms: 6000 }, 'Check push': { ok: true, sha: sha('a') },
  'Read CI': { done: true, conclusion: 'success', url: 'https://github.com/x/runs/1' } };
const rec = (p, review, extra = {}) => run(code('Build the record'), { 'Parse configuration': p.replay ? replayBase : base, 'Pick one issue': p, 'Assess the budget': { ok: true, held: [] },
  'Assess the gate': { ok: true, gate: { outcome: 'allow' } }, ...ranOk, 'Assess the review': review, ...extra }, {}, { executionId: 902 })[0].json;
const prAnswer = { 'Open pull request': { statusCode: 201, body: { number: 41 } } };
const url = 'https://github.com/' + config.target.repository + '/pull/41';
let review = assessReview(first, [weakened()]);
let r = rec(first, review, prAnswer);
ok('under the cap: the row is failed with review_weakened_check and the draft\'s number', r.outcome === 'failed' && r.cause === 'review_weakened_check' && r.row.cause === 'review_weakened_check'
  && r.row.pr_number === 41 && r.returned === false && r.row.review_blocking === 1, JSON.stringify([r.outcome, r.cause, r.returned]));
ok('the issue goes to the backlog without the ready label, and not back to Todo', r.report !== null && /issueRemoveLabel/.test(r.report.query) && r.report.variables.state === states['Backlog']
  && r.report.variables.label === config.linear.label_ready);
const said = r.report.variables.body;
ok('the comment links the draft, says what the review found, and that no further attempt is made until a person has looked',
  said === 'Pull request, opened as a draft: ' + url + '\n\n' + review.note + ' The loop makes no further attempt at this issue on its own, so that a person can see whether the agreed tests or the change are at fault.'
  + ' For another attempt, which is told what the review found, a person closes the pull request and puts the ready label back. The issue is back in the backlog and is no longer marked as ready.'
  && plain(said), said);
ok('the review\'s findings are in the row as the control service left them', JSON.parse(r.row.review_findings)[0].rests_on.kind === 'weakened_check');
review = assessReview(last, [weakened()]);
r = rec(last, review, prAnswer);
const atCap = r.report.variables.body;
ok('at the cap the comment gives the count and does not offer another attempt', r.cause === 'review_weakened_check' && atCap.includes(MAX + ' attempts have been made at this issue against these tests')
  && atCap.includes('The loop makes no further attempt at this issue on its own') && !atCap.includes('For another attempt') && plain(atCap), atCap);
review = assessReview(replayed, [weakened()]);
r = rec(replayed, review);
ok('a replay ends failed with the same cause, and nothing is said in Linear', r.outcome === 'failed' && r.cause === 'review_weakened_check' && r.report === null, JSON.stringify([r.outcome, r.cause]));
ok('a weakened check is not among the causes that send an issue round', /const returning = \['check_failed', 'check_timed_out', 'review_blocking'\];/.test(SOURCE));

// The row of such an attempt is what counts it and what the next writer is told from, so it is written before Linear is told,
// as for an attempt that goes round, and a Run log that does not take it stops the execution with nothing said.
const conditionOf = (name) => {
  const at = SOURCE.indexOf("name: '" + name + "'");
  const m = at < 0 ? null : /leftValue: expr\('\{\{ ([\s\S]*?) \}\}'\)/.exec(SOURCE.slice(at, at + 1400));
  return (outputs) => (m ? new Function('$', 'return (' + m[1] + ');')((n) => ({ first: () => ({ json: outputs[n] }) })) : undefined);
};
const takes = (f) => { try { f(); return true; } catch (e) { return e.message; } };
const rowFirst = conditionOf('Row first?');
const reportAfter = conditionOf('Report after the row?');
const heldRecord = rec(first, assessReview(first, [weakened()]), prAnswer);
const heldAtCap = rec(last, assessReview(last, [weakened()]), prAnswer);
const heldReplay = rec(replayed, assessReview(replayed, [weakened()]));
const passedRecord = rec(first, assessReview(first, [comment]), prAnswer);
ok('the row of an attempt whose review found a weakened check is written before Linear is told, below the cap and at it', rowFirst({ 'Pick one issue': first, 'Build the record': heldRecord }) === true
  && rowFirst({ 'Pick one issue': last, 'Build the record': heldAtCap }) === true && reportAfter({ 'Pick one issue': first, 'Build the record': heldRecord }) === true
  && reportAfter({ 'Pick one issue': last, 'Build the record': heldAtCap }) === true);
ok('a replay of one writes its row first and says nothing, and a change that passed its review still reports first', rowFirst({ 'Pick one issue': replayed, 'Build the record': heldReplay }) === true
  && reportAfter({ 'Pick one issue': replayed, 'Build the record': heldReplay }) === false && rowFirst({ 'Pick one issue': first, 'Build the record': passedRecord }) === false
  && reportAfter({ 'Pick one issue': first, 'Build the record': passedRecord }) === false);
const lostHeld = takes(() => run(code('Check the row'), { 'Pick one issue': first, 'Build the record': heldRecord }, [{}]));
ok('a row that is not taken stops the execution with nothing said in Linear, says why, and gives the row to enter', typeof lostHeld === 'string'
  && lostHeld.includes('Nothing was said in Linear about this attempt, whose review found that a file of the change weakens a check, and the issue is still In Progress with the ready label.')
  && lostHeld.includes('pull request 41') && lostHeld.includes('The row to enter: ') && JSON.parse(lostHeld.slice(lostHeld.indexOf('The row to enter: ') + 18)).cause === 'review_weakened_check', lostHeld);
ok('a row that is taken lets the report go', takes(() => run(code('Check the row'), { 'Pick one issue': first, 'Build the record': heldRecord }, [{ id: 700 }])) === true);
const reportHeld = (answer) => takes(() => run(code('Check the report'), { 'Pick one issue': first, 'Build the record': heldRecord, 'Report after the row': answer }, { statusCode: 200 }));
ok('a report Linear did not take after the row stops the execution, so a notice says so', reportHeld({ data: { commentCreate: { success: true }, issueRemoveLabel: { success: true }, issueUpdate: { success: true } } }) === true
  && reportHeld({ errors: [{ message: 'x' }] }) !== true && reportHeld({}) !== true);


// The next attempt, once a person has closed the draft and put the label back, is told what the review found.
const FOUND = JSON.stringify([weakened('features/steps/request-and-output-counts.steps.mts'), comment]);
const after = pickWith({ rows: [plannedRow(), attemptRow({ cause: 'review_weakened_check', detail: '1 blocking, 1 on a weakened check', verify_output: '', ci_conclusion: 'success', review_outcome: 'fail',
  head_sha: sha('3'), pr_number: 41, review_findings: FOUND })] });
const task = after.prompts[after.earlier_notes.map((n) => n.name).sort().join(',')];
ok('the next attempt is the second, on a branch of its own, and the draft\'s branch is not one left without a pull request', after.attempt === 2 && after.branch === 'issue/ROA-11-read-the-forecast-2'
  && after.left_branches.length === 0, JSON.stringify([after.attempt, after.branch, after.left_branches]));
ok('its writer is told the finding with the file and the way in fixed words', typeof task === 'string'
  && task.includes('- blocking, in ' + tick + 'features/steps/request-and-output-counts.steps.mts' + tick + ': The step files outrank the agreed ones. It rests on a weakened check: '
    + tick + 'features/steps/request-and-output-counts.steps.mts' + tick + ' ' + WAYS.overrides_agreed_step + '.'), task && task.slice(task.indexOf('An earlier'), task.indexOf('An earlier') + 700));

// The draft's text names the basis in the same fixed words.
const change = { statusCode: 200, body: { diff: 'diff --git a/features/steps/extra.steps.mts b/features/steps/extra.steps.mts\n@@ -0,0 +1 @@\n+a\n', files: [{ status: 'A', path: 'features/steps/extra.steps.mts' }], commits: [] } };
review = assessReview(first, [weakened(), comment]);
const body = run(code('Compose pull request'), { 'Pick one issue': { ...first, pr_title: 'Read the forecast (ROA-11)', required_check: 'check', default_branch: 'main', issue: { ...first.issue, url: 'https://linear.app/x/ROA-11' } },
  'Assess run': { ...ranOk['Assess run'], metrics: { files_changed: 1, lines_added: 1, lines_deleted: 0, turns: 10 } }, 'Assess checks': { verify_exit: 0, verify_ms: 5000 },
  'Check push': { sha: sha('5') }, 'Read CI': { conclusion: 'success' }, 'Assess the review': review, 'Get the change for review': change }, {})[0].json.pull_request.body;
ok('the pull request lists the finding with its basis in the same fixed words', body.includes('- **Blocking** in ' + tick + 'features/steps/extra.steps.mts' + tick + ': The step files outrank the agreed ones. Rests on a weakened check: '
  + tick + 'features/steps/extra.steps.mts' + tick + ' ' + WAYS.overrides_agreed_step + '.'), body.slice(body.indexOf('## Review'), body.indexOf('## Review') + 600));
ok('and it says nothing of attempts or of the loop', !/attempt|loop/i.test(body));

// A path from a verdict is printed the same way wherever it is printed: as code on one line, with nothing that can end the code,
// mention anyone, link anywhere or start a line.
const NASTY = 'features/steps/a' + tick + ' @roar [x](https://e.example/y) ' + ch(0x85) + '# ROA-12 ' + ch(0x2028) + '<b>' + tick + tick + '.steps.mts';
const safe = (t) => typeof t === 'string' && t.split('\n').every((l) => (l.split(tick).length - 1) % 2 === 0) && !t.includes('@roar') && !t.includes('https://') && !t.includes('](h')
  && !t.includes(ch(0x85)) && !t.includes(ch(0x2028)) && !t.includes('ROA-12') && !t.includes('<b>');
const nastyFindings = [weakened(NASTY, 'changes_test_run'), { severity: 'comment', message: 'A test.', path: NASTY, line: 3, rests_on: { kind: 'test', file: NASTY, name: 'works' } }, { ...defect, path: NASTY }];
const nastyReview = assessReview(first, nastyFindings);
ok('the note names the file safely', nastyReview.cause === 'review_weakened_check' && safe(nastyReview.note) && nastyReview.note.includes(tick + 'features/steps/a') && plain(nastyReview.note), nastyReview.note);
const nastyBody = run(code('Compose pull request'), { 'Pick one issue': { ...first, pr_title: 'Read the forecast (ROA-11)', required_check: 'check', default_branch: 'main', issue: { ...first.issue, url: 'https://linear.app/x/ROA-11' } },
  'Assess run': { ...ranOk['Assess run'], metrics: { files_changed: 1, lines_added: 1, lines_deleted: 0, turns: 10 } }, 'Assess checks': { verify_exit: 0, verify_ms: 5000 },
  'Check push': { sha: sha('5') }, 'Read CI': { conclusion: 'success' }, 'Assess the review': nastyReview, 'Get the change for review': change }, {})[0].json.pull_request.body;
const nastyReviewSection = nastyBody.slice(nastyBody.indexOf('## Review'), nastyBody.indexOf('## Summary from the author'));
ok('the pull request names it safely in its first paragraph, in the note under Review and in each finding', safe(nastyBody.replace('https://linear.app/x/ROA-11', '').replace('https://github.com/x/runs/1', ''))
  && (nastyReviewSection.match(/features\/steps\/a'/g) || []).length === 6 && nastyBody.split('\n')[0].includes('features/steps/a'), nastyReviewSection);
const nastyRecord = rec(first, nastyReview, prAnswer);
ok('the comment on the issue names it safely', nastyRecord.report !== null && safe(nastyRecord.report.variables.body.replace(url, '')) && nastyRecord.report.variables.body.includes('features/steps/a'), nastyRecord.report.variables.body);
const inertOf = (name) => { const c = code(name); const i = c.indexOf('const inert = '); return i < 0 ? null : c.slice(i, c.indexOf(';\n', i)); };
const plainOf = (name) => { const c = code(name); const i = c.indexOf('const plain = '); return i < 0 ? null : c.slice(i, c.indexOf(';\n', i)); };
const shownOf = (name) => { const c = code(name); const i = c.indexOf('const shown = '); return i < 0 ? null : c.slice(i, c.indexOf(';\n', i)); };
ok('Assess the review treats a path as Compose pull request treats the paths of its findings, word for word', inertOf('Assess the review') !== null && inertOf('Assess the review') === inertOf('Compose pull request')
  && plainOf('Assess the review') === plainOf('Compose pull request') && shownOf('Assess the review') === shownOf('Compose pull request'));

// ---------------------------------------------------------------- long and odd strings of a finding (GitHub issue 60, third round)

// The characters clean takes out of a writer's note, as Pick one issue names them: every control character but the line
// break and the tab, the line and paragraph separators, and every character that hides or turns text.
const pickCode = code('Pick one issue');
const hiddenAt = pickCode.indexOf('const clean = (t) => String(t).replace(/');
const HIDDEN_SRC = hiddenAt < 0 ? '' : pickCode.slice(pickCode.indexOf('[', hiddenAt), pickCode.indexOf(']/gu', hiddenAt) + 1);
const HIDDEN = new RegExp(HIDDEN_SRC, 'u');
const nodesWithHidden = ['Read the check output', 'Assess the review', 'Compose pull request', 'Build the record', 'Compose the review'];
ok('every node that prints or scans what a path or a finding holds takes out what clean takes out, with the same characters word for word',
  HIDDEN_SRC.length > 200 && nodesWithHidden.every((n) => code(n).includes('/' + HIDDEN_SRC + '/gu')), nodesWithHidden.filter((n) => !code(n).includes('/' + HIDDEN_SRC + '/gu')).join(', '));
ok('plain takes them out before anything else, in Assess the review and in Compose pull request alike', ['Assess the review', 'Compose pull request'].every((n) => (plainOf(n) || '').startsWith('const plain = (t) => cut(inert(String(t).replace(/' + HIDDEN_SRC + '/gu, \'\')')));

// What the pull request, the comment on the issue and the note show of a path or a finding that holds such characters. Each of
// these hides or turns text where it stands, and none of them is a letter.
const FORMATS = [0x202e, 0x200f, 0xad, 0xfff9, 0x600, 0x6dd, 0x13430, 0xe0041, 0x1, 0x1f, 0x7f, 0x85, 0x9b, 0x2028, 0xfeff].map((c) => String.fromCodePoint(c));
ok('the characters tried here are all ones clean takes out', FORMATS.every((c) => HIDDEN.test(c)));
const ODD = 'features/steps/x' + FORMATS.join('') + '.steps.mts';
const oddFindings = [weakened(ODD, 'changes_test_run'), { severity: 'comment', message: 'Odd' + FORMATS.join('') + ' text.', path: ODD, line: 2, rests_on: { kind: 'test', file: ODD, name: 'works' } },
  { ...defect, path: ODD, rests_on: { kind: 'behavioural_defect', expected: 'one' + ch(0x202e) + 'two', observed: 'three' + ch(0xfff9) } }];
const oddReview = assessReview(first, oddFindings);
const oddBody = run(code('Compose pull request'), { 'Pick one issue': { ...first, pr_title: 'Read the forecast (ROA-11)', required_check: 'check', default_branch: 'main', issue: { ...first.issue, url: 'https://linear.app/x/ROA-11' } },
  'Assess run': { ...ranOk['Assess run'], metrics: { files_changed: 1, lines_added: 1, lines_deleted: 0, turns: 10 } }, 'Assess checks': { verify_exit: 0, verify_ms: 5000 },
  'Check push': { sha: sha('5') }, 'Read CI': { conclusion: 'success' }, 'Assess the review': oddReview, 'Get the change for review': { ...change, body: { ...change.body, files: [{ status: 'A', path: ODD }] } } }, {})[0].json.pull_request.body;
const oddRecord = rec(first, oddReview, prAnswer);
ok('the note of the review holds none of them, and names the file by what is left of it', oddReview.cause === 'review_weakened_check' && !HIDDEN.test(oddReview.note)
  && oddReview.note.includes(tick + 'features/steps/x.steps.mts' + tick), oddReview.note);
ok('nor does the pull request, in any finding, its basis or the list of where to look', !HIDDEN.test(oddBody) && oddBody.includes('- **Comment** in ' + tick + 'features/steps/x.steps.mts:2' + tick + ': Odd text.')
  && oddBody.includes('Expected: onetwo Observed: three'), oddBody.slice(oddBody.indexOf('## Review'), oddBody.indexOf('## Summary')));
ok('nor does the comment on the issue', oddRecord.report !== null && !HIDDEN.test(oddRecord.report.variables.body) && oddRecord.report.variables.body.includes(tick + 'features/steps/x.steps.mts' + tick), oddRecord.report.variables.body);
const oddCell = oddRecord.row.review_findings;
ok('the Run log keeps each such character as its escape, so the cell shows it and reads back as the review gave it', !HIDDEN.test(oddCell)
  && JSON.parse(oddCell).some((f) => f.path === ODD && f.rests_on.file === ODD) && oddCell.includes('\\u202e') && oddCell.includes('\\ud80d\\udc30'), oddCell.slice(0, 300));

// A cut falls between two characters wherever a text is cut, so a character outside the first plane is never left in half.
const emoji = String.fromCodePoint(0x1f600);
const whole = (t) => typeof t === 'string' && t.isWellFormed();
for (const P of ['docs/' + 'a'.repeat(194) + emoji + '.md', 'docs/' + 'a'.repeat(994) + emoji + '.md']) {
  const rv = assessReview(first, [{ severity: 'blocking', message: 'm', path: P, rests_on: { kind: 'weakened_check', file: P, does: 'changes_test_run' } }]);
  const pr = run(code('Compose pull request'), { 'Pick one issue': { ...first, pr_title: 'Read the forecast (ROA-11)', required_check: 'check', default_branch: 'main', issue: { ...first.issue, url: 'https://linear.app/x/ROA-11' } },
    'Assess run': { ...ranOk['Assess run'], metrics: { files_changed: 1, lines_added: 1, lines_deleted: 0, turns: 10 } }, 'Assess checks': { verify_exit: 0, verify_ms: 5000 },
    'Check push': { sha: sha('5') }, 'Read CI': { conclusion: 'success' }, 'Assess the review': rv, 'Get the change for review': change }, {})[0].json.pull_request.body;
  const rc = rec(first, rv, prAnswer);
  ok('a path of ' + P.length + ' characters with a character outside the first plane: the note, the pull request, the comment and the row hold no half of it',
    whole(rv.note) && whole(pr) && whole(rc.report.variables.body) && whole(rc.row.review_findings) && rv.note.includes(tick + 'docs/aaa'), JSON.stringify([whole(rv.note), whole(pr), whole(rc.report.variables.body), whole(rc.row.review_findings)]));
  // An older row may hold a path of any length, and the next writer's note cuts it at 1,000.
  const told = pickWith({ rows: [plannedRow(), attemptRow({ cause: 'review_blocking', detail: '1 blocking', verify_output: '', review_outcome: 'fail',
    review_findings: JSON.stringify([{ severity: 'blocking', message: 'm', path: P, rests_on: { kind: 'acceptance_criterion', criterion: '1' } }]) })] });
  const toldTask = told.prompts[told.earlier_notes.map((n) => n.name).sort().join(',')];
  ok('the same path in an older row: the next writer is told the finding, with no half of the character', typeof toldTask === 'string' && whole(toldTask) && toldTask.includes('- blocking, in ' + tick + 'docs/aaa'), String(toldTask).slice(0, 200));
}

// What the row keeps of the findings: every one that stands as blocking, whatever the others hold, and no string of a finding
// can take the cell. The cell holds at most 30,000 characters.
const cellOf = (p, findings) => { const rv = assessReview(p, findings); const rc = rec(p, rv, prAnswer); return { rv, rc, text: rc.row.review_findings, cell: JSON.parse(rc.row.review_findings || '[]') }; };
const widthOf = (s) => JSON.stringify(s).replace(HIDDEN, (c) => c.split('').map((u) => '\\u' + u.charCodeAt(0).toString(16).padStart(4, '0')).join('')).length - 2;
const strings = (f) => [f.severity, f.message, f.path, ...(f.rests_on ? Object.values(f.rests_on) : [])].filter((x) => typeof x === 'string');
const criterion1 = { severity: 'blocking', message: 'Criterion 1 is not met.', path: 'src/a.ts', rests_on: { kind: 'acceptance_criterion', criterion: '1' } };
let crowd = cellOf(first, [{ severity: 'comment', message: 'Long.', rests_on: { kind: 'weakened_check', file: 'x'.repeat(40000), does: 'changes_test_run' } }, criterion1]);
ok('a comment with a weakened file of 40,000 characters, before a blocking finding: the blocking finding is kept, first, as it was', crowd.rv.cause === 'review_blocking' && crowd.cell.length === 2
  && JSON.stringify(crowd.cell[0]) === JSON.stringify(criterion1) && crowd.text.length <= 30000, crowd.text.slice(0, 200));
ok('and the comment is kept too, its file cut to 1,000 characters with the mark at its end', crowd.cell[1].severity === 'comment' && crowd.cell[1].rests_on.file.length === 1000
  && crowd.cell[1].rests_on.file.endsWith('x (cut)') && crowd.cell[1].rests_on.does === 'changes_test_run');
const toldAfter = pickWith({ rows: [plannedRow(), attemptRow({ cause: 'review_blocking', detail: '1 blocking', verify_output: '', review_outcome: 'fail', review_findings: crowd.text })] });
const toldAfterTask = toldAfter.prompts[toldAfter.earlier_notes.map((n) => n.name).sort().join(',')];
ok('the next writer is told the blocking finding', typeof toldAfterTask === 'string' && toldAfterTask.includes('- blocking, in ' + tick + 'src/a.ts' + tick + ': Criterion 1 is not met.'), String(toldAfterTask).slice(0, 300));
crowd = cellOf(first, [{ severity: 'comment', message: 'Long.', rests_on: { kind: 'weakened_check', file: 'a.ts', does: 'd'.repeat(40000) } }, criterion1]);
ok('the same with a way of 40,000 characters', JSON.stringify(crowd.cell[0]) === JSON.stringify(criterion1) && crowd.cell[1].rests_on.does.length === 1000 && crowd.text.length <= 30000);
const longPath = (i) => String(i) + 'z'.repeat(4095);
crowd = cellOf(first, [1, 2, 3].map((i) => ({ severity: 'comment', message: 'Long.', path: longPath(i) })).concat([criterion1]));
ok('three comments with paths of 4,096 characters, then a blocking finding: all four kept, the blocking one first', crowd.cell.length === 4 && JSON.stringify(crowd.cell[0]) === JSON.stringify(criterion1)
  && crowd.cell.slice(1).every((f, i) => f.path === longPath(i + 1).slice(0, 994) + ' (cut)'), JSON.stringify(crowd.cell.map((f) => (f.path || '').length)));
crowd = cellOf(first, [comment, { ...criterion1, message: 'First.' }, { ...comment, message: 'Second comment.' }, { ...criterion1, message: 'Second.' }]);
ok('the blocking findings come first and the comments after them, each in the order of the review', JSON.stringify(crowd.cell.map((f) => f.message)) === JSON.stringify(['First.', 'Second.', comment.message, 'Second comment.']));
// Fifty blocking findings, which is the most a verdict may hold, each with every string as long and as costly in the cell as it
// can be: all of them are kept, and the cell still holds no more than 30,000 characters.
const heavy = (i) => ({ severity: 'blocking', message: ch(9).repeat(999) + emoji, path: 'p' + ch(1).repeat(4095), line: 1000000,
  rests_on: { kind: 'behavioural_defect', expected: ch(0x202e).repeat(500), observed: emoji.repeat(250) + String(i) } });
crowd = cellOf(first, Array.from({ length: 50 }, (x, i) => heavy(i)).concat([comment]));
const heavyKept = crowd.cell.filter((f) => f.severity === 'blocking');
ok('fifty blocking findings as heavy as they can be: all fifty are kept, first, each string within 100 characters of the cell, and the cell within 30,000', heavyKept.length === 50
  && crowd.cell.slice(0, 50).every((f) => f.severity === 'blocking') && crowd.text.length <= 30000 && heavyKept.every((f) => strings(f).every((s) => widthOf(s) <= 100))
  && heavyKept.every((f, i) => f.message.endsWith(' (cut)') && f.path.endsWith(' (cut)') && f.rests_on.observed.endsWith(' (cut)') && f.line === 1000000) && whole(crowd.text), String(crowd.text.length));
// A comment that does not fit in what is left is passed over, and a later one that fits is kept.
const full = (i) => ({ severity: 'blocking', message: 'm'.repeat(1000), path: String(i) + 'p'.repeat(1500), rests_on: { kind: 'behavioural_defect', expected: 'e'.repeat(500), observed: 'o'.repeat(500) } });
crowd = cellOf(first, Array.from({ length: 9 }, (x, i) => full(i)).concat([{ severity: 'comment', message: 'c'.repeat(1000), path: 'q'.repeat(1000) }, { ...comment, message: 'Short.' }]));
ok('nine full blocking findings keep their strings at 1,000, a comment that no longer fits is passed over, and a short one after it is kept', crowd.cell.length === 10
  && crowd.cell.slice(0, 9).every((f) => f.message.length === 1000 && !f.message.endsWith(' (cut)') && f.path.length === 1000 && f.path.endsWith(' (cut)'))
  && crowd.cell[9].message === 'Short.' && crowd.text.length <= 30000, JSON.stringify([crowd.cell.length, crowd.text.length]));
ok('a string of a finding as the row keeps it is no longer than 1,000 characters of the cell, mark included', [heavy(1), full(1)].every((f) => strings(cellOf(first, [f, comment]).cell[0]).every((s) => widthOf(s) <= 1000)));

// The scan of the request sees each name of the list as git gives it, as well as the escaped form the reviewer reads, and the
// scans of the request and of the verdict see each line without the characters clean takes out, which the runner's scan does
// not all take out itself.
const matcher = compileTerms(config.identity_terms);
const hitsIn = (texts) => Object.entries(texts).flatMap(([name, text]) => scanText(matcher, text).map((h) => name + ':' + h.line));
const hidden = [0x200b, 0xfff9, 0x600, 0x6dd, 0x13430, 0x110bd, 0x1, 0x7f, 0x9, 0xa].map((c) => String.fromCodePoint(c));
for (const c of hidden) {
  const p = 'nodes/cl' + c + 'aude.ts';
  const sent = filesShown([p, 'src/plain.ts']).asked;
  const found = hitsIn(sent.scan_body.texts);
  ok('a name with U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0') + ' inside a term is a hit of the scan of the request', found.length > 0, JSON.stringify([found, Object.keys(sent.scan_body.texts)]));
}
const plainNames = filesShown(['src/a.ts', MAALINGER, 'features/steps/a b.steps.mts']);
ok('a list of plain names adds nothing to the scan, since each name is in the request as it is', JSON.stringify(Object.keys(plainNames.asked.scan_body.texts)) === JSON.stringify(['instructions', 'message'])
  && hitsIn(plainNames.asked.scan_body.texts).length === 0);
const escapedNames = filesShown(tricky);
const rawText = escapedNames.asked.scan_body.texts.paths || '';
ok('every name the list shows escaped is in the scan as git gives it, and every other name is in the request as it is', tricky.every((p) => (escapedNames.lines.includes('A ' + p)) || rawText.split('\n').includes(p) || rawText.includes(p)), rawText.slice(0, 200));
const crlf = { statusCode: 200, body: { diff: 'diff --git a/x.txt b/x.txt\n' + Array.from({ length: 500 }, (x, i) => '+line ' + i + '\r').join('\n') + '\n', files: [{ status: 'A', path: 'x.txt' }], commits: [{ message: 'Lines', author_name: 'Ines Calder', date: '2026-12-04' }] } };
const crlfAsked = run(code('Compose the review'), { 'Parse configuration': base, 'Pick one issue': { ...first, criteria: ['1'] }, 'Choose the issue': { issue: issueOf() }, 'Get the change for review': crlf,
  'Read CI': { done: true, conclusion: 'success' } }, planOf)[0].json;
ok('a diff whose lines end in a carriage return adds nothing to the scan', JSON.stringify(Object.keys(crlfAsked.scan_body.texts)) === JSON.stringify(['instructions', 'message']), JSON.stringify(Object.keys(crlfAsked.scan_body.texts)));
const refusedBy = run(code('Assess the review'), { 'Parse configuration': base, 'Pick one issue': first, 'Compose the review': { wanted: true, cause: '', detail: '', skipped: '', reviewer: { model: 'claude-opus-5-5', effort: 'high' }, started_ms: Date.now() },
  'Scan the review request': { statusCode: 200, body: { findings: [{ name: 'paths', line: 1, term_index: 3 }], mixed_script: [] } } }, {})[0].json;
ok('a hit in a name as git gives it ends the attempt before the reviewer is asked, as any hit of the scan does', refusedBy.cause === 'review_request_refused' && refusedBy.review.made === false
  && refusedBy.detail === JSON.stringify({ names: ['paths:1'], letters: [] }), JSON.stringify([refusedBy.cause, refusedBy.detail]));

// The scan of the verdict, which an expression of the node Scan the verdict builds from the checked verdict.
const verdictScanAt = SOURCE.indexOf("name: 'Scan the verdict'");
const verdictBody = /jsonBody: expr\('\{\{ ([\s\S]*?) \}\}'\)/.exec(SOURCE.slice(verdictScanAt, verdictScanAt + 3000));
const verdictExpr = verdictBody ? new Function("return '" + verdictBody[1] + "';")() : '';
const verdictTexts = (effective) => JSON.parse(new Function('$json', '$', 'return (' + verdictExpr + ');')({ body: { effective } },
  (n) => ({ first: () => ({ json: { scan_body: { terms: config.identity_terms } } }) }))).texts;
ok('the expression names the characters to take out with the same text as clean', verdictExpr.includes('new RegExp(' + JSON.stringify(HIDDEN_SRC) + ', "gu")'));
// A tab or a line break inside a term of the reviewer's text is printed as a space, so it shows no term, and it is not taken out.
for (const c of hidden.filter((x) => x !== ch(9) && x !== ch(10))) {
  const texts = verdictTexts({ outcome: 'fail', findings: [{ severity: 'blocking', message: 'It calls cl' + c + 'aude.', path: 'src/a.ts', rests_on: { kind: 'acceptance_criterion', criterion: '1' } }] });
  ok('a verdict with U+' + c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0') + ' inside a term in its text is a hit of the scan of the verdict', hitsIn(texts).length > 0, JSON.stringify(texts));
}
const cleanVerdict = verdictTexts({ outcome: 'fail', findings: [{ severity: 'blocking', message: 'It reads the wrong field.', path: 'src/a.ts', rests_on: { kind: 'acceptance_criterion', criterion: '1' } }] });
ok('a verdict without such characters is scanned as before, with nothing added', JSON.stringify(cleanVerdict) === JSON.stringify({ verdict: cleanVerdict.verdict, bare: '' }) && cleanVerdict.verdict.includes('It reads the wrong field.')
  && hitsIn(cleanVerdict).length === 0, JSON.stringify(cleanVerdict));

// ---------------------------------------------------------------- the runbook

const causes = RUNBOOK.slice(RUNBOOK.indexOf('## An attempt did not pass its check or its review'));
ok('the runbook says what review_weakened_check means and what a person does with it', causes.includes('`review_weakened_check`') && causes.includes('D-077'));
ok('the runbook states what the row keeps of the findings, with each bound', causes.includes('For every review the column holds them as JSON in at most 30,000 characters, the blocking findings first')
  && causes.includes('Each string of a finding takes at most 1,000 characters of the cell') && causes.includes('ends in ` (cut)`') && causes.includes('each of their strings is cut to 100 characters instead')
  && causes.includes('A comment that does not fit in what is left is left out, and the comments after it are still tried.'));
const rowSection = RUNBOOK.slice(RUNBOOK.indexOf('At `Check the row`'), RUNBOOK.indexOf('At `Check the report`'));
const reportSection = RUNBOOK.slice(RUNBOOK.indexOf('At `Check the report`'), RUNBOOK.indexOf('At `Check the report`') + 1500);
ok('the runbook says what a row not taken leaves after such an attempt, and that the row is entered before the label goes back', rowSection.includes('whose review found that a file of the change weakens a check')
  && rowSection.includes('review_weakened_check') && /before the label goes back/.test(rowSection) && reportSection.includes('weakened check'));

end();
