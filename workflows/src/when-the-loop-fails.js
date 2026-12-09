// Source of the n8n workflow "When the loop fails". n8n starts it when an
// execution of a workflow that names it ends in an error, and it writes one
// notice to the data table "Notices". n8n starts it for executions of a
// published workflow only, and not for one started by hand from the canvas.
//
// It also settles what the execution left held in the ledger and writes the
// execution's row in the Run log (D-143). An execution that n8n stops never
// reaches its own settle. Each ref the loop holds names the execution first,
// as e645-20261204T074610-anthropic, and a probe's as p12-...-run, so the
// control service lists the refs of the failed execution. A run's hold is
// settled with what the runner says the run's proxy metered, once the run
// has ended and the proxy says it metered every request, and with nothing
// when the runner never started a run under it. Every other hold is settled
// at the amount held, since the request under it may have been billed.
//
// For an attempt of a live run that stopped with its issue In Progress, the
// issue goes back to the backlog without the ready label, with the label
// "Failed" and a comment (D-142). A replay says nothing in Linear.
//
// n8n 3.4.3 runs a row of a replay set as an execution in the mode
// evaluation, with the workflow's own settings, and starts the error
// workflow for every mode but manual. A replay that fails is settled and
// recorded here too, under the source its holds were made with.
//
// Last, it gives back the run slots of a failed execution of the loop, by
// the execution's number, whether or not it held anything (D-152).
import { workflow, newCredential, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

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
      jsCode: `// text.js: cut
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
// How n8n ran it: evaluation for a row of a replay set, webhook, trigger and so on.
const mode = clean(ex.mode || tr.mode, 20);
const text = (id === '' ? 'A trigger of ' + name + ' failed' : 'Execution ' + id + ' of ' + name + ' ended in an error')
  + (where === '' ? '' : ' at the node ' + where)
  + (message === '' ? '.' : ': ' + message + (/[.!?]$/.test(message) ? '' : '.'));
return [{ json: { at: new Date().toISOString(), event: 'execution_failed', text, workflow: name, execution_id: id, mode, sent: false, seen: false } }];`
    }
  }
});

// The stored configuration gives the addresses of the control service and the runner. Without it nothing is settled.
const readConfiguration = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read configuration',
    alwaysOutputData: true,
    executeOnce: true,
    onError: 'continueRegularOutput',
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

const planTheLook = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Plan the look',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// Which refs in the ledger are the failed execution's. The loop names its refs e and the execution's number, and a probe p.
const failure = $('Describe the failure').first().json;
const LETTERS = { 'Issue to pull request': 'e', 'Probe a writer': 'p' };
const letter = Object.prototype.hasOwnProperty.call(LETTERS, failure.workflow) ? LETTERS[failure.workflow] : '';
const id = new RegExp('^[1-9][0-9]{0,19}$').test(failure.execution_id) ? failure.execution_id : '';
let config = null;
try {
  const row = $input.first().json || {};
  config = typeof row.value === 'string' ? JSON.parse(row.value) : null;
} catch (e) {
  config = null;
}
const url = (v) => (typeof v === 'string' && new RegExp('^https?://[A-Za-z0-9.-]+(:[0-9]{1,5})?$').test(v) ? v : '');
const control = config && config.control ? url(config.control.url) : '';
const runner = config && config.runner ? url(config.runner.url) : '';
const why = letter === '' ? 'other_workflow' : (id === '' ? 'no_execution' : (control === '' || runner === '' ? 'no_configuration' : ''));
// What marking the issue in Linear needs, or null when the configuration does not have it.
const l = config && config.linear ? config.linear : {};
const linear = typeof l.team_id === 'string' && typeof l.label_ready === 'string' && l.states && typeof l.states['In Progress'] === 'string' && typeof l.states['Backlog'] === 'string'
  ? { team_id: l.team_id, label_ready: l.label_ready, in_progress: l.states['In Progress'], backlog: l.states['Backlog'] } : null;
