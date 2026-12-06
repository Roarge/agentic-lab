// Source of the n8n workflow "Probe a writer". It runs one short task through
// the runner on one configured model and pushes nothing. scripts/probe-writer.py
// calls it on a local address, and it is published only while that script
// runs. Credentials are set by name after creation and never appear here.
import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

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

const prepareProbe = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Prepare probe',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// A text is cut between two characters, never inside the pair of code units that writes one.
const cut = (t, n) => { const s = String(t); const c = s.charCodeAt(n - 1); return s.slice(0, s.length > n && c >= 55296 && c <= 56319 ? n - 1 : n); };
const row = $input.first().json;
const config = JSON.parse(row.value);
const asked = $('Receive request').first().json.body || {};
const modelId = typeof asked.model === 'string' ? asked.model : '';
const model = Object.prototype.hasOwnProperty.call(config.models, modelId) ? config.models[modelId] : null;
if (!model) {
  return [{ json: { known: false, model_id: cut(modelId, 80), started_at: new Date().toISOString(), config_sha: row.inputs_sha256 } }];
}
const run = config.run;
const caps = config.probe.caps;
const values = { max_turns: caps.max_turns, wall_clock_minutes: Math.floor(caps.wall_clock_s / 60) };
const prompt = config.prompts.probe_task.replace(/\\{\\{(\\w+)\\}\\}/g, (m, k) => (k in values ? String(values[k]) : m));
const runBody = {
  role: 'writer',
  upstream: model.upstream,
  auth_header: model.auth_header,
  model: model.api_model,
  prices: model.prices,
  caps,
  allowed_betas: run.allowed_betas,
  drop_system_blocks: run.drop_system_blocks,
  system_prompt: config.prompts.writer_system,
  prompt,
  git_author: model.pseudonym,
  effort: run.effort,
  max_output_tokens: run.max_output_tokens,
  disable_experimental_betas: run.disable_experimental_betas,
  policy: config.change_limits,
  identity_terms: config.identity_terms,
};
if (model.long_prompt) runBody.long_prompt = model.long_prompt;
// The probe's cost cap is held in the ledger first, under a ref of its own that says it is for a run. The runner takes the
// cap from that hold, so the body that starts the run names the ref and carries no cap for the cost (D-064).
const startedAt = new Date().toISOString();
const usd = Math.ceil(Number(caps.cost_usd) * 1e6) / 1e6;
if (!(usd > 0)) throw new Error('the configuration has no cost cap for a probe');
const hold = {
  ref: 'p' + $execution.id + '-' + startedAt.replace(/[^0-9T]/g, '').slice(0, 15) + '-run',
  kind: 'run',
  provider: model.provider,
  usd,
  model: new RegExp('^[a-z0-9][a-z0-9./_-]*$').test(modelId) ? modelId.slice(0, 100) : 'other',
  source: 'probe',
};
const startCaps = { ...caps };
delete startCaps.cost_usd;
return [{ json: {
  known: true,
  control: config.control.url,
  hold,
  start_body: { ...runBody, caps: startCaps, reservation_ref: hold.ref },
  model_id: modelId,
  provider: model.provider,
  pseudonym: model.pseudonym.name,
  effort: run.effort,
  runner: config.runner.url,
  repository: config.target.repository,
  default_branch: config.target.default_branch,
  started_at: startedAt,
  config_sha: row.inputs_sha256,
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

// Nothing is made or started before the ledger holds the probe's cost cap. A refusal, or no answer, ends the probe.
const reserveTheBudget = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Reserve the budget', position: [896, 560],
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Prepare probe").first().json.control }}/ledger/reserve'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Prepare probe").first().json.hold) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});

