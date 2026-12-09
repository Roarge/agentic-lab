// Recording one real stream (D-140): what is asked for, what the hold is settled with, and what is answered.
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, edge, paramsOf, run, runsThrough } from './lib.mjs';

const FILE = 'record-a-stream.js';
const code = codeNodes(FILE);
const { ok, end } = counter();

const config = {
  control: { url: 'http://control-api:8091' },
  runner: { url: 'http://runner-api:8090' },
  models: {
    'claude-haiku-5-5': { provider: 'anthropic', api_model: 'claude-haiku-5-5', upstream: 'https://api.anthropic.com', auth_header: 'x-api-key', prices: { input: 0.1, output: 0.5 } },
    'hy4-flash': { provider: 'fireworks', api_model: 'accounts/fireworks/models/hy4-flash', upstream: 'https://api.fireworks.ai/inference', auth_header: 'bearer', prices: { input: 0.07, output: 0.281 } },
  },
};
const prepare = (model) => run(code('Prepare the recording'), { 'Receive request': { body: { model } } }, [{ name: 'loop', value: JSON.stringify(config) }], { executionId: 42 })[0].json;

let p = prepare('hy4-flash');
ok('a configured model is recorded with its api model, upstream and auth header', p.known === true && p.body.model === 'accounts/fireworks/models/hy4-flash' && p.body.upstream === 'https://api.fireworks.ai/inference' && p.body.auth_header === 'bearer');
ok('the prompt is a few words and the answer at most 32 tokens', p.body.prompt.split(' ').length <= 6 && p.body.max_tokens === 32);
ok('the hold is a run\'s, of one cent, at the model\'s provider, and the body names it', p.hold.kind === 'run' && p.hold.usd === 0.01 && p.hold.provider === 'fireworks' && p.body.reservation_ref === p.hold.ref && /^rec42-/.test(p.hold.ref));
ok('the ref has the form the runner takes', /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(p.hold.ref), p.hold.ref);
config.models['glm-5p3-flash'] = { provider: 'fireworks', api_model: 'accounts/fireworks/models/glm-5p3-flash', upstream: 'https://api.fireworks.ai/inference', auth_header: 'bearer', prices: { input: 0.15, output: 0.5 } };
config.models['claude-opus-5-5'] = { provider: 'anthropic', api_model: 'claude-opus-5-5', upstream: 'https://api.anthropic.com', auth_header: 'x-api-key', prices: { input: 4, output: 20 } };
p = prepare('glm-5p3-flash');
ok('a model that is not the cheapest of its provider is refused, and nothing is held', p.known === false && p.answer.outcome === 'not_the_cheapest' && p.hold === undefined);
p = prepare('claude-opus-5-5');
ok('so is a dearer Anthropic model', p.answer && p.answer.outcome === 'not_the_cheapest');
ok('the cheapest of each is taken', prepare('hy4-flash').known === true && prepare('claude-haiku-5-5').known === true);
config.models['hy4-flash-twin'] = { ...config.models['hy4-flash'] };
ok('a tie for the cheapest is refused, as neither is the one', prepare('hy4-flash').known === false);
delete config.models['hy4-flash-twin'];
p = prepare('gpt-unknown');
ok('a model the configuration lacks is answered as unknown, and nothing is held', p.known === false && p.answer.outcome === 'unknown_model' && p.hold === undefined);

const prep = prepare('claude-haiku-5-5');
const recording = { path: '/v1/messages', status: 200, content_type: 'text/event-stream', bytes: 10, truncated: false, complete: true, body_base64: 'ZXZlbnQ6IG1lc3NhZ2Vfc3RvcA==' };
const close = (rec) => {
  const ran = { 'Prepare the recording': prep, 'Assess the budget': { ok: true, cause: '', check_ref: '' } };
  if (rec !== undefined) ran['Record with the Anthropic key'] = rec;
  return run(code('Close the budget'), ran, [rec ?? {}])[0].json;
};
const requests = (over = {}) => ({ forwarded: 1, in_flight: 0, upstream_failures: 0, unmetered_success_responses: 0, incomplete_streams: 0, ...over });
const recorded = (over = {}, cost = '0.000021') => ({ statusCode: 200, body: { model: 'claude-haiku-5-5', request: { method: 'POST', path: '/v1/messages', body: {} }, client_exit: 0, recording, usage: { totals: { cost_usd: cost, tokens: { input: 14, output: 9 } }, requests: requests(over) }, cost_usd: cost } });

