// The router's shadow mode (D-145, pieces 3 of GitHub issues 15 and 24). With router.mode shadow every live execution of
// the stages plan, write and update asks the router once, before Plan the spend, and the answer goes into the Run log row
// and nowhere else. These cases hold the wiring, the ask Compose the route ask makes from the rows (D-082, D-085), how
// Weigh the route takes or refuses an answer, the columns Build the record writes, and that nothing a planner, a writer, the
// reviewer or Linear is given changes or names a route. The asks the cases make are kept in fixtures/route-asks.json, which
// scripts/test_routing_table.py puts to the script's own check_ask() and route(). ROUTE_ASKS=write writes the file.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { cases as counter, codeNodes, conditionOf, graphOf, paramsOf, run, sources, targets } from './lib.mjs';

const F = 'issue-to-pull-request.js';
const code = codeNodes(F);
const { ok, end } = counter();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = (v) => JSON.stringify(v);
const attempt = (fn) => { try { return fn(); } catch (e) { return 'threw: ' + e.message; } };

const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const withMode = (mode, cfg = config) => ({ ...cfg, router: { mode } });
const OFF = withMode('off');
const SHADOW = withMode('shadow');
const baseOf = (cfg, extra = {}) => ({ config: cfg, config_sha: 'c'.repeat(64), started_at: '2026-12-09T10:00:00.000Z', replay: null, stop_form: null, ...extra });
const sha = (c) => c.repeat(40);
const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
const WRITER = config.without_router.writer_model;

const KEY = 'ROA-40';
const TAG = 'tests/' + KEY + '/v1';
const tags = { statusCode: 200, body: [{ ref: 'refs/tags/' + TAG, object: { sha: commitOf(TAG), type: 'commit' } }] };
const noTags = { statusCode: 200, body: [] };
const issue = { id: 'uuid-' + KEY, key: KEY, title: 'Read the forecast', url: 'https://linear.app/x/' + KEY, text: '### 1. It works\n\nRead the forecast for a place.',
  labels: ['Feature'], updated_at: '2026-12-08T05:00:00Z' };
const at = (id) => new Date(Date.UTC(2026, 11, 8, 6, 0, 0) + id * 60000).toISOString();
// A planning row as shadow mode leaves it, with the router's answer to its ask in the route columns, so that a node that
// passed the row on whole would pass a route on with it.
const planRow = (id, level, extra = {}) => ({ id, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: KEY, tests_tag: TAG, head_sha: commitOf(TAG),
  run_id: 'rplan' + id, model: config.planner.model, effort: config.planner.effort, plan: JSON.stringify({ issue_key: KEY, difficulty: level, criteria: [{ criterion: '1', tests: [{ file: 'test/acceptance/' + KEY + '/a.test.mts', name: 'works' }] }] }), started_at: at(id),
  route_mode: 'shadow', route_rule: 'planner_reference', route_model: config.planner.model, route_effort: config.planner.effort, route_cost_cap_usd: 3, route_difficulty: '',
  route_ask: JSON.stringify({ source: 'loop', mode: 'shadow', stage: 'plan', difficulty: null, attempt: 1, earlier: null, pull_request_writer: null }),
  route_passed_over: '[]', route_table: '808-0123456789ab', route_detail: '', ...extra });
const writeRow = (id, extra = {}) => ({ id, source: 'loop', stage: 'write', outcome: 'failed', cause: 'check_failed', detail: 'exit 1', issue_key: KEY, tests_tag: TAG,
  base_sha: commitOf(TAG), run_id: 'r' + id, branch: 'issue/' + KEY + '-read-the-forecast-' + id, head_sha: sha('1'), pr_number: null, model: WRITER, effort: 'medium',
  verify_output: 'FAIL', review_outcome: '', review_next_attempt: '', review_findings: '', started_at: at(id), ...extra });
const PLANNED = planRow(500, 'hard');

const pickOf = (rows, { cfg = SHADOW, given = tags, pull = null, base = {} } = {}) => run(code('Pick one issue'), {
  'Parse configuration': baseOf(cfg, base), 'Choose the issue': { issue, pull_request: pull }, 'Read the planned tests': rows.length > 0 ? rows : [{}],
}, given)[0].json;
const composeOf = (rows, pick, cfg = SHADOW) => run(code('Compose the route ask'), {
  'Parse configuration': baseOf(cfg), 'Pick one issue': pick, 'Choose the issue': { issue, pull_request: pick.pull_request || null }, 'Read the planned tests': rows.length > 0 ? rows : [{}],
}, pick)[0].json;
const askOf = (rows, opts = {}) => {
  const pick = pickOf(rows, opts);
  return composeOf(rows, pick, opts.cfg || SHADOW);
};
const ask = (over) => ({ source: 'loop', mode: 'shadow', stage: 'write', difficulty: 'hard', attempt: 1, earlier: null, pull_request_writer: null, ...over });
const earlierOf = (r, cause) => ({ model: r.model, effort: r.effort, cause: cause === undefined ? r.cause : cause, review_next_attempt: r.review_next_attempt || '' });

// Every ask a case composes, by name, for the fixture.
const ASKS = [];
const keep = (name, composed) => { if (composed && composed.ask) ASKS.push({ name, ask: composed.ask }); return composed; };

