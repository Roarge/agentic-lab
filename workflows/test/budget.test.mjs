// The loop's side of the budget: what is held under which ref, the body that starts a run, which line the ledger
// kept, what a reservation is settled with, and the one notice for a month that is spent.
import { cases as counter, codeNodes, run, targets, sources, conditionOf, graphOf } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const { ok, end } = counter();

const models = {
  'claude-haiku-5-5': { provider: 'anthropic', prices: { input: 1, output: 5 } },
  'claude-opus-5-5': { provider: 'anthropic', prices: { input: 5, output: 25 } },
  'hy4-flash': { provider: 'fireworks', prices: { input: 0.2, output: 0.8 } },
};
const config = {
  models,
  gate: { tries_without_answer: 12, classifier: { model: 'claude-haiku-5-5', max_output_tokens: 400 } },
  reviewer: { model: 'claude-opus-5-5', caps: { cost_usd: 1, requests: 120, max_in_flight: 4, wall_clock_s: 900, max_turns: 40 } },
  prompts: { gate_system: 'system', gate_task: 'task' },
};
const base = { config, started_at: '2026-12-04T10:52:43.597Z' };
const issue = { issue: { title: 'A title', text: 'Some text' } };
const pickWrite = (model) => ({ stage: 'write', ask_gate: true, model_id: model, provider: models[model].provider, issue: { key: 'ROA-5' }, replay: false, tests_sha: 'ab'.repeat(20),
  run_body: { model, effort: 'medium', caps: { cost_usd: 1, requests: 200, max_in_flight: 2, wall_clock_s: 1800, max_turns: 100 } } });
const planned = (pick) => run(code('Plan the spend'), { 'Parse configuration': base, 'Pick one issue': pick, 'Choose the issue': issue }, {}).map((i) => i.json);

// ---- what is held under which ref
let holds = planned(pickWrite('hy4-flash'));
let runHold = holds.find((h) => h.kind === 'run');
ok('the run has a hold of its own, at its cost cap and at its provider', runHold && runHold.usd === 1 && runHold.provider === 'fireworks' && runHold.parts.length === 1 && runHold.parts[0].what === 'run' && /^e501-20261204T105243-run$/.test(runHold.ref), JSON.stringify(holds.map((h) => [h.ref, h.usd])));
ok('the gate has a hold at its provider, and a live write holds no review, which runs in an execution of its own', holds.length === 2 && holds.some((h) => h.kind === 'requests' && h.provider === 'anthropic' && h.parts.map((x) => x.what).join() === 'gate'));
holds = planned(pickWrite('claude-haiku-5-5'));
runHold = holds.find((h) => h.kind === 'run');
ok('a run at the same provider as the gate is still held apart from it', holds.length === 2 && runHold.usd === 1 && holds.find((h) => h.kind === 'requests').parts.every((x) => x.what !== 'run'));
const replayHolds = planned({ ...pickWrite('hy4-flash'), replay: true, ask_gate: false });
const reviewHold = replayHolds.find((h) => h.parts.some((x) => x.what === 'review'));
ok('a replay holds the review as a run of its own, at the reviewer\'s cap and under a ref of its own', replayHolds.length === 2 && reviewHold && reviewHold.kind === 'run' && reviewHold.usd === 1 && reviewHold.provider === 'anthropic' && /^e501-20261204T105243-review$/.test(reviewHold.ref) && reviewHold.parts.length === 1, JSON.stringify(replayHolds.map((h) => [h.ref, h.kind, h.usd])));
const takeoverHolds = planned({ ...pickWrite('hy4-flash'), ask_gate: false, takeover: { row_id: 7 } });
ok('an execution that takes a review over holds the review alone', takeoverHolds.length === 1 && takeoverHolds[0].kind === 'run' && takeoverHolds[0].parts.map((x) => x.what).join() === 'review');
ok('every ref is one the ledger and the runner take', holds.every((h) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(h.ref)) && new Set(holds.map((h) => h.ref)).size === holds.length);
holds = planned({ ...pickWrite('hy4-flash'), stage: 'gate', model_id: 'claude-haiku-5-5' });
ok('a replay of the gate alone holds no run', holds.length === 1 && holds[0].kind === 'requests');