let c = close(recorded());
ok('a recording with every request metered is settled with what the proxy metered', c.settle.usd === 0.000021 && c.settle.ref === prep.hold.ref && c.settle.source === 'probe');
ok('and answered with the recording, the request and the metered tokens', c.answer.outcome === 'recorded' && c.answer.recording.body_base64 === recording.body_base64 && c.answer.metered.output === 9 && c.answer.model === 'claude-haiku-5-5' && c.answer.provider === 'anthropic' && c.answer.requests_unmetered === 0);
c = close(recorded({ in_flight: 1 }, '0.000000'));
ok('a request still in flight when the usage was read settles all that was held', c.settle.usd === 0.01, String(c.settle.usd));
c = close(recorded({ incomplete_streams: 1 }, '0.000004'));
ok('a stream that never ended settles all that was held, not its partial cost', c.settle.usd === 0.01, String(c.settle.usd));
c = close(recorded({ upstream_failures: 1 }, '0.020000'));
ok('an unmetered request whose metered cost is above the hold settles the metered cost', c.settle.usd === 0.02, String(c.settle.usd));
c = close({ statusCode: 200, body: { recording: null, cost_usd: '0.000021', usage: { totals: {} } } });
ok('usage without the counts of requests settles all that was held', c.settle.usd === 0.01 && c.answer.outcome === 'not_recorded');
c = close(recorded({ forwarded: 0 }, '0.000000'));
ok('a recording that forwarded no request settles nothing', c.settle.usd === 0, String(c.settle.usd));
c = close({ statusCode: 409, body: { error: 'the reservation has already started a run', code: 'reservation_used' } });
ok('a refusal before anything was sent settles nothing', c.settle.usd === 0 && c.answer.outcome === 'not_recorded' && c.answer.code === 'reservation_used');
c = close({ statusCode: 503, body: { error: 'the stream could not be recorded, and nothing was sent', code: 'recording_not_started' } });
ok('a proxy that did not start settles nothing', c.settle.usd === 0);
c = close({ statusCode: 503, body: { error: 'the stream could not be recorded, and the request may have been sent', code: 'recording_failed' } });
ok('a request that may have been sent settles all that was held', c.settle.usd === 0.01);
c = close({ error: { message: 'timeout' } });
ok('no answer from the runner settles all that was held', c.settle.usd === 0.01);

const assess = (answer) => run(code('Assess the budget'), { 'Prepare the recording': prep }, [answer])[0].json;
let b = assess({ statusCode: 200, body: { allowed: true, ref: prep.hold.ref, provider: 'anthropic' } });
ok('a confirmed hold goes on', b.ok === true && b.check_ref === '');
b = assess({ statusCode: 503, body: { error: 'the loop is stopped' } });
ok('a stopped loop holds nothing and ends the recording, with no ref to look up', b.ok === false && b.cause === 'loop_stopped' && b.check_ref === '');
b = assess({ statusCode: 409, body: { allowed: false, line: 'month' } });
ok('a refusal by the month line ends it as budget_month', b.ok === false && b.cause === 'budget_month');
b = assess({ error: { message: 'timeout' } });
ok('no answer ends it, and names the ref that may be held', b.ok === false && b.check_ref === prep.hold.ref);

