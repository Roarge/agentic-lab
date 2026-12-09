// Source of the n8n workflow "Record a stream" (D-140). It records one real response stream from the cheapest configured model of a provider
// through the runner, which starts an egress proxy, arms it for one request and asks it to keep the response's bytes. The
// request is a prompt of a few words with at most 32 tokens out. The workflow holds a small cap in the ledger first, under
// a ref that says it is a run's, and settles it as a run's hold is settled. scripts/record-streams.py calls it on a local
// address, writes the streams as fixtures, and it is published only while that script runs. A node names its credential
// by type and name, never by id (D-094).
import { workflow, newCredential, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

const receiveRequest = trigger({
  type: 'n8n-nodes-base.webhook',
  version: 2.2,
  config: {
    name: 'Receive request',
    parameters: {
      httpMethod: 'POST',
      path: 'set-when-imported',
      responseMode: 'responseNode',
      options: { ipWhitelist: '127.0.0.1,::1,172.16.0.0/12' }
    }
  }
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

const prepareTheRecording = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Prepare the recording',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// One model of the configuration, a prompt of a few words and a cap of one cent, held in the ledger as a run's (D-064).
const row = $input.first().json;
const config = JSON.parse(row.value);
const asked = $('Receive request').first().json.body || {};
const modelId = typeof asked.model === 'string' ? asked.model : '';
const model = Object.prototype.hasOwnProperty.call(config.models, modelId) ? config.models[modelId] : null;
if (!model) return [{ json: { known: false, answer: { outcome: 'unknown_model', model: cut(modelId, 80) } } }];
// Only the cheapest model of its provider is recorded: the lowest output price, then the lowest input price.
const price = (m) => [Number(m.prices.output), Number(m.prices.input)];
const cheaper = (a, b) => price(a)[0] < price(b)[0] || (price(a)[0] === price(b)[0] && price(a)[1] < price(b)[1]);
const rivals = Object.values(config.models).filter((m) => m.provider === model.provider && m !== model);
if (rivals.some((m) => cheaper(m, model) || (!cheaper(model, m) && !cheaper(m, model)))) {
  return [{ json: { known: false, answer: { outcome: 'not_the_cheapest', model: cut(modelId, 80) } } }];
}
const startedAt = new Date().toISOString();
const hold = {
  ref: 'rec' + $execution.id + '-' + startedAt.replace(/[^0-9T]/g, '').slice(0, 15) + '-run',
  kind: 'run',
  provider: model.provider,
  usd: 0.01,
  model: new RegExp('^[a-z0-9][a-z0-9./_-]*$').test(modelId) ? modelId.slice(0, 100) : 'other',
  source: 'probe',
};
return [{ json: {
  known: true,
  control: config.control.url,
  runner: config.runner.url,
  hold,
  model_id: modelId,
  provider: model.provider,
  api_model: model.api_model,
  body: { reservation_ref: hold.ref, upstream: model.upstream, auth_header: model.auth_header, model: model.api_model, prompt: 'Say hello in three words.', max_tokens: 32 },
  started_at: startedAt,
} }];`
    }
  }
});

const modelKnown = ifElse({
  version: 2.2,
  config: {
    name: 'Model known?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.known }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// Nothing is started before the ledger holds the cap. A refusal, or no answer, ends the recording.
const reserveTheBudget = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Reserve the budget',
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Prepare the recording").first().json.control }}/ledger/reserve'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Prepare the recording").first().json.hold) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});

const assessTheBudget = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Assess the budget',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const hold = $('Prepare the recording').first().json.hold;
const a = $input.first().json || {};
const b = a.body && typeof a.body === 'object' ? a.body : {};
const ok = a.statusCode === 200 && b.allowed === true && b.ref === hold.ref && b.provider === hold.provider;
const refused = a.statusCode === 409 && b.allowed === false;
// Anything short of a confirmed hold ends the recording, and nothing is settled, since settling would spend under a
// ref that may never have been held. The control service's refusals that write nothing are named by their code, or by
// their fixed text where they have none. A failed write whose outcome is not known, an answer that never came, a 200
// that does not match and any answer not named here may hide a hold, which is named for a person to look up.
const code = typeof b.code === 'string' ? b.code : '';
const error = typeof b.error === 'string' ? b.error : '';
const CLEAN = [
  [503, 'the loop is stopped', 'loop_stopped'],
  [503, 'the ledger journal is full', 'ledger_full'],
  [503, 'the ledger journal is nearly full', 'ledger_nearly_full'],
  [503, 'too many reservations are open', 'ledger_too_many_open'],
  [503, 'the clock is more than an hour behind', 'ledger_clock_behind'],
  [503, 'the ledger journal could not be read', 'ledger_unavailable'],
  [503, 'there is no ledger journal', 'ledger_unavailable'],
  [503, 'the ledger journal could not be written, so the ledger accepts nothing', 'ledger_unavailable'],
  [503, 'the ledger journal was changed by something other than this service', 'ledger_unavailable'],
  [500, 'the ledger journal could not be written, so nothing was recorded', 'ledger_not_written'],
];
const clean = (CLEAN.find(([status, text]) => a.statusCode === status && error.startsWith(text)) || [])[2]
  || (a.statusCode === 503 && code === 'clock_behind' ? 'ledger_clock_behind' : '');
let cause = '';
if (!ok) {
  if (refused) cause = b.line === 'month' ? 'budget_month' : 'budget_stop';
  else if (code === 'outcome_unknown') cause = 'ledger_outcome_unknown';
  else if (clean) cause = clean;
  else cause = 'budget_unavailable';
}
const named = !ok && !refused && !clean;
return [{ json: { ok, cause, check_ref: named ? hold.ref : '' } }];`
    }
  }
});

