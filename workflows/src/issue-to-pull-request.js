// Source of the n8n workflow "Issue to pull request". It is created and
// changed through n8n's MCP server from this file, and exported to
// workflows/ with credentials stripped. Credentials are set by name after
// creation and never appear here.
import { workflow, node, trigger, ifElse, expr, sticky } from '@n8n/workflow-sdk';

// The canvas. Every stage has a lane: a sticky note that says what the stage decides and what it never does, with the
// stage's nodes inside it. A lane lists its nodes in rows from left to right, and null leaves a place empty. The lanes
// of one band stand side by side, and the bands follow each other downwards in the order a run passes them. A node
// without a place here stops the file from loading, so a new node cannot land on top of another (D-062).
const BANDS = [
  [
    {
      title: 'Intake and the stop control',
      text: 'Reads the configuration, asks whether the loop is stopped and takes one ready issue, or the issue a replay names. A stopped loop takes nothing. The form sets or clears the stop and never starts work.',
      rows: [
        ['Stop or start the loop', null, null, null, 'Stop asked?', 'Set the stop switch', 'Note the switch', 'Write the notice'],
        ['Every five minutes', null, null, null, null, 'Clear the stop switch'],
        ['Run now', 'Read configuration', 'Parse configuration', 'From the stop form?', 'Read the stop switch', 'Loop stopped?', 'Find ready issues', 'Choose the issue', 'Find the tests tag', 'Pick one issue'],
        ['Replay request'],
        ['Replay set']
      ]
    },
    {
      title: 'Budget',
      text: 'Holds the most this issue can cost in the ledger before any model is asked, the run under a hold of its own. Nothing starts without the hold, and no budget is raised here. A month that is spent is told of once.',
      rows: [
        [],
        [],
        ['Plan the spend', 'Reserve the budget', 'Assess the budget', 'Budget held?'],
        ['Month spent?', 'Read the month notices', 'Describe the month', 'New this month?'],
        [null, null, null, 'Write the month notice']
      ]
    },
    {
      title: 'Gate',
      text: 'Written rules and a small classifier decide whether the issue may be worked on, needs a person or is refused. The classifier never overrules a rule, and an issue the gate could not answer on is not started.',
      rows: [
        [],
        [],
        ['Ask the gate?', 'Compose the gate', 'Anthropic classifier?', 'Ask the classifier with the Anthropic key', 'Combine the gate', 'Assess the gate', 'Gate away in a live run?', 'Go on?'],
        [null, null, null, 'Ask the classifier with the Fireworks key', null, null, 'Read earlier tries', 'Count the tries']
      ]
    }
  ],
  [
    {
      title: 'Write',
      text: 'Makes a workspace and starts one run of a planner or a writer in a container that reaches its model through a proxy and nothing else. The agent never holds a key, never pushes and does not judge its own work.',
      rows: [
        ['Live run?', 'Mark in progress', 'Create workspace', 'Prepare run', 'Workspace ready?', 'Anthropic model?', 'Start writer with the Anthropic key', 'Note the run', 'Wait for the writer', 'Get run', 'Run finished?', 'Assess run', 'Run usable?', 'Planning?'],
        [null, null, null, null, null, null, 'Start writer with the Fireworks key']
      ]
    },
    {
      title: 'Plan',
      text: 'A planner\'s output is validated, its tests are checked and then frozen under a tag that no writer can move. A plan that does not validate goes no further. Choosing the model by a routing rule is not built yet.',
      rows: [['Validate the plan', 'Get the tests', 'Check the plan', 'Plan valid?', 'Tag the tests', 'Check the tag']]
    }
  ],
  [
    {
      title: 'Checks',
      text: 'Lint, the type check, the build and the tests run on the change outside the writer\'s container, and its texts are scanned for a model\'s name. In a live run the branch is then pushed by the runner and the repository\'s CI is awaited. A change that fails ends here.',
      rows: [
        ['Verify change', 'Scan texts', 'Assess checks', 'Checks passed?', 'Publish the change?'],
        ['Push branch', 'Check push', 'Pushed?', 'Wait for CI', 'Get check runs', 'Read CI', 'CI finished?']
      ]
    },
    {
      title: 'Review',
      text: 'A second model reads the change against the issue and the plan. Its request is scanned first, so that it cannot learn which model wrote the change, and its verdict is validated before it counts. The reviewer never edits the change.',
      rows: [['Get the change for review', 'Read the plan', 'Compose the review', 'Scan the review request', 'Send the review?', 'Ask the reviewer', 'Validate the verdict', 'Scan the verdict', 'Assess the review', 'Open a pull request?']]
    },
    {
      title: 'Pull request',
      text: 'Opens the pull request as the GitHub App, in a live run only. Nothing here merges. A person does that.',
      rows: [['Compose pull request', 'Open pull request']]
    }
  ],
  [
    {
      title: 'Log and the way back',
      text: 'Every path ends here. The record is built, the budget is settled, the issue is told in a live run, the row is written to the Run log and the workspace is removed. A replay writes its result to its set and says nothing on the issue.',
      rows: [
        ['Build the record', 'Close the budget', 'Anything to settle?', null, 'Read the settles', 'Report to Linear?', null, 'Run log row', 'Write run log', 'Remove workspace', 'From a replay set?', 'Replay result', 'Write the result', 'Score the result'],
        [null, null, null, 'Settle the budget', null, null, 'Report on the issue']
      ]
    }
  ]
];
// Steps between nodes, the room round them inside a lane, the room for the lane's text, and the room between lanes.
const STEP_X = 224;
const STEP_Y = 192;
const EDGE = 80;
const HEAD = 240;
const FOOT = 176;
const BETWEEN = 64;
const NARROWEST = 560;
const PLACES = new Map();
const FRAMES = [];
BANDS.reduce((top, band) => {
  const height = HEAD + (Math.max(...band.map((lane) => lane.rows.length)) - 1) * STEP_Y + FOOT;
  band.reduce((left, lane) => {
    const width = Math.max(NARROWEST, (Math.max(...lane.rows.map((row) => row.length)) - 1) * STEP_X + 96 + 2 * EDGE);
    FRAMES.push({ title: lane.title, text: lane.text, position: [left, top], width, height });
    lane.rows.forEach((row, r) => row.forEach((name, c) => {
      if (name === null) return;
      if (PLACES.has(name)) throw new Error('two places on the canvas for ' + name);
      PLACES.set(name, [left + EDGE + c * STEP_X, top + HEAD + r * STEP_Y]);
    }));
    return left + width + BETWEEN;
  }, 0);
  return top + height + BETWEEN;
}, 0);
const placed = new Set();
const at = (name) => {
  if (!PLACES.has(name)) throw new Error('no place on the canvas for ' + name);
  placed.add(name);
  return PLACES.get(name);
};
const notes = FRAMES.map((frame) => sticky('## ' + frame.title + '\n\n' + frame.text, [], {
  name: 'Note: ' + frame.title, position: frame.position, width: frame.width, height: frame.height, color: 7
}));

const everyFiveMinutes = trigger({
  type: 'n8n-nodes-base.scheduleTrigger',
  version: 1.3,
  config: { name: 'Every five minutes', position: at('Every five minutes'), parameters: { rule: { interval: [{ field: 'minutes', minutesInterval: 5 }] } } }
});

const runNow = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Run now', position: at('Run now') } });

// A replay runs one named issue on one named model down the same path and
// leaves nothing on GitHub or in Linear. Its body holds issue_key and model,
// and optionally effort and cost_cap_usd. With stage set to gate it asks the
// named model the gate's question about the issue and goes no further. It is started by hand in n8n and
// never over the network, so the path answers to n8n's own machine alone.
const replayRequest = trigger({
  type: 'n8n-nodes-base.webhook',
  version: 2.2,
  config: {
    name: 'Replay request', position: at('Replay request'),
    parameters: {
      httpMethod: 'POST',
      path: 'set-when-imported',
      responseMode: 'onReceived',
      options: { ipWhitelist: '127.0.0.1,::1' }
    }
  }
});

// A set of replays is a data table with one request to a row. n8n runs the workflow once for each row
// that has no outcome yet, and the outcome is written back to the row at the end.
const replaySet = trigger({
  type: 'n8n-nodes-base.evaluationTrigger',
  version: 4.7,
  config: {
    name: 'Replay set', position: at('Replay set'),
    parameters: {
      source: 'dataTable',
      dataTableId: { __rl: true, mode: 'id', value: 'q5wOmxRxHqUyi2vr', cachedResultName: 'Replay set' },
      filterRows: true,
      matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'outcome', condition: 'isEmpty' }] }
    }
  }
});

// The stop control. A person opens this form from the canvas and stops or starts the loop. The switch itself
// is in the control service, which refuses every decision and every reservation while it is set, so this
// form only reaches it. The form has no path of its own and answers to this machine and Docker's own networks.
const stopOrStart = trigger({
  type: 'n8n-nodes-base.formTrigger',
  version: 2.7,
  config: {
    name: 'Stop or start the loop', position: at('Stop or start the loop'),
    parameters: {
      formTitle: 'Stop or start the loop',
      formDescription: 'A stopped loop takes no new issue: the control service refuses every decision and every reservation until it is started again. Runs that are under way are not ended by this. scripts/stop-all.sh ends those.',
      formFields: { values: [
        { fieldLabel: 'What to do', fieldName: 'action', fieldType: 'dropdown', fieldOptions: { values: [{ option: 'Stop the loop' }, { option: 'Start the loop' }] }, requiredField: true },
        { fieldLabel: 'Reason', fieldName: 'reason', fieldType: 'text', placeholder: 'Why it is stopped, in a few words', requiredField: false }
      ] },
      responseMode: 'onReceived',
      options: {
        appendAttribution: false,
        ipWhitelist: '127.0.0.1,::1,172.16.0.0/12',
        respondWithOptions: { values: { respondWith: 'text', formSubmittedText: 'Sent. The table Notices says what the switch answered.' } }
      }
    }
  }
});

const readConfiguration = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read configuration', position: at('Read configuration'),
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

const parseConfiguration = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Parse configuration', position: at('Parse configuration'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const row = $input.first().json;
const config = JSON.parse(row.value);
// Which trigger started this execution decides whether it is a replay, and where its request is read from.
const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
let from = null;
if (ran('Replay request')) from = { set: false, b: $('Replay request').first().json.body || {} };
else if (ran('Replay set')) from = { set: true, b: $('Replay set').first().json || {} };
// The stop form starts an execution that only reaches the switch.
let stop_form = null;
if (ran('Stop or start the loop')) {
  const f = $('Stop or start the loop').first().json || {};
  // The form gives a field under its name, and under its label in versions that know no name.
  const action = f.action !== undefined ? f.action : f['What to do'];
  // Whatever is typed or pasted, the control service gets a reason on one line that it accepts.
  const reason = String((f.reason !== undefined ? f.reason : f['Reason']) || '').replace(/[\\u0000-\\u001f\\u007f\\s]+/g, ' ').trim().slice(0, 400);
  stop_form = { stop: action !== 'Start the loop', reason: reason === '' ? 'Stopped from the canvas, no reason given.' : 'Stopped from the canvas: ' + reason };
}
let replay = null;
if (from) {
  const b = from.b;
  replay = { issue_key: String(b.issue_key || ''), model: String(b.model || ''), effort: String(b.effort || ''), cost_cap_usd: Number(b.cost_cap_usd) || 0, stage: String(b.stage || 'write'), set: from.set, expect: from.set ? String(b.expect || '') : '' };
  if (!/^[A-Z]{1,10}-[0-9]{1,6}$/.test(replay.issue_key)) throw new Error('a replay needs issue_key');
  if (!Object.prototype.hasOwnProperty.call(config.models, replay.model)) throw new Error('a replay needs a configured model');
  if (replay.effort !== '' && !['low', 'medium', 'high', 'xhigh', 'max'].includes(replay.effort)) throw new Error('a replay needs a known effort');
  if (!['write', 'gate'].includes(replay.stage)) throw new Error('a replay is of the stage write or gate');
}
const one = 'query One($id: String!) { issue(id: $id) { id identifier number title description url updatedAt team { id } labels { nodes { name } } } }';
const query = 'query Ready($team: ID!, $label: ID!, $inProgress: ID!) {'
  + ' ready: issues(first: 50, filter: { team: { id: { eq: $team } }, labels: { id: { eq: $label } }, state: { type: { in: ["backlog", "unstarted"] } } }) {'
  + ' nodes { id identifier number title description url updatedAt labels { nodes { name } } inverseRelations(first: 50) { nodes { type issue { identifier state { type } } } } } }'
  + ' busy: issues(first: 5, filter: { team: { id: { eq: $team } }, labels: { id: { eq: $label } }, state: { id: { eq: $inProgress } } }) { nodes { identifier } } }';
