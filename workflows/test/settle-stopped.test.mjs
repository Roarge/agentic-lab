// The settle of what a failed execution left held, in the workflow "When the loop fails" (D-143): which refs are the
// execution's, what each is settled with, the row it writes and the notice it leaves.
import { cases as counter, codeNodes, conditionOf, missingEdges, paramsOf, run } from './lib.mjs';

const FILE = 'when-the-loop-fails.js';
const code = codeNodes(FILE);
const { ok, end } = counter();

const config = { value: JSON.stringify({ control: { url: 'http://control-api:8091' }, runner: { url: 'http://runner-api:8090' } }) };
const failure = (workflow, id, extra = {}) => ({ at: '2026-12-09T10:30:00.000Z', event: 'execution_failed', text: 'Execution ' + id + ' of ' + workflow + ' ended in an error.', workflow, execution_id: String(id), mode: 'trigger', sent: false, seen: false, ...extra });

// ------------------------------------------------------------ which refs are the execution's

const look = (f, row) => run(code('Plan the look'), { 'Describe the failure': f }, [row])[0].json;
let l = look(failure('Issue to pull request', 645), config);
ok('the loop names its refs e and the number', l.look === true && l.execution === 'e645' && l.control === 'http://control-api:8091' && l.runner === 'http://runner-api:8090', JSON.stringify(l));
l = look(failure('Probe a writer', 12), config);
ok('a probe names its refs p and the number', l.look === true && l.execution === 'p12');
l = look(failure('Weekly safety checks', 12), config);
ok('another workflow is not looked up', l.look === false && l.why === 'other_workflow' && l.execution === '');
l = look(failure('Issue to pull request', ''), config);
ok('a trigger that failed has no execution', l.look === false && l.why === 'no_execution');
l = look(failure('Issue to pull request', '12x'), config);
ok('an execution number out of form is not looked up', l.look === false && l.why === 'no_execution');
l = look(failure('Issue to pull request', 7), {});
ok('without the stored configuration nothing is looked up', l.look === false && l.why === 'no_configuration');
l = look(failure('Issue to pull request', 7), { value: '{not json' });
ok('a configuration that cannot be read is no configuration', l.look === false && l.why === 'no_configuration');
l = look(failure('Issue to pull request', 7), { value: JSON.stringify({ control: { url: 'http://control-api:8091/x?y' }, runner: { url: 'http://runner-api:8090' } }) });
ok('an address with a path is not used', l.look === false && l.why === 'no_configuration');

// ------------------------------------------------------------ the refs of the latest start

