// Source of the n8n workflow "Check for new models" (D-144). Once a week it reads the list of models that Anthropic
// and Fireworks serve, through the runner, which starts an egress proxy for each list and never arms it, so the key
// goes on the request in the proxy as it does in a run. It compares each list with the models of the loop's
// configuration and with the list it kept the week before, writes a notice for a model that is new or for a configured
// model that is no longer listed, and keeps the list in the data table "Model lists". It decides nothing and admits
// nothing: a new model reaches the loop through config/models.yaml as a candidate and the replays of D-057.
//
// It asks every day and lists only when a list is a week old, because the machine it runs on is not always on. A list
// that could not be read is tried again a day later. It files no issue anywhere. A node names its credential by type
// and name, never by id (D-094). The id of "Model lists" is set when the table is created in n8n.
import { workflow, newCredential, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

const everyDay = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.3,
  config: { name: 'Every day', parameters: { rule: { interval: [{ field: 'days', daysInterval: 1, triggerAtHour: 7, triggerAtMinute: 40 }] } } }
});

const readConfiguration = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read configuration',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'KdqeuJdfTzCn26uy', cachedResultName: 'Loop configuration' },
      matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'name', condition: 'eq', keyValue: 'loop' }] },
      returnAll: false,
      limit: 1
    }
  }
});

const readTheLastLists = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the last lists',
    alwaysOutputData: true,
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'BbCIYp9w0zusYoRq', cachedResultName: 'Model lists' },
      returnAll: true
    }
  }
});

const planTheCheck = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Plan the check',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// A list is read again when it is a week old, and a list that could not be read is tried again a day later. Both
// providers are listed together, since a list costs nothing. A time that cannot be read, or one ahead of the clock,
// counts as never.
const config = JSON.parse($('Read configuration').first().json.value);
const rows = $input.all().map((i) => i.json).filter((r) => r && typeof r.provider === 'string');
const now = Date.now();
const DAY = 86400000;
const when = (t) => { const v = Date.parse(typeof t === 'string' ? t : ''); return Number.isFinite(v) && v <= now ? v : 0; };
const due = ['anthropic', 'fireworks'].some((p) => {
  const row = rows.find((r) => r.provider === p);
  return !row || (now - when(row.listed_at) >= 7 * DAY && now - when(row.tried_at) >= DAY);
});
if (!due) return [];
return [{ json: { runner: config.runner.url } }];`
    }
  }
});

// Each list is one request to the runner, which answers with the ids alone. A request that fails goes on, and
// Compare the lists reads the failure. The wait of 900 seconds is longer than the runner can take: up to 220 seconds
// for the proxy to be ready, 450 for the list and 10 for the disarm, besides the network and the containers.
const listAnthropicModels = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'List Anthropic models',
    credentials: { anthropicApi: newCredential('Anthropic account') },
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Plan the check").first().json.runner }}/model-lists'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'anthropicApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: '{"provider":"anthropic"}',
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 900000 }
    }
  }
});

const listFireworksModels = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'List Fireworks models',
    credentials: { httpBearerAuth: newCredential('Bearer Auth account') },
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Plan the check").first().json.runner }}/model-lists'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpBearerAuth',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: '{"provider":"fireworks"}',
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 900000 }
    }
  }
});

const compareTheLists = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Compare the lists',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// For each provider, the ids it lists now beside the models of the configuration and the list kept last time. A model is
// new when it was not listed last time and is not configured. A configured model is reported when it is not listed now
// and was listed last time, or when it was added to the configuration since. So each change is reported once, and a
// list read for the first time is kept with a notice that says so. A list that could not be read keeps the one before.
const config = JSON.parse($('Read configuration').first().json.value);
const rows = $('Read the last lists').all().map((i) => i.json).filter((r) => r && typeof r.provider === 'string');
const answers = { anthropic: $('List Anthropic models').first().json, fireworks: $('List Fireworks models').first().json };
const NAMES = { anthropic: 'Anthropic', fireworks: 'Fireworks' };
const ID = new RegExp('^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$');
const at = new Date().toISOString();
const notices = [];
const keep = [];
const notice = (event, text) => notices.push({ at, event, text, workflow: 'Check for new models', execution_id: String($execution.id), sent: false, seen: false });
const show = (ids) => ids.filter((id, i) => i < 20).join(', ') + (ids.length > 20 ? ' and ' + (ids.length - 20) + ' more' : '');
const plain = (t) => cut(String(t).replace(/[\\u0000-\\u001f\\u007f]+/g, ' ').trim(), 200);
const idsOf = (text) => {
  try {
    const list = JSON.parse(typeof text === 'string' ? text : '');
    return Array.isArray(list) && list.every((id) => typeof id === 'string') ? list : null;
  } catch (e) {
    return null;
  }
};
const admission = ' To try one, add it to config/models.yaml as a candidate, which the router cannot choose, and admit it by the replays of merged issues (D-057, GitHub issue 45).';
for (const p of ['anthropic', 'fireworks']) {
  const configured = [...new Set(Object.values(config.models || {}).filter((m) => m && m.provider === p).map((m) => m.api_model))].sort();
  const res = answers[p] || {};
  const body = res.body && typeof res.body === 'object' ? res.body : {};
  const listed = res.statusCode === 200 && Array.isArray(body.ids) && body.ids.every((id) => typeof id === 'string' && ID.test(id)) ? [...new Set(body.ids)].sort() : null;
  const before = rows.find((r) => r.provider === p) || null;
  if (listed === null) {
    const why = typeof res.statusCode === 'number'
      ? 'The runner answered ' + res.statusCode + (typeof body.error === 'string' && body.error ? ' that ' + plain(body.error) : '') + '.'
      : 'The runner did not answer.';
    notice('models_not_listed', NAMES[p] + "'s list of models could not be read. " + why + ' The check tries again in a day. See the runbook.');
    keep.push({ provider: p, ids: before && typeof before.ids === 'string' ? before.ids : '', listed_at: before && typeof before.listed_at === 'string' ? before.listed_at : '', tried_at: at });
    continue;
  }
  const unlistedNow = configured.filter((id) => !listed.includes(id));
  const previous = before ? idsOf(before.ids) : null;
  if (previous === null) {
    const unknown = listed.filter((id) => !configured.includes(id));
    notice('models_first_list', NAMES[p] + ' lists ' + listed.length + ' models, ' + unknown.length + ' of them not in config/models.yaml. The list is kept, and the next check reports what is new since.'
      + (unlistedNow.length > 0 ? ' Configured and not listed: ' + show(unlistedNow) + '. See the runbook.' : ' Every configured model is listed.'));
  } else {
    const fresh = listed.filter((id) => !previous.includes(id) && !configured.includes(id));
    const unlistedBefore = configured.filter((id) => !previous.includes(id));
    const gone = unlistedNow.filter((id) => !unlistedBefore.includes(id));
    if (fresh.length > 0) notice('models_new', NAMES[p] + ' lists ' + fresh.length + (fresh.length === 1 ? ' model' : ' models') + ' that ' + (fresh.length === 1 ? 'was' : 'were') + ' not listed at the last check and ' + (fresh.length === 1 ? 'is' : 'are') + ' not in config/models.yaml: ' + show(fresh) + '.' + admission);
    if (gone.length > 0) notice('models_gone', NAMES[p] + ' no longer lists ' + (gone.length === 1 ? 'a model' : gone.length + ' models') + ' in config/models.yaml: ' + show(gone) + '. A run on ' + (gone.length === 1 ? 'it' : 'them') + ' may be refused by the provider. See the runbook.');
  }
  keep.push({ provider: p, ids: JSON.stringify(listed), listed_at: at, tried_at: at });
}
return [{ json: { notices, keep } }];`
    }
  }
});