// An n8n expression evaluated as n8n does it: a node that ran gives its items, and one that did not run says so.
const evaluate = (text, ran, json = {}) => {
  const $ = (name) => {
    if (!(name in ran)) return { isExecuted: false, first: () => { throw new Error('Referenced node is unexecuted: ' + name); } };
    const items = (Array.isArray(ran[name]) ? ran[name] : [ran[name]]).map((j) => ({ json: j }));
    return { isExecuted: true, first: () => items[0], last: () => items[items.length - 1], all: () => items };
  };
  return new Function('$', '$json', '$execution', 'return (' + text + ');')($, json, { id: 4101 });
};

// ---------------------------------------------------------------- 1. the wiring and the request

const node = (name) => graphOf(F).node(name);
ok('the router is asked between the check of the cap and the plan of the spend', same(targets(F, 'Agreed and under the cap?', 0), ['Ask the router?'])
  && same(targets(F, 'Ask the router?', 0), ['Compose the route ask']) && same(targets(F, 'Ask the router?', 1), ['Plan the spend'])
  && same(targets(F, 'Compose the route ask', 0), ['Ask the router']) && same(targets(F, 'Ask the router', 0), ['Weigh the route'])
  && same(targets(F, 'Weigh the route', 0), ['Plan the spend']), shown([targets(F, 'Agreed and under the cap?', 0), targets(F, 'Ask the router?', 0), targets(F, 'Ask the router?', 1)]));
ok('Plan the spend is reached from the false output of the guard and from Weigh the route, and from nothing else',
  same(sources(F, 'Plan the spend').map(shown).sort(), [['Ask the router?', 1], ['Weigh the route', 0]].map(shown).sort()), shown(sources(F, 'Plan the spend')));
ok('each new node is reached from the one before it alone', same(sources(F, 'Ask the router?'), [['Agreed and under the cap?', 0]])
  && same(sources(F, 'Compose the route ask'), [['Ask the router?', 0]]) && same(sources(F, 'Ask the router'), [['Compose the route ask', 0]])
  && same(sources(F, 'Weigh the route'), [['Ask the router', 0]]));
const http = node('Ask the router');
const hp = http ? http.parameters : {};
ok('Ask the router posts the composed ask to the control service, with no credential', http && http.type === 'n8n-nodes-base.httpRequest' && hp.method === 'POST'
  && hp.url === '={{ $("Pick one issue").first().json.control }}/route' && hp.sendBody === true && hp.specifyBody === 'json'
  && hp.jsonBody === '={{ JSON.stringify($("Compose the route ask").first().json.ask) }}' && http.credentials === undefined && hp.authentication === undefined, shown(hp));
ok('it never fails the execution, keeps the whole answer, waits 10 seconds and runs once', http && http.onError === 'continueRegularOutput' && http.executeOnce === true
  && same(hp.options, { response: { response: { fullResponse: true, neverError: true } }, timeout: 10000 }), shown(http && [http.onError, http.executeOnce, hp.options]));

// ---------------------------------------------------------------- 2. who asks

const firstWrite = pickOf([PLANNED]);
const guard = conditionOf(F, 'Ask the router?');
const asks = (cfg, pick) => attempt(() => evaluate(guard, { 'Parse configuration': baseOf(cfg), 'Pick one issue': pick }, pick));
ok('a live write asks in shadow mode', asks(SHADOW, firstWrite) === true, String(asks(SHADOW, firstWrite)));
ok('nothing asks while the mode is off, or with a stored configuration from before the router', asks(OFF, firstWrite) === false
  && asks({ ...config, router: undefined }, firstWrite) === false, String(asks(OFF, firstWrite)));
ok('a replay and a takeover do not ask', asks(SHADOW, { ...firstWrite, replay: true }) === false
  && asks(SHADOW, { ...firstWrite, takeover: { row_id: 629 } }) === false);
ok('a replay of the gate does not ask, and plan and update do', asks(SHADOW, { ...firstWrite, stage: 'gate', replay: true }) === false
  && asks(SHADOW, { ...firstWrite, stage: 'gate' }) === false && asks(SHADOW, { ...firstWrite, stage: 'plan' }) === true && asks(SHADOW, { ...firstWrite, stage: 'update' }) === true);
ok('mode on goes to Compose the route ask, which stops it', asks(withMode('on'), firstWrite) === true);

// ---------------------------------------------------------------- 3. a planning ask

const plan = keep('plan', askOf([], { given: noTags }));
ok('a planning run asks with no difficulty, attempt 1 and nothing before it', same(plan.ask, ask({ stage: 'plan', difficulty: null })) && plan.detail === '', shown(plan));

// ---------------------------------------------------------------- 4. a first write

const first = keep('first write', askOf([PLANNED, planRow(499, 'simple', { head_sha: sha('9') })]));
ok('a first write takes the difficulty of the planning that agreed its tests, and a planning at another commit is ignored', same(first.ask, ask({})), shown(first));
ok('a plan with no difficulty, or one that is not JSON, asks with none', askOf([planRow(500, 'impossible')]).ask.difficulty === null
  && askOf([planRow(500, 'simple', { plan: 'not json' })]).ask.difficulty === null && askOf([planRow(500, 'medium')]).ask.difficulty === 'medium');

// ---------------------------------------------------------------- 5. a later write

const failedCheck = writeRow(510);
const failedReview = writeRow(511, { cause: 'review_blocking', model: 'kimi-k3', effort: 'high', review_next_attempt: 'stronger_author', review_outcome: 'fail' });
let rows = [PLANNED, failedCheck, failedReview];
const later = keep('later write', askOf(rows));
ok('a later write names the latest counted attempt and asks with attempt_counted', pickOf(rows).attempt_counted === 3
  && same(later.ask, ask({ attempt: 3, earlier: earlierOf(failedReview) })), shown(later));