const stampNow = (msAgo) => { const d = new Date(Date.now() - msAgo); return d.toISOString().replace(/[^0-9T]/g, '').slice(0, 15); };
const recent = stampNow(20 * 60 * 1000);
const older = stampNow(30 * 24 * 3600 * 1000);
const plan = (refs, extra = {}, status = 200, execution = 'e645') => run(code('Plan the settles'), { 'Plan the look': { look: true, execution, control: 'c', runner: 'r' } }, [{ statusCode: status, body: status === 200 ? { execution, refs, more: false, ...extra } : { error: 'x' } }]).map((i) => i.json);
const ref = (group, state, more = {}, stamp = recent) => ({ ref: 'e645-' + stamp + '-' + group, provider: group === 'fireworks' ? 'fireworks' : 'anthropic', state, kind: group === 'run' || group === 'review' ? 'run' : null, model: 'm', issue_key: 'ABC-7', source: 'loop', ...(state === 'reserved' ? { reserved_usd: 2 } : {}), ...more });
let p = plan([ref('anthropic', 'reserved', { reserved_usd: 0.02 }), ref('run', 'reserved', { reserved_usd: 5 }), ref('review', 'settled', { reserved_usd: 1, spent_usd: 0.4 })]);
ok('each held ref of the execution is one item, and a settled one is not settled again', p.length === 2 && p.every((x) => x.none === false) && p.map((x) => x.hold.ref.split('-')[2]).join() === 'anthropic,run', JSON.stringify(p.map((x) => x.hold)));
ok('a run\'s hold is marked as one and a request\'s is not', p[1].hold.kind === 'run' && p[0].hold.kind === 'requests' && p[1].hold.usd === 5 && p[1].hold.issue_key === 'ABC-7' && p[1].hold.source === 'loop');
ok('the start is read from the ref', p[0].started_at.length === 24 && Math.abs(Date.parse(p[0].started_at) - (Date.now() - 20 * 60 * 1000)) < 2000, p[0].started_at);
p = plan([ref('run', 'reserved', {}, older), ref('run', 'reserved', { reserved_usd: 3 })]);
ok('an older execution with the same number is left alone', p.length === 1 && p[0].hold.usd === 3 && p[0].refs.length === 1);
p = plan([ref('run', 'reserved', {}, older)]);
ok('refs from long before are an older execution\'s and nothing is settled', p.length === 1 && p[0].none === true && p[0].too_old === true);
p = plan([ref('run', 'settled', { reserved_usd: 1, spent_usd: 1 })]);
ok('an execution that settled everything has nothing held', p.length === 1 && p[0].none === true && p[0].refs.length === 1 && p[0].too_old === false);
p = plan([]);
ok('an execution with no refs has nothing held', p.length === 1 && p[0].none === true && p[0].refs.length === 0 && p[0].known === true);
p = plan([], {}, 503);
ok('a ledger that does not answer is not known', p.length === 1 && p[0].none === true && p[0].known === false && p[0].status === 503);
p = plan([{ ref: 'e645-by-hand', provider: 'anthropic', state: 'reserved', reserved_usd: 1 }, { ref: 'e6450-' + recent + '-run', provider: 'anthropic', state: 'reserved', reserved_usd: 1 }, ref('run', 'reserved')]);
ok('a ref without the start in it, or of another execution, is not taken', p.length === 1 && p[0].hold.ref === 'e645-' + recent + '-run');
p = run(code('Plan the settles'), { 'Plan the look': { look: true, execution: 'e645', control: 'c', runner: 'r' } }, [{ statusCode: 200, body: { execution: 'e646', refs: [ref('run', 'reserved')] } }]).map((i) => i.json);
ok('an answer about another execution is not known', p[0].none === true && p[0].known === false);

// ------------------------------------------------------------ what each hold is settled with