// The control service's own texts, read from its source, so a changed text shows here.
const ledgerSource = readFileSync(new URL('../../services/control/src/ledger.ts', import.meta.url), 'utf8');
const serverSource = readFileSync(new URL('../../services/control/src/server.ts', import.meta.url), 'utf8');
const TEXT = Object.fromEntries([...ledgerSource.slice(ledgerSource.indexOf('export const LEDGER_TEXT')).matchAll(/^  (\w+): (['"])(.*?)\2,$/gm)].map((m) => [m[1], m[3]]));
const STOPPED = /STOPPED_BODY = \{ error: '([^']+)' \}/.exec(serverSource)[1];
ok('the texts were found', ['full', 'nearlyFull', 'tooManyOpen', 'clockBehind', 'outcomeUnknown', 'unreadable', 'missing', 'unwritable', 'changed', 'notWritten'].every((k) => typeof TEXT[k] === 'string') && STOPPED === 'the loop is stopped');
const refusals = [
  ['the stop switch', 503, { error: STOPPED }, 'loop_stopped'],
  ['a full journal', 503, { error: TEXT.full }, 'ledger_full'],
  ['a nearly full journal', 503, { error: TEXT.nearlyFull }, 'ledger_nearly_full'],
  ['too many open reservations', 503, { error: TEXT.tooManyOpen }, 'ledger_too_many_open'],
  ['a clock behind the journal', 503, { error: TEXT.clockBehind, code: 'clock_behind' }, 'ledger_clock_behind'],
  ['an unreadable journal', 503, { error: TEXT.unreadable }, 'ledger_unavailable'],
  ['a missing journal', 503, { error: TEXT.missing }, 'ledger_unavailable'],
  ['an unwritable journal', 503, { error: TEXT.unwritable }, 'ledger_unavailable'],
  ['a changed journal', 503, { error: TEXT.changed }, 'ledger_unavailable'],
  ['a write that was taken back', 500, { error: TEXT.notWritten }, 'ledger_not_written'],
];
for (const [what, statusCode, body, cause] of refusals) {
  b = assess({ statusCode, body });
  ok(`${what} is named by its own cause, holds nothing and names no ref`, b.ok === false && b.cause === cause && b.check_ref === '', JSON.stringify(b));
}
b = assess({ statusCode: 503, body: { error: TEXT.outcomeUnknown, code: 'outcome_unknown' } });
ok('a write whose outcome is not known names the hold that may be in the journal, under a cause of its own', b.ok === false && b.cause === 'ledger_outcome_unknown' && b.check_ref === prep.hold.ref, JSON.stringify(b));
b = assess({ statusCode: 503, body: { error: 'something new' } });
ok('a 503 with a text not named here may hide a hold, and names it', b.ok === false && b.cause === 'budget_unavailable' && b.check_ref === prep.hold.ref);
b = assess({ statusCode: 502, body: {} });
ok('so does another fault on the far side', b.cause === 'budget_unavailable' && b.check_ref === prep.hold.ref);

const answer = (closing, settle) => {
  const ran = { 'Prepare the recording': prep, 'Close the budget': closing };
  if (settle) ran['Settle the budget'] = settle;
  return run(code('The answer'), ran, [{}])[0].json;
};
c = close(recorded());
let a = answer(c, { statusCode: 200, body: { settled: true, ref: c.settle.ref, spent_usd: 0.000021 } });
ok('the answer says what was settled', a.outcome === 'recorded' && a.budget_settled_usd === 0.000021 && a.budget_open === '' && a.settle_usd === 0.000021);
a = answer(c, { statusCode: 500, body: {} });
ok('and names a hold that is still open, with the amount to settle it with', a.budget_open === c.settle.ref && a.budget_settled_usd === null && a.settle_usd === 0.000021);
a = run(code('The answer'), { 'Prepare the recording': prep, 'Assess the budget': { ok: false, cause: 'loop_stopped', check_ref: '' } }, [{}])[0].json;
ok('a hold that was not confirmed is answered with its cause, and nothing open', a.outcome === 'loop_stopped' && a.budget_open === '' && a.budget_settled_usd === null);
a = run(code('The answer'), { 'Prepare the recording': prepare('nope') }, [{}])[0].json;
ok('an unknown model is answered as such', a.outcome === 'unknown_model');

ok('a hold that was not confirmed goes to the answer, never to the settle', edge(FILE, 'Budget held?', 1, 'The answer') && !edge(FILE, 'Budget held?', 1, 'Close the budget'));
ok('nothing is recorded before the hold is confirmed', runsThrough(FILE, 'Reserve the budget', 'Assess the budget', 'Budget held?', 'Anthropic model?'));
ok('each provider is asked with its own key, at the runner', paramsOf(FILE, 'Record with the Anthropic key').nodeCredentialType === 'anthropicApi' && paramsOf(FILE, 'Record with the Fireworks key').genericAuthType === 'httpBearerAuth'
  && ['Record with the Anthropic key', 'Record with the Fireworks key'].every((n) => paramsOf(FILE, n).url.endsWith('/stream-recordings')));
ok('both lead to the close, which settles before the answer', edge(FILE, 'Record with the Anthropic key', 0, 'Close the budget') && edge(FILE, 'Record with the Fireworks key', 0, 'Close the budget')
  && runsThrough(FILE, 'Close the budget', 'Settle the budget', 'The answer', 'Answer'));

end();