ok('a review that said nothing of the author is asked with an empty word', same(askOf([PLANNED, writeRow(510, { review_next_attempt: null })]).ask.earlier,
  { model: WRITER, effort: 'medium', cause: 'check_failed', review_next_attempt: '' }));

// ---------------------------------------------------------------- 6. rows that ended at the gate or the budget (D-082)

const gateRow = writeRow(511, { cause: 'gate_person', outcome: 'gate_person', run_id: '', branch: '' });
const monthRow = writeRow(512, { cause: 'budget_month', outcome: 'failed', run_id: '', branch: '' });
const plainLater = askOf([PLANNED, failedCheck]);
const afterStops = keep('after the gate and the budget', askOf([PLANNED, failedCheck, gateRow, monthRow]));
ok('a row that ended at the gate or the budget leaves the attempt number and the attempt named as they were', same(afterStops.ask, plainLater.ask)
  && same(afterStops.ask, ask({ attempt: 2, earlier: earlierOf(failedCheck) })), shown(afterStops));
const spentRun = writeRow(513, { cause: 'budget_unavailable', outcome: 'failed', run_id: 'r513' });
const afterSpent = keep('after a run the budget ended', askOf([PLANNED, failedCheck, spentRun]));
ok('a budget_ row with a run counts as an attempt and is never named', afterSpent.ask.attempt === 3 && same(afterSpent.ask.earlier, earlierOf(failedCheck)), shown(afterSpent));
ok('nor is a gate_ row, whatever it holds', same(askOf([PLANNED, failedCheck, writeRow(514, { cause: 'gate_gave_up', run_id: 'r514' })]).ask.earlier, earlierOf(failedCheck)));
const onlySpent = askOf([PLANNED, writeRow(513, { cause: 'budget_month', run_id: 'r513' })]);
ok('a later attempt with no attempt it may name is not asked, and says why', onlySpent.ask === null && /no earlier attempt/.test(onlySpent.detail), shown(onlySpent));

// ---------------------------------------------------------------- 7. attempts that do not count (D-085)

const C563 = { ...SHADOW, attempts: { ...config.attempts, not_counted: [563] } };
const seven = [writeRow(530, { cause: 'review_blocking', review_outcome: 'fail' }), writeRow(531, { cause: 'review_blocking', model: 'claude-sonnet-5-5', review_outcome: 'fail' }),
  writeRow(563), writeRow(570, { effort: 'high' }), writeRow(571, { model: 'kimi-k3' }), writeRow(572)];
const byNumber = [4, 5, 6].map((n) => keep('attempt ' + n + ' with one not counted', askOf([PLANNED, ...seven.slice(0, n - 1)], { cfg: C563 })));
ok('attempts 4 to 6 with one row not counted ask as 3 to 5', same(byNumber.map((c) => c.ask.attempt), [3, 4, 5]), shown(byNumber.map((c) => c.ask)));
ok('and each names the latest counted attempt, past the one that does not count', same(byNumber.map((c) => c.ask.earlier),
  [earlierOf(seven[1]), earlierOf(seven[3]), earlierOf(seven[4])]), shown(byNumber.map((c) => c.ask.earlier)));
const seventh = pickOf([PLANNED, ...seven], { cfg: C563 });
ok('the seventh is past the cap and never reaches the router', seventh.attempts_used === true
  && attempt(() => evaluate(conditionOf(F, 'Agreed and under the cap?'), {}, seventh)) === false);
// Pick one issue leaves out at most two listed rows, the earliest, and counts any listed after them. The ask passes over the
// same two and names the third, which Pick one issue counts.
const THREE = { ...SHADOW, attempts: { ...config.attempts, not_counted: [530, 531, 532] } };
const threeRows = [writeRow(530), writeRow(531, { model: 'claude-sonnet-5-5' }), writeRow(532, { effort: 'high' })];
const threePick = pickOf([PLANNED, ...threeRows], { cfg: THREE });
const threeListed = keep('three listed as not counted', composeOf([PLANNED, ...threeRows], threePick, THREE));
ok('with three rows listed, Pick one issue leaves two out and the ask names the third, which it counts', threePick.attempt === 4 && threePick.attempts_not_counted === 2
  && threePick.attempt_counted === 2 && same(threeListed.ask, ask({ attempt: 2, earlier: earlierOf(threeRows[2]) })), shown([threePick.attempt_counted, threeListed]));
const firstCounted = keep('first counted after one not counted', askOf([PLANNED, writeRow(563)], { cfg: C563 }));
ok('the first counted attempt after one that does not count asks as a first attempt', same(firstCounted.ask, ask({})), shown(firstCounted));
ok('without the list the same rows count', askOf([PLANNED, writeRow(563)], { cfg: { ...SHADOW, attempts: { ...config.attempts, not_counted: [] } } }).ask.attempt === 2);