const assessTheBudget = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Assess the budget', position: [1120, 560],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const hold = $('Prepare probe').first().json.hold;
const a = $input.first().json || {};
const b = a.body && typeof a.body === 'object' ? a.body : {};
const ok = a.statusCode === 200 && b.allowed === true && b.ref === hold.ref && b.provider === hold.provider;
const refused = a.statusCode === 409 && b.allowed === false;
const free = b.ledger && typeof b.ledger === 'object' && typeof b.ledger.free_usd === 'number' ? b.ledger.free_usd : 'an unknown amount';
return [{ json: {
  ok,
  // The ledger says which line it kept: the provider's total, or its line for the calendar month.
  cause: ok ? '' : (refused ? (b.line === 'month' ? 'budget_month' : 'budget_stop') : 'budget_unavailable'),
  detail: ok ? '' : (refused ? hold.provider + ': ' + hold.usd + ' asked, ' + free + ' free' + (b.line === 'month' ? ' this month' : '') : (typeof a.statusCode === 'number' ? 'status ' + a.statusCode : 'no answer')),
  // An answer that never came, or a fault inside the ledger, may hide a hold that was made. It is closed at the end like one that was confirmed.
  lost: !ok && !refused && (typeof a.statusCode !== 'number' || a.statusCode >= 500 || a.statusCode === 200),
} }];`
    }
  }
});

const budgetHeld = ifElse({
  version: 2.2,
  config: {
    name: 'Budget held?', position: [1344, 560],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const createWorkspace = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Create workspace',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Prepare probe").first().json.runner }}/workspaces'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ repo: $("Prepare probe").first().json.repository, ref: $("Prepare probe").first().json.default_branch }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 900000 }
    }
  }
});

const prepareRun = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Prepare run',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// A text is cut between two characters, never inside the pair of code units that writes one.
const cut = (t, n) => { const s = String(t); const c = s.charCodeAt(n - 1); return s.slice(0, s.length > n && c >= 55296 && c <= 56319 ? n - 1 : n); };
const probe = $('Prepare probe').first().json;
const res = $input.first().json;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const ok = res.statusCode === 201 && typeof body.workspace_id === 'string';
return [{ json: {
  ok,
  cause: ok ? '' : 'workspace_failed',
  detail: ok ? '' : ('status ' + res.statusCode + ' ' + cut(body.error || '', 300)),
  workspace_id: ok ? body.workspace_id : '',
  base_sha: ok ? body.base_sha : '',
  provider: probe.provider,
} }];`
    }
  }
});