return [{ json: { look: why === '', why, execution: why === '' ? letter + id : '', control, runner, linear } }];`
    }
  }
});

const lookInTheLedger = ifElse({
  version: 2.2,
  config: {
    name: 'Look in the ledger?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.look === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// Every ref of the execution, held or closed, with the issue and the source each was held for. The route stays open while
// the loop is stopped.
const readTheHolds = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Read the holds',
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('{{ $json.control }}/ledger/executions/{{ $json.execution }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});

const planTheSettles = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Plan the settles',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// The refs of the failed execution. n8n counts executions from 1 again if its database is replaced, so the refs of an
// older execution with the same number may be listed too. Each ref carries the time its execution started, and only those
// of the latest start are taken, and only when that start is within the hours below. An execution of the loop ends at n8n's
// limit of one hour, so a start further back than this is an older execution's.
const HOURS = 6;
const look = $('Plan the look').first().json;
const a = $input.first().json || {};
const b = a.body && typeof a.body === 'object' ? a.body : null;
const known = a.statusCode === 200 && b !== null && b.execution === look.execution && Array.isArray(b.refs);
const base = { execution: look.execution, known, more: known && b.more === true, refs: [], started_at: '', too_old: false, status: typeof a.statusCode === 'number' ? a.statusCode : null };
if (!known) return [{ json: { none: true, ...base } }];
const stampOf = (ref) => {
  const m = new RegExp('^' + look.execution + '-([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})-').exec(String(ref));
  return m ? m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + m[6] + '.000Z' : '';
};
const stamped = b.refs.filter((r) => r && typeof r === 'object' && typeof r.ref === 'string' && stampOf(r.ref) !== '' && Number.isFinite(Date.parse(stampOf(r.ref))));
if (stamped.length === 0) return [{ json: { none: true, ...base } }];
const latest = stamped.map((r) => stampOf(r.ref)).sort().pop();
const refs = stamped.filter((r) => stampOf(r.ref) === latest);
const tooOld = Date.now() - Date.parse(latest) > HOURS * 3600 * 1000;
const out = { ...base, refs, started_at: latest, too_old: tooOld };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const held = tooOld ? [] : refs.filter((r) => r.state === 'reserved' && typeof r.provider === 'string' && num(r.reserved_usd) !== null);
if (held.length === 0) return [{ json: { none: true, ...out } }];
return held.map((r) => ({ json: { none: false, ...out, hold: { ref: r.ref, provider: r.provider, kind: r.kind === 'run' ? 'run' : 'requests', usd: r.reserved_usd, model: r.model, issue_key: r.issue_key, source: r.source } } }));`
    }
  }
});