// Rows listed as not counted and rows whose model gave no answer, mixed in every order, against a model of the count made
// apart from the node: the earliest two listed rows are left out, then the earliest two unlisted rows that got no answer,
// and the attempt just before, in Pick one issue and in the ask alike, is the latest row of the rest (D-085, D-146).
{
  let seed = 7;
  const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  const byTime = (a, b) => a.started_at.localeCompare(b.started_at) || a.id - b.id;
  let cases = 0;
  const wrong = [];
  for (let listedN = 0; listedN <= 4; listedN += 1) {
    for (let unansweredN = 0; unansweredN <= 3; unansweredN += 1) {
      for (let round = 0; round < 6; round += 1) {
        const total = Math.max(listedN, unansweredN) + rand(3);
        if (total === 0) continue;
        // Shuffled ids, so that the earliest by time is not the lowest id.
        const ids = Array.from({ length: total }, (x, i) => 600 + i * 3 + rand(3));
        // Each row a variant of its own, as far as the models and efforts go, so that naming the wrong row shows.
        const models = [WRITER, 'kimi-k3', 'claude-sonnet-5-5'];
        const rows = ids.map((id, i) => writeRow(id, { started_at: at(700 + ((i * 7 + rand(5)) % (total * 7))) + '', verify_output: 'FAIL ' + id, model: models[i % 3], effort: ['medium', 'high'][Math.floor(i / 3) % 2] }));
        const order = rows.slice();
        for (let i = order.length - 1; i > 0; i -= 1) { const j = rand(i + 1); [order[i], order[j]] = [order[j], order[i]]; }
        const listedRows = order.slice(0, listedN);
        // Some rows that got no answer are also listed, when the round says so.
        const unansweredRows = (round % 2 === 0 ? order.slice(total - unansweredN) : order.slice(listedN, listedN + unansweredN).concat(order.slice(0, Math.max(0, listedN + unansweredN - total)))).slice(0, unansweredN);
        unansweredRows.forEach((r) => { r.cause = 'run_no_answer'; r.verify_output = ''; });
        const cfg = { ...SHADOW, attempts: { ...config.attempts, max: 20, not_counted: listedRows.map((r) => r.id) } };
        const pick = pickOf([PLANNED, ...rows], { cfg });
        const isListed = (r) => listedRows.includes(r);
        const leftListed = rows.filter(isListed).sort(byTime).slice(0, 2);
        const leftUnanswered = rows.filter((r) => r.cause === 'run_no_answer' && !isListed(r)).sort(byTime).slice(0, 2);
        const left = new Set([...leftListed, ...leftUnanswered]);
        const rest = rows.filter((r) => !left.has(r)).sort(byTime);
        const last = rest.length > 0 ? rest[rest.length - 1] : null;
        const want = { attempt: total + 1, counted: total + 1 - left.size, notCounted: leftListed.length, noAnswer: leftUnanswered.length,
          failure: last && last.cause === 'check_failed' ? last.id : null };
        const got = { attempt: pick.attempt, counted: pick.attempt_counted, notCounted: pick.attempts_not_counted, noAnswer: pick.attempts_no_answer, failure: pick.earlier_failure_row };
        const composed = composeOf([PLANNED, ...rows], pick, cfg);
        const wantEarlier = last === null ? null : earlierOf(last);
        const gotEarlier = composed.ask ? composed.ask.earlier : 'no ask: ' + composed.detail;
        cases += 1;
        if (!same(got, want) || !same(gotEarlier, wantEarlier) || (composed.ask && composed.ask.attempt !== want.counted)) wrong.push({ listedN, unansweredN, round, want, got, wantEarlier, gotEarlier });
      }
    }
  }
  ok('in ' + cases + ' mixes of listed rows and rows that got no answer, the count and the attempt just before are those of the model', wrong.length === 0 && cases > 100, shown(wrong.slice(0, 2)));
}

// ---------------------------------------------------------------- the person's decisions, and rows the router names a person for

const opened = writeRow(520, { outcome: 'pull_request', cause: '', pr_number: 31, review_outcome: 'pass' });
const back = keep('after a pull request, the label put back', askOf([PLANNED, opened]));
ok('an attempt with no cause is named by its outcome', same(back.ask, ask({ attempt: 2, earlier: earlierOf(opened, 'pull_request') })), shown(back));
const weakened = keep('after a weakened check', askOf([PLANNED, writeRow(521, { cause: 'review_weakened_check', review_outcome: 'fail' })]));
ok('a weakened check is named as it ended', weakened.ask.earlier.cause === 'review_weakened_check');
// A handover whose review no later row took up is counted by Pick one issue, but its change was never reviewed and no person
// decided anything of it, so it is not named as the attempt before.
const untaken = writeRow(523, { outcome: 'review_due', cause: '', verify_output: '' });
const pastUntaken = keep('past a handover nobody took up', askOf([PLANNED, failedCheck, untaken]));
ok('a handover nobody took up counts as an attempt and is passed over as the one before', pickOf([PLANNED, failedCheck, untaken]).attempt_counted === 3
  && same(pastUntaken.ask, ask({ attempt: 3, earlier: earlierOf(failedCheck) })), shown(pastUntaken));
const stillReviewing = askOf([PLANNED, failedCheck, writeRow(524, { outcome: 'reviewing', cause: '', verify_output: '' })]);
ok('and so is one whose takeover stopped while reviewing', same(stillReviewing.ask, ask({ attempt: 3, earlier: earlierOf(failedCheck) })), shown(stillReviewing));
const onlyUntaken = askOf([PLANNED, untaken]);
ok('with only such a handover before it the attempt is not asked, and says why', onlyUntaken.ask === null && /no earlier attempt/.test(onlyUntaken.detail), shown(onlyUntaken));
const unnamed = askOf([PLANNED, writeRow(522, { outcome: '', cause: '' })]);
ok('a row with neither a cause nor an outcome is not asked', unnamed.ask === null && unnamed.detail !== '', shown(unnamed));

// ---------------------------------------------------------------- 8. an update