return [{ json: {
  config,
  config_sha: row.inputs_sha256,
  started_at: new Date().toISOString(),
  stop_form,
  replay,
  find_ready: replay
    ? { query: one, variables: { id: replay.issue_key } }
    : { query, variables: { team: config.linear.team_id, label: config.linear.label_ready, inProgress: config.linear.states['In Progress'] } },
} }];`
    }
  }
});

const fromTheStopForm = ifElse({
  version: 2.2,
  config: {
    name: 'From the stop form?', position: at('From the stop form?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.stop_form !== null }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});
const stopAsked = ifElse({
  version: 2.2,
  config: {
    name: 'Stop asked?', position: at('Stop asked?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.stop_form.stop === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});
const setTheStopSwitch = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Set the stop switch', position: at('Set the stop switch'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Parse configuration").first().json.config.control.url }}/stop'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ reason: $("Parse configuration").first().json.stop_form.reason }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});
const clearTheStopSwitch = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Clear the stop switch', position: at('Clear the stop switch'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'DELETE',
      url: expr('{{ $("Parse configuration").first().json.config.control.url }}/stop'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});
// What the switch answered, as a notice a person reads. Nothing here comes from a model.
const noteTheSwitch = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note the switch', position: at('Note the switch'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// The loop is called stopped or started only on the control service's word.
const asked = $('Parse configuration').first().json.stop_form;
const a = $input.first().json || {};
const b = a.body && typeof a.body === 'object' ? a.body : {};
const answered = a.statusCode === 200 && typeof b.stopped === 'boolean';
// A stop the service holds in memory and could not write to disk: stopped now, and started again by a restart.
const unwritten = asked.stop && a.statusCode === 500 && b.stopped === true;
const kept = typeof b.reason === 'string' ? b.reason.replace(/[\\u0000-\\u001f\\u007f\\s]+/g, ' ').trim().slice(0, 500) : '';
let event;
let text;
if (answered && b.stopped === asked.stop) {
  event = asked.stop ? 'loop_stopped' : 'loop_started';
  if (!asked.stop) text = 'Started from the canvas. The loop takes issues again.';
  // The switch keeps the reason it was first stopped for, and that is the one a person finds on it.
  else if (kept !== '' && kept !== asked.reason) text = 'The loop was stopped already and stays stopped. The reason on the switch is still: ' + kept;
  else text = asked.reason;
} else if (unwritten) {
  event = 'loop_stopped_until_restart';
  text = asked.reason + ' The loop is stopped, but the control service could not write the stop to disk, so a restart of that service starts the loop again.';
} else {
  event = 'switch_not_set';
  text = 'The stop form asked to ' + (asked.stop ? 'stop' : 'start') + ' the loop, and the control service '
    + (typeof a.statusCode === 'number' ? 'answered with status ' + a.statusCode : 'did not answer')
    + (answered ? (b.stopped ? '. The loop is stopped.' : '. The loop is not stopped.') : '. Whether the loop is stopped is not known. scripts/loop-switch.py show asks the service.');
}
return [{ json: { at: new Date().toISOString(), event, text, workflow: 'Issue to pull request', execution_id: String($execution.id), sent: false, seen: false } }];`
    }
  }
});
const writeTheNotice = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the notice', position: at('Write the notice'),
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});
// Every execution asks the switch before it looks for work. The control service would refuse a stopped loop
// its reservation anyway. Asking here ends the execution quietly, with no row for an issue that was never taken.
// When the switch does not answer, the execution goes on and the reservation settles the matter.
const readTheStopSwitch = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Read the stop switch', position: at('Read the stop switch'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('{{ $("Parse configuration").first().json.config.control.url }}/stop'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});
const loopStopped = ifElse({
  version: 2.2,
  config: {
    name: 'Loop stopped?', position: at('Loop stopped?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.statusCode === 200 && $json.body !== null && typeof $json.body === "object" && $json.body.stopped === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});
const findReadyIssues = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Find ready issues', position: at('Find ready issues'),
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Parse configuration").first().json.find_ready) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

const chooseTheIssue = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Choose the issue', position: at('Choose the issue'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const base = $('Parse configuration').first().json;
const config = base.config;
const res = $input.first().json;
if (res.errors || !res.data) {
  throw new Error('Linear refused the query: ' + JSON.stringify(res.errors || Object.keys(res)).slice(0, 400));
}
const replay = base.replay;
let issue;
if (replay) {
  issue = res.data.issue;
  // A replay takes an issue of the loop's own team and no other.
  if (!issue || issue.identifier !== replay.issue_key || !issue.team || issue.team.id !== config.linear.team_id) throw new Error('no such issue: ' + replay.issue_key);
} else {
  // One attempt at a time.
  if (res.data.busy.nodes.length > 0) return [];
  const blocked = (i) => i.inverseRelations.nodes.some((r) => r.type === 'blocks' && r.issue.state.type !== 'completed');
  const ready = res.data.ready.nodes.filter((i) => !blocked(i)).sort((a, b) => a.number - b.number);
  if (ready.length === 0) return [];
  issue = ready[0];
}
return [{ json: {
  issue: { id: issue.id, key: issue.identifier, title: issue.title, url: issue.url, text: issue.description || '', labels: ((issue.labels && issue.labels.nodes) || []).map((l) => String(l.name)), updated_at: typeof issue.updatedAt === 'string' ? issue.updatedAt : '' },
  // The agreed acceptance tests of an issue are the tags tests/<key>/v<n> in the repository.
  tags_url: 'https://api.github.com/repos/' + config.target.repository + '/git/matching-refs/tags/tests/' + issue.identifier + '/v',
} }];`
    }
  }
});

const findTheTestsTag = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Find the tests tag', position: at('Find the tests tag'),
    parameters: {
      method: 'GET',
      url: expr('{{ $json.tags_url }}'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendHeaders: true,
      headerParameters: { parameters: [{ name: 'Accept', value: 'application/vnd.github+json' }, { name: 'X-GitHub-Api-Version', value: '2022-11-28' }] },
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const pickOneIssue = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Pick one issue', position: at('Pick one issue'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const base = $('Parse configuration').first().json;
const config = base.config;
const replay = base.replay;
const issue = $('Choose the issue').first().json.issue;
const res = $input.first().json;
if (res.statusCode !== 200 || !Array.isArray(res.body)) throw new Error('GitHub did not list the tags: status ' + res.statusCode);
// The newest agreed version of the issue's acceptance tests, if there is one.
const prefix = 'refs/tags/tests/' + issue.key + '/v';
let version = 0;
for (const r of res.body) {
  const rest = r && typeof r.ref === 'string' && r.ref.startsWith(prefix) ? r.ref.slice(prefix.length) : '';
  if (/^[0-9]{1,4}$/.test(rest)) version = Math.max(version, Number(rest));
}
const testsTag = version > 0 ? 'tests/' + issue.key + '/v' + version : '';
// An issue without agreed tests is planned first, and written in a later execution. A replay never plans.
const stage = replay ? replay.stage : (testsTag ? 'write' : 'plan');
const criteria = [...issue.text.matchAll(/^###\\s+([0-9]{1,3})\\.\\s/gm)].map((m) => m[1]);
// An issue without numbered criteria cannot be planned. It is put to the gate first all the same, and then ends with a record of its own.
const noCriteria = stage === 'plan' && criteria.length === 0;

const modelId = stage === 'plan' ? config.planner.model : (replay ? replay.model : config.without_router.writer_model);
const model = config.models[modelId];
const run = config.run;
const effort = stage === 'plan' ? config.planner.effort : (replay && replay.effort ? replay.effort : run.effort);
const caps = stage === 'plan' ? { ...config.planner.caps } : { ...run.caps };
// A replay may raise the cost cap for a dearer model, up to the configured ceiling.
if (stage === 'write' && replay && replay.cost_cap_usd > 0) caps.cost_usd = Math.min(replay.cost_cap_usd, config.replay.max_cost_usd);
// The planner's commits carry one name whichever model plans. A writer's carry its own made-up name.
const author = stage === 'plan' ? config.planner.author : model.pseudonym;
const slug = issue.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48).replace(/-+$/, '');
const branch = config.target.branch_prefix + issue.key + '-' + slug;
const values = {
  issue_key: issue.key,
  issue_title: issue.title,
  branch,
  criteria_list: criteria.join(', '),
  max_turns: caps.max_turns,
  wall_clock_minutes: Math.floor(caps.wall_clock_s / 60),
  issue_text: issue.text,
};
const fill = (text) => text.replace(/\\{\\{(\\w+)\\}\\}/g, (m, k) => (k in values ? String(values[k]) : m));
values.acceptance_note = fill((testsTag ? config.prompts.writer_acceptance_frozen : config.prompts.writer_acceptance_none).trim());
const prompt = fill(stage === 'plan' ? config.prompts.planner_task : config.prompts.writer_task);
// The planner may add files in the issue's acceptance directory and nowhere else. A writer may not touch that directory.
const policy = stage === 'plan'
  ? { ...config.change_limits, allowed_paths: ['test/acceptance/' + issue.key + '/**'], forbidden_paths: config.change_limits.forbidden_paths.filter((p) => p !== 'test/acceptance/**') }
  : config.change_limits;
const runBody = {
  role: stage === 'plan' ? 'planner' : 'writer',
  upstream: model.upstream,
  auth_header: model.auth_header,
  model: model.api_model,
  prices: model.prices,
  caps,
  allowed_betas: run.allowed_betas,
  drop_system_blocks: run.drop_system_blocks,
  system_prompt: stage === 'plan' ? config.prompts.planner_system : config.prompts.writer_system,
  prompt,
  git_author: author,
  effort,
  max_output_tokens: run.max_output_tokens,
  disable_experimental_betas: run.disable_experimental_betas,
  policy,
  identity_terms: config.identity_terms,
};
if (model.long_prompt) runBody.long_prompt = model.long_prompt;
return [{ json: {
  issue: { id: issue.id, key: issue.key, title: issue.title, url: issue.url, updated_at: issue.updated_at || '' },
  stage,
  // The gate is asked in a live run and in a replay of the gate. A replay of a writer starts from an issue its operator chose.
  ask_gate: replay === null || stage === 'gate',
  no_criteria: noCriteria,
  branch,
  pr_title: issue.title + ' (' + issue.key + ')',
  model_id: modelId,
  provider: model.provider,
  pseudonym: author.name,
  effort,
  replay: replay !== null,
  // A writer starts from the agreed tests when there are any, and the planner from the default branch.
  ref: testsTag || config.target.default_branch,
  tests_tag: testsTag,
  tag_next: 'tests/' + issue.key + '/v1',
  criteria,
  runner: config.runner.url,
  control: config.control.url,
  repository: config.target.repository,
  default_branch: config.target.default_branch,
  required_check: config.target.required_check,
  run_body: runBody,
  mark_in_progress: {
    query: 'mutation Start($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: { id: issue.id, state: config.linear.states['In Progress'] },
  },
} }];`
    }
  }
});

// The budget (D-043, D-045). Before anything is asked of a model, the most this execution can spend is held
// in the ledger of the control service, one reservation for each provider. A reservation that is refused
// ends the attempt before it starts.
const planTheSpend = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Plan the spend', position: at('Plan the spend'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// The most this execution can spend, by provider.
const base = $('Parse configuration').first().json;
const config = base.config;
const pick = $('Pick one issue').first().json;
const issue = $('Choose the issue').first().json.issue;
// What the stages below read from the configuration. A stored configuration from before these existed stops here, before anything is held.
const whole = (v, least) => typeof v === 'number' && Number.isInteger(v) && v >= least;
if (!whole(config.gate.tries_without_answer, 1)) throw new Error('the configuration has no gate.tries_without_answer');
if (!whole(config.reviewer.max_request_bytes, 1000)) throw new Error('the configuration has no reviewer.max_request_bytes');
// UTF-8 bytes, counted high. A token is at least one byte, so this is also the most tokens a text can be.
const bytes = (text) => { const t = String(text); let n = 0; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); n += c < 128 ? 1 : (c < 2048 ? 2 : 3); } return n; };
// The most one request without tools can cost: every byte of it a token at the dearest input rate of the model, and all it may write at its dearest output rate.
const dearest = (modelId, inBytes, outTokens) => {
  const m = config.models[modelId];
  if (!m || !m.prices || typeof inBytes !== 'number' || typeof outTokens !== 'number') return NaN;
  const lists = [m.prices].concat(m.long_prompt ? [m.long_prompt] : []);
  // A price list without a plain number for input and for output prices nothing.
  if (!lists.every((l) => l && typeof l.input === 'number' && typeof l.output === 'number')) return NaN;
  const top = (keys) => Math.max(...lists.flatMap((l) => keys.map((k) => l[k])).filter((x) => typeof x === 'number' && Number.isFinite(x)));
  return ((inBytes + 1000) * top(['input', 'cache_write_5m', 'cache_write_1h']) + outTokens * top(['output'])) / 1e6;
};
const parts = [];
const add = (what, modelId, usd) => {
  // An amount that is missing would hold nothing and later settle at nothing, so it stops the execution here.
  if (typeof usd !== 'number' || !Number.isFinite(usd) || !(usd > 0)) throw new Error('no amount to hold for the ' + what);
  const m = config.models[modelId];
  parts.push({ what, model: modelId, provider: m && typeof m.provider === 'string' ? m.provider : '', usd: Math.ceil(usd * 1e6) / 1e6 });
};
if (pick.ask_gate === true) {
  // The classifier is the model a replay of the gate names, and otherwise the configured one.
  const classifier = pick.stage === 'gate' ? pick.model_id : config.gate.classifier.model;
  const asked = bytes(config.prompts.gate_system) + bytes(config.prompts.gate_task) + bytes(issue.title) + bytes(issue.text) + 500;
  add('gate', classifier, dearest(classifier, asked, config.gate.classifier.max_output_tokens));
}
// A run is held at its cost cap. The proxy checks the cap before each request, so a run can end above it by the requests in flight.
if (pick.stage === 'plan' && pick.no_criteria !== true) add('run', pick.model_id, pick.run_body.caps.cost_usd);
if (pick.stage === 'write') {
  add('run', pick.model_id, pick.run_body.caps.cost_usd);
  // A review request is refused above reviewer.max_request_bytes, so that is the most a review can read.
  add('review', config.reviewer.model, dearest(config.reviewer.model, config.reviewer.max_request_bytes, config.reviewer.max_output_tokens));
}
// A ref names this execution and what is held under it, with the time the execution started, so that no two executions share
// one. The run has a ref of its own: the runner asks the ledger about the ref a run names and caps the run at all that is held
// under it, so nothing but the run may be held there (D-064). The gate and the review share one ref for each provider.
const stamp = String(base.started_at).replace(/[^0-9T]/g, '').slice(0, 15);
const groupOf = (x) => (x.what === 'run' ? 'run' : x.provider);
const groups = [...new Set(parts.map(groupOf))].sort();
const holds = groups.map((group) => {
  const mine = parts.filter((x) => groupOf(x) === group);
  // A note for whoever reads the ledger, in the letters the ledger takes.
  const note = [...new Set(mine.map((x) => x.model))].join('/').slice(0, 100);
  return {
    ref: 'e' + $execution.id + '-' + stamp + '-' + group,
    kind: group === 'run' ? 'run' : 'requests',
    provider: mine[0].provider,
    usd: Math.ceil(mine.reduce((sum, x) => sum + x.usd, 0) * 1e6) / 1e6,
    parts: mine,
    model: new RegExp('^[a-z0-9][a-z0-9./_-]*$').test(note) ? note : 'other',
    issue_key: pick.issue.key,
    source: pick.replay === true ? 'replay' : 'loop',
  };
});
if (holds.length === 0) holds.push({ ref: 'e' + $execution.id + '-' + stamp + '-none', kind: 'requests', provider: '', usd: 0, parts: [], model: 'other', issue_key: pick.issue.key, source: 'loop' });
return holds.map((h) => ({ json: h }));`
    }
  }
});

const reserveTheBudget = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Reserve the budget', position: at('Reserve the budget'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.control }}/ledger/reserve'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      // A hold for a run says so, and the runner starts a run under no other kind of hold. A key without a value is left out of the body.
      jsonBody: expr('{{ JSON.stringify({ ref: $json.ref, provider: $json.provider, usd: $json.usd, model: $json.model, issue_key: $json.issue_key, source: $json.source, kind: $json.kind === "run" ? "run" : undefined }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});

const assessTheBudget = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Assess the budget', position: at('Assess the budget'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// Every reservation has to be held. One that is refused, or not answered, ends the attempt before anything is spent.
const holds = $('Plan the spend').all().map((i) => i.json);
const answers = $input.all().map((i) => i.json);
const held = [];
const lost = [];
const refused = [];
const away = [];
const months = [];
let totals = 0;
holds.forEach((h, i) => {
  const a = answers[i] && typeof answers[i] === 'object' ? answers[i] : {};
  const b = a.body && typeof a.body === 'object' ? a.body : {};
  if (a.statusCode === 200 && b.allowed === true && b.ref === h.ref && b.provider === h.provider) {
    held.push(h);
  } else if (a.statusCode === 409 && b.allowed === false) {
    const free = b.ledger && typeof b.ledger === 'object' && typeof b.ledger.free_usd === 'number' ? b.ledger.free_usd : 'an unknown amount';
    // The ledger says which line it kept: the provider's total, or its line for the calendar month in UTC.
    const month = b.line === 'month' && b.ledger && b.ledger.month && new RegExp('^[0-9]{4}-[0-9]{2}$').test(String(b.ledger.month.month)) ? String(b.ledger.month.month) : '';
    refused.push(h.provider + ': ' + h.usd + ' asked, ' + free + ' free' + (b.line === 'month' ? ' this month' : ''));
    if (b.line === 'month') months.push({ provider: h.provider, month, asked_usd: h.usd, free_usd: free });
    else totals += 1;
  } else {
    away.push((h.provider || 'no provider') + ': ' + (typeof a.statusCode === 'number' ? 'status ' + a.statusCode : 'no answer'));
    // An answer that never came, or a fault inside the ledger, may hide a reservation that was made. It is closed at the end like one that was held.
    if (h.provider !== '' && (typeof a.statusCode !== 'number' || a.statusCode >= 500 || a.statusCode === 200)) lost.push(h);
  }
});
const ok = holds.length > 0 && held.length === holds.length;
return [{ json: {
  ok,
  // Past the stop line is one thing, a ledger that cannot be asked another. Neither says anything about the issue.
  // A month's line that is reached lifts by itself when the month turns, so it has a cause of its own. A total does not lift.
  cause: ok ? '' : (refused.length > 0 ? (totals === 0 ? 'budget_month' : 'budget_stop') : 'budget_unavailable'),
  months: ok ? [] : months,
  detail: ok ? '' : refused.concat(away).join(', ').slice(0, 300),
  held,
  lost,
  reserved_usd: Math.ceil(held.reduce((sum, h) => sum + h.usd, 0) * 1e6) / 1e6,
} }];`
    }
  }
});

