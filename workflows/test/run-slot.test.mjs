// The workflow's side of the run slots (D-152, GitHub issue 174). An execution of the loop takes a slot in the control
// service before it holds anything in the ledger, and a live execution claims its issue with it, so that executions that
// wait for their turn hold nothing and two that start together cannot take one issue. `Choose the issue` reads the slots
// first and passes over claimed issues. `Ask for a slot` says which slot an execution asks for, and `Assess the slot`
// reads the answer: a live execution with no slot ends without a row, a replay writes a row with the cause no_run_slot
// or slot_unavailable and holds nothing. The slot is given back at the end of the path of the record, after the
// workspace is removed, and on each quiet end after a take. `When the loop fails` gives back the slot of the execution it
// settles. The graph cases walk every path of the built graph.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { cases as counter, codeNodeMap, conditionOf, graphOf, paramsOf, run, sources, targets } from './lib.mjs';

const F = 'issue-to-pull-request.js';
const FAILS = 'when-the-loop-fails.js';
const { ok, end } = counter();
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = (v) => JSON.stringify(v);
const attempt = (fn) => { try { return fn(); } catch (e) { return 'threw: ' + e.message; } };
// A node that is not in the source fails its cases one by one, and not the whole file.
const nodes = codeNodeMap(F);
const failNodes = codeNodeMap(FAILS);
const code = (name) => { if (!nodes.has(name)) throw new Error('no Code node named ' + name); return nodes.get(name); };
const failCode = (name) => { if (!failNodes.has(name)) throw new Error('no Code node named ' + name); return failNodes.get(name); };
const has = (file, name) => !!graphOf(file).node(name);
const params = (file, name) => (has(file, name) ? paramsOf(file, name) : {});
const nodeOf = (file, name) => graphOf(file).node(name) || {};
const cond = (file, name) => (has(file, name) ? conditionOf(file, name) : null);

// An n8n expression evaluated as n8n does it.
const evaluate = (text, ran, json = {}, executionId = 3300) => {
  const $ = (name) => {
    if (!(name in ran)) return { isExecuted: false, first: () => { throw new Error('Referenced node is unexecuted: ' + name); } };
    const items = (Array.isArray(ran[name]) ? ran[name] : [ran[name]]).map((j) => ({ json: j }));
    return { isExecuted: true, first: () => items[0], last: () => items[items.length - 1], all: () => items };
  };
  const one = (body) => new Function('$', '$json', '$execution', 'return (' + body + ');')($, json, { id: executionId });
  const whole = /^=\{\{([\s\S]*)\}\}$/.exec(String(text));
  if (whole && !whole[1].includes('}}')) return one(whole[1]);
  return String(text).replace(/^=/, '').replace(/\{\{([\s\S]*?)\}\}/g, (m, body) => String(one(body)));
};

const START = '2026-12-09T10:52:43.597Z';
const HOLDER = 'e3300-20261209T105243';
const live = { config, config_sha: 'c'.repeat(64), started_at: START, replay: null, outcome_labels: {} };
const replayOf = (stage, set = false) => ({ ...live, replay: { issue_key: 'ROA-11', model: 'hy4-flash', effort: '', cost_cap_usd: 0, stage, set, expect: '' } });
const look = { known: true, at_limit: false, pull_requests: [] };

// ---------------------------------------------------------------- Choose the issue reads the slots first

const issueNode = (key, n) => ({ id: 'uuid-' + key, identifier: key, number: n, title: 'Issue ' + n, description: 'x', url: 'https://linear.app/x/' + key, updatedAt: '2026-12-09T09:00:00.000Z',
  team: { id: config.linear.team_id }, labels: { nodes: [] }, inverseRelations: { nodes: [] } });
const linearAnswer = (ready, busy = []) => ({ data: { busy: { nodes: busy }, ready: { nodes: ready }, outcome: { nodes: [] } } });
const lease = (key, claimed = true, holder = 'e9-20261209T100000') => ({ holder, issue_key: key, claimed, stage: claimed ? 'write' : 'write', source: claimed ? 'loop' : 'replay',
  since: '2026-12-09T10:00:00.000Z', expires_at: '2026-12-09T11:10:00.000Z' });
const slotsAnswer = (held, limit = 2, state = 'ok') => ({ statusCode: 200, body: { limit, lease_minutes: 70, state, held } });
const choose = (answer, slots, base = live) => attempt(() => run(code('Choose the issue'), { 'Parse configuration': base, 'Choose a hand-back': look, 'Find ready issues': answer }, slots).map((i) => i.json));
const keyOf = (out) => (Array.isArray(out) && out.length === 1 ? out[0].issue.key : shown(out));
const ready3 = [issueNode('ROA-11', 11), issueNode('ROA-12', 12), issueNode('ROA-13', 13)];

