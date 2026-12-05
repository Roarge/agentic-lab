// Source of the n8n workflow "When the loop fails". n8n starts it when an
// execution of a workflow that names it ends in an error, and it writes one
// notice to the data table "Notices". It settles nothing and marks nothing:
// what a broken execution left held in the ledger stays held until a person
// has looked. n8n starts it for executions of a published workflow only, and
// not for one started by hand from the canvas.
import { workflow, node, trigger } from '@n8n/workflow-sdk';

const anExecutionFailed = trigger({
  type: 'n8n-nodes-base.errorTrigger',
  version: 1,
  config: { name: 'An execution failed' }
});

const describeTheFailure = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Describe the failure',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// A text is cut between two characters, never inside the pair of code units that writes one.
const cut = (t, n) => { const s = String(t); const c = s.charCodeAt(n - 1); return s.slice(0, s.length > n && c >= 55296 && c <= 56319 ? n - 1 : n); };
// An error's message can quote what a service answered, so it is cut short and anything shaped like a key is taken out.
// The patterns are wide on purpose: a notice that loses a path or a hash is still a notice, and the execution's number leads to the rest.
const e = $input.first().json || {};
const ex = e.execution && typeof e.execution === 'object' ? e.execution : {};
const tr = e.trigger && typeof e.trigger === 'object' ? e.trigger : {};
const wf = e.workflow && typeof e.workflow === 'object' ? e.workflow : {};
const clean = (t, max) => cut(String(t === undefined || t === null ? '' : t)
  .replace(/[\\u0000-\\u001f\\u007f\\s]+/g, ' ')
  .replace(/-----BEGIN[^-]*-----.*?(-----END[^-]*-----|$)/g, '[removed]')
  .replace(/(:\\/\\/)[^\\/\\s@]+@/g, '$1[removed]@')
  .replace(/([?&](?:api[_-]?key|key|token|access_token|secret|password|sig|signature)=)[^&\\s"']+/gi, '$1[removed]')
  .replace(/(bearer|basic)(\\s+|%20|\\s*[:=]\\s*)[^\\s"',;]+/gi, '[removed]')
  .replace(/token(\\s+|%20|\\s*[:=]\\s*)[A-Za-z0-9_+\\/=.~-]{20,}/gi, '[removed]')
  .replace(/(sk-ant-|lin_api_|lin_oauth_|ghp_|ghs_|gho_|ghu_|ghr_|github_pat_|fw_|n8n_api_)[A-Za-z0-9_-]*/g, '[removed]')
  .replace(/eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9._-]+/g, '[removed]')
  // What is left of a key that a line break cut in two, and any long run of letters and digits, which is what a key looks like.
  .replace(/\\[removed\\]\\s?[A-Za-z0-9_+\\/=.~-]{12,}/g, '[removed]')
  .replace(/[A-Za-z0-9_+\\/=~-]{32,}/g, (run) => (/[0-9]/.test(run) && /[A-Za-z]/.test(run) ? '[removed]' : run))
  .trim(), max);
const error = ex.error && typeof ex.error === 'object' ? ex.error : tr.error && typeof tr.error === 'object' ? tr.error : {};
const name = clean(wf.name, 100) || 'a workflow';
const where = clean(ex.lastNodeExecuted, 100);
const message = clean(error.message, 300);
const id = ex.id === undefined || ex.id === null ? '' : clean(ex.id, 40);
const text = (id === '' ? 'A trigger of ' + name + ' failed' : 'Execution ' + id + ' of ' + name + ' ended in an error')
  + (where === '' ? '' : ' at the node ' + where)
  + (message === '' ? '.' : ': ' + message + (/[.!?]$/.test(message) ? '' : '.'))
  + ' Nothing was settled or marked for it. See what is still held with scripts/ledger.py open, and which issue is in progress.';
return [{ json: { at: new Date().toISOString(), event: 'execution_failed', text, workflow: name, execution_id: id, sent: false, seen: false } }];`
    }
  }
});

const writeTheNotice = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the notice',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

export default workflow('when-the-loop-fails', 'When the loop fails')
  .add(anExecutionFailed)
  .to(describeTheFailure)
  .to(writeTheNotice);
