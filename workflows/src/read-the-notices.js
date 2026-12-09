// Source of the n8n workflow "Read the notices" (D-147). It answers with the
// rows of the table Notices after a given id, oldest first and at most 500 at
// a time, with only the columns scripts/file-findings.py reads. The script
// calls it on a local address, and it is published only while the script
// runs. It holds no credential and changes nothing.
import { workflow, node, trigger, expr } from '@n8n/workflow-sdk';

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
      jsCode: `// The request names the last notice it has, as a whole number of 0 or more. Anything else is refused before the table is read.
const body = $input.first().json.body;
const after = body && typeof body === 'object' ? body.after : undefined;
if (!Number.isSafeInteger(after) || after < 0) throw new Error('after must be a whole number of 0 or more');
return [{ json: { after } }];`
    }
  }
});

const readTheNotices = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the notices',
    alwaysOutputData: true,
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      returnAll: true
    }
  }
});

const gatherTheNotices = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Gather the notices',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// The notices after the id asked for, oldest first, at most 500, and whether there are more.
const MOST = 500;
const after = $('Check the request').first().json.after;
const rows = $input.all().map((i) => i.json || {}).filter((r) => Number.isSafeInteger(r.id) && r.id > after).sort((a, b) => a.id - b.id);
const text = (v) => (typeof v === 'string' ? v : (v === null || v === undefined ? '' : String(v)));
const notices = rows.slice(0, MOST).map((r) => ({ id: r.id, at: text(r.at), event: text(r.event), text: text(r.text), workflow: text(r.workflow), execution_id: text(r.execution_id) }));
return [{ json: { notices, more: rows.length > MOST } }];`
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

export default workflow('read-the-notices', 'Read the notices', { executionOrder: 'v1' })
  .add(receiveRequest)
  .to(checkTheRequest)
  .to(readTheNotices)
  .to(gatherTheNotices)
  .to(answer);
