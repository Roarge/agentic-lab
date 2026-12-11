// Two side effects of running several executions at once, found with the run slots (D-152) and settled in D-154.
//
// GitHub issue 181: the look at the open pull requests reads the Run log and then writes the row of its hand-back, so
// two executions could both hand back the same pull request. A hand-back now claims its issue in the control service
// with a claim that holds no slot, and reads the issue's rows again once it holds the claim, so that one that chose from
// a reading another hand-back has since changed stands down. The claim is given back before an issue is chosen.
//
// GitHub issue 182: the limit on open pull requests was checked against the pull requests GitHub lists, so with more
// than one slot further executions could pass it before the first had opened its pull request. `Choose the issue` now
// counts with them every live execution that holds a slot to write, or to review a write, for an issue that has no open
// pull request yet.
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cases as counter, codeNodeMap, conditionOf, graphOf, paramsOf, run, sources, targets } from './lib.mjs';

const load = async (relative) => {
  try {
    return await import(new URL(relative, import.meta.url));
  } catch (e) {
    console.log('FAIL the control service is not compiled, so its slots and validator cannot be loaded: run npm test in services/control first (' + e.message + ')');
    process.exit(1);
  }
};
const controlSlots = await load('../../services/control/dist/src/slots.js');
const controlCheck = await load('../../services/control/dist/src/validate.js');

const F = 'issue-to-pull-request.js';
const { ok, end } = counter();
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = (v) => JSON.stringify(v);
const attempt = (fn) => { try { return fn(); } catch (e) { return 'threw: ' + e.message; } };
// A node that is not in the source fails its cases one by one, and not the whole file.
const nodes = codeNodeMap(F);
const code = (name) => { if (!nodes.has(name)) throw new Error('no Code node named ' + name); return nodes.get(name); };
const has = (name) => !!graphOf(F).node(name);
const params = (name) => (has(name) ? paramsOf(F, name) : {});
const nodeOf = (name) => graphOf(F).node(name) || {};
const cond = (name) => (has(name) ? conditionOf(F, name) : null);

// An n8n expression evaluated as n8n does it.
const evaluate = (text, ran, json = {}) => {
  const $ = (name) => {
    if (!(name in ran)) return { isExecuted: false, first: () => { throw new Error('Referenced node is unexecuted: ' + name); } };
    const items = (Array.isArray(ran[name]) ? ran[name] : [ran[name]]).map((j) => ({ json: j }));
    return { isExecuted: true, first: () => items[0], last: () => items[items.length - 1], all: () => items };
  };
  const one = (body) => new Function('$', '$json', 'return (' + body + ');')($, json);
  const whole = /^=\{\{([\s\S]*)\}\}$/.exec(String(text));
  if (whole && !whole[1].includes('}}')) return one(whole[1]);
  return String(text).replace(/^=/, '').replace(/\{\{([\s\S]*?)\}\}/g, (m, body) => String(one(body)));
};

// ================================================================ issue 181: a hand-back claims its issue

const START = '2026-12-09T10:52:43.597Z';
const base = { config, config_sha: 'c'.repeat(64), started_at: START, replay: null, outcome_labels: {} };
const sha = (c) => c.repeat(40);
const HEAD = sha('a');
const MAIN = sha('b');
const repo = config.target.repository;
const states = config.linear.states;
// One of the loop's open pull requests, as `Read the open pull requests` passes it on, and its issue waiting in review.
const looked = [{ json: { none: false, known: true, count: 1, count_known: true, all: [], issues_query: { query: 'q', variables: {} },
  pr: { key: 'ROA-12', number: 12, url: 'https://github.com/' + repo + '/pull/12', head_ref: 'issue/ROA-12-read-the-forecast', head_sha: HEAD, draft: false } } }];