// ---- the body that starts the run
const made = { statusCode: 201, body: { workspace_id: 'w1', base_sha: 'ab'.repeat(20) } };
holds = planned(pickWrite('hy4-flash'));
let prep = run(code('Prepare run'), { 'Pick one issue': pickWrite('hy4-flash'), 'Plan the spend': holds }, made)[0].json;
ok('the start names the run\'s reservation and sends no cost cap', prep.ok === true && prep.start_body.reservation_ref === holds.find((h) => h.kind === 'run').ref && !('cost_usd' in prep.start_body.caps) && prep.start_body.caps.requests === 200 && prep.start_body.model === 'hy4-flash');
ok('the cap the hold was planned from is left as it was', pickWrite('hy4-flash').run_body.caps.cost_usd === 1);
prep = run(code('Prepare run'), { 'Pick one issue': pickWrite('hy4-flash'), 'Plan the spend': holds.filter((h) => h.kind !== 'run') }, made)[0].json;
ok('no reservation for the run: nothing is asked of the runner, and the workspace is still known so that it is removed', prep.ok === false && prep.cause === 'run_not_reserved' && prep.start_body === null && prep.workspace_id === 'w1');
prep = run(code('Prepare run'), { 'Pick one issue': pickWrite('hy4-flash'), 'Plan the spend': holds }, { statusCode: 500, body: { error: 'x' } })[0].json;
ok('a workspace that was not made', prep.ok === false && prep.cause === 'workspace_failed' && prep.workspace_id === '' && prep.start_body === null);

// ---- which line the ledger kept
const yes = (h) => ({ statusCode: 200, body: { allowed: true, ref: h.ref, provider: h.provider } });
const no = (h, line, free = 0.4) => ({ statusCode: 409, body: { allowed: false, line, ref: h.ref, provider: h.provider, ledger: { free_usd: free, month: { month: '2026-12' } } } });
const assess = (answers) => run(code('Assess the budget'), { 'Plan the spend': holds }, answers)[0].json;
let a = assess(holds.map(yes));
ok('every hold confirmed', a.ok === true && a.cause === '' && a.held.length === 2 && a.months.length === 0);
a = assess(holds.map((h) => (h.kind === 'run' ? no(h, 'month') : yes(h))));
ok('the month line refused the run: a cause of its own, with the month and the provider', a.ok === false && a.cause === 'budget_month' && a.months.length === 1 && a.months[0].provider === 'fireworks' && a.months[0].month === '2026-12' && a.detail.includes('free this month') && a.held.length === 1);
a = assess(holds.map((h) => (h.kind === 'run' ? no(h, 'total') : yes(h))));
ok('the total refused: the cause is the old one and no month is named', a.cause === 'budget_stop' && a.months.length === 0);
a = assess(holds.map((h) => (h.kind === 'run' ? no(h, 'month') : no(h, 'total'))));
ok('a total and a month refused together: the total names the cause, since it does not lift by itself', a.cause === 'budget_stop' && a.months.length === 1);
a = assess(holds.map((h) => (h.kind === 'run' ? { statusCode: 409, body: { allowed: false, ref: h.ref, provider: h.provider, ledger: { free_usd: 0 } } } : yes(h))));
ok('an older ledger that names no line counts as the total', a.cause === 'budget_stop');
a = assess(holds.map(() => ({ error: 'x' })));
ok('a ledger that does not answer', a.cause === 'budget_unavailable' && a.lost.length === 2);