const pull = { key: KEY, number: 31, url: 'https://github.com/x/pull/31', head_ref: 'issue/' + KEY + '-read-the-forecast', head_sha: sha('a'), draft: false, default_sha: sha('d') };
const opening = writeRow(520, { outcome: 'pull_request', cause: '', pr_number: 31, branch: pull.head_ref, model: WRITER, effort: 'medium' });
const updateRow = { ...writeRow(540), stage: 'update', outcome: 'updated', cause: '', pr_number: 31, branch: pull.head_ref, model: 'kimi-k3', effort: 'high', tests_tag: '' };
rows = [planRow(500, 'simple'), planRow(501, 'hard', { head_sha: sha('8') }), opening, updateRow];
const update = keep('update', askOf(rows, { pull }));
ok('an update names the variant that opened its pull request, and the difficulty of the set it was written from', update.ask && update.ask.stage === 'update'
  && same(update.ask, ask({ stage: 'update', difficulty: 'simple', pull_request_writer: { model: WRITER, effort: 'medium' } })), shown(update));
const lost = askOf([planRow(500, 'simple')], { pull });
ok('an update whose opening row the Run log does not hold is not asked', lost.ask === null && /pull request/.test(lost.detail), shown(lost));

// ---------------------------------------------------------------- 9. what an ask holds

const KEYS = ['source', 'mode', 'stage', 'difficulty', 'attempt', 'earlier', 'pull_request_writer'];
ok('every ask has exactly the seven keys of the router', ASKS.length >= 10 && ASKS.every((a) => same(Object.keys(a.ask), KEYS)), shown(ASKS.map((a) => Object.keys(a.ask))));
const words = [KEY, issue.title, issue.text.slice(0, 20), 'issue/', 'read-the-forecast', issue.id, 'linear.app'];
ok('no ask holds the issue key, its title, its text or a branch', ASKS.every((a) => words.every((w) => !shown(a.ask).includes(w))), shown(ASKS.map((a) => a.ask)));

// ---------------------------------------------------------------- 10. Weigh the route

const VERSION = '808-0123456789ab';
const good = { rule: 'no_choice', model: WRITER, effort: 'medium', provider: config.models[WRITER].provider, cost_cap_usd: 1, passed_over: [], table: VERSION };
const weigh = (answer, composed = first) => run(code('Weigh the route'), { 'Parse configuration': baseOf(SHADOW), 'Compose the route ask': composed }, answer)[0].json;
const COLUMNS = ['route_mode', 'route_rule', 'route_model', 'route_effort', 'route_cost_cap_usd', 'route_difficulty', 'route_ask', 'route_passed_over', 'route_table', 'route_detail'];
let w = weigh({ statusCode: 200, body: good });
ok('a good answer is recorded as it came', same(Object.keys(w), COLUMNS) && w.route_mode === 'shadow' && w.route_rule === 'no_choice' && w.route_model === WRITER
  && w.route_effort === 'medium' && w.route_cost_cap_usd === 1 && w.route_difficulty === 'hard' && w.route_ask === JSON.stringify(first.ask)
  && w.route_passed_over === '[]' && w.route_table === VERSION && w.route_detail === '', shown(w));
w = weigh({ statusCode: 200, body: { ...good, passed_over: [{ model: 'qwen4-max', effort: 'medium', why: 'held_out' }, { model: 'no-such-model', effort: 'high', why: 'not_configured' }] } });
ok('the variants passed over are kept as a list, one the configuration lacks among them', w.route_rule === 'no_choice'
  && same(JSON.parse(w.route_passed_over), [{ model: 'qwen4-max', effort: 'medium', why: 'held_out' }, { model: 'no-such-model', effort: 'high', why: 'not_configured' }]), shown(w));
