// A provider that stops answering (GitHub issue 50, D-146). A run whose model's provider gave no answer ends with a cause
// of its own and sends its issue back to Todo with its label, and the first two such rows of a set of agreed tests do not
// count against attempts.max. Every row names the provider that left the execution without an answer and the providers
// that answered. Before an issue is taken, the loop reads the recent rows, and after a configured number of executions in
// a row without an answer from a provider this execution would ask, it pauses for a configured time: it writes one notice
// for the whole run of tries, takes nothing and writes no row. Once the provider answers again a second notice says so.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, run, paramsOf, edge, targets, sources, conditionOf, graphOf } from './lib.mjs';

const F = 'issue-to-pull-request.js';
const code = codeNodes(F);
const { ok, end } = counter();
const attempt = (fn) => { try { return fn(); } catch (e) { return 'threw: ' + e.message; } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = (v) => JSON.stringify(v);

const generated = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const config = { ...generated, provider_pause: generated.provider_pause || { after_executions: 3, minutes: 30 } };
const RUNBOOK = readFileSync(new URL('../../docs/runbook.md', import.meta.url), 'utf8');
const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-09T10:00:00.000Z', replay: null };
const states = config.linear.states;
const sha = (c) => c.repeat(40);
const commitOf = (tag) => createHash('sha1').update(tag).digest('hex');
const plain = (text) => typeof text === 'string' && text.length > 0 && !/[—;]/.test(text)
  && !/\b(evaluation|calibration|canary|replay|demo|benchmark|measur\w*|the owner|agentic-lab)\b/i.test(text);

// ---------------------------------------------------------------- the configuration

ok('the configuration pauses after 3 executions in a row for 30 minutes', same(generated.provider_pause, { after_executions: 3, minutes: 30 }), shown(generated.provider_pause));

// ---------------------------------------------------------------- where the pause sits

// It comes after an issue is picked and before a takeover marks its row reviewing, so a paused execution holds nothing,
// marks nothing, asks no router and writes no row.
ok('Pick one issue leads to the read of the recent rows alone', same(targets(F, 'Pick one issue', 0), ['Read the recent rows']), shown(targets(F, 'Pick one issue', 0)));
ok('the rows, then the notices, then the weighing', same(targets(F, 'Read the recent rows', 0), ['Read the provider notices'])
  && same(targets(F, 'Read the provider notices', 0), ['Weigh the providers']) && same(targets(F, 'Weigh the providers', 0), ['Provider notice?']));
ok('a notice is noted and written, and either way the pause is decided', same(targets(F, 'Provider notice?', 0), ['Note the provider notices']) && same(targets(F, 'Provider notice?', 1), ['Provider paused?'])
  && same(targets(F, 'Note the provider notices', 0), ['Write the provider notice']) && same(targets(F, 'Write the provider notice', 0), ['Provider paused?']));
// One that is not asks for a run slot first, and goes on with the issue once it holds one (D-152).
ok('a paused execution ends there, and one that is not goes on with the issue to the takeover', same(targets(F, 'Provider paused?', 0), []) && same(targets(F, 'Provider paused?', 1), ['Ask for a slot'])
  && same(targets(F, 'Slot held?', 0), ['Go on with the issue']) && same(targets(F, 'Go on with the issue', 0), ['Take over a review?']), shown([targets(F, 'Provider paused?', 0), targets(F, 'Provider paused?', 1)]));
ok('the takeover is reached from the end of the pause alone', same(sources(F, 'Take over a review?'), [['Go on with the issue', 0]]), shown(sources(F, 'Take over a review?')));
ok('the pause is decided on the weighing', conditionOf(F, 'Provider paused?') === '$("Weigh the providers").first().json.paused === true' && conditionOf(F, 'Provider notice?') === '$json.notices.length > 0');
for (const name of ['Mark the review taken', 'Plan the spend', 'Build the record', 'Ask the router?', 'Agreed and under the cap?']) {
  ok('a paused execution has no edge to ' + name, !edge(F, 'Provider paused?', 0, name));
}
const recent = graphOf(F).node('Read the recent rows');
const filters = recent.parameters.filters.conditions;
ok('the recent rows are read once, from the Run log, from the last 24 hours, and a read that fails stops the execution', recent.executeOnce === true && recent.alwaysOutputData === true && recent.onError === undefined
  && recent.parameters.dataTableId.cachedResultName === 'Run log' && recent.parameters.returnAll === true && filters.length === 1 && filters[0].keyName === 'started_at' && filters[0].condition === 'gte'
  && /86400000/.test(filters[0].keyValue), shown(recent.parameters));
const notices = graphOf(F).node('Read the provider notices');
ok('the provider notices are read once, and a table that cannot be read does not stop the execution', notices.executeOnce === true && notices.alwaysOutputData === true && notices.onError === 'continueRegularOutput'
  && notices.parameters.dataTableId.cachedResultName === 'Notices' && notices.parameters.matchType === 'anyCondition'
  && same(notices.parameters.filters.conditions.map((c) => [c.keyName, c.condition, c.keyValue]), [['event', 'eq', 'provider_paused'], ['event', 'eq', 'provider_back']]));
const write = graphOf(F).node('Write the provider notice');
ok('a notice that cannot be written does not stop the execution', write.onError === 'continueRegularOutput' && write.parameters.operation === 'insert' && write.parameters.dataTableId.cachedResultName === 'Notices'
  && write.parameters.columns.mappingMode === 'autoMapInputData');
ok('the pause has a lane of its own', graphOf(F).nodes.some((n) => n.name === 'Note: Provider pause'));

// ---------------------------------------------------------------- the weighing

const MIN = 60000;
const ago = (minutes) => new Date(Date.now() - minutes * MIN).toISOString();
// A row of the Run log as the weighing reads it, made `minutes` before now.
const rowOf = (id, away, answered, minutes = 5, extra = {}) => ({ id, source: 'loop', issue_key: 'ROA-11', provider_away: away, providers_answered: answered, started_at: ago(minutes + 2), finished_at: ago(minutes), ...extra });
const live = { issue: { key: 'ROA-11' }, stage: 'write', ask_gate: true, model_id: 'claude-haiku-5-5', provider: 'anthropic', replay: false, no_criteria: false, attempts_used: false, tests_not_agreed: false };
const weigh = (rows, { pick = live, told = [{}], cfg = config } = {}) => run(code('Weigh the providers'), {
  'Parse configuration': { ...base, config: cfg }, 'Pick one issue': pick, 'Read the recent rows': rows.length > 0 ? rows : [{}], 'Read the provider notices': told,
}, {}, { executionId: 4200 })[0].json;
const away3 = [rowOf(101, 'anthropic', '', 20), rowOf(102, 'anthropic', '', 15), rowOf(103, 'anthropic', '', 10)];

let w = weigh(away3.slice(1));
ok('two executions in a row without an answer do not pause', w.paused === false && w.notices.length === 0, shown(w));
w = weigh(away3);
ok('three pause, until 30 minutes after the last of them', w.paused === true && w.provider === 'anthropic' && Math.abs(Date.parse(w.until) - (Date.parse(away3[2].finished_at) + 30 * MIN)) < 1000, shown(w));
ok('and write one notice for the run of tries, named by the provider and the first row of the run', w.notices.length === 1 && w.notices[0].event === 'provider_paused'
  && w.notices[0].text.includes('the provider anthropic, from row 101 to row 103,') && w.notices[0].workflow === 'Issue to pull request' && w.notices[0].execution_id === '4200'
  && w.notices[0].sent === false && w.notices[0].seen === false && same(Object.keys(w.notices[0]).sort(), ['at', 'event', 'execution_id', 'seen', 'sent', 'text', 'workflow']), shown(w.notices));
ok('the notice says what to do, in plain words', plain(w.notices[0].text) && w.notices[0].text.includes('provider_pause.minutes') && w.notices[0].text.includes('3 executions in a row'), w.notices[0].text);
ok('and gives the date with the time', new RegExp('the last at [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} UTC').test(w.notices[0].text)
  && new RegExp('until [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2} UTC').test(w.notices[0].text), w.notices[0].text);
ok('the rows are taken by their ids, newest first, whatever order the table gives', weigh(away3.slice().reverse()).paused === true);
w = weigh([rowOf(101, 'anthropic', '', 20), rowOf(102, 'fireworks', '', 15), rowOf(103, 'anthropic', '', 10)]);
ok('a row without an answer from another provider does not count', w.paused === false && w.notices.length === 0, shown(w));
w = weigh([rowOf(101, 'anthropic', '', 25), rowOf(102, '', '', 20), rowOf(103, 'anthropic', '', 15), rowOf(104, '', 'fireworks', 12), rowOf(105, 'anthropic', '', 10)]);
ok('a row that names neither, such as a refused budget, or names only another provider\'s answer, is passed over', w.paused === true && w.notices[0].text.includes('from row 101 to row 105,'), shown(w));
w = weigh([rowOf(101, 'anthropic', '', 25), rowOf(102, 'anthropic', '', 20), rowOf(103, '', 'anthropic', 15), rowOf(104, 'anthropic', '', 10)]);
ok('a row in which the provider answered ends the run of tries', w.paused === false, shown(w));
w = weigh([rowOf(101, 'anthropic', '', 25), rowOf(102, 'anthropic', 'anthropic', 20), rowOf(103, 'anthropic', '', 10)]);
ok('a row that ended without an answer counts as one, even when the provider answered earlier in it', w.paused === true, shown(w));
ok('the pause lapses once its minutes have passed since the last try', weigh([rowOf(101, 'anthropic', '', 50), rowOf(102, 'anthropic', '', 40), rowOf(103, 'anthropic', '', 31)]).paused === false
  && weigh([rowOf(101, 'anthropic', '', 50), rowOf(102, 'anthropic', '', 40), rowOf(103, 'anthropic', '', 29)]).paused === true);
const toldOf = (event, text, minutes = 30) => [{ id: 9, event, text, at: ago(minutes) }];
const firstNotice = weigh(away3).notices[0];
w = weigh([rowOf(101, 'anthropic', '', 80), rowOf(102, 'anthropic', '', 70), rowOf(103, 'anthropic', '', 60), rowOf(104, 'anthropic', '', 1)], { told: toldOf('provider_paused', firstNotice.text) });
ok('a try after the pause lapsed that gets no answer pauses again, with no second notice for the same run of tries', w.paused === true && w.notices.length === 0, shown(w));
ok('a run of tries already told of writes nothing while it lasts', weigh(away3, { told: toldOf('provider_paused', firstNotice.text) }).notices.length === 0);
const fireNotice = firstNotice.text.split('provider anthropic').join('provider fireworks');
ok('a notice of a pause of another provider does not count as told', weigh(away3, { told: toldOf('provider_paused', fireNotice) }).notices.length === 1);
ok('nor does a pause that a later notice says is over', weigh(away3, { told: [...toldOf('provider_paused', firstNotice.text, 300), { id: 10, event: 'provider_back', text: 'The provider anthropic answers again.', at: ago(200) }] }).notices.length === 1);
ok('while a notice that it is back that came before the pause leaves the pause open', weigh(away3, { told: [{ id: 8, event: 'provider_back', text: 'The provider anthropic answers again.', at: ago(400) }, ...toldOf('provider_paused', firstNotice.text, 12)] }).notices.length === 0);
// An outage of 30 hours, with an execution every 5 minutes: each time the pause has lapsed one more try gets no answer. The rows of the run of tries
// change as the day moves on, and still one notice is written for the whole of it.
{
  const tries = [-20, -15, -10];
  const written = [];
  let pausedSteps = 0;
  for (let t = 0; t <= 30 * 60; t += 5) {
    const rows = tries.map((vt, i) => rowOf(100 + i, 'anthropic', '', t - vt));
    const told = written.map((n, i) => ({ id: i + 1, event: n.event, text: n.text, at: ago(t - n.at) }));
    const step = weigh(rows, { told: told.length > 0 ? told : [{}] });
    step.notices.forEach((n) => written.push({ event: n.event, text: n.text, at: t }));
    if (step.paused) pausedSteps += 1;
    else tries.push(t);
  }
  ok('an outage of 30 hours gives exactly one notice of a pause', written.length === 1 && written[0].event === 'provider_paused' && tries.length > 50 && pausedSteps > 200, shown([written.length, tries.length, pausedSteps]));
}
// A row dated after now is left out until its time has passed, so a wrong clock can neither pause a provider nor keep a
// pause alive. Each case runs several executions, `t` minutes apart, against the same rows.
const in2099 = (id) => rowOf(id, 'anthropic', '', 5, { started_at: '2099-01-01T00:00:00.000Z', finished_at: '2099-01-01T00:05:00.000Z' });
// The same rows weighed by an execution `t` minutes after they were read, with the clock moved on that far.
const later = (t, fn) => { const real = Date.now; const from = real(); Date.now = () => from + t * MIN; try { return fn(); } finally { Date.now = real; } };
const all2099 = [101, 102, 103].map(in2099);
const two2099 = [rowOf(101, 'anthropic', '', 20), rowOf(102, 'anthropic', '', 15), in2099(103)];
const seen2099 = [0, 31, 62, 600].map((t) => later(t, () => [weigh(all2099), weigh(two2099)]));
ok('rows dated in 2099 never pause, at any execution', seen2099.every(([a, b]) => a.paused === false && a.notices.length === 0 && b.paused === false && b.notices.length === 0),
  shown(seen2099.map(([a, b]) => [a.paused, b.paused])));
ok('and the clock the weighing reads really moved between those executions', [0, 31, 62, 600].every((t) => Math.abs(later(t, () => Date.now()) - Date.now() - t * MIN) < 1000)
  && later(31, () => weigh(away3)).paused === false && weigh(away3).paused === true);
// Two rows in the past and one 10 minutes ahead, seen by executions at 0, 15, 45 and 60 minutes. The row counts once its time
// has passed, for the minutes after its own time, and no longer.
const aheadAt = (t) => weigh([rowOf(101, 'anthropic', '', 20 + t), rowOf(102, 'anthropic', '', 15 + t), rowOf(103, 'anthropic', '', t - 10)]);
const ahead = [0, 15, 45, 60].map(aheadAt);
ok('a row 10 minutes ahead pauses only for the minutes after its own time', same(ahead.map((x) => x.paused), [false, true, false, false])
  && Math.abs(Date.parse(ahead[1].until) - (Date.now() + 25 * MIN)) < 2000, shown(ahead.map((x) => [x.paused, x.until])));
// An open notice tells of a run of tries that began no more than the pause and an hour after it. A run whose first row is
// just inside that is still told of, and one just outside it is a new outage with a notice of its own.
{
  const noticeAgo = 200;
  const edgeAgo = noticeAgo - (config.provider_pause.minutes + 60);
  const runFrom = (first) => [rowOf(101, 'anthropic', '', first), rowOf(102, 'anthropic', '', 40), rowOf(103, 'anthropic', '', 10)];
  const inside = weigh(runFrom(edgeAgo + 0.5), { told: toldOf('provider_paused', firstNotice.text, noticeAgo) });
  const outside = weigh(runFrom(edgeAgo - 0.5), { told: toldOf('provider_paused', firstNotice.text, noticeAgo) });
  ok('a run that begins just inside the notice, the pause and an hour is still told of', inside.paused === true && inside.notices.length === 0, shown(inside));
  ok('and one that begins just outside them gets a notice of its own', outside.paused === true && outside.notices.length === 1 && outside.notices[0].event === 'provider_paused', shown(outside.notices));
}
// A pause told of whose run of tries has aged out of the day is closed, even with no notice that the provider was back, so
// a new outage a day later gets a notice of its own.
w = weigh(away3, { told: toldOf('provider_paused', firstNotice.text, 26 * 60) });
ok('a new outage a day after a pause with no notice of its end gets one new notice', w.paused === true && w.notices.length === 1 && w.notices[0].event === 'provider_paused', shown(w.notices));
w = weigh([rowOf(90, 'anthropic', '', 25 * 60), ...away3], { told: toldOf('provider_paused', firstNotice.text, 26 * 60) });
ok('and so does one whose earlier run left a row that is now past the day', w.notices.length === 1, shown(w.notices));
// A row in which the provider answered and then went away is a try without an answer, not a sign that it is back.
w = weigh([...away3, rowOf(104, 'anthropic', 'anthropic', 2)], { told: toldOf('provider_paused', firstNotice.text, 12) });
ok('a row in which the provider answered and went away is not one in which it is back', w.paused === true && w.notices.length === 0, shown(w));
ok('a table of notices that could not be read counts as nothing told', weigh(away3, { told: [{ error: 'the table could not be read' }] }).notices.length === 1);

// Which providers the execution would ask: the gate's classifier when the gate is asked, the provider of the run, and
// the reviewer's for a write. A takeover asks the reviewer alone.
const fire3 = [rowOf(101, 'fireworks', '', 20), rowOf(102, 'fireworks', '', 15), rowOf(103, 'fireworks', '', 10)];
w = weigh(fire3);
ok('a paused provider that this issue does not need leaves it to go on, with nothing written', w.paused === false && w.notices.length === 0, shown(w));
const fireWrite = { ...live, model_id: 'hy4-flash', provider: 'fireworks' };
ok('and the same rows pause a writer on that provider', weigh(fire3, { pick: fireWrite }).paused === true && weigh(fire3, { pick: fireWrite }).provider === 'fireworks');
ok('a takeover is paused by its reviewer\'s provider', weigh(away3, { pick: { ...live, ask_gate: false, takeover: { row_id: 7 } } }).paused === true
  && weigh(fire3, { pick: { ...fireWrite, ask_gate: false, takeover: { row_id: 7 } } }).paused === false);
// With the gate on another provider, a write is paused by the reviewer's provider alone, and a planning, which has no
// review in its execution, is not.
const fireGate = { ...config, gate: { ...config.gate, classifier: { ...config.gate.classifier, model: 'hy4-flash' } } };
ok('a write is paused by its reviewer\'s provider', weigh(away3, { pick: fireWrite, cfg: fireGate }).paused === true && weigh(away3, { pick: fireWrite, cfg: fireGate }).provider === 'anthropic'
  && weigh(away3, { pick: { ...fireWrite, stage: 'plan' }, cfg: fireGate }).paused === false && weigh(away3, { pick: { ...fireWrite, stage: 'update' }, cfg: fireGate }).paused === false);
ok('an update is paused by its gate and its run', weigh(fire3, { pick: { ...fireWrite, stage: 'update' } }).paused === true && weigh(away3, { pick: { ...fireWrite, stage: 'update' } }).paused === true);
ok('an issue that ends before anything is asked is not paused', weigh(away3, { pick: { ...live, attempts_used: true } }).paused === false && weigh(away3, { pick: { ...live, tests_not_agreed: true } }).paused === false);
const replayPick = { ...live, replay: true, ask_gate: false };
w = weigh(away3, { pick: replayPick });
ok('a replay always asks, and writes no notice', w.paused === false && w.notices.length === 0, shown(w));
ok('a pause of 0 minutes ends it at once', weigh(away3, { cfg: { ...config, provider_pause: { after_executions: 3, minutes: 0 } } }).paused === false);
for (const [label, pp] of [['no section', undefined], ['no count', { minutes: 30 }], ['a count of 0', { after_executions: 0, minutes: 30 }], ['minutes that are not a whole number', { after_executions: 3, minutes: 1.5 }],
  ['minutes past a day', { after_executions: 3, minutes: 1441 }]]) {
  ok('a configuration with ' + label + ' stops the execution before anything is held', /provider_pause/.test(String(attempt(() => weigh(away3, { cfg: { ...config, provider_pause: pp } })))));
}
ok('and so does a replay under it', /provider_pause/.test(String(attempt(() => weigh([], { pick: replayPick, cfg: { ...config, provider_pause: undefined } })))));
ok('rows older than a day are not counted, whatever the read gave', weigh([rowOf(101, 'anthropic', '', 1500), rowOf(102, 'anthropic', '', 15), rowOf(103, 'anthropic', '', 10)]).paused === false);

// The provider is back: once, after a run of tries long enough to pause, when its newest row answered.
const back = [...away3, rowOf(104, '', 'anthropic', 5)];
const pausedTold = toldOf('provider_paused', firstNotice.text);
w = weigh(back, { told: pausedTold });
ok('a provider that answers after a pause told of gets one notice that it is back', w.paused === false && w.notices.length === 1 && w.notices[0].event === 'provider_back'
  && w.notices[0].text.includes('The provider anthropic answers again, in row 104,') && plain(w.notices[0].text), shown(w.notices));
ok('and only once', weigh(back, { told: [...pausedTold, { id: 11, event: 'provider_back', text: w.notices[0].text, at: ago(1) }] }).notices.length === 0);
ok('a later answered row does not lose the notice that is due', weigh([...back, rowOf(105, '', 'anthropic', 2)], { told: pausedTold }).notices.length === 1);
ok('with no pause told of, an answer gives none', weigh(back).notices.length === 0
  && weigh([rowOf(102, 'anthropic', '', 15), rowOf(103, 'anthropic', '', 10), rowOf(104, '', 'anthropic', 5)]).notices.length === 0);
ok('a replay writes none', weigh(back, { pick: replayPick, told: pausedTold }).notices.length === 0);

// ---------------------------------------------------------------- what reaches the takeover

const pickOut = { ...live, takeover: null, branch: 'issue/ROA-11-x' };
const goOn = run(code('Go on with the issue'), { 'Pick one issue': pickOut, 'Weigh the providers': { paused: false, notices: [] } }, [{ id: 1 }, { id: 2 }]);
ok('the issue goes on as Pick one issue gave it, as one item whatever was written', goOn.length === 1 && same(goOn[0].json, pickOut), shown(goOn));
const noted = run(code('Note the provider notices'), { 'Weigh the providers': w }, {});
ok('each notice is noted as an item of its own, as the table takes it', noted.length === 1 && same(noted[0].json, w.notices[0]));

// ---------------------------------------------------------------- Assess run: a writer whose provider gave no answer

const entry = (id, status) => ({ id, status, outcome: status === null ? 'upstream_failed' : 'completed', flags: [] });
const usageOf = (statuses) => ({ state: 'disarmed', totals: { cost_usd: '0.01', tokens: {} }, requests: { forwarded: statuses.length, in_flight: 0, upstream_failures: 1, unmetered_success_responses: 0, incomplete_streams: 0 },
  log: statuses.map((s, i) => entry(i + 1, s)), log_entries_dropped: 0 });
const runBody = (extra) => ({ status: 'done', findings: [], summary_findings: [], result: { outcome: 'error', final_message: '' }, usage: usageOf([200, 529]), applied: true, head_sha: sha('b'), no_change: false, cost_usd: '0.01', ...extra });
const assessRun = (body, pick = live) => run(code('Assess run'), { 'Note the run': { started: true, run_id: 'r1' }, 'Pick one issue': { ...pick, branch: 'b', pr_title: 't' }, 'Parse configuration': base },
  { statusCode: 200, body })[0].json;
let a = assessRun(runBody({}));
ok('a run whose last request got no answer ends as run_no_answer, before its change is checked', a.ok === false && a.cause === 'run_no_answer' && a.no_answer === true && a.answered === true, shown([a.cause, a.detail, a.no_answer, a.answered]));
ok('and so does one that made no change', assessRun(runBody({ applied: false, head_sha: '', no_change: true })).cause === 'run_no_answer');
// A run that names a fault of its own is judged by that fault, whatever its last request got.
ok('a run the runner ended as failed is run_failed, whatever its last request got', assessRun(runBody({ status: 'failed', cause: 'wall_clock', error: 'x' })).cause === 'run_failed'
  && assessRun(runBody({ status: 'failed', error: 'x' })).cause === 'run_failed');
for (const [label, extra] of [['ran out of its own time', { exit: { code: 137, timed_out: true, oom_killed: false, stopped: true } }],
  ['ran out of memory', { exit: { code: 137, timed_out: false, oom_killed: true, stopped: false } }],
  ['reached its disk limit', { exit: { code: 1, timed_out: false, oom_killed: false, stopped: true, cause: 'disk_limit' } }],
  ['was stopped', { exit: { code: 1, timed_out: false, oom_killed: false, stopped: true } }],
  ['reached its cost cap', { usage: { ...usageOf([200, 529]), cap: { cost_cap_reached: true, request_cap_reached: false } } }],
  ['reached its cap on requests', { usage: { ...usageOf([200, 529]), cap: { cost_cap_reached: false, request_cap_reached: true } } }],
  ['names a cause of its own', { cause: 'disk_limit' }]]) {
  a = assessRun(runBody(extra));
  ok('a run that ' + label + ' is not one without an answer', a.cause !== 'run_no_answer' && a.no_answer === false, shown([a.cause, a.detail]));
}
ok('a run that exited cleanly is one without an answer', assessRun(runBody({ exit: { code: 1, timed_out: false, oom_killed: false, stopped: false } })).cause === 'run_no_answer');
ok('a run with no answer at all says that none of its requests was answered', assessRun(runBody({ usage: usageOf([null]) })).answered === false);
a = assessRun(runBody({ usage: usageOf([529, 200]) }));
ok('a run whose last request was answered is judged as before', a.cause === '' && a.no_answer === false && a.answered === true, shown([a.cause, a.no_answer]));
ok('a run that completed is judged as before', assessRun(runBody({ result: { outcome: 'completed', final_message: '' }, applied: false, head_sha: '', no_change: true })).cause === 'no_change');
ok('a refused key is not a provider away', assessRun(runBody({ usage: usageOf([401]), applied: false, head_sha: '', no_change: true })).cause === 'no_change');
ok('a change that names a model still ends as identity_leak', assessRun(runBody({ findings: [{ rule: 'identity_term' }] })).cause === 'identity_leak');
ok('a planner whose provider gave no answer ends the same way', assessRun(runBody({}), { ...live, stage: 'plan', ask_gate: true }).cause === 'run_no_answer');
ok('the detail names no provider', !/anthropic|fireworks/.test(a.detail) && !/anthropic|fireworks/.test(assessRun(runBody({})).detail));

// ---------------------------------------------------------------- Assess the review: a reviewer whose provider gave no answer

const reviewed = (body) => run(code('Assess the review'), {
  'Parse configuration': base, 'Pick one issue': { ...live, may_return: true },
  'Compose the review': { wanted: true, cause: '', detail: '', started_ms: Date.now() - 5000, reviewer: { model: config.reviewer.model, effort: config.reviewer.effort }, skipped: '' },
  'Note the review run': { started: true, run_id: 'rv1' }, 'Get the review run': { statusCode: 200, body },
}, {})[0].json;
let rv = reviewed(runBody({}));
ok('a review whose last request got no answer ends as review_no_answer, and goes to a person as a failed review run does', rv.ok === false && rv.cause === 'review_no_answer' && rv.returned === false
  && rv.review.made === false && rv.review.no_answer === true && rv.review.answered === true, shown([rv.cause, rv.returned, rv.review.no_answer]));
ok('its note says what happened, in plain words, and names no provider', plain(rv.note) && /no answer/.test(rv.note) && !/anthropic|fireworks/i.test(rv.note), rv.note);
rv = reviewed(runBody({ status: 'failed', cause: 'review_head_moved', error: 'x' }));
ok('a refusal of the runner before the reviewer starts keeps its cause', rv.cause === 'review_error' && rv.review.no_answer === false, shown([rv.cause]));
for (const [label, extra] of [['failed in the runner', { status: 'failed', error: 'x' }], ['ran out of its own time', { exit: { code: 137, timed_out: true, oom_killed: false, stopped: true } }],
  ['ran out of memory', { exit: { code: 137, timed_out: false, oom_killed: true, stopped: false } }], ['reached its disk limit', { exit: { code: 1, timed_out: false, oom_killed: false, stopped: true, cause: 'disk_limit' } }],
  ['reached its cap', { usage: { ...usageOf([200, 529]), cap: { cost_cap_reached: true, request_cap_reached: false } } }]]) {
  rv = reviewed(runBody(extra));
  ok('a review run that ' + label + ' is not one without an answer', rv.cause !== 'review_no_answer' && rv.review.no_answer === false, shown([rv.cause]));
}
rv = reviewed(runBody({ usage: usageOf([200]), result: { outcome: 'error' } }));
ok('a review that ended in an error with its last request answered is review_error as before', rv.cause === 'review_error' && rv.review.no_answer === false);

// ---------------------------------------------------------------- the two columns of the Run log

const TAG = 'tests/ROA-11/v1';
const writePick = { ...live, issue: { id: 'uuid-ROA-11', key: 'ROA-11', title: 'Read the forecast', url: 'u', updated_at: '' }, attempt: 1, attempts_max: 5, attempt_counted: 1, attempts_not_counted: 0,
  attempts_no_answer: 0, no_answer_back: true, may_return: true, tests_tag: TAG, tests_sha: commitOf(TAG), branch: 'issue/ROA-11-read-the-forecast', pseudonym: 'A Name', effort: 'medium', left_branches: [] };
const gateOf = (status, extra = {}) => ({ ok: status === 200, retry: status !== 200, cause: status === 200 ? '' : 'gate_unavailable', detail: '', note: '',
  gate: { outcome: status === 200 ? 'allow' : '', cause: status === 200 ? '' : 'unavailable', model: config.gate.classifier.model, asked: true, asked_status: status }, ...extra });
const record = (steps, pick = writePick) => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': pick, 'Assess the budget': { ok: true, held: [] }, ...steps }, {}, { executionId: 4300 })[0].json;
const ranWriter = (assess) => ({ 'Assess the gate': gateOf(200), 'Note the run': { started: true, run_id: 'r1' }, 'Prepare run': { ok: true, workspace_id: 'w1', base_sha: commitOf(TAG), merge: null },
  'Assess run': { ok: false, cause: 'run_no_answer', detail: 'x', head_sha: '', metrics: {}, findings: '{}', harness: '{}', no_answer: true, answered: false, ...assess } });
let r = record({ 'Assess the gate': gateOf(529) });
ok('a classifier that answered 529 names its provider as away, and nobody as answering', r.row.provider_away === 'anthropic' && r.row.providers_answered === '', shown([r.row.provider_away, r.row.providers_answered]));
r = record({ 'Assess the gate': gateOf(null) });
ok('and so does one that gave no response', r.row.provider_away === 'anthropic');
r = record({ 'Assess the gate': gateOf(200, { ok: false, retry: true, cause: 'gate_unavailable' }) });
ok('a control service that did not answer while the classifier did leaves nobody away and the classifier\'s provider answering', r.row.provider_away === '' && r.row.providers_answered === 'anthropic',
  shown([r.row.provider_away, r.row.providers_answered]));
r = record({ 'Assess the gate': gateOf(529, { ok: false, retry: false, cause: 'gate_refuse' }) });
ok('a classifier without an answer whose issue the rules stopped all the same is not away, since the gate is not tried again', r.row.provider_away === '', shown([r.row.provider_away]));
r = record({ 'Assess the gate': gateOf(401) });
ok('a classifier that refused the key is not away', r.row.provider_away === '');
r = record(ranWriter({}));
ok('a writer whose provider gave no answer names it, and the gate\'s answer is counted', r.cause === 'run_no_answer' && r.row.provider_away === 'anthropic' && r.row.providers_answered === 'anthropic',
  shown([r.cause, r.row.provider_away, r.row.providers_answered]));
r = record(ranWriter({}), { ...writePick, model_id: 'hy4-flash', provider: 'fireworks' });
ok('a writer at another provider than the gate names its own', r.row.provider_away === 'fireworks' && r.row.providers_answered === 'anthropic');
r = record(ranWriter({ answered: true }), { ...writePick, model_id: 'hy4-flash', provider: 'fireworks' });
ok('one that was answered before its provider went away is named in both, sorted', r.row.provider_away === 'fireworks' && r.row.providers_answered === 'anthropic,fireworks');
const reviewOf = (extra) => ({ ok: false, cause: 'review_no_answer', detail: '', note: 'x', returned: false,
  review: { made: false, kind: 'agent', run_id: 'rv1', outcome: '', next_attempt: '', model: config.reviewer.model, effort: 'high', findings: [], no_answer: true, answered: false, ...extra } });
r = record({ 'Assess the review': reviewOf({}) }, { ...writePick, ask_gate: false, takeover: { row_id: 7, workspace_id: 'w1', handover: {} } });
ok('a reviewer whose provider gave no answer names the reviewer\'s provider', r.cause === 'review_no_answer' && r.row.provider_away === 'anthropic' && r.row.providers_answered === '',
  shown([r.cause, r.row.provider_away, r.row.providers_answered]));
r = record({ 'Assess the budget': { ok: false, cause: 'budget_month', held: [], lost: [], months: [] } });
ok('a refused budget names neither', r.row.provider_away === '' && r.row.providers_answered === '');
r = record({ ...ranWriter({ ok: true, cause: '', no_answer: false, answered: true }), 'Assess checks': { ok: false, cause: 'check_failed', detail: 'exit 1', verify_output: 'FAIL', verify_exit: 1, verify_ms: 1 } });
ok('a write whose run was answered names nobody away and its provider as answering', r.row.provider_away === '' && r.row.providers_answered === 'anthropic', shown([r.row.provider_away, r.row.providers_answered]));
// A takeover reads the gate of the execution that handed over. Only what this execution asked counts in its row.
r = run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': { ...writePick, ask_gate: false, takeover: { row_id: 7, workspace_id: 'w1', handover: { 'Assess the gate': gateOf(200) } } },
  'Assess the budget': { ok: true, held: [] }, 'Assess the review': reviewOf({ no_answer: false, answered: true }) }, {})[0].json;