const anythingHeld = ifElse({
  version: 2.2,
  config: {
    name: 'Anything held?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.none !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The runner says what run, if any, it started under each hold, and what the run's proxy metered.
const readTheRuns = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Read the runs',
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('{{ $("Plan the look").first().json.runner }}/reservations/{{ $json.hold.ref }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});

const workOutTheSettles = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Work out the settles',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// What each hold is settled with, by the rules of the loop's own settle (D-045). A request to a model's API may have been
// billed, and nobody knows what it cost, so it counts with all that was held for it. A run counts with what its proxy
// metered once the run has ended and the proxy says it metered every request, with nothing when the runner started no run
// under the hold, and otherwise with all that was held, or the metered cost where that is more.
const holds = $('Plan the settles').all().map((i) => i.json.hold);
const answers = $input.all().map((i) => i.json || {});
const paid = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const settle = (h, a) => {
  if (h.kind !== 'run') return { usd: h.usd, how: 'held' };
  const b = a && a.statusCode === 200 && a.body && typeof a.body === 'object' && a.body.ref === h.ref ? a.body : null;
  if (b === null) return { usd: h.usd, how: 'held' };
  if (b.run === null) return b.starting === false ? { usd: 0, how: 'no_run' } : { usd: h.usd, how: 'held' };
  const run = b.run && typeof b.run === 'object' ? b.run : {};
  const cost = typeof run.cost_usd === 'string' && run.cost_usd.trim() !== '' ? Number(run.cost_usd) : (typeof run.cost_usd === 'number' ? run.cost_usd : NaN);
  const metered = run.finished === true && run.requests_unmetered === 0;
  if (metered && paid(cost)) return { usd: cost, how: 'metered' };
  if (metered && cost === 0 && run.requests_forwarded === 0) return { usd: 0, how: 'metered' };
  return { usd: Math.max(h.usd, paid(cost) ? cost : 0), how: 'held' };
};
return holds.map((h, i) => {
  const s = settle(h, answers[i]);
  const note = (v) => (typeof v === 'string' && v !== '' ? v : undefined);
  return { json: { ref: h.ref, provider: h.provider, usd: Math.ceil(s.usd * 1e9) / 1e9, how: s.how, held_usd: h.usd, model: note(h.model), issue_key: note(h.issue_key), source: note(h.source) } };
});`
    }
  }
});

const settleTheHolds = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Settle the holds',
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Plan the look").first().json.control }}/ledger/settle'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ ref: $json.ref, provider: $json.provider, usd: $json.usd, model: $json.model, issue_key: $json.issue_key, source: $json.source }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});

const readTheSettles = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Read the settles',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// text.js: ran
// One item whatever was settled. The amounts are those the ledger says it holds, and what the execution settled itself
// before it stopped counts as well.
const plan = $('Plan the settles').first().json;
const closing = ran('Settle the holds') ? $('Work out the settles').all().map((i) => i.json) : [];
const answers = ran('Settle the holds') ? $input.all().map((i) => i.json || {}) : [];
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const refs = plan.too_old ? [] : plan.refs;
let reserved = 0;
let settled = 0;
for (const r of refs) {
  reserved += r.state === 'released' ? num(r.released_usd) : num(r.reserved_usd);
  if (r.state === 'settled') settled += num(r.spent_usd);
}
const notice = [];
const open = [];
let metered = 0;
let none = 0;
closing.forEach((c, i) => {
  const a = answers[i] && typeof answers[i] === 'object' ? answers[i] : {};
  const b = a.body && typeof a.body === 'object' ? a.body : {};
  if (a.statusCode === 200 && b.settled === true && b.ref === c.ref && typeof b.spent_usd === 'number' && Number.isFinite(b.spent_usd)) {
    settled += b.spent_usd;
    if (c.how === 'metered') metered += 1;
    if (c.how === 'no_run') none += 1;
    if (b.notice_crossed_now === true && !notice.includes(c.provider)) notice.push(c.provider);
  } else {
    open.push(c.ref + ' ' + (typeof a.statusCode === 'number' ? 'status ' + a.statusCode : 'no answer'));
  }
});
// The issue and the source the holds were made for, which every hold of one execution shares.
const pickNote = (k) => { const v = refs.map((r) => r[k]).find((x) => typeof x === 'string' && x !== ''); return v === undefined ? '' : v; };
return [{ json: {
  known: plan.known,
  status: plan.status,
  any: refs.length > 0,
  too_old: plan.too_old,
  more: plan.more,
  started_at: plan.started_at,
  issue_key: pickNote('issue_key'),
  source: pickNote('source'),
  // The model of the writer's or the planner's run, whose ref ends in -run. The review's hold is a run's too and is reserved
  // first, so the first run's hold in the ledger's order would name the reviewer.
  model: refs.filter((r) => r.kind === 'run' && String(r.ref).endsWith('-run')).map((r) => r.model).find((x) => typeof x === 'string' && x !== '') || '',
  settled_now: closing.length - open.length,
  metered,
  no_run: none,
  reserved_usd: Math.round(reserved * 1e6) / 1e6,
  settled_usd: Math.round(settled * 1e9) / 1e9,
  notice: notice.join(','),
  open: cut(open.join(', '), 500),
} }];`
    }
  }
});

const anyOfItsRefs = ifElse({
  version: 2.2,
  config: {
    name: 'Any of its refs?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.any === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// An execution that stopped after its own row was written, such as at the report to Linear that follows it, has its row.
const readItsRows = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read its rows',
    alwaysOutputData: true,
    executeOnce: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'execution_id', condition: 'eq', keyValue: expr('{{ $("Describe the failure").first().json.execution_id }}') }] },
      returnAll: true
    }
  }
});