// ---- what a reservation is settled with
const row = { gate_cost_usd: 0.0002, review_cost_usd: 0.09, cost_usd: 0.015, requests: 12, requests_unmetered: 0 };
const close = (start, budget = { held: holds, lost: [] }, r = row, more = {}) => run(code('Close the budget'), {
  'Assess the budget': budget, 'Build the record': { row: r },
  'Ask the classifier with the Anthropic key': { statusCode: 200 },
  ...(start ? { 'Start writer with the Fireworks key': start } : {}),
  ...more,
}, {}).map((i) => i.json);
const settled = (out, kind) => out.find((c) => c.ref === holds.find((h) => h.kind === kind).ref).usd;
let out = close({ statusCode: 202, body: { run_id: 'r1' } });
ok('a run that was metered settles its own hold at its cost, and the other hold at the gate', settled(out, 'run') === 0.015 && Math.abs(settled(out, 'requests') - 0.0002) < 1e-9);
// The review's run is settled from its own meter, as Assess the review read it (D-092).
const reviewOf = (review, start = { statusCode: 202, body: { run_id: 'r2' } }) => close(null, { held: [reviewHold], lost: [] }, row,
  { 'Assess the review': { review }, ...(start ? { 'Start the reviewer': start } : {}) })[0].usd;
ok('a review run that was metered settles its hold at its cost', reviewOf({ cost_usd: 0.42, requests: 9, requests_unmetered: 0 }) === 0.42);
ok('one with requests the proxy did not meter counts the whole hold', reviewOf({ cost_usd: 0.42, requests: 9, requests_unmetered: 1 }) === 1);
ok('one the runner refused to start spent nothing, and one never asked for spent nothing', reviewOf({}, { statusCode: 409, body: { code: 'review_head_moved' } }) === 0 && reviewOf({}, null) === 0);
for (const c of ['reservation_used', 'reservation_unknown', 'reservation_other_provider', 'reservation_closed', 'reservation_too_small', 'reservation_too_large']) {
  out = close({ statusCode: 409, body: { error: 'x', code: c } });
  ok('the runner refused the reservation (' + c + '): the run spent nothing', settled(out, 'run') === 0);
}
out = close({ statusCode: 503, body: { error: 'x', code: 'ledger_unavailable' } });
ok('the runner could not ask the ledger and started nothing: the run spent nothing', settled(out, 'run') === 0);
out = close({ statusCode: 503, body: { error: 'x' } });
ok('a 503 without the runner\'s own reason still counts the whole hold', settled(out, 'run') === 1);
out = close({ statusCode: 500, body: { error: 'x', code: 'something_else' } });
ok('a fault with a code that is not one of the runner\'s refusals counts the whole hold', settled(out, 'run') === 1);
out = close({ error: 'timeout' });
ok('a start that got no answer counts the whole hold', settled(out, 'run') === 1);
out = close({ statusCode: 202, body: { run_id: 'r1' } }, undefined, { ...row, requests_unmetered: 2 });
ok('a run with requests the proxy did not meter counts the whole hold', settled(out, 'run') === 1);

// ---- a run the runner would not start, or ended before its proxy was armed
let noted = run(code('Note the run'), {}, { statusCode: 409, body: { error: 'the reservation was not made for a run', code: 'reservation_not_for_a_run' } })[0].json;
ok('a refused start keeps the runner\'s reason', noted.started === false && noted.start_code === 'reservation_not_for_a_run' && noted.start_status === 409);
noted = run(code('Note the run'), {}, { statusCode: 400, body: { error: 'x', code: 'Not A Code <b>' } })[0].json;
ok('a reason that is not one of the runner\'s words is left out', noted.start_code === '');
const unarmed = { status: 'failed', cause: 'reservation_closed', error: 'the reservation is no longer held', cost_usd: '0', exit: null,
  usage: { state: 'unarmed', totals: { cost_usd: '0' }, requests: { forwarded: 0, in_flight: 0, upstream_failures: 0, unmetered_success_responses: 0, incomplete_streams: 0 } } };