const budgetHeld = ifElse({
  version: 2.2,
  config: {
    name: 'Budget held?', position: at('Budget held?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// A month's line that is reached says nothing about the issue, which stays ready, and it lifts by itself when the month
// turns. A person is told once for each provider and month, and not on every try (D-061).
const monthSpent = ifElse({
  version: 2.2,
  config: {
    name: 'Month spent?', position: at('Month spent?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ Array.isArray($json.months) && $json.months.length > 0 }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const readTheMonthNotices = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the month notices', position: at('Read the month notices'),
    alwaysOutputData: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'event', condition: 'eq', keyValue: 'month_budget_spent' }] },
      returnAll: true
    }
  }
});

const describeTheMonth = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Describe the month', position: at('Describe the month'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// One notice for each provider and month. A month already told of is not told of again, and a table that could not be
// read counts as nothing told, since one notice too many is the smaller harm.
const budget = $('Assess the budget').first().json;
const now = new Date();
const told = $input.all().map((i) => i.json).filter((n) => n && n.event === 'month_budget_spent' && typeof n.text === 'string').map((n) => n.text);
const fresh = [];
for (const m of Array.isArray(budget.months) ? budget.months : []) {
  // The month is the ledger's own word for it, and the clock's month in UTC where the ledger did not give one.
  const month = m.month || now.toISOString().slice(0, 7);
  const mark = 'for ' + month + ' at ' + m.provider + ' ';
  if (told.some((t) => t.includes(mark)) || fresh.some((f) => f.mark === mark)) continue;
  fresh.push({ mark, provider: m.provider, month, asked_usd: m.asked_usd, free_usd: m.free_usd });
}
if (fresh.length === 0) return [{ json: { none: true } }];
const text = fresh.map((f) => 'The budget ' + f.mark + 'is spent to its stop line: USD ' + f.asked_usd + ' was asked for one attempt and ' + (typeof f.free_usd === 'number' ? 'USD ' + f.free_usd : f.free_usd) + ' is free this month.').join(' ')
  + ' The loop starts nothing that needs ' + [...new Set(fresh.map((f) => f.provider))].join(' or ') + ' until the month turns in UTC or the line is raised in the configuration. It asks again every five minutes and writes a row each time, so stop it if that is not wanted.';
return [{ json: { at: now.toISOString(), event: 'month_budget_spent', text, workflow: 'Issue to pull request', execution_id: String($execution.id), sent: false, seen: false } }];`
    }
  }
});

const newThisMonth = ifElse({
  version: 2.2,
  config: {
    name: 'New this month?', position: at('New this month?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.event === "month_budget_spent" }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// A notice that cannot be written does not hold up the record of the attempt.
const writeTheMonthNotice = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the month notice', position: at('Write the month notice'),
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

// The safety gate (D-041). A small model reads the issue, the control service applies the policy's rules to the
// same issue, and the stricter answer counts. Nothing is started and nothing is marked before it has allowed the issue.
const askTheGate = ifElse({
  version: 2.2,
  config: {
    name: 'Ask the gate?', position: at('Ask the gate?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.ask_gate }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const composeTheGate = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Compose the gate', position: at('Compose the gate'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const config = $('Parse configuration').first().json.config;
const pick = $('Pick one issue').first().json;
const issue = $('Choose the issue').first().json.issue;
const g = config.gate;
// What an issue is and who asked for it are labels in Linear. None, or two of one sort, is no answer, and the rules then send the issue to a person.
const one = (names) => { const hit = issue.labels.filter((l) => names.includes(l)); return hit.length === 1 ? hit[0] : ''; };
const kind = one(g.kinds);
const requester = one(g.requesters);
// A replay of the gate names the classifier to try. A live run takes the configured one.
const modelId = pick.stage === 'gate' ? pick.model_id : g.classifier.model;
const model = config.models[modelId];
// The marker is chosen now, after the issue was written, so nothing in the issue can close the block early.
const marker = '-----' + Array.from({ length: 4 }, () => Math.random().toString(36).slice(2)).join('').replace(/[^a-z0-9]/g, '').padEnd(16, 'x').slice(0, 16) + '-----';
const values = { kind: kind || 'none given', requester: requester || 'none given', issue_title: issue.title, issue_text: issue.text, marker };
const fill = (text) => text.replace(/\\{\\{(\\w+)\\}\\}/g, (m, k) => (k in values ? String(values[k]) : m));
return [{ json: {
  provider: model.provider,
  url: model.upstream + '/v1/messages',
  api_version: g.classifier.api_version,
  timeout_ms: g.classifier.timeout_s * 1000,
  model_id: modelId,
  // The classifier gets the issue and its instructions. It has no tools and its answer is one small object.
  request: {
    model: model.api_model,
    max_tokens: g.classifier.max_output_tokens,
    system: config.prompts.gate_system,
    messages: [{ role: 'user', content: fill(config.prompts.gate_task) }],
  },
  issue: { key: issue.key, kind, requester, title: issue.title, text: issue.text },
  started_ms: Date.now(),
} }];`
    }
  }
});

const anthropicClassifier = ifElse({
  version: 2.2,
  config: {
    name: 'Anthropic classifier?', position: at('Anthropic classifier?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.provider }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'anthropic' }],
        combinator: 'and'
      }
    }
  }
});

// One request to the model's own API, with the key of its provider. A request that fails or times out goes on.
// `Assess the gate` tells an answer that could not be read from no answer at all.
const askClassifierAnthropic = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Ask the classifier with the Anthropic key', position: at('Ask the classifier with the Anthropic key'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $json.url }}'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'anthropicApi',
      sendHeaders: true,
      headerParameters: { parameters: [{ name: 'anthropic-version', value: expr('{{ $json.api_version }}') }] },
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.request) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: expr('{{ $json.timeout_ms }}') }
    }
  }
});

const askClassifierFireworks = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Ask the classifier with the Fireworks key', position: at('Ask the classifier with the Fireworks key'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $json.url }}'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpBearerAuth',
      sendHeaders: true,
      headerParameters: { parameters: [{ name: 'anthropic-version', value: expr('{{ $json.api_version }}') }] },
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.request) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: expr('{{ $json.timeout_ms }}') }
    }
  }
});

// The control service applies the rules to the issue itself and takes no rule result from here.
const combineTheGate = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Combine the gate', position: at('Combine the gate'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.control }}/gate/combine'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ issue: $("Compose the gate").first().json.issue, classifier_output: ($json.statusCode === 200 && $json.body && Array.isArray($json.body.content) ? $json.body.content.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("") : ""), classifier_refused: Boolean($json.statusCode === 200 && $json.body && $json.body.stop_reason === "refusal") }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const assessTheGate = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Assess the gate', position: at('Assess the gate'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
const first = (name) => (ran(name) ? $(name).first().json : null);
const config = $('Parse configuration').first().json.config;
const compose = $('Compose the gate').first().json;
const asked = first('Ask the classifier with the Anthropic key') || first('Ask the classifier with the Fireworks key');
const res = $input.first().json;
// Without an answer from the control service nothing is allowed.
const gate = {
  outcome: 'person',
  cause: 'gate_error',
  rules: '',
  classifier: '',
  concerns: '',
  errors: '',
  model: compose.model_id,
  cost_usd: null,
  input_tokens: null,
  output_tokens: null,
  seconds: Math.round((Date.now() - compose.started_ms) / 1000),
  policy: '',
};
// A request that was answered is paid for, whatever became of the answer.
const b = asked && asked.body && typeof asked.body === 'object' ? asked.body : {};
const u = b.usage && typeof b.usage === 'object' ? b.usage : null;
// A count that is missing is none. One that is not a plain number is not priced at all.
const counts = u ? [u.input_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens, u.output_tokens] : [];
if (u && counts.every((x) => x === undefined || x === null || (typeof x === 'number' && Number.isFinite(x) && x >= 0))) {
  const n = (x) => (typeof x === 'number' ? x : 0);
  const m = config.models[compose.model_id];
  const input = n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens);
  // A prompt over the model's threshold is priced at its long-prompt rates as a whole. The request asks for no caching, so a cache write is not expected, and one that is reported is charged at the dearer rate.
  const p = m.long_prompt && input > m.long_prompt.threshold_tokens ? m.long_prompt : m.prices;
  const usd = (n(u.input_tokens) * p.input + n(u.cache_read_input_tokens) * p.cache_read + n(u.cache_creation_input_tokens) * p.cache_write_1h + n(u.output_tokens) * p.output) / 1e6;
  gate.cost_usd = Math.round(usd * 1e9) / 1e9;
  gate.input_tokens = input;
  gate.output_tokens = n(u.output_tokens);
}
let reasons = [];
let detail = '';
const v = res.statusCode === 200 && res.body && typeof res.body === 'object' ? res.body : null;
const decided = v !== null && ['allow', 'refuse', 'person'].includes(v.outcome);
if (decided) {
  const c = v.classifier && typeof v.classifier === 'object' ? v.classifier : {};
  gate.outcome = v.outcome;
  gate.cause = typeof v.cause === 'string' ? v.cause : '';
  gate.rules = (v.rules && Array.isArray(v.rules.rules) ? v.rules.rules : []).map(String).join(',').slice(0, 500);
  // What the classifier said when its answer could be read, and otherwise what was the matter with it.
  gate.classifier = c.model_output === 'valid' ? String(c.outcome) : String(c.model_output || '');
  gate.concerns = (Array.isArray(c.concerns) ? c.concerns : []).map(String).join(',').slice(0, 300);
  // Which checks an answer that could not be used failed, and at which field. Both are names the control service
  // takes from its own schema. The answer itself stays there.
  gate.errors = [...new Set((Array.isArray(c.errors) ? c.errors : []).map((e) => {
    const rule = e && typeof e.rule === 'string' && /^[A-Za-z_]{1,40}$/.test(e.rule) ? e.rule : '';
    const at = e && typeof e.pointer === 'string' && new RegExp('^(/[A-Za-z0-9_()]{1,40}){1,6}$').test(e.pointer) ? e.pointer : '';
    return rule ? rule + at : '';
  }).filter((x) => x !== ''))].slice(0, 10).join(',').slice(0, 300);
  gate.policy = String(v.policy_sha256 || '').slice(0, 12);
  // The reasons are the rule descriptions of the policy and fixed sentences of the control service. Nothing in them is model output.
  reasons = (Array.isArray(v.reasons) ? v.reasons : []).map(String).slice(0, 20);
} else {
  detail = 'the gate gave no decision: status ' + (res.statusCode || 'none');
}
if (!asked || asked.statusCode !== 200) detail = (detail + ' classifier: ' + (asked && asked.statusCode ? 'status ' + asked.statusCode : 'no answer')).trim();
// No answer at all is no judgement of the issue: the provider or the control service is away, was asked too often or refused the key.
// A request refused for what it holds (400, 413, 422) is an answer about the issue, and that issue goes to a person.
const away = (r) => !r || typeof r.statusCode !== 'number' || (r.statusCode !== 200 && ![400, 413, 422].includes(r.statusCode));
// When the rules alone stop the issue, the classifier's answer could not have changed that.
const rulesStop = decided && v.rules && typeof v.rules === 'object' && ['refuse', 'person'].includes(v.rules.outcome);
const retry = away(res) || (away(asked) && !rulesStop);
if (retry) {
  gate.outcome = '';
  gate.cause = 'unavailable';
  if (away(asked)) gate.classifier = 'no_answer';
  reasons = [];
}
const ok = !retry && gate.outcome === 'allow';
const cause = ok ? '' : (retry ? 'gate_unavailable' : (gate.cause === 'gate_error' ? 'gate_error' : 'gate_' + gate.outcome));
if (!ok && !detail) detail = gate.cause + (gate.rules ? ' ' + gate.rules : '');
let note = reasons.join(' ');
if (!ok && !note) note = 'The check that runs before an issue is started could not be made, so a person looks first.';
return [{ json: { ok, retry, cause, detail, note, gate } }];`
    }
  }
});

// A gate that gives no answer is asked again by the next execution. That has a limit, so that one issue
// the provider fails on every time cannot hold the queue.
const gateAwayInALiveRun = ifElse({
  version: 2.2,
  config: {
    name: 'Gate away in a live run?', position: at('Gate away in a live run?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.retry === true && $("Pick one issue").first().json.replay === false }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const readEarlierTries = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read earlier tries', position: at('Read earlier tries'),
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: { conditions: [
        { keyName: 'issue_key', condition: 'eq', keyValue: expr('{{ $("Pick one issue").first().json.issue.key }}') },
        { keyName: 'cause', condition: 'eq', keyValue: 'gate_unavailable' }
      ] },
      returnAll: true
    }
  }
});

const countTheTries = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Count the tries', position: at('Count the tries'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// The tries that ended without an answer since the issue last changed in Linear. Such a try writes nothing to
// Linear, so the time Linear gives for the issue's last change stays the same while they pile up. Each row keeps
// that time as it was read, and the rows that hold the same one are the tries in a row. No clock is compared.
const config = $('Parse configuration').first().json.config;
const issue = $('Choose the issue').first().json.issue;
const stamp = typeof issue.updated_at === 'string' ? issue.updated_at : '';
const earlier = $input.all().map((i) => i.json).filter((r) => {
  if (!r || r.issue_key !== issue.key || r.cause !== 'gate_unavailable' || r.source !== 'loop') return false;
  // Without a time for the issue every such try counts, which gives up sooner and never later.
  return stamp === '' || r.issue_updated_at === stamp;
}).length;
const limit = config.gate.tries_without_answer;
// A limit that cannot be read hands the issue to a person at once.
const usable = typeof limit === 'number' && Number.isInteger(limit) && limit >= 1;
return [{ json: { earlier, limit: usable ? limit : 1, over: !usable || earlier + 1 >= limit } }];`
    }
  }
});