const workspaceReady = ifElse({
  version: 2.2,
  config: {
    name: 'Workspace ready?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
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
        conditions: [{ leftValue: expr('{{ $json.provider }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'anthropic' }],
        combinator: 'and'
      }
    }
  }
});

const startWriterAnthropic = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Start writer with the Anthropic key',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Prepare probe").first().json.runner }}/workspaces/{{ $json.workspace_id }}/agent-runs'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'anthropicApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Prepare probe").first().json.start_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

const startWriterFireworks = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Start writer with the Fireworks key',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Prepare probe").first().json.runner }}/workspaces/{{ $json.workspace_id }}/agent-runs'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpBearerAuth',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Prepare probe").first().json.start_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

const noteTheRun = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note the run',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// A text is cut between two characters, never inside the pair of code units that writes one.
const cut = (t, n) => { const s = String(t); const c = s.charCodeAt(n - 1); return s.slice(0, s.length > n && c >= 55296 && c <= 56319 ? n - 1 : n); };
const res = $input.first().json;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const started = res.statusCode === 202 && typeof body.run_id === 'string';
return [{ json: {
  started,
  run_id: started ? body.run_id : 'none',
  start_status: res.statusCode,
  // The runner names its reason when it starts nothing because of the reservation or the ledger.
  start_code: !started && typeof body.code === 'string' && new RegExp('^[a-z_]{1,40}$').test(body.code) ? body.code : '',
  start_error: started ? '' : cut(body.error || '', 300),
} }];`
    }
  }
});

const waitForWriter = node({
  type: 'n8n-nodes-base.wait',
  version: 1.2,
  config: { name: 'Wait for the writer', parameters: { resume: 'timeInterval', amount: 15, unit: 'seconds' } }
});

const getRun = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Get run',
    parameters: {
      method: 'GET',
      url: expr('{{ $("Prepare probe").first().json.runner }}/agent-runs/{{ $("Note the run").first().json.run_id }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const runFinished = ifElse({
  version: 2.2,
  config: {
    name: 'Run finished?',
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{
          leftValue: expr('{{ $json.statusCode !== 200 || ["done", "failed"].includes($json.body.status) }}'),
          operator: { type: 'boolean', operation: 'true', singleValue: true }
        }],
        combinator: 'and'
      }
    }
  }
});

const getDiff = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Get diff',
    parameters: {
      method: 'GET',
      url: expr('{{ $("Prepare probe").first().json.runner }}/workspaces/{{ $("Prepare run").first().json.workspace_id }}/diff'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const buildTheRecord = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Build the record',
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// A text is cut between two characters, never inside the pair of code units that writes one.
const cut = (t, n) => { const s = String(t); const c = s.charCodeAt(n - 1); return s.slice(0, s.length > n && c >= 55296 && c <= 56319 ? n - 1 : n); };
const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
const first = (name) => (ran(name) ? $(name).first().json : null);
const last = (name) => (ran(name) ? $(name).last().json : null);
const probe = $('Prepare probe').first().json;
const prep = first('Prepare run');
const note = first('Note the run');
const got = last('Get run');
const diffRes = first('Get diff');
const run = got && got.statusCode === 200 && got.body && typeof got.body === 'object' ? got.body : null;
const findings = run ? (run.findings || []) : [];
const summaryFindings = run ? (run.summary_findings || []) : [];
const result = run && run.result && typeof run.result === 'object' ? run.result : {};
const usage = run && run.usage && typeof run.usage === 'object' ? run.usage : {};
const tokens = (usage.totals && usage.totals.tokens) || {};
const requests = usage.requests || {};
const stats = (run && run.stats) || {};
let cause = '';
let detail = '';
const budget = first('Assess the budget');
if (!probe.known) { cause = 'model_unknown'; }
else if (budget && !budget.ok) { cause = budget.cause; detail = budget.detail; }
else if (prep && !prep.ok) { cause = prep.cause; detail = prep.detail; }
else if (!note || !note.started) { cause = 'run_not_started'; detail = note ? ('status ' + note.start_status + ' ' + note.start_code + ' ' + note.start_error).replace(/  +/g, ' ') : ''; }
else if (!run) { cause = 'run_lost'; detail = 'status ' + (got ? got.statusCode : 'none'); }
// A run the runner ended before its proxy was armed names why, in a word from its own list.
else if (run.status !== 'done') { cause = 'run_failed'; detail = cut((typeof run.cause === 'string' && new RegExp('^[a-z_]{1,40}$').test(run.cause) ? run.cause + ' ' : '') + String(run.error || ''), 300); }
else if (findings.concat(summaryFindings).some((f) => f.rule === 'identity_term')) { cause = 'identity_leak'; }
else if (findings.length + summaryFindings.length > 0 && findings.concat(summaryFindings).every((f) => f.rule === 'unusual_letter')) { cause = 'letters_not_allowed'; }
else if (findings.length + summaryFindings.length > 0) { cause = 'change_not_allowed'; }
else if (run.no_change || !run.applied || !run.head_sha) { cause = 'no_change'; }
const rules = {};
for (const f of findings) rules[f.rule] = (rules[f.rule] || 0) + 1;
for (const f of summaryFindings) rules['summary:' + f.rule] = (rules['summary:' + f.rule] || 0) + 1;
if (cause === 'change_not_allowed' || cause === 'identity_leak' || cause === 'letters_not_allowed') detail = JSON.stringify(rules);
const n = (v) => (v === undefined ? null : v);
// The skill set the run had (D-087), as the runner read it from the commit the run began at: the git tree id of .claude/skills
// and the skills in it. Null for a run whose record has none, and a tree of null for a commit without the folder.
const skillSet = run && run.skills && typeof run.skills === 'object'
  ? {
    tree: typeof run.skills.tree === 'string' && /^[0-9a-f]{40,64}$/.test(run.skills.tree) ? run.skills.tree : null,
    names: Array.isArray(run.skills.names) ? run.skills.names.filter((s, i) => i < 32 && typeof s === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(s)) : [],
  }
  : null;
const harness = JSON.stringify({
  outcome: n(result.outcome),
  sdk_version: n(result.sdk_version),
  claude_code_version: n(result.claude_code_version),
  exit: run ? run.exit : null,
  cost_cap_reached: usage.cap ? usage.cap.cost_cap_reached : null,
  request_cap_reached: usage.cap ? usage.cap.request_cap_reached : null,
  refused: n(requests.refused),
  refused_names: n(requests.refused_names),
  skills: skillSet,
});
const row = {
  started_at: probe.started_at,
  finished_at: new Date().toISOString(),
  source: 'probe',
  issue_key: '',
  stage: 'probe',
  attempt: 1,
  model: probe.model_id,
  pseudonym: probe.pseudonym || '',
  effort: probe.effort || '',
  outcome: cause ? 'failed' : 'committed',
  cause,
  detail,
  workspace_id: prep ? prep.workspace_id : '',
  run_id: note && note.started ? note.run_id : '',
  branch: '',
  base_sha: prep ? prep.base_sha : '',
  head_sha: run && run.head_sha ? run.head_sha : '',
  pr_number: null,
  pr_url: '',
  ci_conclusion: '',
  verify_exit: null,
  verify_ms: null,
  cost_usd: run && run.cost_usd !== null && run.cost_usd !== undefined ? Number(run.cost_usd) : null,
  requests: n(requests.forwarded),
  requests_unmetered: (() => {
    const counts = ['in_flight', 'upstream_failures', 'unmetered_success_responses', 'incomplete_streams'].map((k) => (typeof requests[k] === 'number' && Number.isFinite(requests[k]) && requests[k] >= 0 ? requests[k] : null));
    return counts.some((x) => x === null) ? null : counts.reduce((a, b) => a + b, 0);
  })(),
  input_tokens: n(tokens.input),
  output_tokens: n(tokens.output),
  cache_read_tokens: n(tokens.cache_read),
  cache_write_tokens: tokens.cache_write_5m === undefined ? null : tokens.cache_write_5m + (tokens.cache_write_1h || 0),
  turns: n(result.turns),
  agent_seconds: typeof result.duration_ms === 'number' ? Math.round(result.duration_ms / 1000) : null,
  files_changed: n(stats.files),
  lines_added: n(stats.added),
  lines_deleted: n(stats.deleted),
  agent_commits: run && run.agent_commits !== undefined ? run.agent_commits : null,
  findings: JSON.stringify(rules),
  harness,
  config_sha: probe.config_sha,
  execution_id: String($execution.id),
};
const diff = diffRes && diffRes.statusCode === 200 && diffRes.body && typeof diffRes.body.diff === 'string' ? cut(diffRes.body.diff, 4000) : '';
const summary = typeof result.final_message === 'string' ? cut(result.final_message, 2000) : '';
return [{ json: { row, answer: { ...row, diff, summary } } }];`
    }
  }
});