ok('the slots are read between the ready issues and the choice, once, from the control service', same(targets(F, 'Find ready issues'), ['Read the run slots'])
  && same(targets(F, 'Read the run slots'), ['Choose the issue']) && same(sources(F, 'Choose the issue'), [['Read the run slots', 0]])
  && params(F, 'Read the run slots').method === 'GET' && params(F, 'Read the run slots').url === '={{ $("Parse configuration").first().json.config.control.url }}/slots'
  && nodeOf(F, 'Read the run slots').executeOnce === true && nodeOf(F, 'Read the run slots').onError === 'continueRegularOutput'
  && !!params(F, 'Read the run slots').options && params(F, 'Read the run slots').options.response.response.fullResponse === true,
  shown([targets(F, 'Find ready issues'), params(F, 'Read the run slots')]));
ok('with every slot free the lowest ready issue is taken', keyOf(choose(linearAnswer(ready3), slotsAnswer([]))) === 'ROA-11');
ok('a ready issue that a slot claims is passed over for the next', keyOf(choose(linearAnswer(ready3), slotsAnswer([lease('ROA-11')]))) === 'ROA-12');
ok('a replay\'s slot claims nothing, so its issue is still taken', keyOf(choose(linearAnswer(ready3), slotsAnswer([lease('ROA-11', false)]))) === 'ROA-11');
ok('an issue In Progress that a slot claims is passed over, and the ready issues are looked at instead',
  keyOf(choose(linearAnswer(ready3, [issueNode('ROA-20', 20)]), slotsAnswer([lease('ROA-20')]))) === 'ROA-11'
  && choose(linearAnswer(ready3, [issueNode('ROA-20', 20)]), slotsAnswer([lease('ROA-20')]))[0].resume === false);
const resumed = choose(linearAnswer(ready3, [issueNode('ROA-20', 20), issueNode('ROA-21', 21)]), slotsAnswer([lease('ROA-20')]));
ok('an issue In Progress that no slot claims is still taken up, or stops the execution, as before (D-152, point 8)', keyOf(resumed) === 'ROA-21' && resumed[0].resume === true, shown(resumed));
ok('with every slot taken nothing is chosen', same(choose(linearAnswer(ready3), slotsAnswer([lease('ROA-20'), lease('ROA-21', false, 'e10-20261209T100000')])), []));
ok('nor while the slots are over the limit', same(choose(linearAnswer(ready3), slotsAnswer([lease('ROA-20')], 1)), []));
for (const [label, answer] of [
  ['an answer of 503', { statusCode: 503, body: { error: 'x' } }],
  ['no answer', { error: { message: 'ECONNREFUSED' } }],
  ['a file the service could not read', slotsAnswer([], 2, 'unreadable')],
  ['a file the service could not write', slotsAnswer([], 2, 'unwritable')],
  ['an answer with no list of leases', { statusCode: 200, body: { limit: 2, state: 'ok' } }],
  ['an answer with no limit', { statusCode: 200, body: { state: 'ok', held: [] } }],
  ['a lease that is not an object', slotsAnswer(['ROA-11'])],
]) {
  ok('slots that cannot be read take nothing: ' + label, same(choose(linearAnswer(ready3), answer), []), shown(choose(linearAnswer(ready3), answer)));
}
const parsed = attempt(() => run(code('Parse configuration'), {}, [{ value: JSON.stringify(config) }])[0].json);
ok('the issues In Progress are read more than the 16 slots and 16 claims of a hand-back there can be, so that one nothing claims is among them', String(parsed.find_ready && parsed.find_ready.query).includes(' busy: issues(first: 40, '),
  String(parsed.find_ready && parsed.find_ready.query).slice(0, 300));
ok('a replay takes its named issue whatever the slots say, and the take decides', keyOf(choose({ data: { issue: issueNode('ROA-11', 11) } }, { statusCode: 503 }, replayOf('write'))) === 'ROA-11'
  && keyOf(choose({ data: { issue: issueNode('ROA-11', 11) } }, slotsAnswer([lease('ROA-11')], 1), replayOf('write'))) === 'ROA-11');

// ---------------------------------------------------------------- Ask for a slot