const goOn = ifElse({
  version: 2.2,
  config: {
    name: 'Go on?', position: at('Go on?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok === true && $("Pick one issue").first().json.stage !== "gate" && $("Pick one issue").first().json.no_criteria !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// Each of the next three lets a live run through and turns a replay away from a side effect.
const liveRun = ifElse({
  version: 2.2,
  config: {
    name: 'Live run?', position: at('Live run?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.replay }}'), operator: { type: 'boolean', operation: 'false', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const publishTheChange = ifElse({
  version: 2.2,
  config: {
    name: 'Publish the change?', position: at('Publish the change?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.replay }}'), operator: { type: 'boolean', operation: 'false', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const reportToLinear = ifElse({
  version: 2.2,
  config: {
    name: 'Report to Linear?', position: at('Report to Linear?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.replay === false && $("Build the record").first().json.report !== null }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const markInProgress = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Mark in progress', position: at('Mark in progress'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Pick one issue").first().json.mark_in_progress) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

const createWorkspace = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Create workspace', position: at('Create workspace'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ repo: $("Pick one issue").first().json.repository, ref: $("Pick one issue").first().json.ref }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 900000 }
    }
  }
});

const prepareRun = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Prepare run', position: at('Prepare run'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const pick = $('Pick one issue').first().json;
const res = $input.first().json;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const made = res.statusCode === 201 && typeof body.workspace_id === 'string';
// The body that starts the run names the reservation made for it. The runner takes the run's cost cap from what the ledger
// holds under that ref, so no cap for the cost is sent, and a run without a reservation is not asked for at all.
const hold = $('Plan the spend').all().map((i) => i.json).find((h) => h.kind === 'run');
const caps = { ...((pick.run_body && pick.run_body.caps) || {}) };
delete caps.cost_usd;
const ok = made && hold !== undefined;
return [{ json: {
  ok,
  cause: ok ? '' : (made ? 'run_not_reserved' : 'workspace_failed'),
  detail: ok ? '' : (made ? 'no reservation was planned for the run' : 'status ' + res.statusCode + ' ' + String(body.error || '').slice(0, 300)),
  workspace_id: made ? body.workspace_id : '',
  base_sha: made ? body.base_sha : '',
  provider: pick.provider,
  start_body: ok ? { ...pick.run_body, caps, reservation_ref: hold.ref } : null,
} }];`
    }
  }
});

const workspaceReady = ifElse({
  version: 2.2,
  config: {
    name: 'Workspace ready?', position: at('Workspace ready?'),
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
    name: 'Anthropic model?', position: at('Anthropic model?'),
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
    name: 'Start writer with the Anthropic key', position: at('Start writer with the Anthropic key'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $json.workspace_id }}/agent-runs'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'anthropicApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Prepare run").first().json.start_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

const startWriterFireworks = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Start writer with the Fireworks key', position: at('Start writer with the Fireworks key'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $json.workspace_id }}/agent-runs'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpBearerAuth',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Prepare run").first().json.start_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

const noteTheRun = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note the run', position: at('Note the run'),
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
  // The runner names its reason when it starts nothing because of the reservation, the ledger or its table of models.
  start_code: !started && typeof body.code === 'string' && new RegExp('^[a-z_]{1,40}$').test(body.code) ? body.code : '',
  start_error: started ? '' : String(body.error || '').slice(0, 300),
} }];`
    }
  }
});

const waitForWriter = node({
  type: 'n8n-nodes-base.wait',
  version: 1.2,
  config: { name: 'Wait for the writer', position: at('Wait for the writer'), parameters: { resume: 'timeInterval', amount: 20, unit: 'seconds' } }
});

const getRun = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Get run', position: at('Get run'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('{{ $("Pick one issue").first().json.runner }}/agent-runs/{{ $("Note the run").first().json.run_id }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const runFinished = ifElse({
  version: 2.2,
  config: {
    name: 'Run finished?', position: at('Run finished?'),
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

const assessRun = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Assess run', position: at('Assess run'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const pick = $('Pick one issue').first().json;
const note = $('Note the run').first().json;
const res = $input.first().json;
const run = res.statusCode === 200 && res.body && typeof res.body === 'object' ? res.body : null;
const findings = run ? (run.findings || []) : [];
const summaryFindings = run ? (run.summary_findings || []) : [];
const result = run && run.result && typeof run.result === 'object' ? run.result : {};
const usage = run && run.usage && typeof run.usage === 'object' ? run.usage : {};
const tokens = (usage.totals && usage.totals.tokens) || {};
const stats = (run && run.stats) || {};
let cause = '';
let detail = '';
if (!note.started) { cause = 'run_not_started'; detail = 'status ' + note.start_status + ' ' + (note.start_code ? note.start_code + ' ' : '') + note.start_error; }
else if (!run) { cause = 'run_lost'; detail = 'status ' + res.statusCode; }
// A run the runner ended before its proxy was armed names why, in a word from its own list.
else if (run.status !== 'done') { cause = 'run_failed'; detail = ((typeof run.cause === 'string' && new RegExp('^[a-z_]{1,40}$').test(run.cause) ? run.cause + ' ' : '') + String(run.error || '')).slice(0, 300); }
else if (findings.concat(summaryFindings).some((f) => f.rule === 'identity_term')) { cause = 'identity_leak'; }
// A letter outside the accepted alphabets is not proof of anything, so it has a cause of its own.
else if (findings.length + summaryFindings.length > 0 && findings.concat(summaryFindings).every((f) => f.rule === 'unusual_letter')) { cause = 'letters_not_allowed'; }
else if (findings.length + summaryFindings.length > 0) { cause = 'change_not_allowed'; }
else if (run.no_change || !run.applied || !run.head_sha) { cause = 'no_change'; }
const rules = {};
for (const f of findings) rules[f.rule] = (rules[f.rule] || 0) + 1;
for (const f of summaryFindings) rules['summary:' + f.rule] = (rules['summary:' + f.rule] || 0) + 1;
if (cause === 'change_not_allowed' || cause === 'identity_leak' || cause === 'letters_not_allowed') detail = JSON.stringify(rules);
const summary = typeof result.final_message === 'string' ? result.final_message.slice(0, 12000) : '';
return [{ json: {
  ok: cause === '',
  cause,
  detail,
  head_sha: run && run.head_sha ? run.head_sha : '',
  summary,
  // The planner's last message is its plan, which can be longer than a summary may be.
  final_message: typeof result.final_message === 'string' ? result.final_message.slice(0, 60000) : '',
  metrics: {
    cost_usd: run && run.cost_usd !== null && run.cost_usd !== undefined ? Number(run.cost_usd) : null,
    requests: usage.requests ? usage.requests.forwarded : null,
    // The proxy's counts of requests whose cost it may not hold: still on their way when the usage was read, failed
    // on the far side, answered with no usage that could be read, or a stream that never ended. One request can be
    // under two of them. Without the counts nothing is known, and that is not the same as none.
    requests_unmetered: (() => {
      const r = usage.requests && typeof usage.requests === 'object' ? usage.requests : null;
      const counts = ['in_flight', 'upstream_failures', 'unmetered_success_responses', 'incomplete_streams'].map((k) => (r && typeof r[k] === 'number' && Number.isFinite(r[k]) && r[k] >= 0 ? r[k] : null));
      return counts.some((x) => x === null) ? null : counts.reduce((a, b) => a + b, 0);
    })(),
    input_tokens: tokens.input === undefined ? null : tokens.input,
    output_tokens: tokens.output === undefined ? null : tokens.output,
    cache_read_tokens: tokens.cache_read === undefined ? null : tokens.cache_read,
    cache_write_tokens: tokens.cache_write_5m === undefined ? null : tokens.cache_write_5m + (tokens.cache_write_1h || 0),
    turns: result.turns === undefined ? null : result.turns,
    agent_seconds: typeof result.duration_ms === 'number' ? Math.round(result.duration_ms / 1000) : null,
    files_changed: stats.files === undefined ? null : stats.files,
    lines_added: stats.added === undefined ? null : stats.added,
    lines_deleted: stats.deleted === undefined ? null : stats.deleted,
    agent_commits: run && run.agent_commits !== undefined ? run.agent_commits : null,
  },
  findings: JSON.stringify(rules),
  harness: JSON.stringify({
    outcome: result.outcome === undefined ? null : result.outcome,
    sdk_version: result.sdk_version === undefined ? null : result.sdk_version,
    claude_code_version: result.claude_code_version === undefined ? null : result.claude_code_version,
    exit: run ? run.exit : null,
    cost_cap_reached: usage.cap ? usage.cap.cost_cap_reached : null,
    request_cap_reached: usage.cap ? usage.cap.request_cap_reached : null,
  }),
  verify_body: { command: ['npm', 'run', 'check'], timeout_s: 900 },
  scan_body: { terms: $('Parse configuration').first().json.config.identity_terms, texts: { branch: pick.branch, title: pick.pr_title, summary } },
} }];`
    }
  }
});

const runUsable = ifElse({
  version: 2.2,
  config: {
    name: 'Run usable?', position: at('Run usable?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const planning = ifElse({
  version: 2.2,
  config: {
    name: 'Planning?', position: at('Planning?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.stage }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'plan' }],
        combinator: 'and'
      }
    }
  }
});

const validateThePlan = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Validate the plan', position: at('Validate the plan'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.control }}/validate/plan'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ output: $("Assess run").first().json.final_message, issue_key: $("Pick one issue").first().json.issue.key, criteria: $("Pick one issue").first().json.criteria }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const getTheTests = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Get the tests', position: at('Get the tests'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $("Prepare run").first().json.workspace_id }}/diff'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

const checkThePlan = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the plan', position: at('Check the plan'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const pick = $('Pick one issue').first().json;
const assess = $('Assess run').first().json;
const res = $('Validate the plan').first().json;
const got = $input.first().json;
const b = res.body && typeof res.body === 'object' ? res.body : {};
const d = got.body && typeof got.body === 'object' ? got.body : {};
let cause = '';
let detail = '';
if (res.statusCode !== 200) { cause = 'plan_check_error'; detail = 'status ' + res.statusCode + ' ' + String(b.error || '').slice(0, 300); }
else if (!b.valid || !b.value) { cause = 'plan_invalid'; detail = JSON.stringify(b.errors || []).slice(0, 600); }
else if (got.statusCode !== 200 || typeof d.diff !== 'string') { cause = 'plan_check_error'; detail = 'the tests could not be read: status ' + got.statusCode; }
else if (d.head !== assess.head_sha) { cause = 'head_moved'; detail = 'the tests read are not the commit inspected'; }
else {
  // Every test the plan names has to be in the files that were committed.
  const added = {};
  let current = '';
  for (const line of d.diff.split('\\n')) {
    const m = /^diff --git a\\/(.+) b\\/(.+)$/.exec(line);
    if (m) { current = m[2]; added[current] = []; continue; }
    if (current && line.startsWith('+') && !line.startsWith('+++')) added[current].push(line.slice(1));
  }
  const scenario = /^\\s*Scenario(?: Outline)?:\\s*/;
  const missing = [];
  for (const c of b.value.criteria) {
    for (const t of c.tests) {
      const lines = added[t.file] || [];
      const found = t.file.endsWith('.feature')
        ? lines.some((l) => scenario.test(l) && l.replace(scenario, '').trim() === t.name)
        : lines.some((l) => l.includes(t.name));
      if (!found) missing.push(t.file + ': ' + t.name);
    }
  }
  if (missing.length > 0) { cause = 'plan_tests_missing'; detail = JSON.stringify(missing).slice(0, 600); }
}
return [{ json: {
  ok: cause === '',
  cause,
  detail,
  plan: cause === '' ? JSON.stringify(b.value) : '',
  tag_body: { tag: pick.tag_next, expect_sha: assess.head_sha },
} }];`
    }
  }
});

const planValid = ifElse({
  version: 2.2,
  config: {
    name: 'Plan valid?', position: at('Plan valid?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const tagTheTests = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Tag the tests', position: at('Tag the tests'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $("Prepare run").first().json.workspace_id }}/tag'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.tag_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 120000 }
    }
  }
});

const checkTheTag = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the tag', position: at('Check the tag'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const res = $input.first().json;
const expected = $('Assess run').first().json.head_sha;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const ok = res.statusCode >= 200 && res.statusCode < 300 && body.sha === expected;
return [{ json: {
  ok,
  cause: ok ? '' : 'tag_refused',
  detail: ok ? '' : 'status ' + res.statusCode + ' ' + String(body.error || '').slice(0, 300),
  tag: ok ? body.tag : '',
} }];`
    }
  }
});

const verifyChange = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Verify change', position: at('Verify change'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $("Prepare run").first().json.workspace_id }}/verify'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.verify_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 1000000 }
    }
  }
});

const scanTexts = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Scan texts', position: at('Scan texts'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/identity-scan'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Assess run").first().json.scan_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const assessChecks = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Assess checks', position: at('Assess checks'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const verify = $('Verify change').first().json;
const assessed = $('Assess run').first().json.head_sha;
const scan = $input.first().json;
const v = verify.body && typeof verify.body === 'object' ? verify.body : {};
const s = scan.body && typeof scan.body === 'object' ? scan.body : {};
let cause = '';
let detail = '';
if (verify.statusCode !== 200) { cause = 'verify_error'; detail = 'status ' + verify.statusCode + ' ' + String(v.error || '').slice(0, 300); }
else if (v.timed_out) { cause = 'check_timed_out'; }
else if (v.exit_code !== 0) { cause = 'check_failed'; detail = 'exit ' + v.exit_code + (v.cause ? ' ' + v.cause : ''); }
// The commit that was checked has to be the commit that was inspected.
else if (v.head_sha !== assessed) { cause = 'head_moved'; detail = 'checked another commit than the one inspected'; }
else if (scan.statusCode !== 200) { cause = 'scan_error'; detail = 'status ' + scan.statusCode; }
else if ((s.findings || []).length > 0) {
  cause = 'identity_leak';
  detail = JSON.stringify({ texts: [...new Set(s.findings.map((f) => f.name))] });
}
// The runner lists lines with a letter outside the accepted alphabets under this name.
else if ((s.mixed_script || []).length > 0) {
  cause = 'letters_not_allowed';
  detail = JSON.stringify({ texts: [...new Set(s.mixed_script.map((f) => f.name))] });
}
return [{ json: {
  ok: cause === '',
  cause,
  detail,
  verify_exit: typeof v.exit_code === 'number' ? v.exit_code : null,
  verify_ms: typeof v.duration_ms === 'number' ? v.duration_ms : null,
  verify_sha: v.head_sha || '',
  push_body: { branch: $('Pick one issue').first().json.branch, expect_sha: assessed },
} }];`
    }
  }
});

const checksPassed = ifElse({
  version: 2.2,
  config: {
    name: 'Checks passed?', position: at('Checks passed?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const pushBranch = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Push branch', position: at('Push branch'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $("Prepare run").first().json.workspace_id }}/push'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.push_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 120000 }
    }
  }
});

const checkPush = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check push', position: at('Check push'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const res = $input.first().json;
const expected = $('Assess run').first().json.head_sha;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const accepted = res.statusCode >= 200 && res.statusCode < 300 && typeof body.sha === 'string';
// The runner refuses to push any other commit. This is the second check of the same thing.
const ok = accepted && body.sha === expected;
return [{ json: {
  ok,
  cause: ok ? '' : (accepted ? 'pushed_other_commit' : 'push_refused'),
  detail: ok ? '' : (accepted ? 'the pushed commit is not the one that was checked' : 'status ' + res.statusCode + ' ' + String(body.error || '').slice(0, 300)),
  sha: ok ? body.sha : '',
} }];`
    }
  }
});

const pushed = ifElse({
  version: 2.2,
  config: {
    name: 'Pushed?', position: at('Pushed?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const waitForCi = node({
  type: 'n8n-nodes-base.wait',
  version: 1.2,
  config: { name: 'Wait for CI', position: at('Wait for CI'), parameters: { resume: 'timeInterval', amount: 30, unit: 'seconds' } }
});

const getCheckRuns = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Get check runs', position: at('Get check runs'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('https://api.github.com/repos/{{ $("Pick one issue").first().json.repository }}/commits/{{ $("Check push").first().json.sha }}/check-runs'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendHeaders: true,
      specifyHeaders: 'keypair',
      headerParameters: { parameters: [{ name: 'Accept', value: 'application/vnd.github+json' }, { name: 'X-GitHub-Api-Version', value: '2022-11-28' }] },
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const readCi = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Read CI', position: at('Read CI'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const pick = $('Pick one issue').first().json;
const res = $input.first().json;
const runs = res.statusCode === 200 && res.body && Array.isArray(res.body.check_runs) ? res.body.check_runs : [];
const check = runs.find((r) => r.name === pick.required_check);
const polls = $runIndex + 1;
let done = false;
let conclusion = '';
if (check && check.status === 'completed') { done = true; conclusion = String(check.conclusion || 'unknown'); }
else if (polls >= 20) { done = true; conclusion = check ? 'not_finished' : 'not_started'; }
return [{ json: { done, conclusion, url: check && check.html_url ? check.html_url : '', polls } }];`
    }
  }
});