w = weigh({ statusCode: 200, body: { rule: 'person', model: null, effort: null, provider: null, cost_cap_usd: null, passed_over: [], table: VERSION } });
ok('a person is recorded with no variant', w.route_rule === 'person' && w.route_model === '' && w.route_effort === '' && w.route_cost_cap_usd === null && w.route_detail === '', shown(w));
w = weigh({ statusCode: 200, body: { rule: 'budget', model: null, effort: null, provider: null, cost_cap_usd: null, passed_over: [{ model: WRITER, effort: 'medium', why: 'budget' }], table: VERSION } });
ok('so is budget, with what it passed over', w.route_rule === 'budget' && w.route_model === '' && JSON.parse(w.route_passed_over).length === 1, shown(w));
const errorCases = [
  ['503 while the loop is stopped', { statusCode: 503, body: { error: 'the loop is stopped' } }, /status 503.*the loop is stopped/],
  ['400 for an ask refused', { statusCode: 400, body: { error: 'the attempt is a whole number from 1 to attempts.max' } }, /status 400.*attempts\.max/],
  ['no status', { error: 'connect ECONNREFUSED 172.18.0.4:8091' }, /^no answer/],
  ['an extra key', { statusCode: 200, body: { ...good, why: 'x' } }, /not a route/],
  ['an unknown rule', { statusCode: 200, body: { ...good, rule: 'cheapest' } }, /not a route/],
  ['an unknown model', { statusCode: 200, body: { ...good, model: 'no-such-model' } }, /not a route/],
  ['an unknown effort', { statusCode: 200, body: { ...good, effort: 'extreme' } }, /not a route/],
  ['a model with person', { statusCode: 200, body: { ...good, rule: 'person' } }, /not a route/],
  ['no model without person', { statusCode: 200, body: { ...good, model: null } }, /not a route/],
  ['a cap that is no amount', { statusCode: 200, body: { ...good, cost_cap_usd: -1 } }, /not a route/],
  ['too many passed over', { statusCode: 200, body: { ...good, passed_over: Array.from({ length: 67 }, () => ({ model: WRITER, effort: 'medium', why: 'budget' })) } }, /not a route/],
  ['a reason that is not one', { statusCode: 200, body: { ...good, passed_over: [{ model: WRITER, effort: 'medium', why: 'dear' }] } }, /not a route/],
  ['a bad table version', { statusCode: 200, body: { ...good, table: 'latest' } }, /not a route/],
  ['a body that is text', { statusCode: 200, body: 'ok' }, /not a route/],
];
for (const [label, answer, said] of errorCases) {
  const got = weigh(answer);
  ok('an error for ' + label, got.route_rule === 'error' && got.route_mode === 'shadow' && got.route_model === '' && got.route_effort === '' && got.route_cost_cap_usd === null
    && got.route_table === '' && got.route_passed_over === '' && got.route_ask === JSON.stringify(first.ask) && said.test(got.route_detail) && got.route_detail.length <= 300, shown(got));
}
const noisy = weigh({ statusCode: 500, body: { error: 'x'.repeat(400) + '\u0007\n' } });
ok('the detail is plain and at most 300 characters', noisy.route_detail.length <= 300 && !/[\u0000-\u001f]/.test(noisy.route_detail), shown(noisy.route_detail));
const objectError = weigh({ statusCode: 500, body: { error: { message: 'kimi-k3 said no' } } });
ok('an error that is not plain text is not copied', objectError.route_rule === 'error' && !objectError.route_detail.includes('kimi'), shown(objectError));
const unasked = weigh({ statusCode: 400, body: { error: 'an ask has source, mode, stage, difficulty, attempt, earlier and pull_request_writer, and nothing else' } }, onlySpent);
ok('an ask that could not be composed is an error with the workflow\'s own detail', unasked.route_rule === 'error' && unasked.route_ask === '' && unasked.route_detail === onlySpent.detail
  && unasked.route_difficulty === '', shown(unasked));

// ---------------------------------------------------------------- 11. shadow changes nothing anyone reads