ok('a takeover counts only what it asked itself', r.row.providers_answered === 'anthropic' && r.row.provider_away === '', shown([r.row.provider_away, r.row.providers_answered]));

// ---------------------------------------------------------------- the report of run_no_answer

r = record(ranWriter({}));
ok('run_no_answer sends the issue back to Todo with its label, and says nothing', r.report !== null && r.report.query.startsWith('mutation Back(') && r.report.variables.state === states['Todo']
  && !/commentCreate|issueRemoveLabel|issueAddLabel/.test(r.report.query) && r.returned === false, shown(r.report));
ok('a replay of it says nothing at all', record(ranWriter({}), { ...writePick, replay: true, ask_gate: false }).report === null);
ok('a planning that got no answer goes back the same way', record(ranWriter({}), { ...writePick, stage: 'plan', tests_tag: '' }).report.query.startsWith('mutation Back('));
// After two such ends of the stage, the next ends as a failure of the stage did before, so that a request that can never
// be answered cannot bring the issue back for ever.
const third = record(ranWriter({}), { ...writePick, stage: 'plan', tests_tag: '', no_answer_back: false });
ok('a third planning that got no answer goes to the backlog without its label, with a comment, as a failed planning does', third.report.query.includes('commentCreate')
  && third.report.query.includes('issueRemoveLabel') && third.report.variables.state === states['Backlog'] && /gave no answer/.test(third.report.variables.body) && plain(third.report.variables.body),
  shown(third.report));