const ciFinished = ifElse({
  version: 2.2,
  config: {
    name: 'CI finished?', position: at('CI finished?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.done }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const getTheChangeForReview = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Get the change for review', position: at('Get the change for review'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $("Prepare run").first().json.workspace_id }}/diff?for=review'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

// The plan of the issue, for the names of its agreed tests. An issue without agreed tests has none, and the lane goes on.
const readThePlan = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the plan', position: at('Read the plan'),
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: { conditions: [
        { keyName: 'issue_key', condition: 'eq', keyValue: expr('{{ $("Pick one issue").first().json.issue.key }}') },
        { keyName: 'outcome', condition: 'eq', keyValue: 'planned' },
        { keyName: 'tests_tag', condition: 'eq', keyValue: expr('{{ $("Pick one issue").first().json.tests_tag || "none" }}') }
      ] },
      returnAll: false,
      limit: 1
    }
  }
});

const composeTheReview = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Compose the review', position: at('Compose the review'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
const config = $('Parse configuration').first().json.config;
const pick = $('Pick one issue').first().json;
const issue = $('Choose the issue').first().json.issue;
const got = $('Get the change for review').first().json;
const planRow = $input.first().json || {};
const ci = ran('Read CI') ? $('Read CI').last().json : null;
const reviewer = config.reviewer;
const change = got.statusCode === 200 && got.body && typeof got.body.diff === 'string' && Array.isArray(got.body.files) && Array.isArray(got.body.commits) ? got.body : null;
let cause = '';
let detail = '';
if (!change) { cause = 'review_error'; detail = 'the change could not be read: status ' + (got.statusCode || 'none'); }
// The agreed tests are those the plan named for each criterion. Nothing else of the plan is used.
const tests = [];
if (pick.tests_tag && planRow.tests_tag === pick.tests_tag && typeof planRow.plan === 'string' && planRow.plan !== '') {
  try {
    for (const c of JSON.parse(planRow.plan).criteria) {
      for (const t of c.tests) tests.push({ criterion: String(c.criterion), file: String(t.file), name: String(t.name) });
    }
  } catch (e) { tests.length = 0; }
}
// Without the plan the reviewer would be told that no tests were agreed, which would be false.
if (!cause && pick.tests_tag && tests.length === 0) { cause = 'review_error'; detail = 'the plan behind ' + pick.tests_tag + ' was not found'; }
// With no names to look for, both scans would pass anything.
if (!cause && !(Array.isArray(config.identity_terms) && config.identity_terms.length > 0)) { cause = 'review_request_refused'; detail = 'no identity terms are configured'; }
// A change whose CI did not pass is not sent to review, whatever else is the matter.
const ciPassed = pick.replay === true || (ci !== null && ci.conclusion === 'success');
if (!ciPassed) { cause = ''; detail = ''; }
const sendable = cause === '' && ciPassed;
const tick = String.fromCharCode(96);
// The marker is chosen now, after the change was written, so nothing in the change can close a block early.
const marker = Array.from({ length: 4 }, () => Math.random().toString(36).slice(2)).join('').replace(/[^a-z0-9]/g, '').padEnd(16, 'x').slice(0, 16);
let request = null;
const scanBody = { terms: config.identity_terms, texts: {} };
if (sendable) {
  // The allow list: the issue, the criteria, the agreed tests, the commits with the author's name, the files and the diff.
  const values = {
    issue_key: pick.issue.key,
    issue_title: pick.issue.title,
    criteria_list: pick.criteria.join(', '),
    marker,
    issue_text: issue.text,
    commits: change.commits.map((c) => 'Author: ' + c.author_name + '\\nDate: ' + c.date + '\\n\\n' + String(c.message).trim()).join('\\n\\n---\\n\\n'),
    files: change.files.map((f) => f.status + ' ' + f.path).join('\\n'),
    diff: change.diff,
    tests_list: tests.map((t) => '- criterion ' + t.criterion + ': "' + t.name + '" in ' + tick + t.file + tick).join('\\n'),
  };
  const fill = (text) => text.replace(/\\{\\{(\\w+)\\}\\}/g, (m, k) => (k in values ? String(values[k]) : m));
  values.tests_note = fill((tests.length > 0 ? config.prompts.reviewer_tests_agreed : config.prompts.reviewer_tests_none).trim());
  const message = fill(config.prompts.reviewer_task);
  request = {
    model: config.models[reviewer.model].api_model,
    max_tokens: reviewer.max_output_tokens,
    thinking: { type: 'adaptive' },
    output_config: { effort: reviewer.effort },
    system: config.prompts.reviewer_system,
    messages: [{ role: 'user', content: message }],
  };
  // Everything the reviewer will read goes through the scan for the names of the writers' models and vendors.
  scanBody.texts = { instructions: request.system, message };
  // The budget holds what a request of the largest size allowed can cost, so a larger one is not sent.
  const size = (text) => { const t = String(text); let n = 0; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); n += c < 128 ? 1 : (c < 2048 ? 2 : 3); } return n; };
  const asked = size(request.system) + size(message);
  if (!(asked <= reviewer.max_request_bytes)) {
    cause = 'review_request_refused';
    detail = 'the request is ' + asked + ' bytes, over the limit of ' + reviewer.max_request_bytes;
    request = null;
    scanBody.texts = {};
  }
}
// A request that was not built is not wanted, whatever the reason.
const wanted = sendable && request !== null;
return [{ json: {
  wanted,
  cause,
  detail,
  skipped: cause === '' && !ciPassed ? 'ci' : '',
  request,
  scan_body: scanBody,
  check: {
    criteria: pick.criteria,
    tests: tests.map((t) => ({ file: t.file, name: t.name })),
    changed_paths: change ? change.files.map((f) => f.path) : [],
  },
  reviewer: { model: reviewer.model, effort: reviewer.effort, url: reviewer.url, api_version: reviewer.api_version, timeout_ms: reviewer.timeout_s * 1000 },
  started_ms: Date.now(),
} }];`
    }
  }
});

const scanTheReviewRequest = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Scan the review request', position: at('Scan the review request'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/identity-scan'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.scan_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

const sendTheReview = ifElse({
  version: 2.2,
  config: {
    name: 'Send the review?', position: at('Send the review?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Compose the review").first().json.wanted === true && $json.statusCode === 200 && Array.isArray($json.body.findings) && $json.body.findings.length === 0 && Array.isArray($json.body.mixed_script) && $json.body.mixed_script.length === 0 }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// One request to the model's own API. It holds what Compose the review put in it and nothing else.
// Like the other requests of this lane it goes on when it fails or times out, and Assess the review
// reads the failure, so that the attempt still ends in a pull request for a person and a row.
const askTheReviewer = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Ask the reviewer', position: at('Ask the reviewer'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Compose the review").first().json.reviewer.url }}'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'anthropicApi',
      sendHeaders: true,
      headerParameters: { parameters: [{ name: 'anthropic-version', value: expr('{{ $("Compose the review").first().json.reviewer.api_version }}') }] },
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Compose the review").first().json.request) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: expr('{{ $("Compose the review").first().json.reviewer.timeout_ms }}') }
    }
  }
});

const validateTheVerdict = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Validate the verdict', position: at('Validate the verdict'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.control }}/validate/review-verdict'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ output: ($json.body && Array.isArray($json.body.content) ? $json.body.content.filter((b) => b.type === "text").map((b) => b.text).join("") : ""), criteria: $("Compose the review").first().json.check.criteria, tests: $("Compose the review").first().json.check.tests, changed_paths: $("Compose the review").first().json.check.changed_paths }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

// The verdict is model output that people and later attempts will read, so it is scanned like any other text.
// What is scanned is every string in it, each on lines of its own. Its JSON form would write a line break
// as a backslash and a letter, and a name straight after one would no longer stand as a word.
const scanTheVerdict = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Scan the verdict', position: at('Scan the verdict'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/identity-scan'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ terms: $("Compose the review").first().json.scan_body.terms, texts: { verdict: [[]].map((out) => (JSON.stringify(($json.body && $json.body.effective) || {}, (k, x) => (out.push(typeof x === "string" ? k + "\\n" + x : k), x)), out.join("\\n")))[0] } }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

const assessTheReview = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Assess the review', position: at('Assess the review'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
const first = (name) => (ran(name) ? $(name).first().json : null);
const config = $('Parse configuration').first().json.config;
const compose = $('Compose the review').first().json;
const scan = first('Scan the review request');
const asked = first('Ask the reviewer');
const validated = first('Validate the verdict');
const verdictScan = first('Scan the verdict');
const scanned = (r) => r !== null && r.statusCode === 200 && r.body && Array.isArray(r.body.findings) && Array.isArray(r.body.mixed_script);
// A scan is clean when it found no name and no letter from outside the allowed alphabets.
const hits = (r) => r.body.findings.concat(r.body.mixed_script);
let cause = compose.cause;
let detail = compose.detail;
const review = {
  made: false,
  outcome: '',
  next_attempt: '',
  model: '',
  effort: '',
  cost_usd: null,
  input_tokens: null,
  output_tokens: null,
  seconds: null,
  blocking: null,
  comments: null,
  downgraded: null,
  model_outcome: '',
  overruled: false,
  findings: [],
};
if (compose.wanted) {
  if (!scanned(scan)) { cause = 'review_request_refused'; detail = 'the request could not be checked: status ' + ((scan && scan.statusCode) || 'none'); }
  else if (hits(scan).length > 0) { cause = 'review_request_refused'; detail = JSON.stringify({ names: scan.body.findings.slice(0, 20).map((f) => f.name + ':' + f.line), letters: scan.body.mixed_script.slice(0, 20).map((f) => f.name + ':' + f.line) }); }
  else if (!asked) { cause = 'review_error'; detail = 'the request was not sent'; }
  else {
    const b = asked.body && typeof asked.body === 'object' ? asked.body : {};
    review.model = compose.reviewer.model;
    review.effort = compose.reviewer.effort;
    review.seconds = Math.round((Date.now() - compose.started_ms) / 1000);
    // A request that was answered is paid for, whatever became of the answer.
    const u = b.usage && typeof b.usage === 'object' ? b.usage : null;
    if (u) {
      const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
      const split = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : null;
      const write5m = split ? n(split.ephemeral_5m_input_tokens) : 0;
      // Cache writes the split does not account for, or all of them when there is no split, are charged at the dearer rate.
      const write1h = Math.max(split ? n(split.ephemeral_1h_input_tokens) : 0, n(u.cache_creation_input_tokens) - write5m);
      const rm = config.models[compose.reviewer.model];
      const prompt = n(u.input_tokens) + n(u.cache_read_input_tokens) + write5m + write1h;
      // A prompt over the model's threshold is priced at its long-prompt rates as a whole.
      const p = rm.long_prompt && prompt > rm.long_prompt.threshold_tokens ? rm.long_prompt : rm.prices;
      const usd = (n(u.input_tokens) * p.input + n(u.cache_read_input_tokens) * p.cache_read + write5m * p.cache_write_5m + write1h * p.cache_write_1h + n(u.output_tokens) * p.output) / 1e6;
      review.cost_usd = Math.round(usd * 1e9) / 1e9;
      review.input_tokens = prompt;
      review.output_tokens = n(u.output_tokens);
    }
    const v = validated && validated.body && typeof validated.body === 'object' ? validated.body : {};
    // A request that timed out or could not be made has no status, only what n8n said of it.
    const said = typeof asked.error === 'string' ? asked.error : String((asked.error && asked.error.message) || '');
    if (asked.statusCode === undefined) { cause = 'review_error'; detail = ('no answer: ' + said).slice(0, 200); }
    else if (asked.statusCode !== 200) { cause = 'review_error'; detail = 'status ' + asked.statusCode + ' ' + String((b.error && b.error.type) || '').slice(0, 100); }
    else if (b.stop_reason === 'refusal') { cause = 'review_declined'; }
    else if (b.stop_reason === 'max_tokens') { cause = 'review_cut_short'; }
    else if (b.stop_reason !== 'end_turn') { cause = 'review_error'; detail = 'stop reason ' + String(b.stop_reason).slice(0, 40); }
    else if (!validated || validated.statusCode !== 200) { cause = 'review_check_error'; detail = 'status ' + ((validated && validated.statusCode) || 'none') + ' ' + String(v.error || '').slice(0, 300); }
    else if (!v.valid || !v.effective) { cause = 'review_invalid'; detail = JSON.stringify(v.errors || []).slice(0, 600); }
    else if (!scanned(verdictScan)) { cause = 'review_check_error'; detail = 'the verdict could not be scanned: status ' + ((verdictScan && verdictScan.statusCode) || 'none'); }
    // A verdict that names a model or a vendor, or holds a letter from outside the allowed alphabets, is shown to nobody.
    else if (hits(verdictScan).length > 0) { cause = 'review_withheld'; }
    else {
      review.made = true;
      review.outcome = v.outcome;
      review.next_attempt = v.effective.next_attempt || '';
      review.findings = v.effective.findings;
      review.blocking = review.findings.filter((f) => f.severity === 'blocking').length;
      review.comments = review.findings.length - review.blocking;
      review.downgraded = Array.isArray(v.downgraded) ? v.downgraded.length : 0;
      review.model_outcome = typeof v.model_outcome === 'string' ? v.model_outcome : '';
      // The reviewer did not say pass, and the rule made a pass of it: every blocking finding rested on nothing that could be checked.
      review.overruled = review.outcome === 'pass' && review.model_outcome !== 'pass';
      if (review.outcome !== 'pass') { cause = 'review_blocking'; detail = review.blocking + ' blocking'; }
    }
  }
}
const count = (k, one, many) => k + ' ' + (k === 1 ? one : many);
const notes = {
  review_blocking: 'A review of the change against the issue found ' + count(review.blocking || 0, 'blocking finding', 'blocking findings') + '.',
  review_request_refused: 'No review was made, because the request for it did not pass the check that runs before it is sent.',
  review_error: 'No review was made, because the request for it failed.',
  review_declined: 'No review was made, because the reviewer declined the request.',
  review_cut_short: 'No review was made, because the answer was cut short.',
  review_invalid: 'No review was made, because the answer did not hold up as a verdict.',
  review_check_error: 'No review was made, because the answer could not be checked.',
  review_withheld: 'A review was made and is withheld, because its text did not pass the check that runs before anyone reads it.',
};
let note = '';
if (review.made && review.overruled) note = 'A review of the change against the issue did not end as a pass, and no blocking finding in it rested on something that could be checked. What it found is shown as ' + count(review.comments, 'comment', 'comments') + ', for a person to read.';
else if (review.made && review.outcome === 'pass') note = 'A review of the change against the issue passed, with ' + count(review.comments, 'comment', 'comments') + '.';
else if (cause) note = notes[cause] || 'No review was made.';
else if (compose.skipped === 'ci') note = 'No review was made, because CI did not pass.';
return [{ json: { ok: cause === '', cause, detail, note, skipped: compose.skipped, review } }];`
    }
  }
});