// What the probe's hold is settled with: the metered cost of the run, all that was held where the cost may be
// incomplete, and nothing where the runner certainly started nothing.
const closeTheBudget = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Close the budget', position: [3136, 560],
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
const first = (name) => (ran(name) ? $(name).first().json : null);
const probe = $('Prepare probe').first().json;
const budget = first('Assess the budget');
const row = $('Build the record').first().json.row;
// No hold was asked for, or the ledger refused it: nothing to close.
if (!probe.known || !budget || (!budget.ok && !budget.lost)) return [{ json: { none: true } }];
const hold = probe.hold;
const paid = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const start = first('Start writer with the Anthropic key') || first('Start writer with the Fireworks key');
let usd = 0;
if (budget.ok && start) {
  const code = start.body && typeof start.body === 'object' && typeof start.body.code === 'string' ? start.body.code : '';
  const notStarted = code.startsWith('reservation_') || code === 'ledger_unavailable' || [400, 401, 403, 404, 409, 413, 422, 429].includes(start.statusCode);
  const metered = row.requests_unmetered === 0;
  // A start that got no answer may have begun, and so may one that failed on the runner's side.
  if (typeof start.statusCode !== 'number') usd = hold.usd;
  else if (start.statusCode < 200 || start.statusCode > 299) usd = notStarted ? 0 : hold.usd;
  else if (metered && paid(row.cost_usd)) usd = row.cost_usd;
  else if (metered && row.cost_usd === 0 && row.requests === 0) usd = 0;
  else usd = Math.max(hold.usd, paid(row.cost_usd) ? row.cost_usd : 0);
}
return [{ json: { none: false, ref: hold.ref, provider: hold.provider, usd: Math.ceil(usd * 1e9) / 1e9, model: hold.model, source: 'probe' } }];`
    }
  }
});

const somethingToSettle = ifElse({
  version: 2.2,
  config: {
    name: 'Something to settle?', position: [3360, 560],
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.none === false }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const settleTheBudget = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Settle the budget', position: [3584, 560],
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Prepare probe").first().json.control }}/ledger/settle'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ ref: $json.ref, provider: $json.provider, usd: $json.usd, model: $json.model, source: $json.source }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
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
      jsCode: `// The row, with what the ledger held for the probe and what it counted at the end.
