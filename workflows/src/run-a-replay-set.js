// Source of the n8n workflow "Run a replay set". It starts a run of the set
// of replays held in the data table "Replay set", says how the run stands,
// adds rows to the set and hands back the rows of the set or of the Run log. scripts/replay-set.py calls it on a local address, and
// it is published only while that script runs. The key to n8n's own API stays
// in n8n's credential store. A node names its credential by type and name,
// never by id (D-094).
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

const checkTheRequest = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the request',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// An allow list of what may be asked of n8n's API. Nothing from the request reaches a URL unchecked.
const body = $input.first().json.body || {};
const action = typeof body.action === 'string' ? body.action : '';
const workflow = typeof body.workflow_id === 'string' ? body.workflow_id : '';
const run = typeof body.run_id === 'string' ? body.run_id : '';
if (!['start', 'status', 'cases', 'cancel', 'rows', 'add'].includes(action)) throw new Error('unknown action');
// The rows of one of two tables, named by a word and never by an id from the request.
const tables = { set: 'q5wOmxRxHqUyi2vr', log: 'p135MvJsoH33dj3t' };
if (action === 'rows') {
  const table = body.table === undefined ? 'set' : body.table;
  if (!Object.prototype.hasOwnProperty.call(tables, table)) throw new Error('unknown table');
  return [{ json: { action, table_id: tables[table] } }];
}
if (action === 'add') {
  // A row asks for one issue on one model at one stage. Only these fields are taken, each in its own form.
  const list = Array.isArray(body.rows) ? body.rows : [];
  if (list.length < 1 || list.length > 500) throw new Error('between 1 and 500 rows');
  const text = (v, re, what) => { if (typeof v !== 'string' || !re.test(v)) throw new Error('a row needs ' + what); return v; };
  const rows = list.map((r) => {
    if (!r || typeof r !== 'object') throw new Error('a row is an object');
    const row = {
      batch: text(r.batch, /^[a-z0-9][a-z0-9-]{0,62}$/, 'a batch'),
      issue_key: text(r.issue_key, /^[A-Z]{1,10}-[0-9]{1,6}$/, 'an issue key'),
      model: text(r.model, /^[a-z0-9][a-z0-9.-]{0,62}$/, 'a model'),
      stage: text(r.stage, /^(write|gate|review)$/, 'a stage'),
      expect: text(r.expect, /^[a-z_]{1,32}$/, 'what is expected'),
    };
    // A row of the review stage names a prepared change and the commit it was made on, and no other row does (D-157).
    if (row.stage === 'review') {
      row.change = text(r.change, /^[a-z][a-z0-9-]{0,39}$/, 'the name of a prepared change');
      row.start_sha = text(r.start_sha, /^[0-9a-f]{40}$/, 'the commit it starts from');
    } else if (r.change !== undefined || r.start_sha !== undefined) throw new Error('only a row of the review stage names a prepared change');
    if (r.effort !== undefined) row.effort = text(r.effort, /^(low|medium|high|xhigh|max)$/, 'a known effort');
    if (r.cost_cap_usd !== undefined) {
      if (typeof r.cost_cap_usd !== 'number' || !(r.cost_cap_usd > 0) || r.cost_cap_usd > 5) throw new Error('a cost cap between 0 and 5');
      row.cost_cap_usd = r.cost_cap_usd;
    }
    return row;
  });
  return [{ json: { action, add: rows } }];
}
if (!/^[A-Za-z0-9]{8,32}$/.test(workflow)) throw new Error('the body does not name a workflow');
if (action !== 'start' && !/^[A-Za-z0-9_-]{1,64}$/.test(run)) throw new Error('the body does not name a run');
const base = 'http://localhost:5678/api/v1/workflows/' + workflow + '/test-runs';
const call = {
  start: { method: 'POST', url: base },
  status: { method: 'GET', url: base + '/' + run },
  cases: { method: 'GET', url: base + '/' + run + '/test-cases?limit=250' },
  cancel: { method: 'POST', url: base + '/' + run + '/cancel' },
}[action];
return [{ json: { action, method: call.method, url: call.url } }];`
    }
  }
});

const rowsWanted = ifElse({
  version: 2.2,
  config: {
    name: 'Rows wanted?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.action === "rows" }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const readTheTable = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the table',
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: expr('{{ $json.table_id }}') },
      returnAll: true
    }
  }
});

const gatherTheRows = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Gather the rows',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const rows = $input.all().map((i) => i.json).filter((r) => r && typeof r.id === 'number');
return [{ json: { status: 200, body: { rows } } }];`
    }
  }
});

const rowsToAdd = ifElse({
  version: 2.2,
  config: {
    name: 'Rows to add?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.action === "add" }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const splitTheRows = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Split the rows',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `return $input.first().json.add.map((row) => ({ json: row }));`
    }
  }
});

const addToTheSet = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Add to the set',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'q5wOmxRxHqUyi2vr', cachedResultName: 'Replay set' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

const countTheAdded = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Count the added',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ids = $input.all().map((i) => i.json && i.json.id).filter((id) => typeof id === 'number');
return [{ json: { status: 200, body: { added: ids.length, first_id: ids.length ? Math.min(...ids) : null, last_id: ids.length ? Math.max(...ids) : null } } }];`
    }
  }
});

const askN8n = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Ask n8n',
    credentials: { n8nApi: newCredential('n8n account') },
    parameters: {
      method: expr('{{ $json.method }}'),
      url: expr('{{ $json.url }}'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'n8nApi',
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const keepTheAnswer = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Keep the answer',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// The status and the body, and nothing of the request or its headers.
const res = $input.first().json || {};
const status = typeof res.statusCode === 'number' ? res.statusCode : 0;
return [{ json: { status, body: res.body === undefined ? null : res.body } }];`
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

export default workflow('run-a-replay-set', 'Run a replay set', { executionOrder: 'v1' })
  .add(receiveRequest)
  .to(checkTheRequest)
  .to(rowsWanted
    .onTrue(readTheTable.to(gatherTheRows).to(answer))
    .onFalse(rowsToAdd
      .onTrue(splitTheRows.to(addToTheSet).to(countTheAdded).to(answer))
      .onFalse(askN8n.to(keepTheAnswer).to(answer))));