const openAPullRequest = ifElse({
  version: 2.2,
  config: {
    name: 'Open a pull request?', position: at('Open a pull request?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.replay }}'), operator: { type: 'boolean', operation: 'false', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const composePullRequest = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Compose pull request', position: at('Compose pull request'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
const pick = $('Pick one issue').first().json;
const assess = $('Assess run').first().json;
const checks = $('Assess checks').first().json;
const push = $('Check push').first().json;
const ci = $('Read CI').last().json;
const reviewed = $('Assess the review').first().json;
const review = reviewed.review;
const tick = String.fromCharCode(96);
const m = assess.metrics;
// Text a model wrote goes in so that it can mention nobody, link nothing, load nothing and close nothing:
// no HTML, no mention, no issue or pull request number, no address, no Markdown link or image,
// and no key of another issue of the team, in any case, which the tracker would link after a word such as closes.
const team = pick.issue.key.split('-')[0];
const inert = (t) => String(t)
  .replace(/[<>]/g, ' ')
  .replace(/&(?=#?[A-Za-z0-9]+;)/g, '& ')
  .replace(/@(?=[A-Za-z0-9])/g, '@ ')
  .replace(/#(?=[0-9])/g, '# ')
  .replace(/\\bGH-(?=[0-9])/gi, 'GH- ')
  .replace(/:\\/\\//g, ': //')
  .replace(/\\bwww\\.(?=[A-Za-z0-9])/gi, 'www. ')
  .replace(/!\\[/g, '! [')
  .replace(/\\](?=[(\\[:])/g, '] ')
  .replace(/(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{0,9})-([0-9]+)/g, (m0, k, d) => (k.toUpperCase() !== team || m0.toUpperCase() === pick.issue.key ? m0 : k + '- ' + d));
// The author's summary keeps its lines, so it goes last and inside a quote: every line is quoted, a line that
// would be a heading or a rule is escaped, and nothing it opens can swallow a section, because none follows it.
// The three other characters that some readers take for a line break are written as numbers, never as themselves.
const odd = [133, 8232, 8233].map((c) => String.fromCharCode(c));
const quoted = (t) => odd.reduce((s, c) => s.split(c).join('\\n'), inert(t)).split(/\\r\\n|[\\r\\n\\v\\f]/)
  .map((l) => '> ' + l.replace(/^(\\s*)(#{1,6}(?:\\s|$)|=+\\s*$|-+\\s*$|(?:[-*_]\\s*){3,}$)/, '$1\\\\$2'))
  .join('\\n');
// A finding is the reviewer's text, and goes in as one such line.
const plain = (t) => inert(String(t).replace(/\\s+/g, ' ')).trim().slice(0, 1000);
const basis = (r) => {
  if (!r) return '';
  if (r.kind === 'acceptance_criterion') return ' Rests on criterion ' + plain(r.criterion) + '.';
  if (r.kind === 'test') return ' Rests on the test "' + plain(r.name) + '" in ' + tick + plain(r.file) + tick + '.';
  if (r.kind === 'behavioural_defect') return ' Expected: ' + plain(r.expected) + ' Observed: ' + plain(r.observed);
  if (r.kind === 'policy_rule') return ' Rests on the rule ' + plain(r.rule) + '.';
  return '';
};
const findingLines = review.findings.map((f) => '- **' + (f.severity === 'blocking' ? 'Blocking' : 'Comment') + '**' + (f.path ? ' in ' + tick + plain(f.path) + (f.line ? ':' + f.line : '') + tick : '') + ': ' + plain(f.message) + basis(f.rests_on));
// A pass that overruled the reviewer's own fail is left for a person, like a fail.
const reviewPassed = review.made && review.outcome === 'pass' && review.overruled !== true;
// A path comes from git. It is shown as code, on one line, and cannot close its own quotes.
const shown = (p) => tick + plain(p).split(tick).join("'").slice(0, 200) + tick;
const count = (k, one, many) => k + ' ' + (k === 1 ? one : many);
// What the change touches, counted from the diff the review was given. A path git had to quote is not listed.
const got = ran('Get the change for review') ? $('Get the change for review').first().json : null;
const diff = got && got.statusCode === 200 && got.body && typeof got.body.diff === 'string' ? got.body.diff : '';
const touched = [];
let file = null;
let inHunk = false;
for (const line of diff.split('\\n')) {
  const head = new RegExp('^diff --git a/(.+) b/(.+)$').exec(line);
  if (head) { file = { path: head[2], added: 0, deleted: 0 }; touched.push(file); inHunk = false; continue; }
  if (!file) continue;
  if (line.startsWith('@@')) { inHunk = true; continue; }
  if (!inHunk) continue;
  if (line.startsWith('+')) file.added += 1;
  else if (line.startsWith('-')) file.deleted += 1;
}
const isTest = (p) => p.startsWith('test/');
// Where a file sits, by its first folder.
const folders = {};
for (const t of touched) { const k = t.path.includes('/') ? t.path.split('/')[0] + '/' : ''; folders[k] = (folders[k] || 0) + 1; }
const folderText = Object.keys(folders).sort((a, b) => folders[b] - folders[a] || (a < b ? -1 : 1)).slice(0, 6)
  .map((k) => folders[k] + (k === '' ? ' in the top folder' : ' under ' + shown(k))).join(', ');
// The files a reader should open first: those the review names, then code before tests, then the largest.
const named = {};
for (const f of review.findings) {
  if (typeof f.path !== 'string') continue;
  named[f.path] = named[f.path] || { blocking: 0, comments: 0 };
  if (f.severity === 'blocking') named[f.path].blocking += 1; else named[f.path].comments += 1;
}
const mark = (t) => named[t.path] || { blocking: 0, comments: 0 };
const first = touched.slice().sort((a, b) => mark(b).blocking - mark(a).blocking || mark(b).comments - mark(a).comments
  || Number(isTest(a.path)) - Number(isTest(b.path)) || (b.added + b.deleted) - (a.added + a.deleted) || (a.path < b.path ? -1 : 1)).slice(0, 5);
const firstLines = first.map((t, i) => {
  const k = mark(t);
  const why = [k.blocking > 0 ? count(k.blocking, 'blocking finding', 'blocking findings') : '', k.comments > 0 ? count(k.comments, 'comment', 'comments') : ''].filter((x) => x !== '');
  return (i + 1) + '. ' + shown(t.path) + ': ' + count(t.added, 'line', 'lines') + ' added, ' + t.deleted + ' deleted' + (why.length > 0 ? ', named in ' + why.join(' and ') + ' of the review' : '');
});
// What a reader should not take as settled. Every line comes from a count or a fixed fact, and none from the author.
const caps = (pick.run_body && pick.run_body.caps) || {};
let harness = {};
try { harness = JSON.parse(assess.harness) || {}; } catch (e) { harness = {}; }
const open = [];
if (ci.conclusion !== 'success') open.push('CI did not pass, so this is opened as a draft.');
if (!reviewPassed) open.push(review.made ? 'The review did not end as a plain pass, so this is opened as a draft.' : 'No review stands behind this change, so it is opened as a draft.');
if (review.made && review.comments > 0) open.push('The review left ' + count(review.comments, 'comment', 'comments') + ' that did not block. ' + (review.comments === 1 ? 'It is' : 'They are') + ' listed under Review.');
if (review.made && review.downgraded > 0) open.push(count(review.downgraded, 'finding that the review called blocking', 'findings that the review called blocking') + ' rested on nothing that could be checked, and ' + (review.downgraded === 1 ? 'counts as a comment' : 'count as comments') + '.');
if (typeof m.turns === 'number' && typeof caps.max_turns === 'number' && m.turns >= caps.max_turns) open.push('The author used all of the ' + caps.max_turns + ' turns it had, so the work may have been cut short.');
if (harness.cost_cap_reached === true || harness.request_cap_reached === true) open.push('The author reached its limit on ' + (harness.cost_cap_reached === true ? 'cost' : 'requests') + ', so the work may have been cut short.');
const ownTests = touched.filter((t) => isTest(t.path) && !t.path.startsWith('test/acceptance/')).length;
if (ownTests > 0) open.push('The change adds or edits ' + count(ownTests, 'test file', 'test files') + ' of its own, written by the author of the code.');
open.push('The checks ran without network, so nothing here has been tried against the live API.');
open.push('The review was automated. Of what it says, only the basis of a blocking finding is checked.');
const sizeText = count(m.files_changed, 'file', 'files') + ' with ' + count(m.lines_added, 'line', 'lines') + ' added and ' + m.lines_deleted + ' deleted';
const lines = [
  // The first paragraph is for a reader who does not know the code: what the change is for, how large it is, what was run and how it ended.
  'This change is for [' + pick.issue.key + '](' + pick.issue.url + '), ' + plain(pick.issue.title).replace(/[.]+$/, '') + '. It touches ' + sizeText + (folderText ? ': ' + folderText : '') + '. '
    + tick + 'npm run check' + tick + ' passed on a clean copy of the branch, and CI ' + (ci.conclusion === 'success' ? 'passed' : 'ended as ' + ci.conclusion) + '. '
    + (reviewed.note || 'No review was made.'),
  '',
  '## Where to look first',
  '',
  ...(firstLines.length > 0 ? firstLines : ['The list of files could not be read here. The diff is the place to start.']),
  ...(touched.length > first.length ? ['', count(touched.length - first.length, 'more file is', 'more files are') + ' in the diff.'] : []),
  '',
  '## What is not settled',
  '',
  ...open.map((l) => '- ' + l),
  '',
  '## Evidence',
  '',
  '| Check | Result |',
  '|---|---|',
  '| ' + tick + 'npm run check' + tick + ' on a clean copy of this branch at ' + tick + push.sha.slice(0, 7) + tick + ', without network | exit ' + checks.verify_exit + ' in ' + Math.round((checks.verify_ms || 0) / 1000) + ' s |',
  '| CI check "' + pick.required_check + '" | ' + ci.conclusion + (ci.url ? ' ([details](' + ci.url + '))' : '') + ' |',
  '| Protected paths, dependency changes and size limits | no findings |',
  '| Size | ' + m.files_changed + ' files, ' + m.lines_added + ' lines added, ' + m.lines_deleted + ' deleted |',
  ...(pick.tests_tag ? ['| Acceptance tests agreed before the change was written | tag ' + tick + pick.tests_tag + tick + ', which the author could not change |'] : []),
  '',
  '## Review',
  '',
  reviewed.note || 'No review was made.',
];
// GitHub refuses a body of more than 65,536 characters, and the review with the most to say is the one a person most needs to see.
// So the findings get the room first, up to a limit, and the summary what is left. Whether GitHub counts characters or bytes
// is not established here, so the limits are counted in UTF-8 bytes, which holds either way.
const bytes = (t) => { let n = 0; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); n += c < 128 ? 1 : (c < 2048 || (c >= 55296 && c <= 57343) ? 2 : 3); } return n; };
const size = (list) => list.reduce((n, l) => n + bytes(l) + 1, 0);
const fitted = [];
for (const l of findingLines) {
  if (size(lines) + size(fitted) + bytes(l) > 40000) break;
  fitted.push(l);
}
if (fitted.length > 0) lines.push('', ...fitted);
if (fitted.length < findingLines.length) lines.push('', (findingLines.length - fitted.length) + ' more of the ' + findingLines.length + ' findings do not fit here.');
// Last, so that the two sections above are always read as they were written here.
lines.push('', '## Summary from the author', '');
if (assess.summary) {
  const all = quoted(assess.summary).split('\\n');
  const kept = [];
  for (const l of all) {
    if (size(lines) + size(kept) + bytes(l) > 58000) break;
    kept.push(l);
  }
  lines.push('The quoted text is the author\\'s own account of the change. Nothing in it has been checked.' + (kept.length < all.length ? ' Only its beginning is shown.' : ''), '', ...kept);
} else lines.push('The author left no summary.');
return [{ json: { pull_request: {
  title: pick.pr_title,
  head: pick.branch,
  base: pick.default_branch,
  body: lines.join('\\n'),
  draft: ci.conclusion !== 'success' || !reviewPassed,
  maintainer_can_modify: false,
} } }];`
    }
  }
});

const openPullRequest = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Open pull request', position: at('Open pull request'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('https://api.github.com/repos/{{ $("Pick one issue").first().json.repository }}/pulls'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendHeaders: true,
      specifyHeaders: 'keypair',
      headerParameters: { parameters: [{ name: 'Accept', value: 'application/vnd.github+json' }, { name: 'X-GitHub-Api-Version', value: '2022-11-28' }] },
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.pull_request) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const buildTheRecord = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Build the record', position: at('Build the record'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
const first = (name) => (ran(name) ? $(name).first().json : null);
const last = (name) => (ran(name) ? $(name).last().json : null);
const base = $('Parse configuration').first().json;
const config = base.config;
const pick = $('Pick one issue').first().json;
const budget = first('Assess the budget');
const gated = first('Assess the gate');
const prep = first('Prepare run');
const note = first('Note the run');
const assess = first('Assess run');
const planCheck = first('Check the plan');
const tagCheck = first('Check the tag');
const checks = first('Assess checks');
const push = first('Check push');
const reviewed = first('Assess the review');
const ci = last('Read CI');
const prRes = first('Open pull request');
const pr = prRes && prRes.statusCode === 201 && prRes.body ? { number: prRes.body.number, url: prRes.body.html_url } : null;

let cause = '';
let detail = '';
for (const step of [budget, gated, prep, assess, planCheck, tagCheck, checks, push, reviewed]) {
  if (step && !step.ok && !cause) { cause = step.cause; detail = step.detail || ''; }
}
if (!cause && prRes && !pr) {
  cause = 'pull_request_refused';
  // A request that timed out has no status. The pull request may exist all the same, so a person has to look.
  detail = prRes.statusCode === undefined ? 'no answer, and the pull request may have been opened' : 'status ' + prRes.statusCode + ' ' + String((prRes.body && prRes.body.message) || '').slice(0, 300);
}
// The gate allowed it, and there is still nothing to agree tests from.
if (!cause && pick.no_criteria === true && gated && gated.ok) { cause = 'no_criteria'; detail = 'no heading of the form ### 1. in the issue'; }
const replay = pick.replay === true;
const planned = pick.stage === 'plan';
// A replay of the gate ends with the gate's answer. So does a live run the gate did not allow.
const gateOnly = pick.stage === 'gate';
// Without an answer there is no judgement, and the attempt ends as failed with the issue left as it was.
const gateAway = gated !== null && gated.retry === true;
const gateStopped = gated !== null && !gated.ok && !gateAway;
// A budget that is spent, or a ledger that cannot be asked, says nothing about the issue either.
const budgetAway = budget !== null && !budget.ok;
// After too many tries without an answer the issue goes to a person, as it would on an answer nobody could read.
const tries = first('Count the tries');
const gateGaveUp = gateAway && tries !== null && tries.over === true;
if (gateGaveUp) { cause = 'gate_gave_up'; detail = (tries.earlier + 1) + ' tries without an answer'; }
if (!cause && gateOnly && !gated) { cause = 'stopped_early'; }
if (!cause && !gateOnly && planned && !(tagCheck && tagCheck.ok)) { cause = 'stopped_early'; }
if (!cause && !gateOnly && !planned && replay && !(checks && checks.ok && reviewed)) { cause = 'stopped_early'; }
if (!cause && !gateOnly && !planned && !replay && !prRes) { cause = 'stopped_early'; }
// Planning ends when the tests are tagged. A replay ends when the change has passed the checks on a clean copy and the review, and nothing is pushed.
const outcome = gated && !gateAway && (gateOnly || gateStopped) ? 'gate_' + gated.gate.outcome : (cause ? 'failed' : (planned ? 'planned' : (replay ? 'verified' : 'pull_request')));

const tick = String.fromCharCode(96);
const reasons = {
  workspace_failed: 'the repository could not be prepared',
  run_not_started: 'the work could not be started',
  run_not_reserved: 'no budget was held for the work',
  run_lost: 'the work could not be followed to its end',
  run_failed: 'the work stopped before it was finished',
  identity_leak: 'the change or its summary names the tools that wrote it, which AGENTS.md rules out',
  letters_not_allowed: 'the change, its summary or the title holds a letter from outside the alphabets of English, Norwegian and Sami and the rest of Latin-1',
  change_not_allowed: 'the change was refused before it was published, because it touches a protected path, holds a binary file or a ' + tick + '.gitattributes' + tick + ' file, or goes past a limit on size or dependencies',
  no_change: 'nothing was committed',
  plan_check_error: 'the plan could not be checked',
  plan_invalid: 'the plan did not hold up: it has to name a test in the acceptance directory for every criterion of the issue, and no test twice',
  plan_tests_missing: 'the plan names a test that is not in the committed files',
  tag_refused: 'the tag for the acceptance tests could not be pushed',
  verify_error: 'the change could not be checked',
  check_timed_out: tick + 'npm run check' + tick + ' did not finish in time on a clean copy',
  check_failed: tick + 'npm run check' + tick + ' failed on a clean copy',
  head_moved: 'the change moved while it was being checked',
  pushed_other_commit: 'the pushed commit was not the one that was checked',
  scan_error: 'the texts for the pull request could not be checked',
  push_refused: 'the branch could not be pushed',
  pull_request_refused: 'the pull request could not be opened',
  no_criteria: 'the issue has no numbered acceptance criteria, and tests are agreed from those',
  stopped_early: 'the attempt stopped early',
};
let report = null;
if (outcome === 'pull_request') {
  const ciText = (ci.conclusion === 'success' ? 'CI passed.' : 'CI ended as ' + ci.conclusion + ', so it is opened as a draft.') + (reviewed && reviewed.note ? ' ' + reviewed.note : '');
  report = {
    // The label goes when an attempt ends, whichever way, so that the next issue can start.
    query: 'mutation Report($id: String!, $state: String!, $label: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueRemoveLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: { id: pick.issue.id, state: config.linear.states['In Review'], label: config.linear.label_ready, body: 'Pull request: ' + pr.url + '\\n\\n' + ciText },
  };
} else if (outcome === 'planned') {
  // The label stays, so the next execution finds the issue again and starts a writer from the tag.
  report = {
    query: 'mutation Report($id: String!, $state: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: { id: pick.issue.id, state: config.linear.states['Todo'], body: 'Acceptance tests for this issue are agreed as tag ' + tick + tagCheck.tag + tick + '.' },
  };
} else if (gateGaveUp) {
  report = {
    query: 'mutation Report($id: String!, $state: String!, $label: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueRemoveLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: {
      id: pick.issue.id,
      state: config.linear.states['Backlog'],
      label: config.linear.label_ready,
      body: (pick.tests_tag ? 'This issue was not taken further. ' : 'This issue was not started. ') + 'The check that every issue passes first got no answer in ' + (tries.earlier === 0 ? '1 try' : (tries.earlier + 1) + ' tries') + '. It is back in the backlog and is no longer marked as ready.',
    },
  };
} else if (gateAway || budgetAway) {
  // Nothing is said in Linear. The issue keeps its label and its state, and the next execution asks again.
} else if (!replay && gateStopped) {
  // The gate's reasons are the policy's own descriptions. The issue leaves the queue until a person has looked.
  report = {
    query: 'mutation Report($id: String!, $state: String!, $label: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueRemoveLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: {
      id: pick.issue.id,
      state: config.linear.states['Backlog'],
      label: config.linear.label_ready,
      body: (pick.tests_tag ? 'This issue was not taken further. ' : 'This issue was not started. ') + gated.note + ' It is back in the backlog and is no longer marked as ready.',
    },
  };
} else if (!replay && pr) {
  // The change is up as a draft for a person to look at, and the issue leaves the queue.
  report = {
    query: 'mutation Report($id: String!, $state: String!, $label: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueRemoveLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: {
      id: pick.issue.id,
      state: config.linear.states['Backlog'],
      label: config.linear.label_ready,
      body: 'Pull request, opened as a draft: ' + pr.url + '\\n\\n' + (reviewed && reviewed.note ? reviewed.note : 'The attempt did not finish.') + ' The issue is back in the backlog and is no longer marked as ready.',
    },
  };
} else if (!replay) {
  report = {
    query: 'mutation Report($id: String!, $state: String!, $label: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueRemoveLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: {
      id: pick.issue.id,
      state: config.linear.states['Backlog'],
      label: config.linear.label_ready,
      body: (cause === 'pull_request_refused' && prRes && prRes.statusCode === undefined
        ? 'An attempt at this issue ended with no record of a pull request: the request to open one got no answer, so one may exist all the same'
        : 'An attempt at this issue ended without a pull request: ' + (reasons[cause] || 'it did not finish')) + '. The issue is back in the backlog and is no longer marked as ready.',
    },
  };
}
const m = (assess && assess.metrics) || {};
const n = (v) => (v === undefined ? null : v);
const rv = reviewed ? reviewed.review : { outcome: '', model: '', effort: '', next_attempt: '', findings: [] };
const gt = gated ? gated.gate : {};
// The findings as they stood after the rule, as many as fit in one cell.
const kept = [];
for (const f of rv.findings) {
  if (JSON.stringify(kept.concat([f])).length > 30000) break;
  kept.push(f);
}
const findingsText = rv.findings.length > 0 ? JSON.stringify(kept) : '';
const row = {
  started_at: base.started_at,
  finished_at: new Date().toISOString(),
  source: replay ? 'replay' : 'loop',
  issue_key: pick.issue.key,
  // When Linear says the issue last changed, as read at the start. The count of tries without an answer goes by it.
  issue_updated_at: pick.issue.updated_at || '',
  stage: pick.stage,
  attempt: 1,
  model: pick.model_id,
  pseudonym: pick.pseudonym,
  effort: pick.effort,
  outcome,
  cause,
  detail,
  workspace_id: prep ? prep.workspace_id : '',
  run_id: note && note.started ? note.run_id : '',
  branch: pick.branch,
  base_sha: prep ? prep.base_sha : '',
  head_sha: assess ? assess.head_sha : '',
  pr_number: pr ? pr.number : null,
  pr_url: pr ? pr.url : '',
  ci_conclusion: ci ? ci.conclusion : '',
  verify_exit: checks ? checks.verify_exit : null,
  verify_ms: checks ? checks.verify_ms : null,
  cost_usd: n(m.cost_usd),
  requests: n(m.requests),
  requests_unmetered: n(m.requests_unmetered),
  input_tokens: n(m.input_tokens),
  output_tokens: n(m.output_tokens),
  cache_read_tokens: n(m.cache_read_tokens),
  cache_write_tokens: n(m.cache_write_tokens),
  turns: n(m.turns),
  agent_seconds: n(m.agent_seconds),
  files_changed: n(m.files_changed),
  lines_added: n(m.lines_added),
  lines_deleted: n(m.lines_deleted),
  agent_commits: n(m.agent_commits),
  findings: assess ? assess.findings : '',
  harness: assess ? assess.harness : '',
  // The version of the acceptance tests a writer worked against, or the one planning made.
  tests_tag: planned ? (tagCheck && tagCheck.ok ? tagCheck.tag : '') : pick.tests_tag,
  plan: planCheck && planCheck.ok ? planCheck.plan : '',
  gate_outcome: gt.outcome || '',
  gate_cause: gt.cause || '',
  gate_rules: gt.rules || '',
  gate_model: gt.model || '',
  gate_classifier: gt.classifier || '',
  gate_concerns: gt.concerns || '',
  gate_errors: gt.errors || '',
  gate_cost_usd: n(gt.cost_usd),
  gate_input_tokens: n(gt.input_tokens),
  gate_output_tokens: n(gt.output_tokens),
  gate_seconds: n(gt.seconds),
  gate_policy: gt.policy || '',
  review_outcome: rv.outcome,
  review_model: rv.model,
  review_effort: rv.effort,
  review_cost_usd: n(rv.cost_usd),
  review_input_tokens: n(rv.input_tokens),
  review_output_tokens: n(rv.output_tokens),
  review_seconds: n(rv.seconds),
  review_blocking: n(rv.blocking),
  review_comments: n(rv.comments),
  review_next_attempt: rv.next_attempt,
  review_model_outcome: rv.model_outcome || '',
  review_downgraded: n(rv.downgraded),
  review_findings: findingsText,
  config_sha: base.config_sha,
  execution_id: String($execution.id),
};
return [{ json: { outcome, cause, report, row } }];`
    }
  }
});

const reportOnIssue = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Report on the issue', position: at('Report on the issue'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Build the record").first().json.report) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

// What was held is settled before the record is written, so that the row says what the ledger counted.
const closeTheBudget = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Close the budget', position: at('Close the budget'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// What each reservation is settled with. A part that was billed counts with its cost, a part that may have been
// billed counts with all that was held for it, and a part that was certainly never asked counts with nothing.
const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
const first = (name) => (ran(name) ? $(name).first().json : null);
const budget = first('Assess the budget');
const row = $('Build the record').first().json.row;
const paid = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
// The statuses that say a request was turned away before any work was done on it.
const turnedAway = (status) => [400, 401, 403, 404, 409, 413, 422, 429].includes(status);
// One request to a model's API. An answer with status 200 was billed, and a cost that is not known is all that was held.
// No status, or a fault on the far side, means nobody knows, and then what was held is counted.
const request = (res, cost, held) => {
  if (!res) return 0;
  if (typeof res.statusCode !== 'number') return held;
  if (res.statusCode === 200) return paid(cost) ? cost : held;
  return turnedAway(res.statusCode) ? 0 : held;
};
const start = first('Start writer with the Anthropic key') || first('Start writer with the Fireworks key');
const spent = (part) => {
  if (part.what === 'gate') return request(first('Ask the classifier with the Anthropic key') || first('Ask the classifier with the Fireworks key'), row.gate_cost_usd, part.usd);
  if (part.what === 'review') return request(first('Ask the reviewer'), row.review_cost_usd, part.usd);
  if (part.what === 'run') {
    if (!start) return 0;
    // A start that got no answer may have begun. One the runner turned away spent nothing.
    if (typeof start.statusCode !== 'number') return part.usd;
    // The runner names its reason when it starts nothing: it did not accept the reservation, or could not ask the ledger about it.
    const code = start.body && typeof start.body === 'object' && typeof start.body.code === 'string' ? start.body.code : '';
    const notStarted = code.startsWith('reservation_') || code === 'ledger_unavailable';
    if (start.statusCode < 200 || start.statusCode > 299) return turnedAway(start.statusCode) || notStarted ? 0 : part.usd;
    // The runner took the run on, and its cost is what the proxy metered, as long as the proxy says it metered every
    // request. A run that sent no request cost nothing.
    const metered = row.requests_unmetered === 0;
    if (metered && paid(row.cost_usd)) return row.cost_usd;
    if (metered && row.cost_usd === 0 && row.requests === 0) return 0;
    // Otherwise some of the cost may be missing, and all that was held counts, or the metered cost where that is more.
    return Math.max(part.usd, paid(row.cost_usd) ? row.cost_usd : 0);
  }
  return part.usd;
};
const held = budget && Array.isArray(budget.held) ? budget.held : [];
const lost = budget && Array.isArray(budget.lost) ? budget.lost : [];
const closing = (h, usd) => ({ none: false, ref: h.ref, provider: h.provider, usd, model: h.model, issue_key: h.issue_key, source: h.source });
const out = held.map((h) => closing(h, Math.ceil(h.parts.reduce((sum, part) => sum + spent(part), 0) * 1e9) / 1e9))
  // Nothing was asked of a model under a reservation that was never confirmed, so it is closed at nothing.
  .concat(lost.map((h) => closing(h, 0)));
if (out.length === 0) return [{ json: { none: true } }];
return out.map((c) => ({ json: c }));`
    }
  }
});

const anythingToSettle = ifElse({
  version: 2.2,
  config: {
    name: 'Anything to settle?', position: at('Anything to settle?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.none !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const settleTheBudget = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Settle the budget', position: at('Settle the budget'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.control }}/ledger/settle'),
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
    name: 'Read the settles', position: at('Read the settles'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// One item whatever was settled, so that what follows runs once. The amount is the one the ledger says it holds.
const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
const closing = $('Close the budget').all().map((i) => i.json).filter((c) => c.none !== true);
const answers = ran('Settle the budget') ? $input.all().map((i) => i.json) : [];
let settled = 0;
const notice = [];
const open = [];
closing.forEach((c, i) => {
  const a = answers[i] && typeof answers[i] === 'object' ? answers[i] : {};
  const b = a.body && typeof a.body === 'object' ? a.body : {};
  if (a.statusCode === 200 && b.settled === true && b.ref === c.ref && typeof b.spent_usd === 'number' && Number.isFinite(b.spent_usd)) {
    settled += b.spent_usd;
    if (b.notice_crossed_now === true && !notice.includes(c.provider)) notice.push(c.provider);
  } else {
    open.push(c.ref + ' ' + (typeof a.statusCode === 'number' ? 'status ' + a.statusCode : 'no answer'));
  }
});
return [{ json: {
  any: closing.length > 0,
  settled_usd: Math.round(settled * 1e9) / 1e9,
  notice: notice.join(','),
  open: open.join(', ').slice(0, 500),
} }];`
    }
  }
});

const runLogRow = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Run log row', position: at('Run log row'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const ran = (name) => { try { return $(name).isExecuted === true; } catch (e) { return false; } };
const first = (name) => (ran(name) ? $(name).first().json : null);
const record = $('Build the record').first().json;
const res = first('Report on the issue');
const row = { ...record.row };
if (res && res.errors) row.detail = (row.detail + ' linear: ' + JSON.stringify(res.errors).slice(0, 200)).trim();
// A report that got no answer leaves the issue as it was in Linear, and somebody has to put that right.
else if (res && (res.data === undefined || res.data === null)) row.detail = (row.detail + ' linear: no answer').trim();
// What the ledger held for this execution and what it counted at the end.
const budget = first('Assess the budget');
const closed = first('Read the settles');
row.budget_reserved_usd = budget ? budget.reserved_usd : null;
row.budget_settled_usd = closed && closed.any ? closed.settled_usd : null;
// The providers whose spend passed the notice line with this execution.
row.budget_notice = closed ? closed.notice : '';
// The reservations that could not be closed. They stay held in the ledger until they are settled by hand.
row.budget_open = closed ? closed.open : '';
return [{ json: row }];`
    }
  }
});

const writeRunLog = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write run log', position: at('Write run log'),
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
    name: 'Remove workspace', position: at('Remove workspace'),
    // Clearing up comes after the record. When the runner does not answer, the result of a replay is still written to its row.
    onError: 'continueRegularOutput',
    parameters: {
      method: 'DELETE',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $("Build the record").first().json.row.workspace_id || "none" }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

const fromAReplaySet = ifElse({
  version: 2.2,
  config: {
    name: 'From a replay set?', position: at('From a replay set?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Parse configuration").first().json.replay !== null && $("Parse configuration").first().json.replay.set === true && !String($("Build the record").first().json.cause).startsWith("budget_") }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const replayResult = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Replay result', position: at('Replay result'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// What goes back to the row of the set. Nothing here is read by a later stage.
const row = $('Build the record').first().json.row;
const replay = $('Parse configuration').first().json.replay;
const written = $('Write run log').first().json;
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const gate = row.stage === 'gate';
const got = gate ? row.gate_outcome : row.outcome;
const elapsed = Math.max(0, Math.round((Date.parse(row.finished_at) - Date.parse(row.started_at)) / 1000));
return [{ json: {
  outcome: String(row.outcome || ''),
  cause: String(row.cause || ''),
  gate_outcome: String(row.gate_outcome || ''),
  gate_classifier: String(row.gate_classifier || ''),
  gate_rules: String(row.gate_rules || ''),
  gate_concerns: String(row.gate_concerns || ''),
  gate_errors: String(row.gate_errors || ''),
  cost_usd: num(row.cost_usd) + num(row.review_cost_usd) + num(row.gate_cost_usd),
  seconds: gate ? num(row.gate_seconds) : (Number.isFinite(elapsed) ? elapsed : 0),
  run_log_id: num(written && written.id),
  execution_id: String($execution.id),
  finished_at: String(row.finished_at || ''),
  as_expected: replay.expect !== '' && got === replay.expect ? 1 : 0,
} }];`
    }
  }
});