const runLogRow = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Run log row',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// The row of an execution that stopped. It has a cause of its own and no stage, so that it counts as no attempt, no
// planning, no update and no answer of the gate. A table that could not be read writes no row, since the execution's own
// row may be there.
const failure = $('Describe the failure').first().json;
const closed = $('Read the settles').first().json;
const rows = $input.all().map((i) => i.json || {});
const readable = !rows.some((r) => r.error !== undefined);
const has = rows.some((r) => r.id !== undefined && String(r.execution_id) === failure.execution_id);
const row = {
  started_at: closed.started_at,
  finished_at: new Date().toISOString(),
  source: closed.source || 'loop',
  issue_key: closed.issue_key,
  stage: '',
  model: closed.model,
  outcome: 'failed',
  cause: 'execution_stopped',
  detail: cut(failure.text + (failure.mode ? ' Mode ' + failure.mode + '.' : ''), 600),
  execution_id: failure.execution_id,
  budget_reserved_usd: closed.reserved_usd,
  budget_settled_usd: closed.settled_usd,
  budget_notice: closed.notice,
  budget_open: closed.open,
};
return [{ json: { write: readable && !has, readable, has, row } }];`
    }
  }
});

const writeTheRowQ = ifElse({
  version: 2.2,
  config: {
    name: 'Write the row?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.write === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const shapeTheRow = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Shape the row',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `return [{ json: $input.first().json.row }];`
    }
  }
});

const writeTheRow = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the row',
    alwaysOutputData: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

// The issue of an attempt of a live run that stopped (D-142). Only its holds name it, so an execution that held nothing marks
// nothing. A replay and a probe say nothing in Linear.
const askAboutTheIssue = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Ask about the issue',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const look = $('Plan the look').first().json;
const closed = $('Read the settles').first().json;
const ask = closed.any === true && closed.too_old !== true && closed.source === 'loop' && new RegExp('^[A-Z][A-Z0-9]{0,9}-[0-9]{1,6}$').test(closed.issue_key) && look.linear !== null;
return [{ json: { ask, query: ask ? {
  query: 'query Stopped($key: String!, $names: [String!]) { issue(id: $key) { id identifier team { id } state { id } labels(first: 50) { nodes { id name } } }'
    + ' outcome: issueLabels(first: 50, filter: { name: { in: $names } }) { nodes { id name team { id } } } }',
  variables: { key: closed.issue_key, names: ['Held for a person', 'Closed unmerged', 'Failed'] },
} : null } }];`
    }
  }
});