const assessed = run(code('Assess run'), { 'Note the run': { started: true, run_id: 'r1' }, 'Pick one issue': pickWrite('hy4-flash'), 'Parse configuration': { config: { identity_terms: [] } } }, { statusCode: 200, body: unarmed })[0].json;
ok('a run that was never armed is a failed run with the runner\'s reason, no cost and nothing unmetered', assessed.cause === 'run_failed' && assessed.detail.startsWith('reservation_closed ') && assessed.metrics.cost_usd === 0 && assessed.metrics.requests === 0 && assessed.metrics.requests_unmetered === 0, JSON.stringify([assessed.cause, assessed.detail, assessed.metrics]));
out = close({ statusCode: 202, body: { run_id: 'r1' } }, undefined, { ...row, cost_usd: 0, requests: 0, requests_unmetered: 0 });
ok('and its hold is settled at nothing', settled(out, 'run') === 0);

// ---- one notice for a month that is spent
const months = [{ provider: 'fireworks', month: '2026-12', asked_usd: 1, free_usd: 0.4 }];
const describe = (budgetMonths, notices) => run(code('Describe the month'), { 'Assess the budget': { months: budgetMonths }, 'Pick one issue': pickWrite('hy4-flash') }, notices)[0].json;
let d = describe(months, [{}]);
ok('the first refusal of a month writes a notice a person can act on', d.event === 'month_budget_spent' && d.text.includes('for 2026-12 at fireworks ') && d.text.includes('USD 1 was asked') && d.text.includes('USD 0.4 is free this month') && d.workflow === 'Issue to pull request' && d.execution_id === '501' && d.sent === false && !('none' in d), d.text);
d = describe(months, [{ event: 'month_budget_spent', text: d.text }]);
ok('the next try in the same month says nothing', d.none === true && d.event === undefined);
d = describe(months, [{ event: 'month_budget_spent', text: 'The budget for 2026-11 at fireworks is spent to its stop line.' }, { event: 'month_budget_spent', text: 'The budget for 2026-12 at anthropic is spent to its stop line.' }]);
ok('another month or another provider does not count as told', d.event === 'month_budget_spent');
d = describe([...months, { provider: 'anthropic', month: '2026-12', asked_usd: 0.3, free_usd: 0.1 }], [{}]);
ok('two providers refused in one execution give one notice that names both', d.text.includes('at fireworks ') && d.text.includes('at anthropic ') && d.text.includes('fireworks or anthropic'));
d = describe([{ provider: 'fireworks', month: '', asked_usd: 1, free_usd: 'an unknown amount' }], [{ error: 'the table could not be read' }]);
ok('no month from the ledger and no table: the clock\'s month, and a notice all the same', d.event === 'month_budget_spent' && d.text.includes('for ' + new Date().toISOString().slice(0, 7) + ' at fireworks ') && d.text.includes('an unknown amount is free'));

// ---- a month refused at the hold for settling a merge, and a month already told of (D-146)

const F = 'issue-to-pull-request.js';
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const updatePick = { ...pickWrite('hy4-flash'), stage: 'update', pull_request: { number: 7 }, settle_values: {} };
const settlingHolds = run(code('Plan the settling spend'), { 'Parse configuration': base, 'Pick one issue': updatePick }, {}).map((i) => i.json);
const settleConfig = { ...config, prompts: { ...config.prompts, writer_settle_system: 'system', writer_settle_task: 'task' } };
const assessSettling = (answers) => run(code('Assess the settling budget'), { 'Parse configuration': { ...base, config: settleConfig }, 'Pick one issue': updatePick, 'Prepare run': { workspace_id: 'w1', merge: { conflicts: ['a.ts'], marker_size: 7 } },
  'Plan the settling spend': settlingHolds }, answers)[0].json;