const holdOf = (kind, usd = 5) => ({ hold: { ref: 'e645-' + recent + '-' + (kind === 'run' ? 'run' : 'anthropic'), provider: 'anthropic', kind, usd, model: 'm', issue_key: 'ABC-7', source: 'loop' } });
const settleOne = (kind, answer, usd = 5) => {
  const h = holdOf(kind, usd);
  const a = answer === null ? {} : { statusCode: 200, body: { ref: h.hold.ref, ...answer } };
  return run(code('Work out the settles'), { 'Plan the settles': [h] }, [a])[0].json;
};
const runOf = (r) => ({ starting: false, run: { id: 'r1', status: 'done', finished: true, cost_usd: '0.75', requests_forwarded: 9, requests_unmetered: 0, ...r } });
let s = settleOne('requests', null);
ok('a request\'s hold is settled at all that was held', s.usd === 5 && s.how === 'held' && s.ref.endsWith('-anthropic'));
s = settleOne('run', runOf({}));
ok('a finished run that metered every request is settled with what was metered', s.usd === 0.75 && s.how === 'metered', JSON.stringify(s));
s = settleOne('run', runOf({ requests_unmetered: 1 }));
ok('a run with a request it did not meter counts all that was held', s.usd === 5 && s.how === 'held');
s = settleOne('run', runOf({ requests_unmetered: null }));
ok('a run whose counts are missing counts all that was held', s.usd === 5 && s.how === 'held');
s = settleOne('run', runOf({ finished: false, status: 'running' }));
ok('a run still going counts all that was held', s.usd === 5 && s.how === 'held');
s = settleOne('run', runOf({ requests_unmetered: 2, cost_usd: '7.5' }));
ok('a run that metered more than was held counts what it metered', s.usd === 7.5 && s.how === 'held');
s = settleOne('run', runOf({ cost_usd: '0', requests_forwarded: 0 }));
ok('a finished run that sent no request counts nothing', s.usd === 0 && s.how === 'metered');
s = settleOne('run', runOf({ cost_usd: '0', requests_forwarded: 3 }));
ok('a run that sent requests and metered nothing counts all that was held', s.usd === 5 && s.how === 'held');
s = settleOne('run', runOf({ cost_usd: null }));
ok('a run without a cost counts all that was held', s.usd === 5 && s.how === 'held');
s = settleOne('run', { starting: false, run: null });
ok('a hold under which no run was started counts nothing', s.usd === 0 && s.how === 'no_run');
s = settleOne('run', { starting: true, run: null });
ok('a hold whose run is still starting counts all that was held', s.usd === 5 && s.how === 'held');
s = settleOne('run', null);
ok('a runner that does not answer leaves all that was held counted', s.usd === 5 && s.how === 'held');
s = run(code('Work out the settles'), { 'Plan the settles': [holdOf('run')] }, [{ statusCode: 200, body: { ref: 'e645-other', starting: false, run: null } }])[0].json;
ok('an answer about another ref is no answer', s.usd === 5 && s.how === 'held');
s = settleOne('run', runOf({ cost_usd: '0.1234567891' }));
ok('an amount is rounded up to the nano-dollar', s.usd === 0.123456790);
s = run(code('Work out the settles'), { 'Plan the settles': [{ hold: { ...holdOf('run').hold, model: null, issue_key: null } }] }, [{}])[0].json;
ok('a note the hold lacks is left out of the settle', s.model === undefined && s.issue_key === undefined && s.source === 'loop');
const body = paramsOf(FILE, 'Settle the holds').jsonBody;
ok('the settle sends the ref, the provider, the amount and the notes, and no correction', body.includes('ref: $json.ref') && body.includes('usd: $json.usd') && body.includes('issue_key: $json.issue_key') && !body.includes('correction'));

// ------------------------------------------------------------ what the ledger counted, the row and the notice

const planned = (refs, extra = {}) => ({ execution: 'e645', known: true, more: false, refs, started_at: '2026-12-09T10:10:00.000Z', too_old: false, status: 200, ...extra });
// In the order the ledger lists them, which is the order they were reserved in: Plan the spend reserves its groups sorted
// by name, so a provider's requests come first and the review's run before the writer's.
const refsHere = [ref('anthropic', 'reserved', { reserved_usd: 0.02 }), ref('fireworks', 'released', { released_usd: 0.5 }), ref('review', 'settled', { reserved_usd: 1, spent_usd: 0.4, model: 'reviewer-model' }),
  ref('run', 'reserved', { reserved_usd: 5, model: 'writer-model' })];