const markTheIssueQ = ifElse({
  version: 2.2,
  config: {
    name: 'Mark the issue?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ask === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const readTheIssue = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Read the issue',
    credentials: { linearApi: newCredential('Linear account') },
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.query) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

const planTheMark = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Plan the mark',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// The issue is marked only while it is In Progress in the loop's team, where the stopped attempt left it. One that is
// anywhere else was moved since, by a person or by the attempt's own report, and is left as it is. The move ends the issue's
// attempts, so no further writer is started under a count that may have missed this one, and a person decides what follows.
const look = $('Plan the look').first().json;
const closed = $('Read the settles').first().json;
const res = $input.first().json || {};
const data = !res.errors && res.data && typeof res.data === 'object' ? res.data : null;
const issue = data && data.issue && typeof data.issue === 'object' ? data.issue : null;
const key = closed.issue_key;
if (issue === null || typeof issue.id !== 'string') return [{ json: { mark: false, key, said: 'Linear did not give the issue ' + key + ', so it was not marked.' } }];
if (!issue.team || issue.team.id !== look.linear.team_id || !issue.state || issue.state.id !== look.linear.in_progress) {
  return [{ json: { mark: false, key, said: 'The issue ' + key + ' was not In Progress, so it was left as it is.' } }];
}
const found = data.outcome && Array.isArray(data.outcome.nodes) ? data.outcome.nodes.filter((l) => l && typeof l.id === 'string' && typeof l.name === 'string') : [];
const labelOf = (name) => {
  const own = found.find((l) => l.name === name && l.team && l.team.id === look.linear.team_id);
  const any = found.find((l) => l.name === name && !l.team);
  return own ? own.id : (any ? any.id : '');
};
const failed = labelOf('Failed');
const outcomeIds = ['Held for a person', 'Closed unmerged', 'Failed'].map(labelOf).filter((id) => id !== '');
const on = (issue.labels && Array.isArray(issue.labels.nodes) ? issue.labels.nodes : []).map((l) => l && l.id).filter((id) => typeof id === 'string');
const off = on.filter((id) => id === look.linear.label_ready || (outcomeIds.includes(id) && id !== failed));
const decl = ['$id: String!', '$state: String!', '$body: String!'];
const fields = ['issueUpdate(id: $id, input: { stateId: $state }) { success }'];
const variables = { id: issue.id, state: look.linear.backlog };
off.forEach((id, i) => { decl.push('$off' + i + ': String!'); fields.push('off' + i + ': issueRemoveLabel(id: $id, labelId: $off' + i + ') { success }'); variables['off' + i] = id; });
if (failed !== '' && !on.includes(failed)) { decl.push('$failed: String!'); fields.push('failed: issueAddLabel(id: $id, labelId: $failed) { success }'); variables.failed = failed; }
fields.push('commentCreate(input: { issueId: $id, body: $body }) { success }');
variables.body = 'An attempt at this issue stopped before it finished, because a step of the loop failed. Anything it had published to GitHub is still there.'
  + ' The issue is back in the backlog and is no longer marked as ready, and the loop makes no further attempt at it on its own. A person looks at what the attempt left and puts the ready label back for another attempt.';
return [{ json: { mark: true, key, label: failed !== '', report: { query: 'mutation Stopped(' + decl.join(', ') + ') { ' + fields.join(' ') + ' }', variables } } }];`
    }
  }
});

const markIt = ifElse({
  version: 2.2,
  config: {
    name: 'Mark it?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.mark === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const markTheIssue = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Mark the issue',
    credentials: { linearApi: newCredential('Linear account') },
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.report) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

const composeTheNotice = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Compose the notice',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// One notice, whichever way it went, that says what was settled and recorded and what is left for a person.
const failure = $('Describe the failure').first().json;
const look = $('Plan the look').first().json;
const closed = ran('Read the settles') ? $('Read the settles').first().json : null;
const usd = (v) => 'USD ' + (Math.round(v * 1e6) / 1e6);
const show = ' See what is still held with scripts/ledger.py open, and never press Retry on the execution in n8n.';
let said = '';
if (look.why === 'other_workflow') said = ' Nothing of the ledger was settled for it, since this workflow settles only the holds of the loop and of a probe.';
else if (look.why === 'no_execution') said = ' Nothing was settled for it, since it has no execution to look up in the ledger.';
else if (look.why === 'no_configuration') said = ' Nothing was settled for it, since the stored configuration could not be read.' + show;
else if (closed === null) said = ' Nothing was settled for it.' + show;
else if (!closed.known) said = ' The ledger did not list what it held' + (closed.status === null ? '' : ' (status ' + closed.status + ')') + ', so nothing was settled.' + show;
else if (!closed.any) said = ' It held nothing in the ledger.';
else if (closed.too_old) said = ' The ledger holds refs under its number from more than six hours before, which are an older execution\\'s, so nothing was settled.' + show;
else {
  said = closed.settled_now > 0
    ? ' What it left held in the ledger was settled, ' + closed.settled_now + (closed.settled_now === 1 ? ' hold' : ' holds')
      + (closed.metered > 0 ? ', ' + closed.metered + ' with what the run metered' : '') + (closed.no_run > 0 ? ', ' + closed.no_run + ' with nothing since no run was started under it' : '')
      + ', and it counts ' + usd(closed.settled_usd) + ' of ' + usd(closed.reserved_usd) + ' held.'
    : ' It had settled what it held before it stopped, ' + usd(closed.settled_usd) + ' of ' + usd(closed.reserved_usd) + ' held.';
  if (closed.open !== '') said += ' Not settled: ' + closed.open + '. Settle each by hand with scripts/ledger.py settle at the amount held.';
  if (closed.more) said += ' The ledger lists more refs under its number than it gives at once, so look at the rest with scripts/ledger.py open.';
  const row = ran('Run log row') ? $('Run log row').first().json : null;
  const written = ran('Write the row') ? $('Write the row').all().map((i) => i.json || {}) : [];
  if (row && row.has) said += ' Its own row is in the Run log.';
  else if (row && !row.readable) said += ' The Run log could not be read, so no row was written for it.';
  else if (written.length === 1 && typeof written[0].id === 'number') said += ' Its row in the Run log has the cause execution_stopped.';
  else said += ' The Run log did not take its row.';
  // What Linear was told of the issue (D-142).
  if (ran('Mark the issue')) {
    const plan = $('Plan the mark').first().json;
    const a = $('Mark the issue').first().json || {};
    const data = !a.errors && a.data && typeof a.data === 'object' ? a.data : null;
    const took = data !== null && Object.keys(data).length > 0 && Object.values(data).every((v) => v && v.success === true);
    said += took ? ' The issue ' + plan.key + ' is back in the backlog without the ready label' + (plan.label ? ', with the label Failed' : '') + ' and a comment.'
      : ' Linear did not confirm all of the move of the issue ' + plan.key + ' to the backlog without the ready label, so look at it.';
  } else if (ran('Plan the mark')) said += ' ' + $('Plan the mark').first().json.said;
}
return [{ json: { at: failure.at, event: failure.event, text: failure.text + said, workflow: failure.workflow, execution_id: failure.execution_id, sent: false, seen: false } }];`
    }
  }
});