const ranForLook = (rows, notices = [{}]) => ({
  'Parse configuration': base,
  'Read the open pull requests': looked.map((i) => i.json),
  'Get each pull request': [{ statusCode: 200, body: { number: 12, state: 'open', mergeable: false, head: { sha: HEAD } } }],
  'Get the default branch head': { statusCode: 200, body: { object: { sha: MAIN } } },
  'Find their issues': { data: { issues: { nodes: [{ id: 'uuid-12', identifier: 'ROA-12', state: { id: states['In Review'], type: 'started' }, labels: { nodes: [], pageInfo: { hasNextPage: false } } }] } } },
  'Read earlier updates': rows,
  'Read the review rows': [{}],
  'Read the stop notices': notices,
});
const chooseHandBack = (rows, executionId) => attempt(() => run(code('Choose a hand-back'), ranForLook(rows), looked[0].json, { executionId })[0].json);
// The Run log as both executions read it: one row, of an update on other heads, so nothing has been handed back yet.
const ROWS = [{ id: 40, source: 'loop', issue_key: 'ROA-12', stage: 'update', outcome: 'updated', pr_number: 12, base_sha: sha('9'), merge_default_sha: sha('8') }];

const look1 = chooseHandBack(ROWS, 901);
const holder1 = 'e901-20261209T105243';
ok('a hand-back names the claim of its issue: the holder this execution takes its slot under, the issue, the stage hand_back and a live source',
  look1.hand_back !== null && same(look1.claim, { holder: holder1, issue_key: 'ROA-12', stage: 'hand_back', source: 'loop' }), shown(look1.claim));
const asked = attempt(() => run(code('Ask for a slot'), { 'Parse configuration': base, 'Pick one issue': { issue: { key: 'ROA-12' }, stage: 'update', replay: false } }, {}, { executionId: 901 })[0].json);
ok('the same holder as Ask for a slot makes, so that When the loop fails gives the claim back by the execution\'s number', asked.holder === holder1
  && !!look1.claim && look1.claim.holder === asked.holder, shown([asked.holder, look1.claim]));
ok('the control service takes the body of the claim as it is', attempt(() => same(controlCheck.parseTakeRequest(look1.claim), look1.claim)) === true,
  shown(attempt(() => controlCheck.parseTakeRequest(look1.claim))));
const nothing = attempt(() => run(code('Choose a hand-back'), { ...ranForLook(ROWS), 'Get each pull request': [{ statusCode: 200, body: { number: 12, state: 'open', mergeable: true, head: { sha: HEAD } } }] }, looked[0].json, { executionId: 901 })[0].json);
ok('a look that hands nothing back claims nothing', nothing.hand_back === null && nothing.stopped === null && nothing.claim === null, shown(nothing.claim));
// Three tries used up and no notice: the look writes the notice and the row of the stop, and claims the issue for that too.
const tries = [1, 2, 3].map((n) => ({ id: 40 + n, source: 'loop', issue_key: 'ROA-12', stage: 'update', outcome: 'handing_back', attempt: n, pr_number: 12, base_sha: HEAD, merge_default_sha: MAIN,
  hand_back_parts: '{"asked":["label","todo","comment"]}', execution_id: String(800 + n) }));
const stoppedLook = chooseHandBack(tries, 903);
ok('a look that notices a stopped hand-back claims the issue as well, since it writes a notice and a row',
  stoppedLook.stopped !== null && stoppedLook.hand_back === null && same(stoppedLook.claim, { holder: 'e903-20261209T105243', issue_key: 'ROA-12', stage: 'hand_back', source: 'loop' }), shown(stoppedLook.claim));

// ---------------------------------------------------------------- the wiring of the claim

// A look with nothing to claim weighs the reviews of persons (D-156), which go on to the ready issues when they have nothing to act on.
ok('the look goes on to the claim, and a look with nothing to claim goes on to the ready issues through the reviews', same(targets(F, 'Choose a hand-back'), ['Claim a hand-back?'])
  && cond('Claim a hand-back?') === '$json.claim !== null' && same(targets(F, 'Claim a hand-back?', 0), ['Claim the hand-back']) && same(targets(F, 'Claim a hand-back?', 1), ['Name the reviewers'])
  && same(targets(F, 'Act on a review?', 1), ['Find ready issues']),
  shown([targets(F, 'Choose a hand-back'), cond('Claim a hand-back?'), targets(F, 'Claim a hand-back?', 0), targets(F, 'Claim a hand-back?', 1)]));
ok('the claim is taken, the issue\'s rows read again and the claim checked, before anything of the hand-back', same(targets(F, 'Claim the hand-back'), ['Read the hand-back rows'])
  && same(targets(F, 'Read the hand-back rows'), ['Read the stop notices again']) && same(targets(F, 'Read the stop notices again'), ['Check the claim'])
  && same(targets(F, 'Check the claim'), ['Claimed?']) && cond('Claimed?') === '$json.claim_held === true'
  && same(targets(F, 'Claimed?', 0), ['Hand back?']) && same(sources(F, 'Hand back?'), [['Claimed?', 0]]),
  shown(['Claim the hand-back', 'Read the hand-back rows', 'Check the claim', 'Claimed?'].map((n) => [n, targets(F, n, 0), targets(F, n, 1)])));
