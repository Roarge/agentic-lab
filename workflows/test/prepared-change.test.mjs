// A replay of the review stage (D-157, D-158). It applies a change that no model wrote, stored under a name in the
// runner's folder of prepared changes, to a workspace made at the commit the change was first made on, and then sends it
// through the checks and the review as a replay of a write is sent. No writer runs and nothing is held for one, the gate is
// not asked, and the review is held and started as a replay of a write holds and starts it. The cases follow the replay
// from Parse configuration to the start of the reviewer, and then ask the built graph how the new nodes are wired.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, conditionOf, paramsOf, run, sources, targets } from './lib.mjs';

const F = 'issue-to-pull-request.js';
const code = codeNodes(F);
const { ok, end } = counter();
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const shown = (v) => JSON.stringify(v);
const attempt = (fn) => { try { return fn(); } catch (e) { return 'threw: ' + e.message; } };
const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
const sha = (c) => c.repeat(40);
const KEY = 'ROA-11';
const TAG = 'tests/' + KEY + '/v1';
// The commit the change was first made on: the default branch merged into the tag, so not the tag's own commit.
const START = sha('a');
const WRITER = 'claude-haiku-5-5';
const tags = { statusCode: 200, body: [{ ref: 'refs/tags/' + TAG, object: { sha: commitOf(TAG), type: 'commit' } }] };
const issue = { id: 'uuid-' + KEY, key: KEY, title: 'Read the forecast', url: 'https://linear.app/x/' + KEY, text: '### 1. It works', labels: ['Feature', 'Maintainer'], updated_at: '2026-12-01T00:00:00Z' };
const planned = { id: 1, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: KEY, tests_tag: TAG, head_sha: commitOf(TAG), run_id: 'rplan', started_at: '2026-12-04T08:00:00.000Z',
  plan: JSON.stringify({ criteria: [{ criterion: '1', tests: [{ file: 'test/acceptance/' + KEY + '/a.test.ts', name: 'works' }] }] }) };
const row = { value: JSON.stringify(config), inputs_sha256: 'c'.repeat(64) };

// ---------------------------------------------------------------- Parse configuration

const parse = (b, from = 'Replay request') => attempt(() => run(code('Parse configuration'), { [from]: from === 'Replay request' ? { body: b } : b }, row)[0].json);
const asked = { issue_key: KEY, model: WRITER, stage: 'review', change: 'rr01', start_sha: START };
const parsed = parse(asked);
ok('a replay of the review stage names the prepared change and the commit it starts from', typeof parsed === 'object' && parsed.replay.stage === 'review'
  && parsed.replay.change === 'rr01' && parsed.replay.start_sha === START && parsed.replay.model === WRITER, shown(parsed));
const fromSet = parse({ ...asked, set: undefined, expect: 'verified' }, 'Replay set');
ok('and so does a row of the Replay set', typeof fromSet === 'object' && fromSet.replay.set === true && fromSet.replay.change === 'rr01' && fromSet.replay.start_sha === START && fromSet.replay.expect === 'verified', shown(fromSet));
for (const [label, b] of [
  ['no change', { ...asked, change: '' }],
  ['a change that names a path', { ...asked, change: '../rr01' }],
  ['a change in capitals', { ...asked, change: 'RR01' }],
  ['no start commit', { ...asked, start_sha: '' }],
  ['a short start commit', { ...asked, start_sha: 'a'.repeat(12) }],
  ['a start commit in capitals', { ...asked, start_sha: 'A'.repeat(40) }],
]) ok('a replay of the review stage with ' + label + ' stops the execution', typeof parse(b) === 'string' && parse(b).startsWith('threw'), shown(parse(b)));
ok('a replay of the write stage that names a prepared change stops the execution, so that no writer starts beside one',
  typeof parse({ ...asked, stage: 'write' }) === 'string', shown(parse({ ...asked, stage: 'write' })));
ok('a replay of another stage is still refused', typeof parse({ ...asked, stage: 'plan' }) === 'string');
const plainWrite = parse({ issue_key: KEY, model: WRITER });
ok('a replay of a write carries no prepared change', typeof plainWrite === 'object' && plainWrite.replay.stage === 'write' && plainWrite.replay.change === '' && plainWrite.replay.start_sha === '', shown(plainWrite));

// ---------------------------------------------------------------- Pick one issue