const ask = (pick, base = live) => attempt(() => run(code('Ask for a slot'), { 'Parse configuration': base, 'Pick one issue': pick }, pick, { executionId: 3300 })[0].json);
const pickOf = (stage, extra = {}) => ({ issue: { key: 'ROA-11' }, stage, replay: false, control: config.control.url, ...extra });
for (const stage of ['plan', 'write', 'update']) {
  const a = ask(pickOf(stage));
  ok('a live ' + stage + ' takes a slot that claims its issue', a.need === true && same(a.take, { holder: HOLDER, issue_key: 'ROA-11', stage, source: 'loop' }) && a.holder === HOLDER, shown(a));
}
let a = ask(pickOf('write', { takeover: { row_id: 7 } }));
ok('a takeover of a handed-over review takes a slot for the review', a.need === true && same(a.take, { holder: HOLDER, issue_key: 'ROA-11', stage: 'review', source: 'loop' }), shown(a));
a = ask(pickOf('write', { replay: true }), replayOf('write'));
ok('a replay of a write takes a slot that claims nothing', a.need === true && same(a.take, { holder: HOLDER, issue_key: 'ROA-11', stage: 'write', source: 'replay' }), shown(a));
a = ask(pickOf('gate', { replay: true }), replayOf('gate'));
ok('a replay of the gate takes no slot', a.need === false && a.holder === HOLDER, shown(a));
ok('the holder is the execution and its start, as the ledger\'s refs begin', /^e[1-9][0-9]{0,19}-[0-9]{8}T[0-9]{6}$/.test(String(ask(pickOf('plan')).holder)));
{
  // The refs Plan the spend holds under start with the holder and a dash, so that a release by the execution's number finds both.
  const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
  const TAG = 'tests/ROA-11/v1';
  const issue = { id: 'uuid-ROA-11', key: 'ROA-11', title: 'Read the forecast', url: 'https://linear.app/x/ROA-11', text: '### 1. It works', labels: ['Feature'], updated_at: '2026-12-01T00:00:00Z' };
  const planned = { id: 1, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: 'ROA-11', tests_tag: TAG, head_sha: commitOf(TAG), run_id: 'r', started_at: '2026-12-04T08:00:00.000Z',
    plan: JSON.stringify({ criteria: [{ criterion: '1', tests: [{ file: 'test/acceptance/ROA-11/a.test.ts', name: 'works' }] }] }) };
  const pick = run(code('Pick one issue'), { 'Parse configuration': live, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': [planned] },
    { statusCode: 200, body: [{ ref: 'refs/tags/' + TAG, object: { sha: commitOf(TAG), type: 'commit' } }] })[0].json;
  const holds = run(code('Plan the spend'), { 'Parse configuration': live, 'Pick one issue': pick, 'Choose the issue': { issue } }, {}, { executionId: 3300 }).map((i) => i.json);
  const asked = ask(pick);
  ok('and every ref this execution holds under starts with its holder', holds.length > 0 && holds.every((h) => h.ref.startsWith(asked.holder + '-')), shown([asked.holder, holds.map((h) => h.ref)]));
}

// ---------------------------------------------------------------- Assess the slot

const asked = (stage = 'write', source = 'loop') => ({ need: true, holder: HOLDER, take: { holder: HOLDER, issue_key: 'ROA-11', stage, source } });
const assess = (answer, ask = asked()) => attempt(() => run(code('Assess the slot'), { 'Ask for a slot': ask, ...(answer === undefined ? {} : { 'Take a run slot': answer }) }, answer || ask)[0].json);
const takenAnswer = (extra = {}) => ({ statusCode: 200, body: { taken: true, duplicate: false, holder: HOLDER, issue_key: 'ROA-11', claimed: true, stage: 'write', source: 'loop',
  since: START, expires_at: '2026-12-09T12:02:43.597Z', held: 1, limit: 2, ...extra } });
let s = assess(takenAnswer());
ok('a slot that was taken lets the execution go on, and says how many are held', s.ok === true && s.cause === '' && s.run_slot === 'taken 1/2', shown(s));
s = assess(takenAnswer({ duplicate: true, held: 2 }));
ok('so does a take repeated by its holder', s.ok === true && s.run_slot === 'taken 2/2', shown(s));
s = assess(takenAnswer({ stage: 'write', source: 'replay', claimed: false }), asked('write', 'replay'));
ok('and a replay\'s slot', s.ok === true && s.run_slot === 'taken 1/2', shown(s));
for (const [label, extra] of [['another holder', { holder: 'e1-20261209T105243' }], ['another issue', { issue_key: 'ROA-12' }], ['another stage', { stage: 'plan' }], ['another source', { source: 'replay' }],
  ['taken false', { taken: false }]]) {
  s = assess(takenAnswer(extra));
  ok('a 200 that names ' + label + ' is no slot', s.ok === false && s.cause === 'slot_unavailable', shown(s));
}
s = assess({ statusCode: 409, body: { error: 'every run slot is taken', code: 'no_slot', taken: false, held: 2, limit: 2, next_free_at: '2026-12-09T11:30:00.000Z' } });
ok('every slot taken is no_run_slot, refused with the count', s.ok === false && s.cause === 'no_run_slot' && s.run_slot === 'refused 2/2' && s.detail.includes('no_slot'), shown(s));
s = assess({ statusCode: 409, body: { error: 'another live execution holds this issue', code: 'issue_claimed', taken: false, held: 1, limit: 2 } });
ok('an issue another live execution claims is no_run_slot too', s.ok === false && s.cause === 'no_run_slot' && s.run_slot === 'refused 1/2' && s.detail.includes('issue_claimed'), shown(s));
s = assess({ statusCode: 409, body: { error: 'x', code: 'holder_differs', taken: false } });
ok('a holder that holds another slot is slot_unavailable', s.ok === false && s.cause === 'slot_unavailable' && s.run_slot === 'refused', shown(s));
s = assess({ statusCode: 503, body: { error: 'the file of run slots could not be read', code: 'slots_unavailable', taken: false } });
ok('a file the service cannot read or write is slot_unavailable', s.ok === false && s.cause === 'slot_unavailable' && s.run_slot === 'refused' && s.detail.includes('503'), shown(s));
s = assess({ statusCode: 503, body: { error: 'the loop is stopped' } });
ok('and so is a stopped loop', s.ok === false && s.cause === 'slot_unavailable', shown(s));
s = assess({ error: { message: 'ECONNREFUSED' } });
ok('and no answer at all', s.ok === false && s.cause === 'slot_unavailable' && s.detail === 'no answer', shown(s));
s = assess(undefined, { need: false, holder: HOLDER, take: null });
ok('an execution that takes no slot goes on with none', s.ok === true && s.cause === '' && s.run_slot === 'none', shown(s));
s = assess(undefined);
ok('an execution that should have taken one and has no answer is slot_unavailable', s.ok === false && s.cause === 'slot_unavailable', shown(s));

// ---------------------------------------------------------------- the wiring of the take

ok('the slot is asked for after the pause of a provider, and before the takeover', same(targets(F, 'Provider paused?', 1), ['Ask for a slot'])
  && same(targets(F, 'Ask for a slot'), ['Take a slot?']) && same(targets(F, 'Take a slot?', 0), ['Take a run slot']) && same(targets(F, 'Take a slot?', 1), ['Assess the slot'])
  && same(targets(F, 'Take a run slot'), ['Assess the slot']) && same(targets(F, 'Assess the slot'), ['Slot held?']) && same(targets(F, 'Slot held?', 0), ['Go on with the issue'])
  && same(targets(F, 'Slot held?', 1), ['Replay without a slot?']) && same(targets(F, 'Replay without a slot?', 0), ['Build the record'])
  && same(targets(F, 'Replay without a slot?', 1), ['Give back the slot quietly']) && same(targets(F, 'Give back the slot quietly'), [])
  && same(sources(F, 'Go on with the issue'), [['Slot held?', 0]]),
  shown(['Provider paused?', 'Ask for a slot', 'Take a slot?', 'Assess the slot', 'Slot held?', 'Replay without a slot?'].map((n) => [n, targets(F, n, 0), targets(F, n, 1)])));
ok('the IF nodes decide what their names say', cond(F, 'Take a slot?') === '$json.need === true' && cond(F, 'Slot held?') === '$json.ok === true'
  && cond(F, 'Replay without a slot?') === '$("Pick one issue").first().json.replay === true',
  shown(['Take a slot?', 'Slot held?', 'Replay without a slot?'].map((n) => has(F, n) && cond(F, n))));
const take = params(F, 'Take a run slot');
ok('the take posts the body Ask for a slot made to the control service, and a failure stops nothing', take.method === 'POST' && take.url === '={{ $("Pick one issue").first().json.control }}/slots/take'
  && take.jsonBody === '={{ JSON.stringify($json.take) }}' && nodeOf(F, 'Take a run slot').onError === 'continueRegularOutput' && take.options.response.response.fullResponse === true
  && take.options.response.response.neverError === true, shown(take));
const RELEASES = ['Give back the slot', 'Give back the slot quietly', 'Give back the slot of the freed holds'];
for (const name of RELEASES) {
  const p = params(F, name);
  const body = attempt(() => JSON.parse(evaluate(p.jsonBody, { 'Ask for a slot': { holder: HOLDER } })));
  ok(name + ': gives back this execution\'s slot by its holder, once, and a failure stops nothing', p.method === 'POST' && p.url === '={{ $("Pick one issue").first().json.control }}/slots/release'
    && same(body, { holder: HOLDER }) && nodeOf(F, name).executeOnce === true && nodeOf(F, name).onError === 'continueRegularOutput', shown([p, body]));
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
ok('the triggers are the five of the loop', same([...triggers].sort(), ['Every five minutes', 'Replay request', 'Replay set', 'Run now', 'Stop or start the loop']), shown(triggers));
const GUARDED = ['Reserve the budget', 'Reserve the settling budget', 'Mark the review taken', 'Create workspace', 'Start writer with the Anthropic key',
  'Start writer with the Fireworks key', 'Start the reviewer'];
const everywhere = reach(triggers);
ok('without the check, a trigger reaches each guarded node', GUARDED.every((n) => everywhere.has(n)), shown(GUARDED.filter((n) => !everywhere.has(n))));
const unchecked = reach(triggers, (n, output) => n === 'Slot held?' && output === 0);
ok('no path from any trigger reaches a reservation, the mark of a review taken, a new workspace or the start of a run without a slot held', has(F, 'Slot held?') && GUARDED.every((n) => !unchecked.has(n)),
  shown(GUARDED.filter((n) => unchecked.has(n))));
ok('and none reaches the record without asking for a slot, so the holder is always known when it is given back', has(F, 'Ask for a slot')
  && !reach(triggers, (n) => n === 'Ask for a slot').has('Build the record') && !reach(triggers, (n) => n === 'Ask for a slot').has('Give back the slot quietly'));
// An end is an output that leads nowhere: the execution stops there. An IF node has two outputs and any other node one.
const ends = (set, except) => [...set].filter((n) => !except.includes(n)).flatMap((n) => {
  const count = (g.node(n) || {}).type === 'n8n-nodes-base.if' ? 2 : 1;
  const outs = outsOf(n);
  return Array.from({ length: count }, (v, i) => i).filter((i) => !(outs[i] && outs[i].length > 0)).map((i) => n + ' ' + i);
});
const fromRecord = reach(['Build the record'], (n) => n === 'Give back the slot');
ok('every path from the record passes Give back the slot before it ends', has(F, 'Give back the slot') && fromRecord.has('Give back the slot') && ends(fromRecord, ['Give back the slot']).length === 0,
  shown(ends(fromRecord, ['Give back the slot'])));
ok('which comes after the workspace is removed and before the report is checked', same(targets(F, 'Remove workspace'), ['Give back the slot']) && same(targets(F, 'Give back the slot'), ['Check the report'])
  && same(sources(F, 'Give back the slot'), [['Remove workspace', 0]]));
const afterTake = reach(['Assess the slot'], (n) => RELEASES.includes(n));
ok('every path after a take passes a release before it ends, the quiet ends included', RELEASES.every((n) => has(F, n)) && ends(afterTake, RELEASES).length === 0, shown(ends(afterTake, RELEASES)));
ok('the quiet ends are the live execution with no slot, the takeover that lost its mark and the end of a send-back', same(sources(F, 'Give back the slot quietly').sort(),
  [['Check the ended handover', 0], ['Replay without a slot?', 1], ['Review taken up?', 1]]), shown(sources(F, 'Give back the slot quietly')));
ok('and the end after freed holds, before they are freed, since an execution whose every hold was refused frees none', same(targets(F, 'Told already?', 0), ['Give back the slot of the freed holds'])
  && same(targets(F, 'Give back the slot of the freed holds'), ['Free the holds']) && same(targets(F, 'Settle the freed holds'), ['Check the freed holds']),
  shown([targets(F, 'Told already?', 0), targets(F, 'Give back the slot of the freed holds'), targets(F, 'Settle the freed holds')]));
const noneFreed = attempt(() => run(code('Free the holds'), { 'Assess the budget': { ok: false, cause: 'budget_month', quiet: true, held: [], lost: [] } }, [{}]).map((i) => i.json));
ok('an execution whose every hold was refused frees nothing, so nothing after Free the holds runs, and its slot was given back before',
  Array.isArray(noneFreed) && noneFreed.length === 0 && !afterTake.has('Free the holds') && reach(['Told already?']).has('Give back the slot of the freed holds')
  && !reach(['Told already?'], (n) => n === 'Give back the slot of the freed holds').has('Free the holds'), shown([noneFreed, afterTake.has('Free the holds')]));

// A node that gives no item ends the execution as surely as an output with nothing on it, and the graph cannot show it. So
// between a take and its release, no Code node may return an empty list at its top level, one that returns a list it maps
// is named here with the reason the list is never empty, and a table read or update always gives an item.
const NEVER_EMPTY = {
  'Plan the spend': 'a live execution holds the gate, a replay of a write its run, a replay of the gate its gate and a takeover its review',
  'Plan the settling spend': 'it always holds the settling run',
  'Close the budget': 'it gives { none: true } when there is nothing to close',
  'Check the row': 'it passes on what Write run log gave, an insert that always gives an item',
  'Check the notice': 'it passes on the one row of Note what Linear did, or the one row the look made for a stop',
};
// The claim of a hand-back is a take too (D-154), so the same holds between it and the release of the claim.
const CLAIM_RELEASES = ['Give back the claim', 'Give back the claim quietly'];
const afterClaim = reach(['Claim the hand-back'], (n) => CLAIM_RELEASES.includes(n));
const emptyEndsOf = (span, releases) => [...span].filter((n) => !releases.includes(n)).flatMap((n) => {
  const x = g.node(n);
  if (!x) return [n + ': no such node'];
  if (x.type === 'n8n-nodes-base.dataTable') return x.parameters.operation === 'insert' || x.alwaysOutputData === true ? [] : [n + ': a ' + x.parameters.operation + ' that may give no item'];
  if (x.type !== 'n8n-nodes-base.code') return [];
  const top = String(x.parameters.jsCode).split('\n').filter((l) => /^(if \(.*\) )?return\b/.test(l));
  if (top.some((l) => /return \[\]/.test(l))) return [n + ': returns an empty list'];
  if (top.some((l) => /^return\b(?!\s*\[)/.test(l)) && !NEVER_EMPTY[n]) return [n + ': returns a list it builds, which may be empty'];
  return [];
});
const emptyEnds = emptyEndsOf(afterTake, RELEASES);
ok('no node between a take and its release can end the execution by giving no item', emptyEnds.length === 0, shown(emptyEnds));
const claimEmptyEnds = emptyEndsOf(afterClaim, CLAIM_RELEASES);
ok('nor between the claim of a hand-back and its release, which spans every node of the hand-back', has(F, 'Claim the hand-back') && afterClaim.has('Write what Linear did')
  && afterClaim.has('Write the hand-back notice') && claimEmptyEnds.length === 0, shown([afterClaim.size, claimEmptyEnds]));
// The claim of a review is a take as well (D-156), and its span holds the merge and the send-back of the Person path.
const REVIEW_RELEASES = ['Give back the review claim', 'Give back the review claim quietly'];
const afterReviewClaim = reach(['Claim the review'], (n) => REVIEW_RELEASES.includes(n));
const reviewEmptyEnds = emptyEndsOf(afterReviewClaim, REVIEW_RELEASES);
ok('nor between the claim of a review and its release, which spans the merge and the send-back', has(F, 'Claim the review') && afterReviewClaim.has('Merge the pull request')
  && afterReviewClaim.has('Write what the send-back did') && reviewEmptyEnds.length === 0, shown([afterReviewClaim.size, reviewEmptyEnds]));
const close = attempt(() => run(code('Close the budget'), { 'Build the record': { row: {} } }, [{}]).map((i) => i.json));
ok('Close the budget gives an item when there is nothing to close', Array.isArray(close) && close.length === 1 && close[0].none === true, shown(close));
const spendConfig = { models: { 'claude-haiku-5-5': { provider: 'anthropic', prices: { input: 1, output: 5 } }, 'claude-opus-5-5': { provider: 'anthropic', prices: { input: 5, output: 25 } },
  'hy4-flash': { provider: 'fireworks', prices: { input: 0.2, output: 0.8 } } },
  gate: { tries_without_answer: 12, classifier: { model: 'claude-haiku-5-5', max_output_tokens: 400 } }, reviewer: { model: 'claude-opus-5-5', caps: { cost_usd: 1 } },
  prompts: { gate_system: 'system', gate_task: 'task' } };
const spendPick = { stage: 'write', ask_gate: true, model_id: 'hy4-flash', issue: { key: 'ROA-5' }, replay: false, run_body: { caps: { cost_usd: 1 } } };
const spendOf = (pick) => attempt(() => run(code('Plan the spend'), { 'Parse configuration': { config: spendConfig, started_at: START }, 'Pick one issue': pick, 'Choose the issue': { issue: { title: 't', text: 'x' } } }, [{}], { executionId: 3300 }).map((i) => i.json));
const kinds = [['a live plan', { ...spendPick, stage: 'plan', no_criteria: true }], ['a live update', { ...spendPick, stage: 'update' }], ['a replay of a write', { ...spendPick, replay: true, ask_gate: false }],
  ['a replay of the gate', { ...spendPick, stage: 'gate', model_id: 'claude-haiku-5-5', replay: true }], ['a takeover', { ...spendPick, ask_gate: false, takeover: { row_id: 7 } }]];
ok('Plan the spend holds something for every kind of execution that takes a slot', kinds.every(([, pick]) => Array.isArray(spendOf(pick)) && spendOf(pick).length >= 1),
  shown(kinds.map(([what, pick]) => [what, spendOf(pick)])));
ok('a takeover goes on only when its mark stood', same(targets(F, 'Check the takeover'), ['Review taken up?']) && same(targets(F, 'Review taken up?', 0), ['Agreed and under the cap?'])
  && cond(F, 'Review taken up?') === '$json.taken_up === true');

// ---------------------------------------------------------------- the quiet ends give an item to the release

const takenPick = { issue: { key: 'ROA-16' }, stage: 'write', replay: false, takeover: { row_id: 7 }, tests_not_agreed: false, attempts_used: false };
const checked = (by, executionId) => attempt(() => run(code('Check the takeover'), { 'Pick one issue': takenPick }, { id: 7, outcome: 'reviewing', taken_by: by }, { executionId }).map((i) => i.json));
let t = checked('600', 600);
ok('a takeover whose mark stood goes on with the issue as it was picked', t.length === 1 && t[0].taken_up === true && t[0].takeover.row_id === 7 && t[0].tests_not_agreed === false, shown(t));
t = checked('600', 601);
ok('one that lost its mark goes on to give its slot back, and to nothing else', t.length === 1 && t[0].taken_up === false, shown(t));
const ended = attempt(() => run(code('Check the ended handover'), { 'Pick one issue': takenPick, 'Check the send-back': { outcome: 'review_due', tries: 1, send_back: '{"tries":1,"commented":true}' } },
  { id: 7, outcome: 'review_due', send_back: '{"tries":1,"commented":true}' }).map((i) => i.json));
ok('the end of a send-back gives one item on, so that the slot is given back', Array.isArray(ended) && ended.length === 1, shown(ended));
const freedHolds = [{ ref: HOLDER + '-anthropic', provider: 'anthropic', usd: 0, model: 'm', issue_key: 'ROA-11', source: 'loop' }];
const freedCheck = attempt(() => run(code('Check the freed holds'), { 'Free the holds': freedHolds, 'Settle the freed holds': [{ statusCode: 503, body: {} }], 'Pick one issue': pickOf('write') },
  [{ statusCode: 200, body: { released: true } }], { executionId: 3300 }).map((i) => i.json));
ok('the check of the freed holds reads what the ledger answered, by name', Array.isArray(freedCheck) && freedCheck.length === 1 && freedCheck[0].event === 'holds_not_freed', shown(freedCheck));

// ---------------------------------------------------------------- a replay with no slot holds nothing and is not an attempt

const replayPick = { issue: { id: 'uuid-ROA-11', key: 'ROA-11', url: 'https://linear.app/x/ROA-11' }, stage: 'write', replay: true, ask_gate: false, model_id: 'hy4-flash', pseudonym: 'A Name', effort: 'medium',
  provider: 'fireworks', branch: 'issue/ROA-11', tests_tag: 'tests/ROA-11/v1', tests_sha: 'a'.repeat(40), attempt: 1, control: config.control.url, runner: config.runner.url };
const refused = { ok: false, cause: 'no_run_slot', detail: 'no_slot: every run slot was taken', run_slot: 'refused 1/1' };
const recordOf = (base, pick, slot) => attempt(() => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': pick, ...(slot ? { 'Assess the slot': slot } : {}) }, {}, { executionId: 3300 })[0].json);
const rec = recordOf(replayOf('write', true), replayPick, refused);
ok('a replay with no slot ends as failed with the cause no_run_slot, and says nothing in Linear', rec.outcome === 'failed' && rec.cause === 'no_run_slot' && rec.report === null
  && rec.row && rec.row.source === 'replay' && rec.row.detail.includes('no_slot'), shown(rec).slice(0, 400));
ok('its row says the slot was refused, and that no run and no workspace were made', rec.row && rec.row.run_slot === 'refused 1/1' && rec.row.run_id === '' && rec.row.workspace_id === ''
  && rec.row.cost_usd === null && rec.row.review_outcome === '', shown(rec.row).slice(0, 400));
const unavailable = recordOf(replayOf('write', true), replayPick, { ok: false, cause: 'slot_unavailable', detail: 'status 503', run_slot: 'refused' });
ok('a control service that does not answer gives slot_unavailable', unavailable.cause === 'slot_unavailable' && unavailable.row.run_slot === 'refused' && unavailable.report === null);
const closed = attempt(() => run(code('Close the budget'), { 'Build the record': rec }, {}).map((i) => i.json));
ok('it holds nothing, so nothing is settled', same(closed, [{ none: true }]), shown(closed));
const logged = attempt(() => run(code('Run log row'), { 'Build the record': rec, 'Read the settles': { any: false, settled_usd: 0, notice: '', open: '' } }, {})[0].json);
ok('and its row records nothing held and nothing open', logged.budget_reserved_usd === null && logged.budget_settled_usd === null && logged.budget_open === '' && logged.run_slot === 'refused 1/1', shown(logged).slice(0, 300));
const setCondition = cond(F, 'From a replay set?');
for (const cause of ['no_run_slot', 'slot_unavailable']) {
  const r = attempt(() => evaluate('={{ ' + setCondition + ' }}', { 'Parse configuration': replayOf('write', true), 'Build the record': { ...rec, cause } }));
  ok('a row of a replay set with ' + cause + ' is left without an outcome, as for a refused budget', r === false, shown(r));
}
ok('while a row of the set that ran writes its result', attempt(() => evaluate('={{ ' + setCondition + ' }}', { 'Parse configuration': replayOf('write', true), 'Build the record': { ...rec, cause: 'check_failed' } })) === true);
{
  // A later live execution of the same issue counts its attempts from the live rows alone.
  const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
  const TAG = 'tests/ROA-11/v1';
  const issue = { id: 'uuid-ROA-11', key: 'ROA-11', title: 'Read the forecast', url: 'https://linear.app/x/ROA-11', text: '### 1. It works', labels: ['Feature'], updated_at: '2026-12-01T00:00:00Z' };
  const planned = { id: 1, source: 'loop', stage: 'plan', outcome: 'planned', cause: '', issue_key: 'ROA-11', tests_tag: TAG, head_sha: commitOf(TAG), run_id: 'r', started_at: '2026-12-04T08:00:00.000Z',
    plan: JSON.stringify({ criteria: [{ criterion: '1', tests: [{ file: 'test/acceptance/ROA-11/a.test.ts', name: 'works' }] }] }) };
  const noSlot = { ...rec.row, id: 2, tests_tag: TAG, base_sha: commitOf(TAG), started_at: '2026-12-09T10:00:00.000Z' };
  const later = run(code('Pick one issue'), { 'Parse configuration': live, 'Choose the issue': { issue, pull_request: null }, 'Read the planned tests': [planned, noSlot] },
    { statusCode: 200, body: [{ ref: 'refs/tags/' + TAG, object: { sha: commitOf(TAG), type: 'commit' } }] })[0].json;
  ok('a row of no_run_slot is not an attempt', later.attempt === 1 && later.attempt_counted === 1, shown([later.attempt, later.attempt_counted]));
}
const taken = recordOf(live, { ...replayPick, replay: false, may_return: false, attempts_max: 3 }, { ok: true, cause: '', detail: '', run_slot: 'taken 1/1' });
ok('a live row says the slot it held', taken.row && taken.row.run_slot === 'taken 1/1', shown(taken.row && taken.row.run_slot));
const gateOnly = recordOf(replayOf('gate'), { ...replayPick, stage: 'gate' }, { ok: true, cause: '', detail: '', run_slot: 'none' });
ok('and a replay of the gate that took none says none', gateOnly.row && gateOnly.row.run_slot === 'none' && gateOnly.cause !== 'no_run_slot', shown(gateOnly.row && gateOnly.row.run_slot));

// ---------------------------------------------------------------- When the loop fails gives back the slot

ok('the failure workflow gives back the slot after its notice, whichever way it went', same(targets(FAILS, 'Write the notice'), ['Give back the slot?'])
  && same(targets(FAILS, 'Give back the slot?', 0), ['Give back the run slot']) && same(targets(FAILS, 'Give back the slot?', 1), [])
  && same(sources(FAILS, 'Write the notice'), [['Compose the notice', 0]]), shown([targets(FAILS, 'Write the notice'), has(FAILS, 'Give back the slot?') && targets(FAILS, 'Give back the slot?', 0)]));
ok('a notice the table Notices does not take still goes on to the release, as every other write of the failure workflow does', has(FAILS, 'Write the notice')
  && nodeOf(FAILS, 'Write the notice').onError === 'continueRegularOutput', shown(has(FAILS, 'Write the notice') && nodeOf(FAILS, 'Write the notice').onError));
const lookOf = (execution, why = '') => ({ look: why === '', why, execution, control: config.control.url, runner: config.runner.url, linear: null });
const giveBack = (l) => attempt(() => evaluate('={{ ' + cond(FAILS, 'Give back the slot?') + ' }}', { 'Plan the look': l }));
ok('an execution of the loop gets its slot back, even when it held nothing', giveBack(lookOf('e645')) === true);
ok('a probe, another workflow and one without a configuration do not', giveBack(lookOf('p12')) === false && giveBack(lookOf('', 'other_workflow')) === false
  && giveBack(lookOf('', 'no_configuration')) === false && giveBack(lookOf('', 'no_execution')) === false);
const release = params(FAILS, 'Give back the run slot');
const releaseBody = attempt(() => JSON.parse(evaluate(release.jsonBody, { 'Plan the look': lookOf('e645') })));
ok('it gives back every slot of the execution by its number, once, and a failure stops nothing', release.method === 'POST'
  && attempt(() => evaluate(release.url, { 'Plan the look': lookOf('e645') })) === config.control.url + '/slots/release' && same(releaseBody, { execution: 'e645' })
  && nodeOf(FAILS, 'Give back the run slot').executeOnce === true && nodeOf(FAILS, 'Give back the run slot').onError === 'continueRegularOutput', shown([release, releaseBody]));
ok('the failure workflow\'s look is unchanged', typeof failCode('Plan the look') === 'string');

end();