const budgetHeld = ifElse({
  version: 2.2,
  config: {
    name: 'Budget held?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const anthropicModel = ifElse({
  version: 2.2,
  config: {
    name: 'Anthropic model?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Prepare the recording").first().json.provider }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'anthropic' }],
        combinator: 'and'
      }
    }
  }
});

const recordWithAnthropic = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Record with the Anthropic key',
    credentials: { anthropicApi: newCredential('Anthropic account') },
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Prepare the recording").first().json.runner }}/stream-recordings'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'anthropicApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Prepare the recording").first().json.body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 300000 }
    }
  }
});

const recordWithFireworks = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Record with the Fireworks key',
    credentials: { httpBearerAuth: newCredential('Bearer Auth account') },
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Prepare the recording").first().json.runner }}/stream-recordings'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpBearerAuth',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Prepare the recording").first().json.body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 300000 }
    }
  }
});

const closeTheBudget = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Close the budget',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// text.js: cut
// Reached only with a confirmed hold. It is settled as a run is: with what the proxy metered when it metered every
// request, with nothing when the runner sent nothing, and otherwise with all that was held or the metered cost where
// that is more.
const first = (name) => (ran(name) ? $(name).first().json : null);
const prep = $('Prepare the recording').first().json;
const hold = prep.hold;
const rec = first('Record with the Anthropic key') || first('Record with the Fireworks key');
const body = rec && rec.body && typeof rec.body === 'object' ? rec.body : {};
const code = typeof body.code === 'string' ? body.code : '';
const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const r = body.usage && typeof body.usage.requests === 'object' && body.usage.requests !== null ? body.usage.requests : null;
const counts = ['in_flight', 'upstream_failures', 'unmetered_success_responses', 'incomplete_streams'].map((k) => (r ? n(r[k]) : null));
const unmetered = counts.some((x) => x === null) ? null : counts.reduce((a, b) => a + b, 0);
const requests = r ? n(r.forwarded) : null;
const cost = typeof body.cost_usd === 'string' && body.cost_usd !== '' ? Number(body.cost_usd) : NaN;
const paid = Number.isFinite(cost) && cost > 0;
const turnedAway = (status) => [400, 401, 403, 404, 409, 413, 415, 422, 429].includes(status);
let usd = hold.usd;
if (rec && typeof rec.statusCode === 'number') {
  if (rec.statusCode < 200 || rec.statusCode > 299) {
    const notSent = code.startsWith('reservation_') || ['ledger_unavailable', 'recording_not_started', 'recording_busy', 'model_not_in_table'].includes(code);
    usd = notSent || turnedAway(rec.statusCode) ? 0 : hold.usd;
  } else if (unmetered === 0 && paid) usd = cost;
  else if (unmetered === 0 && cost === 0 && requests === 0) usd = 0;
  else usd = Math.max(hold.usd, paid ? cost : 0);
}
const recorded = Boolean(rec) && rec.statusCode === 200 && body.recording !== null && typeof body.recording === 'object';
const tokens = body.usage && body.usage.totals && typeof body.usage.totals.tokens === 'object' ? body.usage.totals.tokens : null;
const answer = recorded
  ? { outcome: 'recorded', model: prep.model_id, provider: prep.provider, api_model: prep.api_model, recorded_at: prep.started_at, request: body.request, client_exit: body.client_exit, recording: body.recording, metered: tokens, requests_unmetered: unmetered, cost_usd: body.cost_usd }
  : { outcome: 'not_recorded', model: prep.model_id, provider: prep.provider, status: rec && typeof rec.statusCode === 'number' ? rec.statusCode : null, code: cut(code, 40), error: cut(typeof body.error === 'string' ? body.error : '', 300) };