const anythingToSay = ifElse({
  version: 2.2,
  config: {
    name: 'Anything to say?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.notices.length > 0 }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const noticesToWrite = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Notices to write',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `return $('Compare the lists').first().json.notices.map((n) => ({ json: n }));`
    }
  }
});

const writeTheNotices = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the notices',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

// The lists are kept only after the notices are written, so a notice that could not be written is written again by the
// next check, which still finds the change.
const listsToKeep = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Lists to keep',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `return $('Compare the lists').first().json.keep.map((row) => ({ json: row }));`
    }
  }
});

const column = (id) => ({ id, displayName: id, required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true });

const keepTheLists = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Keep the lists',
    parameters: {
      resource: 'row',
      operation: 'upsert',
      dataTableId: { __rl: true, mode: 'id', value: 'BbCIYp9w0zusYoRq', cachedResultName: 'Model lists' },
      matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'provider', condition: 'eq', keyValue: expr('{{ $json.provider }}') }] },
      columns: {
        mappingMode: 'defineBelow',
        value: { provider: expr('{{ $json.provider }}'), ids: expr('{{ $json.ids }}'), listed_at: expr('{{ $json.listed_at }}'), tried_at: expr('{{ $json.tried_at }}') },
        schema: [column('provider'), column('ids'), column('listed_at'), column('tried_at')]
      }
    }
  }
});

export default workflow('check-for-new-models', 'Check for new models', { executionOrder: 'v1', timezone: 'Europe/Oslo' })
  .add(everyDay)
  .to(readConfiguration)
  .to(readTheLastLists)
  .to(planTheCheck)
  .to(listAnthropicModels)
  .to(listFireworksModels)
  .to(compareTheLists)
  .to(anythingToSay
    .onTrue(noticesToWrite.to(writeTheNotices).to(listsToKeep.to(keepTheLists)))
    .onFalse(listsToKeep));