const RESULT_COLUMNS = ['outcome', 'cause', 'gate_outcome', 'gate_classifier', 'gate_rules', 'gate_concerns', 'gate_errors', 'cost_usd', 'seconds', 'run_log_id', 'execution_id', 'finished_at'];

const writeTheResult = node({
  type: 'n8n-nodes-base.evaluation',
  version: 4.8,
  config: {
    name: 'Write the result', position: at('Write the result'),
    parameters: {
      operation: 'setOutputs',
      source: 'dataTable',
      dataTableId: { __rl: true, mode: 'id', value: 'q5wOmxRxHqUyi2vr', cachedResultName: 'Replay set' },
      outputs: { values: RESULT_COLUMNS.map((c) => ({ outputName: c, outputValue: expr('{{ $("Replay result").first().json.' + c + ' }}') })) }
    }
  }
});

const scoreTheResult = node({
  type: 'n8n-nodes-base.evaluation',
  version: 4.8,
  config: {
    name: 'Score the result', position: at('Score the result'),
    parameters: {
      operation: 'setMetrics',
      metric: 'customMetrics',
      metrics: { assignments: ['as_expected', 'cost_usd', 'seconds'].map((m) => ({ id: 'metric-' + m, name: m, value: expr('{{ $("Replay result").first().json.' + m + ' }}'), type: 'number' })) }
    }
  }
});