return [{ json: { settle: { ref: hold.ref, provider: hold.provider, usd: Math.ceil(usd * 1e9) / 1e9, model: hold.model, source: 'probe' }, answer } }];`
    }
  }
});

const settleTheBudget = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Settle the budget',
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Prepare the recording").first().json.control }}/ledger/settle'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.settle) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});

const theAnswer = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'The answer',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// A hold that was not settled stays open in the ledger, and is settled by hand.
const prep = $('Prepare the recording').first().json;
if (!prep.known) return [{ json: prep.answer }];
if (!ran('Close the budget')) {
  // No hold was confirmed, so nothing was recorded or settled.
  const budget = $('Assess the budget').first().json;
  return [{ json: { outcome: budget.cause, model: prep.model_id, provider: prep.provider, budget_settled_usd: null, budget_open: '', budget_check: budget.check_ref } }];
}
const closing = $('Close the budget').first().json;
const a = ran('Settle the budget') ? $('Settle the budget').first().json : null;
const b = a && a.body && typeof a.body === 'object' ? a.body : {};
const settled = Boolean(a) && a.statusCode === 200 && b.settled === true && b.ref === closing.settle.ref && typeof b.spent_usd === 'number';
return [{ json: { ...closing.answer, budget_settled_usd: settled ? b.spent_usd : null, budget_open: settled ? '' : closing.settle.ref, settle_usd: closing.settle.usd, budget_check: '' } }];`
    }
  }
});

const answer = node({
  type: 'n8n-nodes-base.respondToWebhook',
  version: 1.5,
  config: {
    name: 'Answer',
    parameters: {
      respondWith: 'json',
      responseBody: expr('{{ JSON.stringify($json) }}')
    }
  }
});

const reply = theAnswer.to(answer);
const close = closeTheBudget.to(settleTheBudget.to(reply));

export default workflow('record-a-stream', 'Record a stream', { executionOrder: 'v1' })
  .add(receiveRequest)
  .to(readConfiguration)
  .to(prepareTheRecording)
  .to(modelKnown
    .onTrue(reserveTheBudget.to(assessTheBudget).to(budgetHeld
      .onTrue(anthropicModel.onTrue(recordWithAnthropic.to(close)).onFalse(recordWithFireworks.to(close)))
      .onFalse(reply)))
    .onFalse(reply));