let s = assessSettling(settlingHolds.map((h) => no(h, 'month', 0.2)));
ok('a month refused at the settling hold names the provider and the month, as before the gate', s.ok === false && s.cause === 'budget_month' && s.months.length === 1 && s.months[0].provider === 'fireworks'
  && s.months[0].month === '2026-12' && s.months[0].free_usd === 0.2, JSON.stringify(s.months));
ok('a total refused there names no month, and a held settling names none', assessSettling(settlingHolds.map((h) => no(h, 'total'))).months.length === 0 && assessSettling(settlingHolds.map(yes)).months.length === 0);
ok('the settling refusal goes to the month\'s notice and not straight to the record', same(targets(F, 'Settling budget held?', 1), ['Month spent?'])
  && same(sources(F, 'Month spent?').map((x) => x.join(' ')).sort(), ['Budget held? 1', 'Settling budget held? 1']), JSON.stringify(sources(F, 'Month spent?')));
const describeFrom = (ranNodes, notices = [{}]) => run(code('Describe the month'), { 'Pick one issue': pickWrite('hy4-flash'), ...ranNodes }, notices)[0].json;
d = describeFrom({ 'Assess the budget': { ok: true, months: [] }, 'Assess the settling budget': s });
ok('the notice of a settling refusal names its month and provider', d.event === 'month_budget_spent' && d.text.includes('for 2026-12 at fireworks ') && d.text.includes('USD 0.2 is free'), d.text);
d = describeFrom({ 'Assess the budget': { ok: false, cause: 'budget_month', months, held: [], lost: [] }, 'Assess the settling budget': { ok: true, months: [] } });
ok('a settling hold that was held leaves the refusal before the gate to name the month', d.event === 'month_budget_spent' && d.text.includes('for 2026-12 at fireworks ') && d.text.includes('USD 1 was asked'), d.text);
ok('the notice no longer says that each try writes a row', !/writes a row each time/.test(describe(months, [{}]).text));

// Once the month is told of, a live plan or write that the month's line refuses before the gate ends quietly: no row, no
// record and nothing in Linear. What it held at another provider is closed at nothing first.
const told = [{ event: 'month_budget_spent', text: describe(months, [{}]).text }];
const mainRefused = (extra = {}) => ({ ok: false, cause: 'budget_month', months, held: [], lost: [], ...extra });
const quietOf = (ranNodes) => describeFrom(ranNodes, told);
let q = quietOf({ 'Assess the budget': mainRefused() });
ok('a month already told of, refused before the gate in a live write, ends quietly', q.none === true && q.quiet === true, JSON.stringify(q));
ok('a planning the same', quietOf({ 'Assess the budget': mainRefused(), 'Pick one issue': { ...pickWrite('hy4-flash'), stage: 'plan' } }).quiet === true);
for (const [label, ranNodes] of [
  ['a replay, whose row its set waits for', { 'Assess the budget': mainRefused(), 'Pick one issue': { ...pickWrite('hy4-flash'), replay: true } }],
  ['a takeover, whose issue has to go back to Todo', { 'Assess the budget': mainRefused(), 'Pick one issue': { ...pickWrite('hy4-flash'), takeover: { row_id: 7 } } }],
  ['an update, whose rows the look at open pull requests reads', { 'Assess the budget': mainRefused(), 'Pick one issue': updatePick }],
  ['a refusal at the settling hold, which always writes its row', { 'Assess the budget': { ok: true, months: [] }, 'Assess the settling budget': s, 'Pick one issue': updatePick }],
  ['a total refused as well', { 'Assess the budget': mainRefused({ cause: 'budget_stop' }) }],
  ['a hold that may have been made', { 'Assess the budget': mainRefused({ lost: [holds[0]] }) }],
]) {
  q = quietOf(ranNodes);
  ok('no quiet end for ' + label, q.none === true && q.quiet === false, JSON.stringify(q));
}
ok('a month told of goes quiet or to the record, and a new one is written first', same(targets(F, 'New this month?', 1), ['Told already?']) && same(targets(F, 'Told already?', 0), ['Free the holds'])
  && same(targets(F, 'Told already?', 1), ['Build the record']) && same(targets(F, 'Free the holds', 0), ['Settle the freed holds']) && same(targets(F, 'Settle the freed holds', 0), ['Give back the slot of the freed holds']) && same(targets(F, 'Give back the slot of the freed holds', 0), ['Check the freed holds'])
  && same(targets(F, 'Check the freed holds', 0), ['Write the freed holds notice']) && same(targets(F, 'Write the freed holds notice', 0), [])
  && same(targets(F, 'New this month?', 0), ['Write the month notice']) && same(targets(F, 'Write the month notice', 0), ['Build the record']), JSON.stringify([targets(F, 'Told already?', 0), targets(F, 'Told already?', 1)]));