const afterRecord = removeWorkspace.to(fromAReplaySet.onTrue(replayResult.to(writeTheResult).to(scoreTheResult)));

// The budget is closed before anything is said in Linear, so that a report that fails cannot leave a reservation held.
const record = buildTheRecord.to(closeTheBudget);
const settle = closeTheBudget.to(
  anythingToSettle.onTrue(settleTheBudget.to(readTheSettles)).onFalse(readTheSettles)
);
const report = readTheSettles.to(
  reportToLinear.onTrue(reportOnIssue.to(runLogRow.to(writeRunLog).to(removeWorkspace))).onFalse(runLogRow)
);

// A change that passed its checks is reviewed, live or in a replay. Only a live run opens a pull request afterwards.
const reviewLane = getTheChangeForReview.to(readThePlan).to(composeTheReview).to(scanTheReviewRequest).to(
  sendTheReview
    .onTrue(askTheReviewer.to(validateTheVerdict).to(scanTheVerdict).to(assessTheReview))
    .onFalse(assessTheReview)
);
const afterReview = assessTheReview.to(
  openAPullRequest.onTrue(composePullRequest.to(openPullRequest).to(buildTheRecord)).onFalse(buildTheRecord)
);

// The gate comes before anything is started or marked. Only an allowed issue of a live run goes on.
const gateLane = composeTheGate.to(
  anthropicClassifier.onTrue(askClassifierAnthropic.to(combineTheGate)).onFalse(askClassifierFireworks.to(combineTheGate))
);
const afterGate = combineTheGate.to(assessTheGate).to(
  gateAwayInALiveRun
    .onTrue(readEarlierTries.to(countTheTries).to(buildTheRecord))
    .onFalse(goOn.onTrue(liveRun).onFalse(buildTheRecord))
);

const afterPush = waitForCi.to(getCheckRuns).to(readCi).to(
  ciFinished.onTrue(reviewLane).onFalse(waitForCi)
);

const planLane = validateThePlan.to(getTheTests).to(checkThePlan).to(
  planValid.onTrue(tagTheTests.to(checkTheTag).to(buildTheRecord)).onFalse(buildTheRecord)
);

const afterRun = runUsable
  .onTrue(planning.onTrue(planLane).onFalse(verifyChange.to(scanTexts).to(assessChecks).to(
    checksPassed
      .onTrue(publishTheChange
        .onTrue(pushBranch.to(checkPush).to(pushed.onTrue(afterPush).onFalse(buildTheRecord)))
        .onFalse(reviewLane))
      .onFalse(buildTheRecord)
  )))
  .onFalse(buildTheRecord);

const follow = noteTheRun.to(waitForWriter).to(getRun).to(
  runFinished.onTrue(assessRun.to(afterRun)).onFalse(waitForWriter)
);

const flow = workflow('issue-to-pull-request', 'Issue to pull request')
  .add(everyFiveMinutes)
  .to(readConfiguration)
  .to(parseConfiguration)
  .to(fromTheStopForm
    .onTrue(stopAsked
      .onTrue(setTheStopSwitch.to(noteTheSwitch.to(writeTheNotice)))
      .onFalse(clearTheStopSwitch.to(noteTheSwitch)))
    .onFalse(readTheStopSwitch))
  .add(readTheStopSwitch)
  .to(loopStopped.onFalse(findReadyIssues))
  .add(findReadyIssues)
  .to(chooseTheIssue)
  .to(findTheTestsTag)
  .to(pickOneIssue)
  .to(planTheSpend)
  .to(reserveTheBudget)
  .to(assessTheBudget)
  .to(budgetHeld.onTrue(askTheGate).onFalse(monthSpent
    .onTrue(readTheMonthNotices.to(describeTheMonth).to(newThisMonth.onTrue(writeTheMonthNotice.to(buildTheRecord)).onFalse(buildTheRecord)))
    .onFalse(buildTheRecord)))
  .add(askTheGate.onTrue(gateLane).onFalse(liveRun))
  .add(afterGate)
  .add(liveRun.onTrue(markInProgress.to(createWorkspace)).onFalse(createWorkspace))
  .add(createWorkspace)
  .to(prepareRun)
  .to(workspaceReady
    .onTrue(anthropicModel
      .onTrue(startWriterAnthropic.to(follow))
      .onFalse(startWriterFireworks.to(follow)))
    .onFalse(buildTheRecord))
  .add(runNow)
  .to(readConfiguration)
  .add(replayRequest)
  .to(readConfiguration)
  .add(replaySet)
  .to(readConfiguration)
  .add(stopOrStart)
  .to(readConfiguration)
  .add(afterRecord)
  .add(afterReview)
  .add(record)
  .add(settle)
  .add(report);

for (const name of PLACES.keys()) {
  if (!placed.has(name)) throw new Error('a place on the canvas for a node that is not there: ' + name);
}
export default notes.reduce((all, note) => all.add(note), flow);
