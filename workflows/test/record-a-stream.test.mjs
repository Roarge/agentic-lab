// Recording one real stream (D-140): what is asked for, what the hold is settled with, and what is answered.
import { cases as counter, codeNodes, edge, paramsOf, run, runsThrough } from './lib.mjs';

const FILE = 'record-a-stream.js';
const code = codeNodes(FILE);
const { ok, end } = counter();

const config = {
  control: { url: 'http://control-api:8091' },
  runner: { url: 'http://runner-api:8090' },
  models: {
    'claude-haiku-5-5': { provider: 'anthropic', api_model: 'claude-haiku-5-5', upstream: 'https://api.anthropic.com', auth_header: 'x-api-key' },
    'hy4-flash': { provider: 'fireworks', api_model: 'accounts/fireworks/models/hy4-flash', upstream: 'https://api.fireworks.ai/inference', auth_header: 'bearer' },
  },
};
const prepare = (model) => run(code('Prepare the recording'), { 'Receive request': { body: { model } } }, [{ name: 'loop', value: JSON.stringify(config) }], { executionId: 42 })[0].json;

let p = prepare('hy4-flash');
ok('a configured model is recorded with its api model, upstream and auth header', p.known === true && p.body.model === 'accounts/fireworks/models/hy4-flash' && p.body.upstream === 'https://api.fireworks.ai/inference' && p.body.auth_header === 'bearer');
ok('the prompt is a few words and the answer at most 32 tokens', p.body.prompt.split(' ').length <= 6 && p.body.max_tokens === 32);
ok('the hold is a run\'s, of one cent, at the model\'s provider, and the body names it', p.hold.kind === 'run' && p.hold.usd === 0.01 && p.hold.provider === 'fireworks' && p.body.reservation_ref === p.hold.ref && /^rec42-/.test(p.hold.ref));
ok('the ref has the form the runner takes', /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(p.hold.ref), p.hold.ref);
p = prepare('gpt-unknown');
ok('a model the configuration lacks is answered as unknown, and nothing is held', p.known === false && p.answer.outcome === 'unknown_model' && p.hold === undefined);

const prep = prepare('claude-haiku-5-5');
const recording = { path: '/v1/messages', status: 200, content_type: 'text/event-stream', bytes: 10, truncated: false, complete: true, body_base64: 'ZXZlbnQ6IG1lc3NhZ2Vfc3RvcA==' };
const close = (rec, budget = { ok: true, cause: '', lost: false }) => {
  const ran = { 'Prepare the recording': prep, 'Assess the budget': budget };
  if (rec !== undefined) ran['Record with the Anthropic key'] = rec;
  return run(code('Close the budget'), ran, [rec ?? budget])[0].json;
};
const recorded = { statusCode: 200, body: { model: 'claude-haiku-5-5', request: { method: 'POST', path: '/v1/messages', body: {} }, client_exit: 0, recording, usage: { totals: { cost_usd: '0.000021', tokens: { input: 14, output: 9 } } }, cost_usd: '0.000021' } };

let c = close(recorded);
ok('a recording is settled with what the proxy metered', c.none === false && c.settle.usd === 0.000021 && c.settle.ref === prep.hold.ref && c.settle.source === 'probe');
ok('and answered with the recording, the request and the metered tokens', c.answer.outcome === 'recorded' && c.answer.recording.body_base64 === recording.body_base64 && c.answer.metered.output === 9 && c.answer.model === 'claude-haiku-5-5' && c.answer.provider === 'anthropic');
c = close({ statusCode: 409, body: { error: 'the reservation has already started a run', code: 'reservation_used' } });
ok('a refusal before anything was sent settles nothing', c.settle.usd === 0 && c.answer.outcome === 'not_recorded' && c.answer.code === 'reservation_used');
c = close({ statusCode: 503, body: { error: 'the stream could not be recorded, and nothing was sent', code: 'recording_not_started' } });
ok('a proxy that did not start settles nothing', c.settle.usd === 0);
c = close({ statusCode: 503, body: { error: 'the stream could not be recorded, and the request may have been sent', code: 'recording_failed' } });
ok('a request that may have been sent settles all that was held', c.settle.usd === 0.01);
c = close({ error: { message: 'timeout' } });
ok('no answer from the runner settles all that was held', c.settle.usd === 0.01);
c = close(undefined, { ok: false, cause: 'budget_month', lost: false });
ok('a refused hold has nothing to settle, and says why', c.none === true && c.answer.outcome === 'budget_month');
c = close(undefined, { ok: false, cause: 'budget_unavailable', lost: true });
ok('a hold that may have been made is settled whole', c.none === false && c.settle.usd === 0.01);
c = close({ statusCode: 200, body: { recording: null, cost_usd: '0.000021', usage: {} } });
ok('an answer without a recording is not recorded, and is settled with what was metered', c.answer.outcome === 'not_recorded' && c.settle.usd === 0.000021);

const answer = (closing, settle) => {
  const ran = { 'Prepare the recording': prep, 'Close the budget': closing };
  if (settle) ran['Settle the budget'] = settle;
  return run(code('The answer'), ran, [{}])[0].json;
};
c = close(recorded);
let a = answer(c, { statusCode: 200, body: { settled: true, ref: c.settle.ref, spent_usd: 0.000021 } });
ok('the answer says what was settled', a.outcome === 'recorded' && a.budget_settled_usd === 0.000021 && a.budget_open === '');
a = answer(c, { statusCode: 500, body: {} });
ok('and names a hold that is still open', a.budget_open === c.settle.ref && a.budget_settled_usd === null);
a = run(code('The answer'), { 'Prepare the recording': prepare('nope') }, [{}])[0].json;
ok('an unknown model is answered as such', a.outcome === 'unknown_model');

ok('nothing is recorded before the hold is confirmed', runsThrough(FILE, 'Reserve the budget', 'Assess the budget', 'Budget held?', 'Anthropic model?') && edge(FILE, 'Budget held?', 1, 'Close the budget'));
ok('each provider is asked with its own key, at the runner', paramsOf(FILE, 'Record with the Anthropic key').nodeCredentialType === 'anthropicApi' && paramsOf(FILE, 'Record with the Fireworks key').genericAuthType === 'httpBearerAuth'
  && ['Record with the Anthropic key', 'Record with the Fireworks key'].every((n) => paramsOf(FILE, n).url.endsWith('/stream-recordings')));
ok('both lead to the close, which settles before the answer', edge(FILE, 'Record with the Anthropic key', 0, 'Close the budget') && edge(FILE, 'Record with the Fireworks key', 0, 'Close the budget')
  && runsThrough(FILE, 'Close the budget', 'Something to settle?', 'Settle the budget', 'The answer', 'Answer'));

end();