const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-11T10:00:00.000Z', replay: { issue_key: KEY, model: WRITER, effort: '', cost_cap_usd: 0, stage: 'review', set: true, expect: 'verified', change: 'rr01', start_sha: START } };
const pickOf = (b = base, rows = [planned]) => attempt(() => run(code('Pick one issue'), { 'Parse configuration': b, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': rows }, tags)[0].json);
const pick = pickOf();
ok('the replay is of the review stage and asks no gate', pick.stage === 'review' && pick.replay === true && pick.ask_gate === false, shown([pick.stage, pick.replay, pick.ask_gate]));
ok('its workspace is made at the start commit, with no merge of the default branch', pick.workspace_body && pick.workspace_body.ref === START && pick.workspace_body.merge === undefined
  && pick.workspace_body.repo === config.target.repository && pick.start_sha === START, shown(pick.workspace_body));
ok('the body for the runner names the change, the writer\'s pseudonym, the rules and the terms, and nothing a model would read', shown(pick.run_body) === shown({
  change: 'rr01', git_author: config.models[WRITER].pseudonym, policy: config.change_limits, identity_terms: config.identity_terms }), shown(pick.run_body));
ok('the review is held against the agreed tests of the issue, as for a write', pick.tests_tag === TAG && pick.tests_sha === commitOf(TAG) && pick.tests_not_agreed === false && pick.criteria.length === 1,
  shown([pick.tests_tag, pick.tests_not_agreed, pick.criteria]));
const notAgreed = pickOf(base, []);
ok('tests that no planning row agreed end it before anything is held, as for a write', notAgreed.tests_not_agreed === true, shown(notAgreed.tests_not_agreed));
const untagged = attempt(() => run(code('Pick one issue'), { 'Parse configuration': base, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': [planned] }, { statusCode: 200, body: [] })[0].json);
ok('and so does an issue with no agreed tests at all, since the reviewer would be told of none', untagged.tests_not_agreed === true, shown(untagged.tests_not_agreed));
// A version of the tests made later by hand, which no planning made, leaves the review held to the newest agreed one (D-161).
const TAG2 = 'tests/' + KEY + '/v2';
const tags12 = { statusCode: 200, body: [...tags.body, { ref: 'refs/tags/' + TAG2, object: { sha: commitOf(TAG2), type: 'commit' } }] };
const pickOn = (t, rows) => attempt(() => run(code('Pick one issue'), { 'Parse configuration': base, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': rows }, t)[0].json);
const onV1 = pickOn(tags12, [planned]);
ok('a replay of the review with v1 agreed and v2 not is held to v1', onV1.tests_not_agreed === false && onV1.tests_tag === TAG && onV1.tests_sha === commitOf(TAG) && onV1.workspace_body.ref === START,
  shown([onV1.tests_not_agreed, onV1.tests_tag, onV1.workspace_body]));
const noneOf2 = pickOn(tags12, []);
ok('and with neither agreed it is refused, on the newest tag', noneOf2.tests_not_agreed === true && noneOf2.tests_tag === TAG2, shown([noneOf2.tests_not_agreed, noneOf2.tests_tag]));
ok('the replay is counted as a first attempt and sends nothing round', pick.attempt === 1 && pick.may_return === false && pick.attempts_used === false, shown([pick.attempt, pick.may_return]));

// ---------------------------------------------------------------- Weigh the providers, Ask for a slot, Plan the spend

const weighed = attempt(() => run(code('Weigh the providers'), { 'Parse configuration': base, 'Pick one issue': pick }, {})[0].json);
const reviewerProvider = config.models[config.reviewer.model].provider;
ok('the only provider the replay asks is the reviewer\'s', shown(weighed.providers) === shown([reviewerProvider]), shown(weighed));
const slot = attempt(() => run(code('Ask for a slot'), { 'Parse configuration': base, 'Pick one issue': pick }, {})[0].json);
ok('it takes a run slot as a replay of a write does, which the control service accepts from a replay', slot.need === true && slot.take && slot.take.stage === 'write' && slot.take.source === 'replay'
  && slot.take.issue_key === KEY, shown(slot));
const holds = attempt(() => run(code('Plan the spend'), { 'Parse configuration': base, 'Pick one issue': pick, 'Choose the issue': { issue } }, {}, { executionId: 4100 }).map((i) => i.json));
ok('it holds the review alone, at the reviewer\'s cap, under a hold of the kind run', Array.isArray(holds) && holds.length === 1 && holds[0].kind === 'run' && holds[0].ref.endsWith('-review')
  && holds[0].parts.length === 1 && holds[0].parts[0].what === 'review' && holds[0].usd === config.reviewer.caps.cost_usd && holds[0].provider === reviewerProvider && holds[0].source === 'replay', shown(holds));

// ---------------------------------------------------------------- Prepare run

const made = (baseSha) => ({ statusCode: 201, body: { workspace_id: 'w0123456789abcdef', base_sha: baseSha } });
const prep = attempt(() => run(code('Prepare run'), { 'Pick one issue': pick, 'Plan the spend': holds }, made(START))[0].json);
ok('a workspace at the start commit is ready, and the change is applied with the body Pick one issue built and no reservation', prep.ok === true && shown(prep.start_body) === shown(pick.run_body)
  && prep.review_base === START, shown([prep.ok, prep.cause, prep.start_body, prep.review_base]));
for (const [label, at] of [['another commit', sha('b')], ['the tag\'s commit', commitOf(TAG)], ['no commit', undefined]]) {
  const p = attempt(() => run(code('Prepare run'), { 'Pick one issue': pick, 'Plan the spend': holds }, made(at))[0].json);
  ok('a workspace at ' + label + ' ends the replay before anything is applied', p.ok === false && p.cause === 'workspace_not_at_start' && p.start_body === null, shown([p.ok, p.cause, p.detail]));
}
// A write is held to the agreed tests as before, and is never started without its own hold.
const writePick = pickOf({ ...base, replay: { ...base.replay, stage: 'write', change: '', start_sha: '' } });
const writePrep = attempt(() => run(code('Prepare run'), { 'Pick one issue': writePick, 'Plan the spend': holds }, made(commitOf(TAG)))[0].json);
ok('a replay of a write with only a review held is still not started', writePrep.ok === false && writePrep.cause === 'run_not_reserved', shown([writePrep.ok, writePrep.cause]));

// ---------------------------------------------------------------- Assess run, on the runner's record of a prepared change

const NOTHING = { state: 'unarmed', totals: { cost_usd: '0', tokens: {} }, requests: { forwarded: 0, in_flight: 0, upstream_failures: 0, unmetered_success_responses: 0, incomplete_streams: 0 } };
const record = (extra = {}) => ({ statusCode: 200, body: { id: 'r0123456789abcdef', role: 'prepared', model: '', status: 'done', error: null, applied: true, head_sha: sha('5'), exit: null, result: null,
  usage: NOTHING, cost_usd: '0', stats: { commits: 1, files: 2, added: 30, deleted: 1 }, findings: [], summary_findings: [], ...extra } });
const assess = (res) => attempt(() => run(code('Assess run'), { 'Pick one issue': pick, 'Note the run': { started: true, run_id: 'r0123456789abcdef', start_status: 202, start_code: '', start_error: '' },
  'Parse configuration': base }, res)[0].json);
const fine = assess(record());
ok('a prepared change that applied cleanly is usable, at a cost of nothing, with an empty summary', fine.ok === true && fine.head_sha === sha('5') && fine.metrics.cost_usd === 0 && fine.summary === ''
  && fine.no_answer === false, shown([fine.ok, fine.cause, fine.metrics && fine.metrics.cost_usd]));
const forbidden = assess(record({ findings: [{ rule: 'path_forbidden', path: '.github/workflows/ci.yml' }], applied: false, head_sha: null }));
ok('a forbidden path ends it as change_not_allowed, as a writer\'s would', forbidden.ok === false && forbidden.cause === 'change_not_allowed', shown([forbidden.cause, forbidden.detail]));
const named = assess(record({ findings: [{ rule: 'identity_term', path: 'src/a.ts', field: 'content', line: 3, term_index: 0 }], applied: false, head_sha: null }));
ok('a name in the change ends it as identity_leak, as a writer\'s would', named.ok === false && named.cause === 'identity_leak', shown(named.cause));
const notApplied = assess(record({ findings: [{ rule: 'patch_not_applied', path: '' }], applied: false, head_sha: null }));
ok('a change that does not apply ends it before the checks', notApplied.ok === false && notApplied.cause === 'change_not_allowed', shown(notApplied.cause));
const refused = attempt(() => run(code('Assess run'), { 'Pick one issue': pick, 'Note the run': { started: false, run_id: 'none', start_status: 404, start_code: 'prepared_change_missing', start_error: 'no prepared change has that name' },
  'Parse configuration': base }, { statusCode: 404, body: {} })[0].json);
ok('a change the runner cannot find ends it as run_not_started, with the runner\'s code', refused.cause === 'run_not_started' && refused.detail.includes('prepared_change_missing'), shown([refused.cause, refused.detail]));

// ---------------------------------------------------------------- Compose the review

const change = { statusCode: 200, body: { head: sha('5'), diff: 'diff --git a/src/forecast.ts b/src/forecast.ts\n@@ -1 +1,2 @@\n+a\n', files: [{ status: 'M', path: 'src/forecast.ts' }],
  commits: [{ message: 'Read the forecast', author_name: config.models[WRITER].pseudonym.name, date: '2026-12-11' }] } };
const composed = attempt(() => run(code('Compose the review'), { 'Parse configuration': base, 'Pick one issue': pick, 'Choose the issue': { issue }, 'Plan the spend': holds,
  'Prepare run': prep, 'Assess run': { head_sha: sha('5') }, 'Assess checks': { ok: true }, 'Get the change for review': change }, planned)[0].json);
ok('the reviewer starts under the review\'s hold, at the reviewer\'s cap, on the change read from the start commit', composed.wanted === true && !!composed.start_body
  && composed.start_body.reservation_ref === holds[0].ref, shown([composed.cause, composed.detail]));
const told = composed.start_body ? JSON.stringify(composed.start_body) : '';
ok('nothing the reviewer is sent names the prepared change or the replay', told !== '' && !/rr01|replay|planted/i.test(told), told.slice(0, 200));
// Held to v1 while v2 is on GitHub, the review reads the plan behind v1 and the runner keeps the v1 tag (D-161).
const composedV1 = attempt(() => run(code('Compose the review'), { 'Parse configuration': base, 'Pick one issue': onV1, 'Choose the issue': { issue }, 'Plan the spend': holds,
  'Prepare run': prep, 'Assess run': { head_sha: sha('5') }, 'Assess checks': { ok: true }, 'Get the change for review': change }, planned)[0].json);
ok('a review held to v1 asks the runner for the v1 tag and tells the reviewer of the tests v1 agreed', composedV1.wanted === true && !!composedV1.start_body
  && composedV1.start_body.review.tests_tag === TAG && composedV1.start_body.review.base_sha === START
  && composedV1.start_body.review.material['tests.md'].includes('test/acceptance/' + KEY + '/a.test.ts'), shown([composedV1.cause, composedV1.detail, composedV1.start_body && composedV1.start_body.review.tests_tag]));

// ---------------------------------------------------------------- the wiring

ok('a ready workspace that is not rechecked goes to the question whether a prepared change is applied', targets(F, 'Recheck the tests?', 1).includes('Prepared change?') && !targets(F, 'Recheck the tests?', 1).includes('Anthropic model?'),
  shown(targets(F, 'Recheck the tests?', 1)));
ok('the question is asked of the stage alone', conditionOf(F, 'Prepared change?') === '$("Pick one issue").first().json.stage === "review"', shown(conditionOf(F, 'Prepared change?')));
ok('a prepared change is applied and then followed as a writer\'s run is followed', shown(targets(F, 'Prepared change?', 0)) === shown(['Apply the prepared change'])
  && shown(targets(F, 'Apply the prepared change', 0)) === shown(['Note the run']), shown([targets(F, 'Prepared change?', 0), targets(F, 'Apply the prepared change', 0)]));
ok('every other run starts a writer as before', shown(targets(F, 'Prepared change?', 1)) === shown(['Anthropic model?']), shown(targets(F, 'Prepared change?', 1)));
ok('the change is applied from that question alone', shown(sources(F, 'Apply the prepared change')) === shown([['Prepared change?', 0]]), shown(sources(F, 'Apply the prepared change')));
const apply = paramsOf(F, 'Apply the prepared change');
ok('the change is applied through the runner\'s route for prepared changes, with no credential, the body Prepare run built and the full answer',
  apply.method === 'POST' && apply.url === '={{ $("Pick one issue").first().json.runner }}/workspaces/{{ $json.workspace_id }}/prepared-changes'
  && apply.authentication === undefined && apply.jsonBody === '={{ JSON.stringify($json.start_body) }}' && apply.options.response.response.neverError === true && apply.options.response.response.fullResponse === true,
  shown(apply));

// ---------------------------------------------------------------- the rows Run a replay set adds

const helper = codeNodes('run-a-replay-set.js')('Check the request');
const add = (rows) => attempt(() => run(helper, {}, [{ body: { action: 'add', rows } }])[0].json.add);
const reviewRow = { batch: 'b1', issue_key: KEY, model: WRITER, stage: 'review', expect: 'verified', change: 'rr01', start_sha: START };
ok('a row of the review stage is added with its prepared change and start commit', shown(add([reviewRow])) === shown([reviewRow]), shown(add([reviewRow])));
for (const [label, r] of [
  ['without a change', { ...reviewRow, change: undefined }],
  ['with a change that names a path', { ...reviewRow, change: 'a/b' }],
  ['without a start commit', { ...reviewRow, start_sha: undefined }],
  ['with a short start commit', { ...reviewRow, start_sha: 'abc' }],
  ['of the write stage that names a change', { ...reviewRow, stage: 'write' }],
  ['of the gate stage that names a start commit', { ...reviewRow, stage: 'gate', change: undefined }],
]) ok('a row ' + label + ' is refused', typeof add([r]) === 'string' && add([r]).startsWith('threw'), shown(add([r])));
const writeRow = { batch: 'b1', issue_key: KEY, model: WRITER, stage: 'write', expect: 'verified' };
ok('a row of the write stage is added as before', shown(add([writeRow])) === shown([writeRow]), shown(add([writeRow])));

end();