const thirdWrite = record(ranWriter({}), { ...writePick, no_answer_back: false });
ok('and so does a third write, which also counts against the cap', thirdWrite.report.variables.state === states['Backlog'] && thirdWrite.report.query.includes('issueRemoveLabel') && thirdWrite.returned === false,
  shown(thirdWrite.report));
const pull = { number: 7, url: 'https://github.com/x/pull/7', head_ref: 'issue/ROA-11-read-the-forecast', head_sha: sha('2'), draft: false };
const updatePick = { ...writePick, stage: 'update', pull_request: pull };
const updateBack = record(ranWriter({}), updatePick);
ok('an update that got no answer goes back to Todo with its label', updateBack.report.query.startsWith('mutation Back(') && updateBack.report.variables.state === states['Todo'], shown(updateBack.report));
const updateThird = record(ranWriter({}), { ...updatePick, no_answer_back: false });
ok('a third update that got no answer fails as an update fails, with a comment on its pull request', updateThird.report.query.includes('commentCreate') && updateThird.report.query.includes('issueRemoveLabel')
  && /could not be brought up to date/.test(updateThird.report.variables.body) && /gave no answer/.test(updateThird.report.variables.body), shown(updateThird.report));
const evaluate = (text, ranNodes) => {
  const $ = (name) => {
    if (!(name in ranNodes)) return { isExecuted: false, first: () => { throw new Error('Referenced node is unexecuted: ' + name); } };
    const items = [{ json: ranNodes[name] }];
    return { isExecuted: true, first: () => items[0], last: () => items[0], all: () => items };
  };
  return new Function('$', '$json', 'return (' + text + ');')($, {});
};
const at = { 'Pick one issue': writePick, 'Build the record': r };
ok('its row is written before Linear is told, since the row is what the pause and the count read', evaluate(conditionOf(F, 'Row first?'), at) === true && evaluate(conditionOf(F, 'Report after the row?'), at) === true);
ok('and a replay\'s row has no report after it', evaluate(conditionOf(F, 'Report after the row?'), { 'Pick one issue': { ...writePick, replay: true }, 'Build the record': { ...r, report: null } }) === false);
const rowCheck = attempt(() => run(code('Check the row'), { 'Pick one issue': writePick, 'Build the record': { ...r, row: { ...r.row, attempt: 1 } }, 'Parse configuration': base }, [{}]));
ok('a row the Run log did not take says nothing was said in Linear', /no answer/.test(String(rowCheck)) && /still In Progress with the ready label/.test(String(rowCheck)), String(rowCheck).slice(0, 400));
// After the second, the report would have ended the issue as its stage fails. A row the Run log did not take says so.
const checkOf = (pick, rec) => String(attempt(() => run(code('Check the row'), { 'Pick one issue': pick, 'Build the record': { ...rec, row: { ...rec.row, attempt: 1 } }, 'Parse configuration': base }, [{}])));
const thirdCheck = checkOf({ ...writePick, stage: 'plan', tests_tag: '', no_answer_back: false }, third);
ok('for a third planning without an answer, the row check says the issue is still In Progress and where the report would have put it', /still In Progress with the ready label/.test(thirdCheck)
  && /Move the issue by hand to Backlog without the ready label, with a comment, as the report would have\./.test(thirdCheck) && !/back to Todo/.test(thirdCheck), thirdCheck.slice(0, 500));