ok('the quiet end is decided on the notice', conditionOf(F, 'Told already?') === '$json.quiet === true');
const freed = run(code('Free the holds'), { 'Assess the budget': mainRefused({ held: [holds[0]] }) }, {}).map((i) => i.json);
ok('what was held at another provider is closed at nothing', freed.length === 1 && freed[0].ref === holds[0].ref && freed[0].usd === 0 && freed[0].provider === holds[0].provider
  && Object.keys(freed[0]).sort().join() === 'issue_key,model,provider,ref,source,usd', JSON.stringify(freed));
ok('nothing held, nothing to close', run(code('Free the holds'), { 'Assess the budget': mainRefused() }, {}).length === 0);
const freeing = graphOf(F).node('Settle the freed holds');
ok('the holds are settled at the ledger as every other, and a failure stops nothing', freeing.parameters.url === graphOf(F).node('Settle the budget').parameters.url
  && freeing.parameters.jsonBody === graphOf(F).node('Settle the budget').parameters.jsonBody && freeing.onError === 'continueRegularOutput');
// A hold that could not be closed at nothing leaves a notice with its ref, since the quiet end writes no row.
const twoFreed = [{ ...holds[0], usd: 0 }, { ...holds[1], usd: 0 }];
// The ledger's answers are read by name, since the release of the run slot comes between (D-152).
const checkFreed = (answers) => run(code('Check the freed holds'), { 'Free the holds': twoFreed, 'Settle the freed holds': answers, 'Pick one issue': pickWrite('hy4-flash') }, { statusCode: 200, body: { released: true } }, { executionId: 4400 }).map((i) => i.json);
const settledOf = (h) => ({ statusCode: 200, body: { settled: true, ref: h.ref, spent_usd: 0 } });
ok('holds that were closed leave nothing to say', checkFreed([settledOf(twoFreed[0]), settledOf(twoFreed[1])]).length === 0);
let notFreed = checkFreed([settledOf(twoFreed[0]), { statusCode: 503, body: {} }]);
ok('a hold that could not be closed leaves one notice that names its ref and how to settle it', notFreed.length === 1 && notFreed[0].event === 'holds_not_freed'
  && notFreed[0].text.includes(twoFreed[1].ref) && !notFreed[0].text.includes(twoFreed[0].ref) && notFreed[0].text.includes('status 503') && notFreed[0].text.includes('scripts/ledger.py')
  && notFreed[0].execution_id === '4400' && notFreed[0].workflow === 'Issue to pull request' && notFreed[0].sent === false && notFreed[0].seen === false, JSON.stringify(notFreed));
notFreed = checkFreed([{ error: 'timeout' }, { statusCode: 200, body: { settled: true, ref: 'another' } }]);
ok('and so do a close with no answer and one the ledger gave for another ref', notFreed.length === 1 && notFreed[0].text.includes(twoFreed[0].ref) && notFreed[0].text.includes(twoFreed[1].ref)
  && notFreed[0].text.includes('no answer'), JSON.stringify(notFreed));