ok('one without the claim gives back what it may hold, writes nothing and goes on to choose an issue', same(targets(F, 'Claimed?', 1), ['Give back the claim quietly'])
  && same(targets(F, 'Give back the claim quietly'), ['Find ready issues']));
ok('the claim is given back once the second row is written, and on the way from a look that turned out to have nothing to do',
  same(targets(F, 'Check what was written'), ['Give back the claim']) && same(targets(F, 'Give back the claim'), ['Find ready issues'])
  && same(targets(F, 'Stopped unnoticed?', 1), ['Give back the claim']), shown([targets(F, 'Check what was written'), targets(F, 'Stopped unnoticed?', 1)]));
const claimNode = params('Claim the hand-back');
ok('the claim posts the body the look made to the control service\'s take, once, and a failure stops nothing', claimNode.method === 'POST'
  && claimNode.url === '={{ $("Parse configuration").first().json.config.control.url }}/slots/take' && claimNode.jsonBody === '={{ JSON.stringify($json.claim) }}'
  && nodeOf('Claim the hand-back').executeOnce === true && nodeOf('Claim the hand-back').onError === 'continueRegularOutput'
  && !!claimNode.options && claimNode.options.response.response.fullResponse === true && claimNode.options.response.response.neverError === true, shown(claimNode));
for (const name of ['Give back the claim', 'Give back the claim quietly']) {
  const p = params(name);
  const body = attempt(() => JSON.parse(evaluate(p.jsonBody, { 'Choose a hand-back': look1 })));
  ok(name + ': gives back the claim by its holder, once, and a failure stops nothing', p.method === 'POST'
    && p.url === '={{ $("Parse configuration").first().json.config.control.url }}/slots/release' && same(body, { holder: holder1 })
    && nodeOf(name).executeOnce === true && nodeOf(name).onError === 'continueRegularOutput', shown([p, body]));
}
const reread = nodeOf('Read the hand-back rows');
const filters = ((reread.parameters || {}).filters?.conditions || []).map((c) => [c.keyName, c.condition, c.keyValue]);
ok('the rows read again are every row of the claimed issue in the Run log, once, and a table that cannot be read stops nothing',
  reread.type === 'n8n-nodes-base.dataTable' && reread.parameters.operation === 'get' && reread.parameters.dataTableId.value === 'p135MvJsoH33dj3t'
  && reread.parameters.returnAll === true && reread.executeOnce === true && reread.alwaysOutputData === true && reread.onError === 'continueRegularOutput'
  && same(filters, [['issue_key', 'eq', '={{ $("Choose a hand-back").first().json.claim.issue_key }}']]),
  shown(reread.parameters));

// ---------------------------------------------------------------- Check the claim

const taken = (claim, extra = {}) => ({ statusCode: 200, body: { taken: true, duplicate: false, ...claim, claimed: true, slot: false, since: START, expires_at: '2026-12-09T12:02:43.597Z', held: 1, limit: 2, ...extra } });
const check = (look, answer, rowsNow, rowsBefore = ROWS, noticesNow = [{}], noticesBefore = [{}], reviewsBefore = [{}]) => attempt(() => run(code('Check the claim'), { 'Choose a hand-back': look,
  'Read earlier updates': rowsBefore, 'Read the review rows': reviewsBefore, 'Read the stop notices': noticesBefore, 'Read the hand-back rows': rowsNow, 'Read the stop notices again': noticesNow,
  ...(answer === undefined ? {} : { 'Claim the hand-back': answer }) }, noticesNow)[0].json);
const held = check(look1, taken(look1.claim), ROWS);
ok('a claim the service took, with no row of the issue since the look, goes on with the hand-back the look chose', held.claim_held === true && same(held.hand_back, look1.hand_back)
  && held.stopped === null, shown(held));
ok('and with the stop the look found', check(stoppedLook, taken(stoppedLook.claim), tries, tries).claim_held === true && same(check(stoppedLook, taken(stoppedLook.claim), tries, tries).stopped, stoppedLook.stopped));

