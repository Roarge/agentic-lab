// The weekly check for new models (D-144): when it lists, what it compares, which notices it writes and what it keeps.
// The answers of the runner are made up in the form POST /model-lists gives them.
import { cases as counter, codeNodes, edge, paramsOf, run, runsThrough } from './lib.mjs';

const FILE = 'check-for-new-models.js';
const code = codeNodes(FILE);
const { ok, end } = counter();

const config = {
  runner: { url: 'http://runner-api:8090' },
  models: {
    'claude-haiku-5-5': { provider: 'anthropic', api_model: 'claude-haiku-5-5' },
    'claude-opus-5-5': { provider: 'anthropic', api_model: 'claude-opus-5-5' },
    'hy4-flash': { provider: 'fireworks', api_model: 'accounts/fireworks/models/hy4-flash' },
  },
};
const configRow = { name: 'loop', value: JSON.stringify(config) };
const DAY = 86400000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const row = (provider, ids, listed, tried = listed) => ({ provider, ids: ids === null ? '' : JSON.stringify(ids), listed_at: listed, tried_at: tried });
const listed = (ids) => ({ statusCode: 200, body: { provider: 'x', ids, pages: 1, dropped: 0 } });

// Plan the check
const plan = (rows) => run(code('Plan the check'), { 'Read configuration': configRow }, rows.length > 0 ? rows : [{}]);
ok('a first check lists', plan([]).length === 1 && plan([])[0].json.runner === 'http://runner-api:8090');
ok('lists a week old are listed again', plan([row('anthropic', [], ago(8)), row('fireworks', [], ago(8))]).length === 1);
ok('lists of this week are not', plan([row('anthropic', [], ago(2)), row('fireworks', [], ago(2))]).length === 0);
ok('one provider without a list is enough', plan([row('anthropic', [], ago(2))]).length === 1);
ok('a list that failed today is tried again only tomorrow', plan([row('anthropic', [], ago(9), ago(0.5)), row('fireworks', [], ago(2))]).length === 0
  && plan([row('anthropic', [], ago(9), ago(1.1)), row('fireworks', [], ago(2))]).length === 1);
ok('a time ahead of the clock counts as never', plan([row('anthropic', [], new Date(Date.now() + 30 * DAY).toISOString()), row('fireworks', [], ago(2))]).length === 1);

// Compare the lists
const compare = (rows, anthropic, fireworks) =>
  run(code('Compare the lists'), {
    'Read configuration': configRow,
    'Read the last lists': rows.length > 0 ? rows : [{}],
    'List Anthropic models': anthropic,
    'List Fireworks models': fireworks,
  }, [fireworks], { executionId: 77 })[0].json;
const events = (out) => out.notices.map((n) => n.event).sort().join(',');
const notice = (out, event) => out.notices.find((n) => n.event === event);
const kept = (out, provider) => out.keep.find((k) => k.provider === provider);

const A_NOW = ['claude-haiku-5-5', 'claude-opus-5-5', 'claude-old-4'];
const F_NOW = ['accounts/fireworks/models/hy4-flash', 'accounts/fireworks/models/other'];

let out = compare([], listed(A_NOW), listed(F_NOW));
ok('a first list is kept with a notice of its own, one for each provider', events(out) === 'models_first_list,models_first_list', events(out));
ok('the first notice counts what is not configured', notice(out, 'models_first_list').text.startsWith('Anthropic lists 3 models, 1 of them not in config/models.yaml.'), notice(out, 'models_first_list').text);
ok('the list is kept sorted, with the times', kept(out, 'anthropic').ids === JSON.stringify([...A_NOW].sort()) && kept(out, 'anthropic').listed_at === kept(out, 'anthropic').tried_at);
ok('a notice has the columns of the table Notices', JSON.stringify(Object.keys(out.notices[0]).sort()) === JSON.stringify(['at', 'event', 'execution_id', 'seen', 'sent', 'text', 'workflow']) && out.notices[0].execution_id === '77' && out.notices[0].workflow === 'Check for new models');

const before = [row('anthropic', A_NOW, ago(8)), row('fireworks', F_NOW, ago(8))];
out = compare(before, listed(A_NOW), listed(F_NOW));
ok('nothing changed, nothing to say, and both lists are kept again', out.notices.length === 0 && out.keep.length === 2);

out = compare(before, listed([...A_NOW, 'claude-new-6']), listed(F_NOW));
ok('a model that is new since the last list and not configured is reported', events(out) === 'models_new' && notice(out, 'models_new').text.includes('claude-new-6') && notice(out, 'models_new').text.startsWith('Anthropic lists 1 model that was not listed at the last check'), notice(out, 'models_new')?.text);
ok('the notice says how a model is admitted', notice(out, 'models_new').text.includes('candidate') && notice(out, 'models_new').text.includes('D-057'));
ok('an old model that is not configured is not reported again', !notice(out, 'models_new').text.includes('claude-old-4'));