const freedWrite = graphOf(F).node('Write the freed holds notice');
ok('the notice goes to the table of notices, and a write that fails stops nothing', freedWrite.parameters.operation === 'insert' && freedWrite.parameters.dataTableId.cachedResultName === 'Notices'
  && freedWrite.onError === 'continueRegularOutput');

// ---- a probe holds its cap first, starts under that hold and settles it
const probeCode = codeNodes('probe-a-writer.js');
const probeConfig = {
  models: { 'hy4-flash': { provider: 'fireworks', api_model: 'accounts/x/models/hy4-flash', upstream: 'https://api.fireworks.ai', auth_header: 'authorization', prices: { input: 0.2, output: 0.8 }, pseudonym: { name: 'A Name', email: 'a@contributors.invalid' } } },
  run: { allowed_betas: [], drop_system_blocks: [], effort: 'medium', max_output_tokens: 8000, disable_experimental_betas: true },
  probe: { caps: { cost_usd: 0.25, requests: 40, max_in_flight: 2, wall_clock_s: 600, max_turns: 20 } },
  prompts: { probe_task: 'Do it in {{max_turns}} turns.', writer_system: 'system' },
  runner: { url: 'http://runner-api:8090' }, control: { url: 'http://control-api:8091' },
  target: { repository: 'o/r', default_branch: 'main' }, change_limits: {}, identity_terms: [],
};
const probe = run(probeCode('Prepare probe'), { 'Receive request': { body: { model: 'hy4-flash' } } }, { value: JSON.stringify(probeConfig), inputs_sha256: 'abc' })[0].json;
ok('a probe asks for a hold of its cost cap, marked as a run\'s', probe.hold.kind === 'run' && probe.hold.usd === 0.25 && probe.hold.provider === 'fireworks' && probe.hold.source === 'probe' && /^p501-[0-9T]{15}-run$/.test(probe.hold.ref), JSON.stringify(probe.hold));
ok('its start names the hold and sends no cost cap', probe.start_body.reservation_ref === probe.hold.ref && !('cost_usd' in probe.start_body.caps) && probe.start_body.caps.requests === 40 && probe.start_body.model === 'accounts/x/models/hy4-flash' && probe.run_body === undefined);
// The probe sends its hold to the ledger as it is, and the ledger refuses a
// field it does not know and an issue key that is empty.
ok('the hold holds only what the ledger takes, and no empty issue key', Object.keys(probe.hold).every((k) => ['ref', 'provider', 'usd', 'model', 'source', 'kind'].includes(k)) && Object.values(probe.hold).every((v) => v !== ''));
const probeAssess = (answer) => run(probeCode('Assess the budget'), { 'Prepare probe': probe }, answer)[0].json;
let pa = probeAssess({ statusCode: 200, body: { allowed: true, ref: probe.hold.ref, provider: 'fireworks' } });
ok('probe: a confirmed hold', pa.ok === true && pa.cause === '' && pa.lost === false);
pa = probeAssess({ statusCode: 200, body: { allowed: true, ref: 'another', provider: 'fireworks' } });
ok('probe: a confirmation of another ref is not one, and may hide a hold', pa.ok === false && pa.cause === 'budget_unavailable' && pa.lost === true);
pa = probeAssess({ statusCode: 409, body: { allowed: false, line: 'month', ledger: { free_usd: 0.1 } } });
ok('probe: the month line refused', pa.cause === 'budget_month' && pa.lost === false && pa.detail.includes('0.1 free this month'));
pa = probeAssess({ statusCode: 409, body: { allowed: false, line: 'total', ledger: { free_usd: 0 } } });
ok('probe: the total refused', pa.cause === 'budget_stop' && pa.lost === false);
pa = probeAssess({ error: 'timeout' });
ok('probe: no answer from the ledger', pa.cause === 'budget_unavailable' && pa.lost === true);
const held = { ok: true, lost: false, cause: '' };
const probeRow = { cost_usd: 0.031, requests: 9, requests_unmetered: 0 };
const probeClose = (budget, start, r = probeRow, known = true) => run(probeCode('Close the budget'), {
  'Prepare probe': known ? probe : { known: false }, ...(budget ? { 'Assess the budget': budget } : {}), 'Build the record': { row: r },
  ...(start ? { 'Start writer with the Fireworks key': start } : {}),
}, {})[0].json;
// The probe's row records the skill set of its run the same way as the loop's (D-087).
const probeRecord = (skills) => JSON.parse(run(probeCode('Build the record'), { 'Prepare probe': probe, 'Get run': { statusCode: 200, body: { status: 'done', findings: [], summary_findings: [], result: {}, usage: {}, applied: true, head_sha: 'b'.repeat(40), ...(skills === undefined ? {} : { skills }) } } }, {})[0].json.row.harness);
ok('probe: the harness column holds the run\'s skill set', JSON.stringify(probeRecord({ tree: 'd'.repeat(40), names: ['tdd'] }).skills) === JSON.stringify({ tree: 'd'.repeat(40), names: ['tdd'] }));
ok('probe: null without one', probeRecord(undefined).skills === null);
ok('probe: a metered run settles at its cost', probeClose(held, { statusCode: 202, body: { run_id: 'r' } }).usd === 0.031);
ok('probe: unmetered requests count the whole hold', probeClose(held, { statusCode: 202, body: { run_id: 'r' } }, { ...probeRow, requests_unmetered: null }).usd === 0.25);
ok('probe: the runner refused the reservation, nothing was spent', probeClose(held, { statusCode: 409, body: { code: 'reservation_not_for_a_run' } }).usd === 0);
ok('probe: the runner could not ask the ledger, nothing was spent', probeClose(held, { statusCode: 503, body: { code: 'ledger_unavailable' } }).usd === 0);
ok('probe: a fault at the start without a reason counts the whole hold', probeClose(held, { statusCode: 500, body: {} }).usd === 0.25);
ok('probe: a start without an answer counts the whole hold', probeClose(held, { error: 'timeout' }).usd === 0.25);
ok('probe: a hold with no start at all is closed at nothing', probeClose(held, null).usd === 0 && probeClose(held, null).none === false);
ok('probe: a hold that may have been made is closed at nothing', probeClose({ ok: false, lost: true }, null).usd === 0 && probeClose({ ok: false, lost: true }, null).ref === probe.hold.ref);
ok('probe: what is settled names no issue', !('issue_key' in probeClose(held, null)));
ok('probe: a refused hold leaves nothing to close', probeClose({ ok: false, lost: false }, null).none === true);
ok('probe: an unknown model leaves nothing to close', probeClose(null, null, probeRow, false).none === true);
const probeLog = (closing, settle) => run(probeCode('Run log row'), {
  'Build the record': { row: { cost_usd: 0.031 } }, 'Prepare probe': probe, 'Assess the budget': held, 'Close the budget': closing, ...(settle ? { 'Settle the budget': settle } : {}),
}, {})[0].json;
const closing = { none: false, ref: probe.hold.ref, provider: 'fireworks', usd: 0.031 };
let pl = probeLog(closing, { statusCode: 200, body: { settled: true, ref: probe.hold.ref, spent_usd: 0.031, notice_crossed_now: true } });
ok('probe: the row says what was held and settled, and that a notice line was crossed', pl.budget_reserved_usd === 0.25 && pl.budget_settled_usd === 0.031 && pl.budget_notice === 'fireworks' && pl.budget_open === '');
pl = probeLog(closing, { statusCode: 503, body: {} });
ok('probe: a settle that failed leaves the ref in the row as open', pl.budget_settled_usd === null && pl.budget_open === probe.hold.ref + ' status 503');
pl = probeLog({ none: true }, null);
ok('probe: nothing to settle leaves nothing open', pl.budget_open === '' && pl.budget_settled_usd === null);

end();