// A look that notices a stop writes the notice and then its row. When the Run log refuses the row, the notice is in the table
// and the rows are as they were, so the notices are read again as well, and a new notice of the pull request stands it down.
const stopNotice = (id, url = stoppedLook.stopped && stoppedLook.stopped.url) => ({ id, event: 'hand_back_stopped', text: 'The loop stopped handing back ROA-12 after 3 tries. Its pull request '
  + url + ' no longer merges with the default branch ' + String.fromCharCode(96) + 'main' + String.fromCharCode(96) + ', with ' + HEAD.slice(0, 12) + ' at the head of the branch and ' + MAIN.slice(0, 12) + ' at the head of the default branch.' });
const otherNotice = stopNotice(71, 'https://github.com/' + repo + '/pull/99');
ok('a stop whose notice another execution wrote since the look, and whose row the Run log refused, stands down',
  check(stoppedLook, taken(stoppedLook.claim), tries, tries, [otherNotice, stopNotice(72)], [otherNotice]).claim_held === false,
  shown(check(stoppedLook, taken(stoppedLook.claim), tries, tries, [otherNotice, stopNotice(72)], [otherNotice])));
ok('a new notice of another pull request does not stand a stop down', check(stoppedLook, taken(stoppedLook.claim), tries, tries, [{ ...otherNotice, id: 73 }], [{}]).claim_held === true);
ok('nor does a notice the look had read already', check(stoppedLook, taken(stoppedLook.claim), tries, tries, [stopNotice(72)], [stopNotice(72)]).claim_held === true);
ok('a stop whose notices cannot be read again stands down', check(stoppedLook, taken(stoppedLook.claim), tries, tries, [{ error: 'the table could not be read' }]).claim_held === false);
ok('a hand-back is not stood down by a notice, since it writes its row before anything else', check(look1, taken(look1.claim), ROWS, ROWS, [stopNotice(72)], [{}]).claim_held === true);
const rereadNotices = nodeOf('Read the stop notices again');
const noticeFilters = ((rereadNotices.parameters || {}).filters?.conditions || []).map((c) => [c.keyName, c.condition, c.keyValue]);
ok('the notices read again are the table Notices\' hand_back_stopped notices, once, and a table that cannot be read stops nothing',
  rereadNotices.type === 'n8n-nodes-base.dataTable' && rereadNotices.parameters.operation === 'get' && rereadNotices.parameters.dataTableId.value === 'FtO2rbB6bUeqEulD'
  && rereadNotices.parameters.returnAll === true && rereadNotices.executeOnce === true && rereadNotices.alwaysOutputData === true && rereadNotices.onError === 'continueRegularOutput'
  && same(noticeFilters, [['event', 'eq', 'hand_back_stopped']]), shown(rereadNotices.parameters));
ok('an empty read, which a table with no row of the issue gives as one empty item, is no new row', check(look1, taken(look1.claim), [{}], [{}]).claim_held === true);
for (const [label, answer] of [
  ['the issue claimed by another execution', { statusCode: 409, body: { error: 'another live execution holds this issue', code: 'issue_claimed', taken: false, held: 1, limit: 1 } }],
  ['as many claims as the service keeps', { statusCode: 409, body: { code: 'no_claim', taken: false } }],
  ['the loop stopped', { statusCode: 503, body: { error: 'the loop is stopped' } }],
  ['no answer', { error: { message: 'ECONNREFUSED' } }],
  ['a take for another holder', taken({ ...look1.claim, holder: 'e902-20261209T105243' })],
  ['a take for another issue', taken({ ...look1.claim, issue_key: 'ROA-13' })],
  ['a take of a slot and not a claim', taken({ ...look1.claim, stage: 'update' })],
  ['the node not run', undefined],
]) {
  ok('no claim, no hand-back: ' + label, check(look1, answer, ROWS).claim_held === false, shown(check(look1, answer, ROWS)));
}
const writtenSince = { id: 41, source: 'loop', issue_key: 'ROA-12', stage: 'update', outcome: 'handing_back', attempt: 1, pr_number: 12, base_sha: HEAD, merge_default_sha: MAIN, execution_id: '900' };
ok('a claim taken after another execution wrote a row of the issue stands down, since the look read the Run log before that row',
  check(look1, taken(look1.claim), [...ROWS, writtenSince]).claim_held === false);