const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
const first = (name) => (ran(name) ? $(name).first().json : null);
const row = { ...$('Build the record').first().json.row };
const probe = $('Prepare probe').first().json;
const budget = first('Assess the budget');
const closing = first('Close the budget');
const a = first('Settle the budget');
const b = a && a.body && typeof a.body === 'object' ? a.body : {};
const settled = Boolean(a) && a.statusCode === 200 && b.settled === true && b.ref === closing.ref && typeof b.spent_usd === 'number' && Number.isFinite(b.spent_usd);
row.budget_reserved_usd = budget && budget.ok ? probe.hold.usd : null;
row.budget_settled_usd = settled ? b.spent_usd : null;
row.budget_notice = settled && b.notice_crossed_now === true ? closing.provider : '';
// A hold that was not settled stays open in the ledger, and somebody has to settle it by hand.
row.budget_open = closing && closing.none === false && !settled ? closing.ref + ' ' + (a && typeof a.statusCode === 'number' ? 'status ' + a.statusCode : 'no answer') : '';
return [{ json: row }];`
    }
  }
});

const writeRunLog = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write run log',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

const removeWorkspace = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Remove workspace',
    parameters: {
      method: 'DELETE',
      url: expr('{{ $("Prepare probe").first().json.runner || "http://runner-api:8090" }}/workspaces/{{ $("Build the record").first().json.row.workspace_id || "none" }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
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
      responseBody: expr('{{ JSON.stringify($("Build the record").first().json.answer) }}')
    }
  }
});

const closed = runLogRow.to(writeRunLog).to(removeWorkspace).to(answer);
const record = buildTheRecord.to(closeTheBudget).to(somethingToSettle.onTrue(settleTheBudget.to(closed)).onFalse(closed));

const follow = noteTheRun.to(waitForWriter).to(getRun).to(
  runFinished.onTrue(getDiff.to(buildTheRecord)).onFalse(waitForWriter)
);

export default workflow('probe-a-writer', 'Probe a writer')
  .add(receiveRequest)
  .to(readConfiguration)
  .to(prepareProbe)
  .to(modelKnown
    .onTrue(reserveTheBudget.to(assessTheBudget).to(budgetHeld
      .onTrue(createWorkspace.to(prepareRun).to(workspaceReady
        .onTrue(anthropicModel
          .onTrue(startWriterAnthropic.to(follow))
          .onFalse(startWriterFireworks.to(follow)))
        .onFalse(buildTheRecord)))
      .onFalse(buildTheRecord)))
    .onFalse(buildTheRecord))
  .add(record);