out = compare(before, listed(['claude-haiku-5-5', 'claude-old-4']), listed(F_NOW));
ok('a configured model that is no longer listed is reported', events(out) === 'models_gone' && notice(out, 'models_gone').text.includes('claude-opus-5-5'), events(out));
out = compare([row('anthropic', ['claude-haiku-5-5', 'claude-old-4'], ago(8)), row('fireworks', F_NOW, ago(8))], listed(['claude-haiku-5-5', 'claude-old-4']), listed(F_NOW));
ok('and only once', out.notices.length === 0);
out = compare([row('anthropic', A_NOW, ago(8)), row('fireworks', ['accounts/fireworks/models/other'], ago(8))], listed(A_NOW), listed(['accounts/fireworks/models/other']));
ok('a configured model that was not listed last time either is not reported again', out.notices.length === 0);

out = compare(before, listed([...A_NOW, ...Array.from({ length: 30 }, (_, i) => 'claude-x-' + String(i).padStart(2, '0'))]), listed(F_NOW));
ok('a long list is cut at twenty ids', notice(out, 'models_new').text.includes('and 10 more'), notice(out, 'models_new').text);

out = compare(before, { statusCode: 502, body: { error: 'the list of models could not be read: provider_status (the provider answered 401)', code: 'list_not_read' } }, listed(F_NOW));
ok('a list that could not be read is reported with the runner\'s words', events(out) === 'models_not_listed' && notice(out, 'models_not_listed').text.includes('The runner answered 502 that the list of models could not be read: provider_status (the provider answered 401).'), notice(out, 'models_not_listed')?.text);
ok('and the list before is kept, with the time it was tried', kept(out, 'anthropic').ids === JSON.stringify(A_NOW) && kept(out, 'anthropic').listed_at === before[0].listed_at && kept(out, 'anthropic').tried_at !== before[0].tried_at);
out = compare(before, { error: { message: 'connect ECONNREFUSED' } }, listed(F_NOW));
ok('a runner that does not answer is reported', notice(out, 'models_not_listed').text.includes('The runner did not answer.'));
out = compare(before, listed(['claude-haiku-5-5', 'a model\nwith a line break']), listed(F_NOW));
ok('an answer with something that is not a model id counts as unread', events(out) === 'models_not_listed');
out = compare([], { statusCode: 401, body: { error: 'a model key is required in x-api-key or Authorization: Bearer' } }, listed(F_NOW));
ok('a failed first list keeps no list', kept(out, 'anthropic').ids === '' && kept(out, 'anthropic').listed_at === '');
out = compare(before, { statusCode: 502, body: { error: 'line one\u0000\nline two' } }, listed(F_NOW));
ok('control characters in the runner\'s words become spaces', !/[\u0000-\u001f]/.test(notice(out, 'models_not_listed').text));

out = compare([row('anthropic', null, '', ago(0.5)), row('fireworks', F_NOW, ago(8))], listed(A_NOW), listed(F_NOW));
ok('a row without a list, left by a failed first list, counts as no list', events(out) === 'models_first_list');

// The wiring
const lists = (o) => run(code('Lists to keep'), { 'Compare the lists': o }, [{}]).map((i) => i.json);
const say = (o) => run(code('Notices to write'), { 'Compare the lists': o }, [o]).map((i) => i.json);
out = compare(before, listed([...A_NOW, 'claude-new-6']), listed(F_NOW));
ok('the notices are written one to a row', say(out).length === 1 && say(out)[0].event === 'models_new');
ok('the lists are kept one to a row', lists(out).length === 2);
ok('the lists are kept after the notices are written', runsThrough(FILE, 'Compare the lists', 'Anything to say?', 'Notices to write', 'Write the notices', 'Lists to keep', 'Keep the lists'));
ok('and with nothing to say, straight away', edge(FILE, 'Anything to say?', 1, 'Lists to keep'));
ok('the two lists are read in turn, each with its own key', runsThrough(FILE, 'Plan the check', 'List Anthropic models', 'List Fireworks models', 'Compare the lists')
  && JSON.parse(paramsOf(FILE, 'List Anthropic models').jsonBody).provider === 'anthropic'
  && JSON.parse(paramsOf(FILE, 'List Fireworks models').jsonBody).provider === 'fireworks'
  && paramsOf(FILE, 'List Anthropic models').nodeCredentialType === 'anthropicApi'
  && paramsOf(FILE, 'List Fireworks models').genericAuthType === 'httpBearerAuth');
ok('the lists go to the runner, never to a provider', ['List Anthropic models', 'List Fireworks models'].every((n) => paramsOf(FILE, n).url.endsWith('/model-lists') && paramsOf(FILE, n).url.includes('Plan the check')));
ok('a list is kept under its provider', paramsOf(FILE, 'Keep the lists').operation === 'upsert' && paramsOf(FILE, 'Keep the lists').filters.conditions[0].keyName === 'provider');

ok('n8n waits longer for a list than the runner can take, about 680 seconds at worst', ['List Anthropic models', 'List Fireworks models'].every((n) => paramsOf(FILE, n).options.timeout >= 900000));

end();