const closings = [
  { ref: refsHere[0].ref, provider: 'anthropic', usd: 0.02, how: 'held' },
  { ref: refsHere[3].ref, provider: 'anthropic', usd: 0.75, how: 'metered' },
];
const answers = [
  { statusCode: 200, body: { settled: true, ref: refsHere[0].ref, spent_usd: 0.02, notice_crossed_now: true } },
  { statusCode: 200, body: { settled: true, ref: refsHere[3].ref, spent_usd: 0.75 } },
];
let r = run(code('Read the settles'), { 'Plan the settles': planned(refsHere), 'Work out the settles': closings, 'Settle the holds': answers }, answers)[0].json;
ok('the row counts what was held and what the ledger now counts, its own settles included', r.reserved_usd === 6.52 && r.settled_usd === 1.17 && r.settled_now === 2 && r.metered === 1 && r.open === '' && r.notice === 'anthropic', JSON.stringify(r));
ok('the issue, the source and the writer\'s model come from the holds', r.issue_key === 'ABC-7' && r.source === 'loop' && r.model === 'writer-model' && r.any === true);
// A replay's write holds the review's run first and the writer's after it, and the row names the writer's model, never the reviewer's.
{
  const replayRefs = [ref('review', 'reserved', { reserved_usd: 1, model: 'reviewer-model', source: 'replay' }), ref('run', 'reserved', { reserved_usd: 5, model: 'writer-model', source: 'replay' })];
  const x = run(code('Read the settles'), { 'Plan the settles': planned(replayRefs) }, [planned([])])[0].json;
  ok('the row of a replay\'s write names the writer\'s model, though the review\'s run was held first', x.model === 'writer-model' && x.source === 'replay', JSON.stringify(x.model));
  const y = run(code('Read the settles'), { 'Plan the settles': planned([replayRefs[0]]) }, [planned([])])[0].json;
  ok('and no model when only the review\'s run was held', y.model === '', JSON.stringify(y.model));
}
r = run(code('Read the settles'), { 'Plan the settles': planned(refsHere), 'Work out the settles': closings, 'Settle the holds': [answers[0], { statusCode: 503, body: {} }] }, [answers[0], { statusCode: 503, body: {} }])[0].json;
ok('a settle the ledger did not take is named as open', r.settled_now === 1 && r.open === refsHere[3].ref + ' status 503' && r.settled_usd === 0.42);
r = run(code('Read the settles'), { 'Plan the settles': planned([ref('run', 'settled', { reserved_usd: 1, spent_usd: 1 })]) }, [planned([])])[0].json;
ok('nothing to settle still gives one item with what the execution settled itself', r.any === true && r.settled_now === 0 && r.settled_usd === 1 && r.reserved_usd === 1);
r = run(code('Read the settles'), { 'Plan the settles': planned([ref('run', 'reserved')], { too_old: true }) }, [{}])[0].json;
ok('refs that are too old count for nothing', r.any === false && r.reserved_usd === 0);

const closedRow = run(code('Read the settles'), { 'Plan the settles': planned(refsHere), 'Work out the settles': closings, 'Settle the holds': answers }, answers)[0].json;
const fails = failure('Issue to pull request', 645, { mode: 'evaluation' });
let row = run(code('Run log row'), { 'Describe the failure': fails, 'Read the settles': closedRow }, [{}])[0].json;
ok('a row is written when the execution has none', row.write === true && row.row.cause === 'execution_stopped' && row.row.outcome === 'failed' && row.row.stage === '' && row.row.execution_id === '645', JSON.stringify(row));
ok('the row carries the issue, the source, the budget and how n8n ran it', row.row.issue_key === 'ABC-7' && row.row.source === 'loop' && row.row.budget_reserved_usd === 6.52 && row.row.budget_settled_usd === 1.17 && row.row.budget_notice === 'anthropic' && row.row.detail.endsWith('Mode evaluation.') && row.row.started_at === '2026-12-09T10:10:00.000Z');
row = run(code('Run log row'), { 'Describe the failure': fails, 'Read the settles': closedRow }, [{ id: 31, execution_id: '645' }])[0].json;
ok('no row is written when the execution wrote its own', row.write === false && row.has === true);
row = run(code('Run log row'), { 'Describe the failure': fails, 'Read the settles': closedRow }, [{ error: 'unreadable' }])[0].json;
ok('no row is written when the Run log cannot be read', row.write === false && row.readable === false);
const replayClosed = { ...closedRow, source: 'replay' };
row = run(code('Run log row'), { 'Describe the failure': fails, 'Read the settles': replayClosed }, [{}])[0].json;
ok('a replay\'s row keeps the source replay', row.write === true && row.row.source === 'replay');