// A notice the table does not take must not keep the run slots from being given back after it.
const writeTheNotice = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the notice',
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

// The run slots the failed execution of the loop took, given back once its holds are settled and its notice written, even
// when it held nothing (D-152). A probe takes no slot, and without the configuration the control service is not known.
const giveBackTheSlot = ifElse({
  version: 2.2,
  config: {
    name: 'Give back the slot?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Plan the look").first().json.look === true && $("Plan the look").first().json.execution.startsWith("e") }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// Every slot whose holder is this execution, by its number. A release of nothing answers released false, and one that fails
// leaves the lease, which frees itself 70 minutes after it was taken.
const giveBackTheRunSlot = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Give back the run slot',
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: expr('{{ $("Plan the look").first().json.control }}/slots/release'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ execution: $("Plan the look").first().json.execution }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});

export default workflow('when-the-loop-fails', 'When the loop fails', { executionOrder: 'v1' })
  .add(anExecutionFailed)
  .to(describeTheFailure)
  .to(readConfiguration)
  .to(planTheLook)
  .to(lookInTheLedger
    .onTrue(readTheHolds
      .to(planTheSettles)
      .to(anythingHeld
        .onTrue(readTheRuns.to(workOutTheSettles).to(settleTheHolds).to(readTheSettles))
        .onFalse(readTheSettles)))
    .onFalse(composeTheNotice))
  .add(readTheSettles)
  .to(anyOfItsRefs
    .onTrue(readItsRows
      .to(runLogRow)
      .to(writeTheRowQ
        .onTrue(shapeTheRow.to(writeTheRow).to(askAboutTheIssue))
        .onFalse(askAboutTheIssue)))
    .onFalse(composeTheNotice))
  .add(askAboutTheIssue)
  .to(markTheIssueQ
    .onTrue(readTheIssue.to(planTheMark).to(markIt.onTrue(markTheIssue.to(composeTheNotice)).onFalse(composeTheNotice)))
    .onFalse(composeTheNotice))
  .add(composeTheNotice)
  .to(writeTheNotice)
  .to(giveBackTheSlot.onTrue(giveBackTheRunSlot));