const updateCheck = checkOf({ ...updatePick, no_answer_back: false }, updateThird);
ok('and for a third update, that the report would have failed the update', /this update, whose model gave no answer/.test(updateCheck) && /still In Progress with the ready label/.test(updateCheck)
  && /Fail the update by hand and move the issue to [A-Za-z ]+ without the ready label, with a comment, as the report would have\./.test(updateCheck)
  && (updateCheck.match(/The report would have|the report would have/g) || []).length === 1, updateCheck.slice(0, 500));
const updateBackCheck = checkOf(updatePick, updateBack);
ok('and for an update that goes back, to move it back to Todo', /still In Progress with the ready label/.test(updateBackCheck) && /Move the issue back to Todo by hand\./.test(updateBackCheck), updateBackCheck.slice(0, 500));
// The notice of a failed execution keeps 300 characters of the message, so what a person is to do comes first and fits in
// them, with a workspace id of 17 characters, a pull request and a head, at an issue key of four digits.
{
  const long = { workspace_id: 'w'.repeat(17), pr_number: 1234, head_sha: sha('e') };
  const at300 = (pick, rec) => {
    const message = String(attempt(() => run(code('Check the row'), { 'Pick one issue': { ...pick, issue: { key: 'ROA-1234' } },
      'Build the record': { ...rec, row: { ...rec.row, attempt: 1, ...long } }, 'Parse configuration': base }, [{}]))).replace(/^threw: /, '');
    return [message.slice(0, 300), message];
  };
  const cases300 = [
    ['a write that goes back', at300(writePick, r), 'Move the issue back to Todo by hand.'],
    ['an update that goes back', at300(updatePick, updateBack), 'Move the issue back to Todo by hand.'],
    ['a third planning', at300({ ...writePick, stage: 'plan', tests_tag: '', no_answer_back: false }, third), 'as the report would have.'],
    ['a third write', at300({ ...writePick, no_answer_back: false }, thirdWrite), 'as the report would have.'],
    ['a third update', at300({ ...updatePick, no_answer_back: false }, updateThird), 'as the report would have.'],
  ];
  for (const [name, [kept, whole], instruction] of cases300) {
    ok('for ' + name + ', the row check puts what a person is to do within the 300 characters the notice keeps', whole.includes('workspace ' + 'w'.repeat(17)) && whole.includes('pull request 1234')
      && kept.includes(instruction) && whole.indexOf(instruction) < whole.indexOf('Nothing was said in Linear'), kept);
  }
}
ok('the words the loop has for the two causes are plain', plain(code('Build the record').match(/run_no_answer: '([^']*)'/)[1]));

// ---------------------------------------------------------------- what never reaches the reviewer

// The provider a row names is read by the weighing and kept in the row. It reaches no prompt, no review and no handover.
const readers = [...graphOf(F).nodes].filter((n) => typeof n.parameters.jsCode === 'string' && /provider_away|providers_answered/.test(n.parameters.jsCode)).map((n) => n.name).sort();
ok('only Build the record and the weighing name the two columns', same(readers, ['Build the record', 'Weigh the providers']), shown(readers));
ok('Compose the review reads nothing of the pause', !/Weigh the providers|Read the recent rows|Read the provider notices|Note the provider notices|no_answer|answered/.test(code('Compose the review')));
const handover = run(code('Hand over the review'), {
  'Pick one issue': { ...writePick, run_body: { caps: {} }, prompts: {}, earlier_notes: [], notes_scan: {}, mark_in_progress: {}, earlier_failure: '' },
  'Choose the issue': { issue: { key: 'ROA-11', title: 't', text: 'x', labels: [] } },
  'Weigh the providers': { paused: false, provider: '', notices: [] }, 'Read the recent rows': [rowOf(101, 'anthropic', 'anthropic')],
  'Assess run': { ok: true, cause: '', no_answer: false, answered: true }, 'Assess the gate': gateOf(200),
}, {})[0].json.handover;
ok('the handover holds no pause, no row it read and no provider_away', !('Weigh the providers' in handover) && !('Read the recent rows' in handover) && !/provider_away|providers_answered/.test(JSON.stringify(handover)), Object.keys(handover).join());

// ---------------------------------------------------------------- the runbook

const pauseSection = RUNBOOK.slice(RUNBOOK.indexOf('## A provider does not answer'), RUNBOOK.indexOf('\n## ', RUNBOOK.indexOf('## A provider does not answer') + 5));
ok('the runbook says what a pause looks like and how to end it early', pauseSection.includes('provider_paused') && pauseSection.includes('provider_back') && pauseSection.includes('provider_away')
  && pauseSection.includes('`minutes`') && pauseSection.includes('push-loop-config.py') && pauseSection.includes('review_due'), pauseSection.slice(0, 200));
ok('the runbook no longer says the pause is not built', !/no pause yet|not built yet: the pause|pause when a provider is down/i.test(RUNBOOK));

end();