const PARAMS = graphOf(F).nodes.map((n) => [n.name, JSON.stringify(n.parameters || {})]);
const naming = (re) => PARAMS.filter(([, p]) => re.test(p)).map(([name]) => name).sort();
ok('only Build the record names Weigh the route', same(naming(/["'\\`]Weigh the route["'\\`]/), ['Build the record']), shown(naming(/Weigh the route/)));
ok('only Ask the router and Weigh the route name Compose the route ask', same(naming(/["'\\`]Compose the route ask["'\\`]/), ['Ask the router', 'Weigh the route']), shown(naming(/Compose the route ask/)));
ok('the router\'s answer reaches Weigh the route alone, as its input, and no node names it', same(naming(/["'\\`]Ask the router["'\\`]/), [])
  && same(targets(F, 'Ask the router', 0), ['Weigh the route']) && same(targets(F, 'Ask the router', 1), []), shown(naming(/["'\\`]Ask the router["'\\`]/)));
ok('only Weigh the route and Build the record name a route column', same(naming(/route_(mode|rule|model|effort|cost_cap_usd|difficulty|ask|passed_over|table|detail)/), ['Build the record', 'Weigh the route']),
  shown(naming(/route_[a-z]/)));
// Pick one issue reads the mode too, to give a planner the sentence on a hold in shadow mode (D-151). What it gives a write is
// the same under off and shadow, which a case below holds, and router-push-back.test.mjs holds what it gives a plan.
ok('only Compose the route ask, the guard and Pick one issue read router.mode', same(naming(/\.router\b/), ['Ask the router?', 'Compose the route ask', 'Pick one issue']), shown(naming(/\.router\b/)));
ok('the handover keeps no route, so a takeover cannot hand one to its reviewer', !/route/i.test(code('Hand over the review')));
ok('Plan the spend reads no input, so what reaches it changes nothing', !/\$input|\$json/.test(code('Plan the spend')));
// A later attempt whose check output is empty, so that no note with a marker chosen at random is made.
const quiet = writeRow(510, { verify_output: '' });
const pickOff = pickOf([PLANNED, quiet], { cfg: OFF });
const pickShadow = pickOf([PLANNED, quiet], { cfg: SHADOW });
ok('Pick one issue gives the same under off and shadow', same(pickOff, pickShadow));
const spendOf = (cfg, pick) => run(code('Plan the spend'), { 'Parse configuration': baseOf(cfg), 'Pick one issue': pick, 'Choose the issue': { issue } }, {}, { executionId: 4101 }).map((i) => i.json);
ok('and so does Plan the spend', same(spendOf(OFF, pickOff), spendOf(SHADOW, pickShadow)) && spendOf(SHADOW, pickShadow).length > 0);

// ---------------------------------------------------------------- 12. the record

const ranOk = (pick) => ({ 'Parse configuration': baseOf(SHADOW), 'Pick one issue': pick, 'Read the planned tests': [PLANNED, failedCheck], 'Assess the budget': { ok: true, held: [] },
  'Assess the gate': { ok: true, gate: { outcome: 'allow' } }, 'Check the mark': { ok: true, cause: '', detail: '' },
  'Assess run': { ok: true, cause: '', head_sha: sha('a'), summary: 'x', metrics: { cost_usd: 0.2 }, findings: '{}', harness: '{}' }, 'Note the run': { started: true, run_id: 'r9' },
  'Prepare run': { ok: true, workspace_id: 'w1', base_sha: commitOf(TAG), merge: null },
  'Assess checks': { ok: false, cause: 'check_failed', detail: 'exit 1', verify_output: 'FAIL', verify_exit: 1, verify_ms: 6000 } });
const recordOf = (ran) => run(code('Build the record'), ran, {}, { executionId: 4102 })[0].json;
const strip = (r) => { const out = { ...r, row: { ...r.row } }; delete out.row.finished_at; for (const k of COLUMNS) delete out.row[k]; return out; };
const plainRecord = recordOf(ranOk(pickShadow));
const erred = weigh({ statusCode: 503, body: { error: 'the loop is stopped' } }, composeOf([PLANNED, failedCheck], pickShadow));
const erredRecord = recordOf({ ...ranOk(pickShadow), 'Compose the route ask': composeOf([PLANNED, failedCheck], pickShadow), 'Weigh the route': erred });
ok('a route error leaves the cause, the outcome, the report and the rest of the row as they were', same(strip(erredRecord), strip(plainRecord))
  && erredRecord.cause === 'check_failed' && erredRecord.row.route_rule === 'error' && erredRecord.row.route_mode === 'shadow', shown([erredRecord.cause, erredRecord.row.route_rule]));
const answered = weigh({ statusCode: 200, body: { ...good, rule: 'same_variant' } }, composeOf([PLANNED, failedCheck], pickShadow));
const answeredRecord = recordOf({ ...ranOk(pickShadow), 'Weigh the route': answered });
ok('and so does a route that names another variant', same(strip(answeredRecord), strip(plainRecord)) && COLUMNS.every((k) => answeredRecord.row[k] === answered[k]), shown(answeredRecord.row));
ok('a row without an ask has the columns empty', plainRecord.row.route_mode === '' && plainRecord.row.route_rule === '' && plainRecord.row.route_cost_cap_usd === null
  && COLUMNS.every((k) => k in plainRecord.row), shown(COLUMNS.map((k) => plainRecord.row[k])));
const replayPick = pickOf([PLANNED], { base: { replay: { issue_key: KEY, model: WRITER, effort: '', cost_cap_usd: 0, stage: 'write', set: false, expect: '' } } });
const replayRecord = recordOf({ ...ranOk(replayPick), 'Parse configuration': baseOf(SHADOW, { replay: { issue_key: KEY, model: WRITER, effort: '', cost_cap_usd: 0, stage: 'write', set: false, expect: '' } }) });
ok('a replay row says the router was not asked', replayRecord.row.source === 'replay' && replayRecord.row.route_mode === '' && replayRecord.row.route_rule === '', shown(replayRecord.row.route_mode));
ok('the record\'s report and Linear\'s comment carry no route', !/route_/.test(JSON.stringify(answeredRecord.report)) && !/route_/.test(JSON.stringify(erredRecord.report)));

// ---------------------------------------------------------------- 13. a takeover, and who can learn a model

const handing = baseOf(SHADOW, { started_at: '2026-12-09T09:00:00.000Z' });
const handPick = pickOf([PLANNED], { base: { started_at: '2026-12-09T09:00:00.000Z' } });
const handCompose = composeOf([PLANNED], handPick);
const handWeigh = weigh({ statusCode: 200, body: good }, handCompose);
const prep = { ok: true, cause: '', detail: '', workspace_id: 'w-roa40', base_sha: commitOf(TAG), review_base: sha('c'), provider: 'anthropic',
  merge: { outcome: 'merged', default_branch: 'main', default_sha: sha('d'), head_sha: sha('c'), conflicts: [], appended: [], marker_size: 7 }, merge_paths: [],
  start_body: { prompt: 'the writer task', reservation_ref: 'e4100-run' }, verify_body: { command: ['npm', 'run', 'check'], timeout_s: 900 }, notes_left_out: [] };
const handRan = {
  'Parse configuration': handing, 'Pick one issue': handPick, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': [PLANNED], 'Assess the budget': { ok: true, held: [], lost: [] },
  'Assess the gate': { ok: true, retry: false, cause: '', detail: '', note: '', gate: { outcome: 'allow', cause: '', rules: 'allow-feature', classifier: 'allow', model: config.gate.classifier.model } },
  'Check the mark': { ok: true, cause: '', detail: '' }, 'Prepare run': prep, 'Note the run': { started: true, run_id: 'run-4100' },
  'Assess run': { ok: true, cause: '', detail: '', head_sha: sha('a'), summary: 'Reads the forecast.', final_message: '', metrics: { cost_usd: 0.4 }, findings: '{}', harness: '{}' },
  'Assess checks': { ok: true, cause: '', detail: '', verify_exit: 0, verify_ms: 30000, verify_output: '' }, 'Check push': { ok: true, cause: '', detail: '', sha: sha('a') },
  'Read CI': { done: true, conclusion: 'success', url: 'https://github.com/x/runs/1', polls: 3 }, 'Compose the route ask': handCompose, 'Weigh the route': handWeigh,
};
const handover = run(code('Hand over the review'), handRan, {})[0].json.handover;
ok('the handover holds no route', !/route/i.test(JSON.stringify(handover)), shown(Object.keys(handover)));
const handRecord = recordOf({ ...handRan, 'Hand over the review': { handover } });
ok('the row that hands over keeps the ask its execution made', handRecord.outcome === 'review_due' && handRecord.row.route_rule === 'no_choice' && handRecord.row.route_model === WRITER,
  shown([handRecord.outcome, handRecord.cause, handRecord.row.route_rule]));
// The handover row as a different router answer would have left it: a model that is not the writer's.
const handRow = { ...handRecord.row, id: 629, route_rule: 'stronger_variant', route_model: 'kimi-k3', route_effort: 'high', route_cost_cap_usd: 2.5 };
const takeRan = { 'Parse configuration': baseOf(SHADOW), 'Choose the issue': { issue, pull_request: null, resume: true }, 'Read the planned tests': [PLANNED, handRow] };
const takePick = run(code('Pick one issue'), takeRan, tags)[0].json;
ok('a later execution takes the review up', takePick.takeover && takePick.takeover.row_id === 629 && takePick.takeover.refused === '', shown(takePick.takeover && takePick.takeover.refused));
ok('the takeover asks nothing', asks(SHADOW, takePick) === false);
ok('what Pick one issue gives a takeover holds no route and no other model', !/route_|kimi/i.test(JSON.stringify(takePick)));
const takeBase = { ...takeRan, 'Pick one issue': takePick, 'Check the takeover': takePick, 'Assess the budget': { ok: true, held: [], lost: [] }, 'Check the mark': { ok: true, cause: '', detail: '' } };
const holds = run(code('Plan the spend'), takeBase, {}, { executionId: 4103 }).map((i) => i.json);
const change = { statusCode: 200, body: { head: sha('a'), diff: 'diff --git a/src/forecast.ts b/src/forecast.ts\n@@ -1 +1,2 @@\n+export const read = 1;\n', files: [{ status: 'M', path: 'src/forecast.ts' }],
  commits: [{ message: 'Read the forecast', author_name: config.models[WRITER].pseudonym.name, date: '2026-12-09' }] } };
const composed = run(code('Compose the review'), { ...takeBase, 'Plan the spend': holds, 'Get the change for review': change }, PLANNED)[0].json;
const seen = composed.start_body ? JSON.stringify([composed.start_body.system_prompt, composed.start_body.prompt, composed.start_body.review, composed.start_body.answer_check]) : '';
ok('the reviewer of a takeover whose handover row names another model reads no route and no model name', composed.wanted === true && seen !== ''
  && !/route|kimi/i.test(seen) && !seen.includes(WRITER), shown([composed.cause, composed.detail]));
const takeRecord = recordOf({ ...takeBase, 'Plan the spend': holds, 'Compose the review': composed,
  'Assess the review': { ok: true, cause: '', detail: '', note: '', review: { kind: 'agent', made: true, outcome: 'pass', model: config.reviewer.model, effort: config.reviewer.effort, next_attempt: '', findings: [] } } });
ok('the takeover\'s row carries the route of the row it took up, as that row recorded it', COLUMNS.every((k) => takeRecord.row[k] === handRow[k]) && takeRecord.row.review_of === 629,
  shown(COLUMNS.map((k) => [k, takeRecord.row[k], handRow[k]])));
ok('and its report to Linear names no route and no other model', !/route|kimi/i.test(JSON.stringify(takeRecord.report)), shown(takeRecord.report));
// What a writer is given: the run's body is built from Pick one issue and Plan the spend alone.
const made = { statusCode: 201, body: { workspace_id: 'w1', base_sha: commitOf(TAG), deps: { status: 'ready' }, merge: { outcome: 'merged', default_branch: 'main', default_sha: sha('d'), head_sha: sha('c'), conflicts: [], appended: [], marker_size: 7 } } };
const writeHolds = spendOf(SHADOW, pickShadow);
const preparedOff = run(code('Prepare run'), { 'Parse configuration': baseOf(OFF), 'Pick one issue': pickShadow, 'Plan the spend': writeHolds }, made)[0].json;
const preparedShadow = run(code('Prepare run'), { 'Parse configuration': baseOf(SHADOW), 'Pick one issue': pickShadow, 'Plan the spend': writeHolds, 'Compose the route ask': later, 'Weigh the route': answered }, made)[0].json;
ok('the writer\'s run is started with the same body under off and shadow, and with no route in it', same(preparedOff, preparedShadow) && !/route_/.test(JSON.stringify(preparedShadow)),
  shown(Object.keys(preparedShadow)));

// ---------------------------------------------------------------- 14. mode on is not built

const onThrows = attempt(() => composeOf([PLANNED], firstWrite, withMode('on')));
ok('mode on stops the execution in Compose the route ask, before anything is held', typeof onThrows === 'string' && onThrows.includes('router.mode on is not built in this workflow'), String(onThrows));
ok('and nothing is held before it: Plan the spend comes after it', !sources(F, 'Reserve the budget').some(([from]) => from !== 'Plan the spend'));

// ---------------------------------------------------------------- 15. the asks, for the script's own check

const FIXTURE = new URL('./fixtures/route-asks.json', import.meta.url);
const written = JSON.stringify({ note: 'Written by workflows/test/router-shadow.test.mjs with ROUTE_ASKS=write. scripts/test_routing_table.py puts each ask to check_ask() and route().', asks: ASKS }, null, 1) + '\n';
if (process.env.ROUTE_ASKS === 'write') writeFileSync(FIXTURE, written);
let stored = '';
try { stored = readFileSync(FIXTURE, 'utf8'); } catch (e) { stored = ''; }
ok('fixtures/route-asks.json holds the asks these cases make', stored === written, 'run with ROUTE_ASKS=write');

end();