const notice = (ranNodes) => run(code('Compose the notice'), ranNodes, [{}])[0].json;
const base = { 'Describe the failure': fails, 'Plan the look': { look: true, why: '', execution: 'e645' } };
let n = notice({ ...base, 'Read the settles': closedRow, 'Run log row': { write: true, readable: true, has: false }, 'Write the row': [{ id: 77 }] });
ok('the notice says what was settled and that the row was written', n.event === 'execution_failed' && n.text.startsWith(fails.text) && n.text.includes('settled, 2 holds, 1 with what the run metered') && n.text.includes('USD 1.17 of USD 6.52') && n.text.includes('cause execution_stopped') && n.execution_id === '645', n.text);
n = notice({ ...base, 'Read the settles': { ...closedRow, open: 'e645-x status 503' }, 'Run log row': { write: true, readable: true, has: false }, 'Write the row': [{}] });
ok('the notice names a hold that was not settled and a row the table did not take', n.text.includes('Not settled: e645-x status 503') && n.text.includes('scripts/ledger.py settle') && n.text.includes('did not take its row'));
n = notice({ ...base, 'Read the settles': { ...closedRow, known: false, status: 503 } });
ok('a ledger that did not answer is said, with what to do', n.text.includes('did not list what it held (status 503)') && n.text.includes('scripts/ledger.py open') && n.text.includes('never press Retry'));
n = notice({ ...base, 'Read the settles': { ...closedRow, any: false } });
ok('an execution that held nothing says so', n.text.endsWith('It held nothing in the ledger.'));
n = notice({ ...base, 'Read the settles': { ...closedRow, too_old: true } });
ok('refs that are too old are said and left alone', n.text.includes('older execution') && n.text.includes('nothing was settled'));
n = notice({ 'Describe the failure': failure('Weekly safety checks', 3), 'Plan the look': { look: false, why: 'other_workflow', execution: '' } });
ok('another workflow\'s failure says that nothing was settled for it', n.text.includes('settles only the holds of the loop and of a probe'));
n = notice({ 'Describe the failure': failure('Issue to pull request', 3), 'Plan the look': { look: false, why: 'no_configuration', execution: '' } });
ok('a missing configuration is said', n.text.includes('stored configuration could not be read'));
n = notice({ ...base, 'Read the settles': { ...closedRow, settled_now: 0 }, 'Run log row': { write: false, readable: true, has: true } });
ok('an execution that settled before it stopped and has its row says both', n.text.includes('had settled what it held before it stopped') && n.text.includes('Its own row is in the Run log.'));

// ------------------------------------------------------------ the wiring

ok('the nodes are wired in order, and every way ends at the notice', missingEdges(FILE, [
  ['An execution failed', 0, 'Describe the failure'],
  ['Describe the failure', 0, 'Read configuration'],
  ['Read configuration', 0, 'Plan the look'],
  ['Plan the look', 0, 'Look in the ledger?'],
  ['Look in the ledger?', 0, 'Read the holds'],
  ['Look in the ledger?', 1, 'Compose the notice'],
  ['Read the holds', 0, 'Plan the settles'],
  ['Plan the settles', 0, 'Anything held?'],
  ['Anything held?', 0, 'Read the runs'],
  ['Anything held?', 1, 'Read the settles'],
  ['Read the runs', 0, 'Work out the settles'],
  ['Work out the settles', 0, 'Settle the holds'],
  ['Settle the holds', 0, 'Read the settles'],
  ['Read the settles', 0, 'Any of its refs?'],
  ['Any of its refs?', 0, 'Read its rows'],
  ['Any of its refs?', 1, 'Compose the notice'],
  ['Read its rows', 0, 'Run log row'],
  ['Run log row', 0, 'Write the row?'],
  ['Write the row?', 0, 'Shape the row'],
  ['Write the row?', 1, 'Ask about the issue'],
  ['Shape the row', 0, 'Write the row'],
  ['Write the row', 0, 'Ask about the issue'],
  ['Compose the notice', 0, 'Write the notice'],
]) === '');
ok('the IF nodes test what their names say', conditionOf(FILE, 'Look in the ledger?') === '$json.look === true' && conditionOf(FILE, 'Anything held?') === '$json.none !== true'
  && conditionOf(FILE, 'Any of its refs?') === '$json.any === true' && conditionOf(FILE, 'Write the row?') === '$json.write === true');
ok('the holds are read from the execution\'s route and the runs from the runner', paramsOf(FILE, 'Read the holds').url === '={{ $json.control }}/ledger/executions/{{ $json.execution }}'
  && paramsOf(FILE, 'Read the runs').url.endsWith('/reservations/{{ $json.hold.ref }}'));
end();
