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
      jsCode: `const row = $input.first().json;
const config = JSON.parse(row.value);
const asked = $('Receive request').first().json.body || {};
const modelId = typeof asked.model === 'string' ? asked.model : '';
const model = Object.prototype.hasOwnProperty.call(config.models, modelId) ? config.models[modelId] : null;
if (!model) {
  return [{ json: { known: false, model_id: modelId.slice(0, 80), started_at: new Date().toISOString(), config_sha: row.inputs_sha256 } }];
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
return [{ json: {
  known: true,
  model_id: modelId,
  provider: model.provider,
  pseudonym: model.pseudonym.name,
  effort: run.effort,
  runner: config.runner.url,
  repository: config.target.repository,
  default_branch: config.target.default_branch,
  run_body: runBody,
  started_at: new Date().toISOString(),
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
      jsCode: `const probe = $('Prepare probe').first().json;
const res = $input.first().json;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const ok = res.statusCode === 201 && typeof body.workspace_id === 'string';
return [{ json: {
  ok,
  cause: ok ? '' : 'workspace_failed',
  detail: ok ? '' : ('status ' + res.statusCode + ' ' + String(body.error || '').slice(0, 300)),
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
      jsonBody: expr('{{ JSON.stringify($("Prepare probe").first().json.run_body) }}'),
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
      jsonBody: expr('{{ JSON.stringify($("Prepare probe").first().json.run_body) }}'),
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
      jsCode: `const res = $input.first().json;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const started = res.statusCode === 202 && typeof body.run_id === 'string';
return [{ json: {
  started,
  run_id: started ? body.run_id : 'none',
  start_status: res.statusCode,
  start_error: started ? '' : String(body.error || '').slice(0, 300),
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
      jsCode: `const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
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
if (!probe.known) { cause = 'model_unknown'; }
else if (prep && !prep.ok) { cause = prep.cause; detail = prep.detail; }
else if (!note || !note.started) { cause = 'run_not_started'; detail = note ? 'status ' + note.start_status + ' ' + note.start_error : ''; }
else if (!run) { cause = 'run_lost'; detail = 'status ' + (got ? got.statusCode : 'none'); }
else if (run.status !== 'done') { cause = 'run_failed'; detail = String(run.error || '').slice(0, 300); }
else if (findings.concat(summaryFindings).some((f) => f.rule === 'identity_term')) { cause = 'identity_leak'; }
else if (findings.length + summaryFindings.length > 0 && findings.concat(summaryFindings).every((f) => f.rule === 'unusual_letter')) { cause = 'letters_not_allowed'; }
else if (findings.length + summaryFindings.length > 0) { cause = 'change_not_allowed'; }
else if (run.no_change || !run.applied || !run.head_sha) { cause = 'no_change'; }
const rules = {};
for (const f of findings) rules[f.rule] = (rules[f.rule] || 0) + 1;
for (const f of summaryFindings) rules['summary:' + f.rule] = (rules['summary:' + f.rule] || 0) + 1;
if (cause === 'change_not_allowed' || cause === 'identity_leak' || cause === 'letters_not_allowed') detail = JSON.stringify(rules);
const n = (v) => (v === undefined ? null : v);
const harness = JSON.stringify({
  outcome: n(result.outcome),
  sdk_version: n(result.sdk_version),
  claude_code_version: n(result.claude_code_version),
  exit: run ? run.exit : null,
  cost_cap_reached: usage.cap ? usage.cap.cost_cap_reached : null,
  request_cap_reached: usage.cap ? usage.cap.request_cap_reached : null,
  refused: n(requests.refused),
  refused_names: n(requests.refused_names),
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
const diff = diffRes && diffRes.statusCode === 200 && diffRes.body && typeof diffRes.body.diff === 'string' ? diffRes.body.diff.slice(0, 4000) : '';
const summary = typeof result.final_message === 'string' ? result.final_message.slice(0, 2000) : '';
return [{ json: { row, answer: { ...row, diff, summary } } }];`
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
      jsCode: `return [{ json: $input.first().json.row }];`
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

const record = buildTheRecord.to(runLogRow).to(writeRunLog).to(removeWorkspace).to(answer);

const follow = noteTheRun.to(waitForWriter).to(getRun).to(
  runFinished.onTrue(getDiff.to(buildTheRecord)).onFalse(waitForWriter)
);

export default workflow('probe-a-writer', 'Probe a writer')
  .add(receiveRequest)
  .to(readConfiguration)
  .to(prepareProbe)
  .to(modelKnown
    .onTrue(createWorkspace.to(prepareRun).to(workspaceReady
      .onTrue(anthropicModel
        .onTrue(startWriterAnthropic.to(follow))
        .onFalse(startWriterFireworks.to(follow)))
      .onFalse(buildTheRecord)))
    .onFalse(buildTheRecord))
  .add(record);