// A person's review acts on the issue under the same claim (D-156), and its rows are read again with the others.
const reviewSince = { id: 42, source: 'loop', issue_key: 'ROA-12', stage: 'person_review', outcome: 'sending_back', pr_number: 12, execution_id: '903' };
ok('a row of a person\'s review of the issue written since the look stands the hand-back down', check(look1, taken(look1.claim), [...ROWS, reviewSince]).claim_held === false);
ok('but not one the look had read', check(look1, taken(look1.claim), [...ROWS, reviewSince], ROWS, [{}], [{}], [reviewSince]).claim_held === true);
ok('a row of another stage, such as the write that opened the pull request, stands nothing down', check(look1, taken(look1.claim), [...ROWS, { id: 43, source: 'loop', issue_key: 'ROA-12', stage: 'write', outcome: 'pull_request' }]).claim_held === true);
ok('without the look\'s rows of reviews nothing is handed back', check(look1, taken(look1.claim), ROWS, ROWS, [{}], [{}], [{ error: 'x' }]).claim_held === false);
ok('so does one whose second reading of the Run log failed', check(look1, taken(look1.claim), [{ error: 'the table could not be read' }]).claim_held === false);

// ---------------------------------------------------------------- two hand-backs at once, against the control service's own slots

const dir = mkdtempSync(path.join(tmpdir(), 'slot-claims-'));
try {
  const slots = new controlSlots.RunSlots(dir, 1, { now: () => new Date(START) });
  // Every slot is taken by a write of another issue, which keeps no hand-back waiting.
  slots.take({ holder: 'e800-20261209T100000', issue_key: 'ROA-30', stage: 'write', source: 'loop' });
  // A take the service could not make, such as one without a body, counts as no answer.
  const takeOf = (claim) => attempt(() => slots.take(claim));
  const answer = (a) => (a && typeof a === 'object' ? { statusCode: a.status, body: a.body } : {});
  // Two executions chose the same hand-back from the same reading of the Run log, and claim at once.
  const look2 = chooseHandBack(ROWS, 902);
  const first = check(look1, answer(takeOf(look1.claim)), ROWS);
  const second = check(look2, answer(takeOf(look2.claim)), ROWS);
  ok('two executions that chose the same hand-back from one reading: one claims it and goes on, the other stands down',
    first.claim_held === true && second.claim_held === false, shown([first.claim_held, second.claim_held]));
  // The first writes its row, then gives the claim back. A third execution that chose from the old reading claims after it.
  ok('the first gives its claim back', attempt(() => slots.release({ holder: look1.claim.holder }).body.released) === true);
  const look3 = chooseHandBack(ROWS, 904);
  const claim3 = takeOf(look3.claim);
  const third = check(look3, answer(claim3), [...ROWS, { ...writtenSince, execution_id: '901' }]);
  ok('one that chose from the reading before the first wrote its row gets the claim, then finds the row and stands down',
    claim3.status === 200 && third.claim_held === false, shown([claim3.status, third.claim_held]));
  ok('and a claim holds no run slot, so the write that holds the one slot is not held up and nothing more is taken', slots.view().body.held.filter((l) => l.slot !== false).length === 1);
  ok('the third gives back the claim it stood down with', attempt(() => slots.release({ holder: look3.claim.holder }).body.released) === true);
  // Two looks noticed the same stop from one reading. The first writes the notice, the Run log refuses its row, the execution
  // fails and When the loop fails gives its claim back by the execution's number. The second claims after it.
  const stop1 = chooseHandBack(tries, 905);
  const stop2 = chooseHandBack(tries, 906);
  const firstStop = check(stop1, answer(takeOf(stop1.claim)), tries, tries);
  ok('the first look at a stop claims it and goes on to write the notice', firstStop.claim_held === true, shown(firstStop));
  ok('its failed execution gives the claim back by its number', attempt(() => slots.release({ execution: 'e905' }).body.released) === true);
  const claimStop2 = takeOf(stop2.claim);
  const secondStop = check(stop2, answer(claimStop2), tries, tries, [stopNotice(80)], [{}]);
  ok('the second gets the claim, finds the notice the first wrote and stands down, so the notice is not written twice',
    claimStop2.status === 200 && secondStop.claim_held === false, shown([claimStop2.status, secondStop.claim_held]));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------- the paths of the graph

const g = graphOf(F);
const outsOf = (name) => (g.connections[name] ? g.connections[name].main.map((l) => (l || []).map((t) => t.node)) : []);
const reach = (starts, stop = () => false) => {
  const seen = new Set();
  const todo = [...starts];
  while (todo.length > 0) {
    const n = todo.pop();
    if (seen.has(n)) continue;
    seen.add(n);
    outsOf(n).forEach((list, output) => { if (!stop(n, output)) list.forEach((t) => todo.push(t)); });
  }
  return seen;
};
const into = new Set(Object.values(g.connections).flatMap((c) => c.main.flatMap((l) => (l || []).map((t) => t.node))));
const triggers = g.nodes.filter((n) => !n.type.includes('stickyNote') && !into.has(n.name)).map((n) => n.name);
// Every node that writes a hand-back's row or notice, or asks Linear for any part of it.
const HAND_BACK_WRITES = ['Note the hand-back', 'Write the hand-back', 'Hand back the issue', 'Comment on the hand-back', 'Note the stopped hand-back', 'Write the hand-back notice', 'Write what Linear did'];
const everywhere = reach(triggers);
ok('without the claim, a trigger reaches every write of a hand-back', HAND_BACK_WRITES.every((n) => everywhere.has(n)), shown(HAND_BACK_WRITES.filter((n) => !everywhere.has(n))));
const unclaimed = reach(triggers, (n, output) => n === 'Claimed?' && output === 0);
ok('no path from any trigger reaches a write of a hand-back, its row, its notice or a request to Linear, without the claim held', has('Claimed?')
  && HAND_BACK_WRITES.every((n) => !unclaimed.has(n)), shown(HAND_BACK_WRITES.filter((n) => unclaimed.has(n))));
ok('and Claimed? is reached only from the check of the claim, which is reached only from the claim', same(sources(F, 'Claimed?'), [['Check the claim', 0]])
  && same(sources(F, 'Check the claim'), [['Read the stop notices again', 0]]) && same(sources(F, 'Read the stop notices again'), [['Read the hand-back rows', 0]]) && same(sources(F, 'Read the hand-back rows'), [['Claim the hand-back', 0]])
  && same(sources(F, 'Claim the hand-back'), [['Claim a hand-back?', 0]]));
const CLAIM_RELEASES = ['Give back the claim', 'Give back the claim quietly'];
const afterClaim = reach(['Claim the hand-back'], (n) => CLAIM_RELEASES.includes(n));
const endsOf = (set, except) => [...set].filter((n) => !except.includes(n)).flatMap((n) => {
  const count = (g.node(n) || {}).type === 'n8n-nodes-base.if' ? 2 : 1;
  const outs = outsOf(n);
  return Array.from({ length: count }, (v, i) => i).filter((i) => !(outs[i] && outs[i].length > 0)).map((i) => n + ' ' + i);
});
ok('every path after the claim gives it back before an issue is chosen, and none ends without', CLAIM_RELEASES.every(has) && !afterClaim.has('Find ready issues')
  && !afterClaim.has('Ask for a slot') && endsOf(afterClaim, CLAIM_RELEASES).length === 0, shown([afterClaim.has('Find ready issues'), endsOf(afterClaim, CLAIM_RELEASES)]));

// ================================================================ issue 182: the limit counts the writes under way

const LIMIT = 3;
const limited = { ...base, config: { ...config, merge: { ...config.merge, open_pull_requests: LIMIT } } };
const issueNode = (key, n) => ({ id: 'uuid-' + key, identifier: key, number: n, title: 'Issue ' + n, description: 'x', url: 'https://linear.app/x/' + key, updatedAt: '2026-12-09T09:00:00.000Z',
  team: { id: config.linear.team_id }, labels: { nodes: [] }, inverseRelations: { nodes: [] } });
const linearAnswer = (ready) => ({ data: { busy: { nodes: [] }, ready: { nodes: ready }, outcome: { nodes: [] } } });
const openPr = (key, n) => ({ key, number: n, url: 'https://github.com/' + repo + '/pull/' + n, head_ref: 'issue/' + key, head_sha: HEAD, draft: false, default_sha: MAIN });
// Two of the loop's pull requests are open, one under the limit of three.
const lookAt = (count = 2, open = [openPr('ROA-30', 30), openPr('ROA-31', 31)]) => ({ known: true, detail: '', count, count_known: true, limit: LIMIT, at_limit: count >= LIMIT, default_sha: MAIN,
  pull_requests: open, not_known: [], hand_back: null, stopped: null, claim: null });
const leaseOf = (key, stage, source = 'loop', holder = 'e9-20261209T100000') => ({ holder, issue_key: key, claimed: source === 'loop', slot: stage !== 'hand_back', stage, source,
  since: '2026-12-09T10:00:00.000Z', expires_at: '2026-12-09T11:10:00.000Z' });
const slotsOf = (held, limit = 4) => ({ statusCode: 200, body: { limit, lease_minutes: 70, state: 'ok', held } });
const chooseIssue = (held, { b = limited, look = lookAt(), ready = [issueNode('ROA-11', 11), issueNode('ROA-12', 12)], limit = 4 } = {}) => attempt(() => run(code('Choose the issue'),
  { 'Parse configuration': b, 'Choose a hand-back': look, 'Find ready issues': linearAnswer(ready) }, slotsOf(held, limit)).map((i) => i.json));
const keyOf = (out) => (Array.isArray(out) && out.length === 1 ? out[0].issue.key : shown(out));

ok('under the limit with no slot held, a new issue is taken', keyOf(chooseIssue([])) === 'ROA-11');
ok('one under the limit, with one live execution holding a slot to write, no new issue is taken', same(chooseIssue([leaseOf('ROA-40', 'write')]), []), shown(chooseIssue([leaseOf('ROA-40', 'write')])));
ok('nor with one holding a slot to review a write, whose pull request is opened after the review', same(chooseIssue([leaseOf('ROA-41', 'review')]), []), shown(chooseIssue([leaseOf('ROA-41', 'review')])));
for (const [label, held] of [
  ['a plan, which opens no pull request', [leaseOf('ROA-40', 'plan')]],
  ['a replay of a write, which opens none', [leaseOf('ROA-40', 'write', 'replay')]],
  ['an update of an open pull request', [leaseOf('ROA-30', 'update')]],
  ['the review of an update, whose pull request is open and counted already', [leaseOf('ROA-30', 'review')]],
  ['a write whose pull request is open already, between its opening and the slot given back', [leaseOf('ROA-31', 'write')]],
  ['the claim of a hand-back', [leaseOf('ROA-30', 'hand_back')]],
]) {
  ok('one under the limit, with only ' + label + ' held, a new issue is still taken', keyOf(chooseIssue(held)) === 'ROA-11', shown(chooseIssue(held)));
}
ok('two under the limit, two writes under way make the limit', same(chooseIssue([leaseOf('ROA-40', 'write'), leaseOf('ROA-41', 'write', 'loop', 'e10-20261209T100000')], { look: lookAt(1, [openPr('ROA-30', 30)]) }), []));
ok('and one write under way leaves room for one more', keyOf(chooseIssue([leaseOf('ROA-40', 'write')], { look: lookAt(1, [openPr('ROA-30', 30)]) })) === 'ROA-11');
ok('at the limit through the writes under way, an issue whose pull request waits to be brought up to date is still taken',
  keyOf(chooseIssue([leaseOf('ROA-40', 'write')], { ready: [issueNode('ROA-11', 11), issueNode('ROA-30', 30)] })) === 'ROA-30');
ok('with no limit set, writes under way change nothing', keyOf(chooseIssue([leaseOf('ROA-40', 'write'), leaseOf('ROA-41', 'write', 'loop', 'e10-20261209T100000')],
  { b: { ...base, config: { ...config, merge: { ...config.merge, open_pull_requests: 0 } } }, look: { ...lookAt(5), limit: 0, at_limit: false } })) === 'ROA-11');
ok('a claim without a slot does not count as a slot taken: with one slot and a hand-back claimed, an issue is still taken',
  keyOf(chooseIssue([leaseOf('ROA-30', 'hand_back')], { limit: 1 })) === 'ROA-11', shown(chooseIssue([leaseOf('ROA-30', 'hand_back')], { limit: 1 })));
ok('and the issue a hand-back claims is passed over like any claimed issue', keyOf(chooseIssue([leaseOf('ROA-11', 'hand_back')])) === 'ROA-12');

end();
