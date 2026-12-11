// Source of the n8n workflow "Issue to pull request". It is created and
// changed through n8n's MCP server from this file, and exported to
// workflows/ with each credential by its name alone. A node names its
// credential here by type and name, and the third argument of workflow()
// holds the workflow's settings, so that the check compares both (D-094).
import { workflow, newCredential, node, trigger, ifElse, expr, sticky } from '@n8n/workflow-sdk';

// The canvas. Every stage has a lane: a sticky note that says what the stage decides and what it never does, with the
// stage's nodes inside it. A lane lists its nodes in rows from left to right, and null leaves a place empty. The lanes
// of one band stand side by side, and the bands follow each other downwards in the order a run passes them. A node
// without a place here stops the file from loading, so a new node cannot land on top of another (D-062).
const BANDS = [
  [
    {
      title: 'Intake and the stop control',
      text: 'Reads the configuration, asks whether the loop is stopped and takes one ready issue, or the issue a replay names. A stopped loop takes nothing. A live execution reads the run slots first, passes over an issue that another live execution claims, and takes nothing while every slot is taken or the slots cannot be read. A live execution that holds a slot to write, or to review a write, for an issue with no open pull request counts towards the limit on open pull requests with those already open. The form sets or clears the stop and never starts work. A tag of acceptance tests counts as agreed only with the row of the planning that made it, and an attempt from any other tag ends before anything is held. An issue already In Progress goes on only when its row hands the review of its change over, and the row is marked as taken up first.',
      rows: [
        ['Stop or start the loop', null, null, null, 'Stop asked?', 'Set the stop switch', 'Note the switch', 'Write the notice'],
        ['Every five minutes', null, null, null, null, 'Clear the stop switch', 'Read the run slots'],
        ['Run now', 'Read configuration', 'Parse configuration', 'From the stop form?', 'Read the stop switch', 'Loop stopped?', 'Find ready issues', 'Choose the issue', 'Read the planned tests', 'Find the tests tag', 'Pick one issue', 'Agreed and under the cap?'],
        ['Replay request', null, null, null, null, null, null, null, null, null, 'Take over a review?', 'Takeover refused?', 'Mark the review taken', 'Read the taken row', 'Check the takeover', 'Review taken up?'],
        ['Replay set', null, null, null, null, null, null, null, null, null, null, 'Read the refused issue', 'Plan the send-back', 'Anything to send back?', 'Send the changed issue back', 'Check the send-back', 'End the handover', 'Read the ended handover', 'Check the ended handover']
      ]
    },
    {
      title: 'Open pull requests',
      text: 'Before an issue is taken, asks GitHub which of the loop\'s pull requests no longer merge with the default branch, and hands one such issue back to the queue so that it is brought up to date. A pull request counts as the loop\'s only when its GitHub App opened it and the Run log holds the row of the attempt that did, for that issue and from that branch. One GitHub has not judged yet is looked at again next time, none is handed back twice for the same two heads, and none after a failed update until its head has changed. Before anything of a hand-back is written, the look claims its issue in the control service with a claim that holds no run slot, reads the issue\'s rows again and goes on only when none was written since it read them, so that two executions cannot both hand one pull request back. Without the claim it writes nothing. The claim is given back before an issue is chosen. The row of a hand-back is written before Linear is asked, and a Run log that does not take it stops the execution. The issue is moved back and marked first, and the comment that says so goes only once Linear has confirmed both. A hand-back that stops after three tries writes a notice, once, and if the third try ended before it, the next look writes it. Counts the open pull requests against the limit. It changes nothing on GitHub, and a replay skips it.',
      rows: [
        [],
        [null, null, null, null, null, null, null, null, null, 'Claim a hand-back?', 'Claim the hand-back', 'Read the hand-back rows', 'Read the stop notices again', 'Check the claim', 'Claimed?', 'Give back the claim quietly'],
        ['Look at open pull requests?', 'List open pull requests', 'Read the opened pull requests', 'Read the open pull requests', 'Any to look at?', 'Get each pull request', 'Get the default branch head', 'Find their issues', 'Read earlier updates', 'Choose a hand-back', 'Hand back?', 'Note the hand-back', 'Write the hand-back', 'Check the hand-back row'],
        [null, null, null, null, null, null, null, null, 'Read the stop notices', 'Move asked?', 'Hand back the issue', 'Read the move', 'Comment now?', 'Comment on the hand-back', 'Note what Linear did'],
        [null, null, null, null, null, null, null, null, 'Stopped unnoticed?', 'Hand-back stopped?', 'Note the stopped hand-back', 'Write the hand-back notice', 'Check the notice', 'Write what Linear did', 'Check what was written', 'Give back the claim']
      ]
    },
    {
      title: 'Person review',
      text: 'Reads, for each pull request of the loop that the look reads, the reviews on it and the files it changes, and once the code owners in .github/CODEOWNERS on the default branch at the head the look read. Only a named user owns a file here, and only while GitHub gives that login admin, maintain or write on the repository, read for each reviewer whose review could count. A file of the code owners that this reading does not take owns nothing at all. A look that chose no hand-back does one thing at most, for the oldest pull request that has one. A request for changes by an owner of a file the change touches sends the issue back for another attempt, which starts again from the agreed tests, counts towards the limit on attempts and is told what the review asked for, made plain and scanned for names. Its row is written first, the issue goes back to Todo with the ready label, the pull request is closed only once Linear has confirmed both and the comment goes once it is closed. A pull request whose every changed file has an owner who approved its current head, at a head the loop\'s own check passed, with no request for changes standing and that GitHub says merges, is merged at that head once its row is written. Nothing a model wrote is read for either. The issue is claimed in the control service before anything is written, and the claim is given back before an issue is chosen. A person may merge at any time.',
      rows: [
        ['Get the reviews', 'Get the changed files', 'Get the code owners', 'Read the review rows', 'Weigh the reviews', 'Act on a review?', 'Claim the review', 'Read the review rows again', 'Check the review claim', 'Review claimed?', 'Give back the review claim quietly'],
        [null, 'Name the reviewers', 'Ask for permissions?', 'Get the reviewer permissions', null, null, null, null, null, 'Merge it?', 'Note the merge', 'Write the merge row', 'Check the merge row', 'Merge the pull request', 'Note what the merge did', 'Write what the merge did', 'Give back the review claim'],
        [null, null, null, null, null, null, null, null, null, 'Get the review comments', 'Compose the review request', 'Scan the review request', 'Note the send-back', 'Write the send-back', 'Check the send-back row', 'Move it back?', 'Send the issue back'],
        [null, null, null, null, null, null, null, null, null, 'Read the send-back move', 'Close it now?', 'Close the sent-back pull request', 'Read the close', 'Comment on the send-back now?', 'Comment on the send-back', 'Note what the send-back did', 'Write what the send-back did']
      ]
    }
  ],
  [
    {
      title: 'Provider pause',
      text: 'Before a takeover marks its row and before anything is held, reads the Run log of the last day. After a configured number of executions in a row that ended for want of an answer from a provider this execution would ask, it takes nothing, writes no row and ends, until a configured time has passed since the last of them. One notice says the provider is paused and one that it answers again. A replay always asks. Setting the minutes to 0 ends a pause.',
      rows: [
        ['Read the recent rows', 'Read the provider notices', 'Weigh the providers', 'Provider notice?', 'Note the provider notices', 'Write the provider notice'],
        [null, null, null, null, 'Provider paused?', 'Go on with the issue']
      ]
    },
    {
      title: 'Run slot',
      text: 'Takes a run slot in the control service before anything is held, for a live plan, write or update, for the takeover of a handed-over review and for a replay of a write or of a review, which takes it as a write. A live execution claims its issue with the slot in the same step, so that two executions that start together cannot take one issue, and a replay claims nothing. A replay of the gate takes none. A live execution that finds no slot holds nothing and ends without a row, and the next one asks again. A replay that finds none writes its row with the cause no_run_slot, or slot_unavailable when the control service does not answer, holds nothing and leaves its row of a replay set without an outcome. The slot is given back at the end of the record, after the workspace is removed, and on each end without a row after a take.',
      rows: [
        ['Ask for a slot', 'Take a slot?', 'Take a run slot', 'Assess the slot', 'Slot held?'],
        [null, null, null, null, 'Replay without a slot?', 'Give back the slot quietly']
      ]
    },
    {
      title: 'Route',
      text: 'In shadow mode a live plan, write or update asks the router in the control service, once and before anything is held, which variant the routing rules name for it. The answer is written to the Run log row and read for nothing else: the model, the effort, the cap, the hold, the gate, the branch and what Linear is told stay as they are with the router off, and so do the prompts, except that a planner is told it may add a hold to its plan (D-151). No route reaches a planner, a writer or the reviewer. An ask the router cannot answer, or an answer that is not a route, is recorded as an error and the attempt goes on. A replay and the execution that takes a review over do not ask. Mode on is not built, and a live plan, write or update under it stops here.',
      rows: [['Ask the router?', 'Compose the route ask', 'Ask the router', 'Weigh the route']]
    },
    {
      title: 'Budget',
      text: 'Holds the most this issue can cost in the ledger before any model is asked, the run under a hold of its own. Nothing starts without the hold, and no budget is raised here. An update holds only the gate\'s request here, and a conflict is held for in its own lane. A month that is spent is told of once, whichever hold its line refused. Once told, a live plan or write that the line refuses here gives back its run slot, closes what it held at nothing and ends without a row.',
      rows: [
        ['Plan the spend', 'Reserve the budget', 'Assess the budget', 'Budget held?'],
        ['Month spent?', 'Read the month notices', 'Describe the month', 'New this month?', 'Told already?'],
        [null, null, null, 'Write the month notice', 'Give back the slot of the freed holds', 'Free the holds', 'Settle the freed holds', 'Check the freed holds', 'Write the freed holds notice']
      ]
    },
    {
      title: 'Gate',
      text: 'Written rules and a small classifier decide whether the issue may be worked on, needs a person or is refused. The classifier never overrules a rule, and an issue the gate could not answer on is not started. An update is put to it as well, with the issue as it reads now. An allow of the classifier is reused for a while by a later execution that would put the very same question to it, under the same policy, once the rules have allowed the issue again. A hold the classifier asked for is released once by a person with a label in Linear, on the same question under the same policy, and the rules still run.',
      rows: [
        ['Ask the gate?', 'Compose the gate', 'Anthropic classifier?', 'Ask the classifier with the Anthropic key', 'Combine the gate', 'Assess the gate', 'Gate away in a live run?', 'Go on?'],
        [null, null, null, 'Ask the classifier with the Fireworks key', null, null, 'Read earlier tries', 'Count the tries'],
        [null, 'Reuse possible?', 'Check the rules', 'Weigh the earlier answer', 'Reuse the answer?', null, null, null],
        [null, null, 'Release possible?', 'Read the release', 'Weigh the release', 'Take the release?', null, null]
      ]
    }
  ],
  [
    {
      title: 'Write',
      text: 'Makes a workspace and starts one run of a planner, a writer or a writer who settles a merge, in a container that reaches its model through a proxy and nothing else. In a live run a writer from agreed tests gets the default branch merged in first, and a merge in conflict ends its attempt. A later attempt starts again from the agreed tests in the same way, and its writer is told what ended the attempts before it. The agent never holds a key, never pushes and does not judge its own work. A replay of the review stage starts no writer: the runner applies a stored change at the commit it was first made on and inspects it as a writer\'s, and it goes on to the checks and the review.',
      rows: [
        ['Live run?', 'Mark in progress', 'Create workspace', 'Prepare run', 'Workspace ready?', 'Anthropic model?', 'Start writer with the Anthropic key', 'Note the run', 'Wait for the writer', 'Get run', 'Run finished?', 'Assess run', 'Run usable?', 'Planning?'],
        [null, 'Check the mark', 'Marked?', 'Scan the earlier notes', null, null, 'Start writer with the Fireworks key'],
        [null, null, 'Review handed over?', null, null, 'Prepared change?', 'Apply the prepared change']
      ]
    },
    {
      title: 'Plan',
      text: 'A planner\'s output is validated, its tests are checked and then frozen under a tag that no writer can move. A plan that does not validate goes no further. The router chooses no model: in shadow mode its answer is only recorded, in the lane Route.',
      rows: [
        ['Validate the plan', 'Get the tests', 'Check the plan', 'Plan valid?', 'Tag the tests', 'Check the tag'],
        ['Recheck the tests?', 'Check the tests', 'Assess the tests', 'Tests fit?', 'Tests for a plan?']
      ]
    }
  ],
  [
    {
      title: 'Update',
      text: 'Brings the branch of an open pull request up to date with the default branch, in a live run only. It starts after the gate. A merge without a conflict is checked and pushed with no model asked beyond the gate. A conflict is settled by one writer under a hold of its own, then checked, reviewed against the issue as the gate read it and pushed. Nothing of the pull request\'s own text is given to a model. The push only moves the branch forward, and the repository\'s CI is awaited after it. No second pull request is opened, and its title and description stay as they are.',
      rows: [
        ['Bring up to date?', 'Merged?', null, null, null, null, 'Verify the update', 'Assess the update', 'Update verified?', 'Review the update?', 'Push the update', 'Check the update push', 'Update pushed?'],
        [null, 'In conflict?', 'Plan the settling spend', 'Reserve the settling budget', 'Assess the settling budget', 'Settling budget held?'],
        ['Settling a merge?', 'Read the settled workspace', 'Check the settling', 'Settled?', null, null, null, null, null, 'An update?', 'Review passed?']
      ]
    }
  ],
  [
    {
      title: 'Checks',
      text: 'Lint, the type check, the build and the tests run on the change outside the writer\'s container, and its texts are scanned for a model\'s name. The end of what a check that did not pass printed is made plain, scanned with the texts and kept for the Run log without the lines the scan flags. In a live run the branch is then pushed by the runner and the repository\'s CI is awaited. A change that fails ends here.',
      rows: [
        ['Verify change', 'Read the check output', 'Scan texts', 'Assess checks', 'Checks passed?', 'Publish the change?'],
        ['Push branch', 'Check push', 'Pushed?', 'Wait for CI', 'Get check runs', 'Read CI', 'CI finished?', 'CI of an update?']
      ]
    },
    {
      title: 'Review',
      text: 'An agent reads the change against the issue and the plan, with tools that read and no shell, on a copy of the repository at the change\'s head. A live write is reviewed in an execution of its own after CI, and a settled update before it is pushed, each taken up from a row that hands it over. A replay is reviewed in the same execution. A settled update is read as all that its pull request adds to the default branch. What it reads is scanned first, so that it cannot learn which model wrote the change, and its verdict is validated during the run and again before it counts. The reviewer never edits the change.',
      rows: [
        ['Review in an execution of its own?', 'Hand over the review'],
        ['Get the change for review', 'Read the plan', 'Compose the review', 'Start the review?', 'Start the reviewer', 'Note the review run', 'Review started?', 'Wait for the reviewer', 'Get the review run', 'Review finished?', 'Validate the verdict', 'Scan the verdict', 'Assess the review', 'Open a pull request?']
      ]
    },
    {
      title: 'Pull request',
      text: 'Opens the pull request as the GitHub App, in a live run only. Nothing here merges. A person merges it, or the look merges it once the owners of every file it changes have approved its head.',
      rows: [['Compose pull request', 'Open pull request', 'Check the pull request head', 'Head moved?', 'Make the pull request a draft', 'Made a draft?', 'Say why it closes', 'Close the pull request']]
    }
  ],
  [
    {
      title: 'Log and the way back',
      text: 'Every path ends here. The record is built, the budget is settled, the issue is told in a live run, the row is written to the Run log, the workspace is removed and the run slot is given back. A failed check or a review that fails the change sends the issue back to Todo with its label while its attempts are under the cap. An update, and an attempt that sends its issue round, writes its row before it tells the issue, and says nothing when the row was not taken. A replay writes its result to its set and says nothing on the issue. A row whose cause is a fault of the loop itself, that left a reservation open or that ended two failed checks alike writes a notice once it is in the Run log, for a person to file. A failed check, a review, the gate and the budget are no fault of the loop. The points a writer found outside its issue stay in the row, and nothing here reads them again.',
      rows: [
        ['Build the record', 'Close the budget', 'Anything to settle?', null, 'Read the settles', 'Row first?', 'Report to Linear?', null, 'Run log row', 'Write run log', 'Check the row', 'Report after the row?', null, 'Remove workspace', 'Check the report', 'From a replay set?', 'Replay result', 'Write the result', 'Score the result'],
        [null, null, null, 'Settle the budget', null, null, null, 'Report on the issue', null, null, null, null, 'Report after the row', 'Give back the slot', 'Fault in the loop?', 'Note the fault', 'Write the fault notice']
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
      jsCode: `// text.js: cut
const row = $input.first().json;
const config = JSON.parse(row.value);
// Which trigger started this execution decides whether it is a replay, and where its request is read from.
// text.js: ran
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
  const reason = cut(String((f.reason !== undefined ? f.reason : f['Reason']) || '').replace(/[\\u0000-\\u001f\\u007f\\s]+/g, ' ').trim(), 400);
  stop_form = { stop: action !== 'Start the loop', reason: reason === '' ? 'Stopped from the canvas, no reason given.' : 'Stopped from the canvas: ' + reason };
}
let replay = null;
if (from) {
  const b = from.b;
  replay = { issue_key: String(b.issue_key || ''), model: String(b.model || ''), effort: String(b.effort || ''), cost_cap_usd: Number(b.cost_cap_usd) || 0, stage: String(b.stage || 'write'), set: from.set, expect: from.set ? String(b.expect || '') : '',
    change: String(b.change || ''), start_sha: String(b.start_sha || '') };
  if (!/^[A-Z]{1,10}-[0-9]{1,6}$/.test(replay.issue_key)) throw new Error('a replay needs issue_key');
  if (!Object.prototype.hasOwnProperty.call(config.models, replay.model)) throw new Error('a replay needs a configured model');
  if (replay.effort !== '' && !['low', 'medium', 'high', 'xhigh', 'max'].includes(replay.effort)) throw new Error('a replay needs a known effort');
  if (!['write', 'gate', 'review'].includes(replay.stage)) throw new Error('a replay is of the stage write, gate or review');
  // A replay of the review stage applies a prepared change in place of a writer's run, at the commit it was first made on
  // (D-157). Its model is the one whose pseudonym the change's commit carries, and no model of it is asked. Only it names one.
  if (replay.stage === 'review' && !/^[a-z][a-z0-9-]{0,39}$/.test(replay.change)) throw new Error('a replay of the review stage needs the name of a prepared change');
  if (replay.stage === 'review' && !/^[0-9a-f]{40}$/.test(replay.start_sha)) throw new Error('a replay of the review stage needs the commit it starts from');
  if (replay.stage !== 'review' && (replay.change !== '' || replay.start_sha !== '')) throw new Error('only a replay of the review stage names a prepared change');
}
const one = 'query One($id: String!) { issue(id: $id) { id identifier number title description url updatedAt team { id } labels { nodes { id name } } } }';
// The labels that say what became of an issue the loop took (D-142). They are found by name, and one that does not exist in
// Linear is simply not put on. The gate and a takeover never see them.
const outcome_labels = { held: 'Held for a person', closed: 'Closed unmerged', failed: 'Failed' };
// The issues In Progress are read more than there can be leases that claim an issue, 16 run slots and 16 claims of a
// hand-back at most, so that one that nothing claims is always among them (D-152, D-154).
const query = 'query Ready($team: ID!, $label: ID!, $inProgress: ID!, $outcomeNames: [String!]) {'
  + ' ready: issues(first: 50, filter: { team: { id: { eq: $team } }, labels: { id: { eq: $label } }, state: { type: { in: ["backlog", "unstarted"] } } }) {'
  + ' nodes { id identifier number title description url updatedAt labels { nodes { id name } } inverseRelations(first: 50) { nodes { type issue { identifier state { type } } } } } }'
  + ' busy: issues(first: 40, filter: { team: { id: { eq: $team } }, labels: { id: { eq: $label } }, state: { id: { eq: $inProgress } } }) { nodes { id identifier number title description url updatedAt team { id } labels { nodes { id name } } } }'
  + ' outcome: issueLabels(first: 50, filter: { name: { in: $outcomeNames } }) { nodes { id name team { id } } } }';
return [{ json: {
  config,
  config_sha: row.inputs_sha256,
  started_at: new Date().toISOString(),
  stop_form,
  replay,
  outcome_labels,
  find_ready: replay
    ? { query: one, variables: { id: replay.issue_key } }
    : { query, variables: { team: config.linear.team_id, label: config.linear.label_ready, inProgress: config.linear.states['In Progress'], outcomeNames: Object.values(outcome_labels) } },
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
      jsCode: `// text.js: cut
// The loop is called stopped or started only on the control service's word.
const asked = $('Parse configuration').first().json.stop_form;
const a = $input.first().json || {};
const b = a.body && typeof a.body === 'object' ? a.body : {};
const answered = a.statusCode === 200 && typeof b.stopped === 'boolean';
// A stop the service holds in memory and could not write to disk: stopped now, and started again by a restart.
const unwritten = asked.stop && a.statusCode === 500 && b.stopped === true;
const kept = typeof b.reason === 'string' ? cut(b.reason.replace(/[\\u0000-\\u001f\\u007f\\s]+/g, ' ').trim(), 500) : '';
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
// The loop's open pull requests (D-063). Each execution of a live run asks GitHub, before it takes an issue, which of
// them no longer merge with the default branch, and hands at most one of their issues back to the queue, where it is
// taken first and brought up to date. The look also counts them against merge.open_pull_requests. A replay skips it.
const lookAtOpenPullRequests = ifElse({
  version: 2.2,
  config: {
    name: 'Look at open pull requests?', position: at('Look at open pull requests?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Parse configuration").first().json.replay === null }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The list holds no answer to whether a pull request merges. That takes a request for each one.
const listOpenPullRequests = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'List open pull requests',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('List open pull requests'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('https://api.github.com/repos/{{ $("Parse configuration").first().json.config.target.repository }}/pulls?state=open&base={{ encodeURIComponent($("Parse configuration").first().json.config.target.default_branch) }}&sort=created&direction=asc&per_page=100'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendHeaders: true,
      specifyHeaders: 'keypair',
      headerParameters: { parameters: [{ name: 'Accept', value: 'application/vnd.github+json' }, { name: 'X-GitHub-Api-Version', value: '2022-11-28' }] },
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

// The rows of the loop's attempts at writing. A pull request is the loop's only when one of them opened it, so a pull
// request another app opens on a branch of the same shape is never taken for the loop's. The outcome does not matter:
// a write whose review failed opens its pull request as a draft and ends as failed, and that draft is the loop's too.
const readTheOpenedPullRequests = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the opened pull requests', position: at('Read the opened pull requests'),
    alwaysOutputData: true,
    executeOnce: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: { conditions: [
        { keyName: 'source', condition: 'eq', keyValue: 'loop' },
        { keyName: 'stage', condition: 'eq', keyValue: 'write' }
      ] },
      returnAll: true
    }
  }
});

const readTheOpenPullRequests = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Read the open pull requests', position: at('Read the open pull requests'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const config = $('Parse configuration').first().json.config;
// A stored configuration from before the merge section stops here, before anything is asked or changed.
const m = config.merge;
if (!m || typeof m.open_pull_requests !== 'number' || !m.author || !Array.isArray(m.append_only) || !Array.isArray(m.closed)) throw new Error('the configuration has no merge section');
if (typeof config.target.app_login !== 'string' || config.target.app_login === '') throw new Error('the configuration has no target.app_login');
const res = $('List open pull requests').first().json;
const listed = res.statusCode === 200 && Array.isArray(res.body);
if (!listed) return [{ json: { none: true, known: false, detail: 'GitHub did not list the open pull requests: status ' + res.statusCode, all: [], count: null } }];
// Without the rows nothing can be told for the loop's, and nothing is known.
const rowItems = $input.all().map((i) => i.json || {});
if (rowItems.some((r) => r.error !== undefined)) return [{ json: { none: true, known: false, detail: 'the Run log could not be read', all: [], count: null } }];
// A row that holds the number of a pull request opened it, whatever became of the attempt afterwards.
const opened = rowItems.filter((r) => r.source === 'loop' && r.stage === 'write' && r.pr_number !== null && r.pr_number !== undefined && r.pr_number !== '' && Number(r.pr_number) > 0);
const esc = (t) => String(t).replace(/[.*+?^$(){}|[\\]\\\\]/g, '\\\\$&');
const pattern = new RegExp('^' + esc(config.target.branch_prefix + config.linear.team_key) + '-([0-9]{1,6})(?:-|$)');
const repo = String(config.target.repository).toLowerCase();
const app = config.target.app_login.toLowerCase();
const all = [];
for (const p of res.body) {
  if (!p || typeof p !== 'object' || p.state !== 'open' || !p.head || !p.base || !p.user) continue;
  if (!p.head.repo || String(p.head.repo.full_name || '').toLowerCase() !== repo || p.base.ref !== config.target.default_branch) continue;
  // Opened by the loop's own GitHub App, from a branch the loop names after an issue of its team.
  if (String(p.user.login || '').toLowerCase() !== app || typeof p.head.ref !== 'string' || !Number.isSafeInteger(p.number) || p.number < 1) continue;
  const hit = pattern.exec(p.head.ref);
  if (!hit) continue;
  const key = config.linear.team_key + '-' + Number(hit[1]);
  // And the Run log holds the attempt that opened it: this number, from this branch, for this issue.
  if (!opened.some((r) => Number(r.pr_number) === p.number && r.branch === p.head.ref && r.issue_key === key)) continue;
  // Nothing of the pull request's own text is kept. Anyone who may write to the repository can change it.
  all.push({
    key,
    number: p.number,
    // Built from the configured repository and the number. GitHub's html_url is a field of its answer and is not taken.
    url: 'https://github.com/' + config.target.repository + '/pull/' + p.number,
    head_ref: p.head.ref,
    head_sha: String(p.head.sha || ''),
    draft: p.draft === true,
  });
}
// GitHub gives one page of at most 100, opened by anyone, so a full page may have more of the loop's behind it. The
// count of the loop's is then not known, and with a limit set that counts as being at it. Those seen are still looked at.
const count = all.length;
const countKnown = res.body.length < 100;
// A draft is left for a person and is never handed back. The others are looked at, the oldest first, at most 50 in one execution.
const looked = all.filter((p) => !p.draft).slice(0, 50);
// One query for the issues of all of them, by their numbers in the team. An issue that no longer exists is simply not in the answer.
// The labels come with the state, since an issue In Progress waits on its pull request only without the ready label.
const numbers = [...new Set(looked.map((p) => Number(p.key.split('-')[1])))];
const issuesQuery = {
  query: 'query Theirs($team: ID!, $numbers: [Float!]) { issues(first: 100, filter: { team: { id: { eq: $team } }, number: { in: $numbers } }) { nodes { id identifier state { id type } labels(first: 100) { nodes { id } pageInfo { hasNextPage } } } } }',
  variables: { team: config.linear.team_id, numbers },
};
const common = { known: true, all, count, count_known: countKnown, issues_query: issuesQuery };
if (looked.length === 0) return [{ json: { none: true, ...common } }];
return looked.map((p) => ({ json: { none: false, ...common, pr: p } }));`
    }
  }
});

const anyToLookAt = ifElse({
  version: 2.2,
  config: {
    name: 'Any to look at?', position: at('Any to look at?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.none !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// One request for each pull request. GitHub works out whether it merges when it is asked, and says null until it knows.
const getEachPullRequest = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Get each pull request',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('Get each pull request'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('https://api.github.com/repos/{{ $("Parse configuration").first().json.config.target.repository }}/pulls/{{ $json.pr.number }}'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendHeaders: true,
      specifyHeaders: 'keypair',
      headerParameters: { parameters: [{ name: 'Accept', value: 'application/vnd.github+json' }, { name: 'X-GitHub-Api-Version', value: '2022-11-28' }] },
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const getTheDefaultBranchHead = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Get the default branch head',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('Get the default branch head'),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'GET',
      url: expr('https://api.github.com/repos/{{ $("Parse configuration").first().json.config.target.repository }}/git/ref/heads/{{ $("Parse configuration").first().json.config.target.default_branch }}'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendHeaders: true,
      specifyHeaders: 'keypair',
      headerParameters: { parameters: [{ name: 'Accept', value: 'application/vnd.github+json' }, { name: 'X-GitHub-Api-Version', value: '2022-11-28' }] },
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const findTheirIssues = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Find their issues',
    credentials: { linearApi: newCredential('Linear account') }, position: at('Find their issues'),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Read the open pull requests").first().json.issues_query) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

// The Run log is where a hand-back and every update are recorded, each with the two heads it was for. A table that
// cannot be read hands nothing back, since a hand-back made twice tells the issue twice.
const readEarlierUpdates = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read earlier updates', position: at('Read earlier updates'),
    alwaysOutputData: true,
    executeOnce: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'stage', condition: 'eq', keyValue: 'update' }] },
      returnAll: true
    }
  }
});

// The notices of hand-backs that stopped, so that a stop whose row was never written is noticed once and no more.
const readTheStopNotices = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the stop notices', position: at('Read the stop notices'),
    alwaysOutputData: true,
    executeOnce: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'event', condition: 'eq', keyValue: 'hand_back_stopped' }] },
      returnAll: true
    }
  }
});

const chooseAHandBack = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Choose a hand-back', position: at('Choose a hand-back'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
const base = $('Parse configuration').first().json;
const config = base.config;
const read = $('Read the open pull requests').first().json;
const limit = config.merge.open_pull_requests;
const sha = (v) => typeof v === 'string' && new RegExp('^[0-9a-f]{40}([0-9a-f]{24})?$').test(v);
// Without the list nothing is known: no issue is handed back, and no new issue is taken while a limit is set. A count
// that is not known, from a full page, is at the limit too.
const atLimit = limit > 0 && (read.known !== true || read.count_known !== true || read.count >= limit);
let defaultSha = '';
let hand = null;
let stopped = null;
const notKnown = [];
// The pull requests a person's request for changes sent back (D-156). One of them is never handed back to be brought up to
// date, and its issue is written again from its agreed tests. Without these rows nothing is handed back, and Choose the
// issue takes no issue that has an open pull request.
const reviewItems = ran('Read the review rows') ? $('Read the review rows').all().map((i) => i.json || {}) : null;
const reviewRowsRead = reviewItems !== null && !reviewItems.some((r) => r.error !== undefined);
const sentBack = new Set((reviewRowsRead ? reviewItems : []).filter((r) => r.source === 'loop' && r.stage === 'person_review' && r.outcome === 'sending_back')
  .map((r) => r.issue_key + '#' + Number(r.pr_number)));
const wasSentBack = (p) => sentBack.has(p.key + '#' + Number(p.number));
if (read.known === true && read.none !== true && ran('Get each pull request') && reviewRowsRead) {
  const looked = $('Read the open pull requests').all().map((i) => i.json.pr);
  const details = $('Get each pull request').all().map((i) => i.json);
  const ref = ran('Get the default branch head') ? $('Get the default branch head').first().json : {};
  defaultSha = ref.statusCode === 200 && ref.body && ref.body.object && sha(ref.body.object.sha) ? ref.body.object.sha : '';
  const linear = ran('Find their issues') ? $('Find their issues').first().json : {};
  const issues = linear && linear.data && linear.data.issues && Array.isArray(linear.data.issues.nodes) ? linear.data.issues.nodes : null;
  const rowItems = ran('Read earlier updates') ? $('Read earlier updates').all().map((i) => i.json || {}) : null;
  const rowsRead = rowItems !== null && !rowItems.some((r) => r.error !== undefined);
  const rows = rowsRead ? rowItems.filter((r) => r.stage === 'update') : [];
  const forPair = (r, number, head) => Number(r.pr_number) === number && r.base_sha === head && r.merge_default_sha === defaultSha;
  // A hand-back is written in two rows: the first before Linear is asked, with the parts it asks for, and the second with
  // what Linear did. Every other row of the stage is an update, and after one nothing is handed back for the same two heads.
  const isBack = (r) => r.outcome === 'handing_back' || r.outcome === 'handed_back' || (typeof r.cause === 'string' && r.cause.startsWith('hand_back_'));
  const updated = (number, head) => rows.some((r) => !isBack(r) && forPair(r, number, head));
  // After an update that failed, a person has to act. Nothing is handed back while the pull request's head is the one that
  // update saw, however far the default branch moves. A person who puts the issue back in Todo with the label needs no
  // hand-back. A gate or a ledger that gave no answer, and a budget that refused before the gate, left the issue ready and
  // said nothing, and they are not such a failure.
  const leftReady = (r) => !r.workspace_id && typeof r.cause === 'string' && (r.cause === 'gate_unavailable' || r.cause.startsWith('budget_'));
  const failed = (r) => (r.outcome === 'failed' || String(r.outcome).startsWith('gate_')) && !leftReady(r);
  const failedOn = (number, head) => rows.some((r) => !isBack(r) && failed(r) && Number(r.pr_number) === number && r.base_sha === head);
  const PARTS = ['comment', 'label', 'todo'];
  const MOST_TRIES = 3;
  const partsOf = (r) => { try { const v = JSON.parse(String(r.hand_back_parts || '')); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; } };
  // A notice of a stop names the pull request and the two heads. A table that cannot be read is not known, and nothing is
  // noticed from it now.
  const noticeItems = ran('Read the stop notices') ? $('Read the stop notices').all().map((i) => i.json || {}) : null;
  const noticesRead = noticeItems !== null && !noticeItems.some((r) => r.error !== undefined);
  const noticed = (url, head) => noticeItems.some((r) => typeof r.text === 'string' && r.text.includes('Its pull request ' + url + ' no longer merges ')
    && r.text.includes(head.slice(0, 12) + ' at the head of the branch and ' + defaultSha.slice(0, 12) + ' at the head of the default branch.'));
  const list = (v) => (Array.isArray(v) ? v.filter((x) => PARTS.includes(x)) : []);
  // The label and the move to Todo go in one request. The comment goes in a request of its own.
  const DECLARE = { label: '$label: String!', todo: '$state: String!' };
  const FIELD = {
    label: 'issueAddLabel(id: $id, labelId: $label) { success }',
    todo: 'issueUpdate(id: $id, input: { stateId: $state }) { success }',
  };
  for (let i = 0; i < looked.length && hand === null && stopped === null; i++) {
    const p = looked[i];
    const d = details[i] && typeof details[i] === 'object' ? details[i] : {};
    const b = d.statusCode === 200 && d.body && typeof d.body === 'object' ? d.body : null;
    if (!b || b.number !== p.number || b.state !== 'open') { notKnown.push(p.number); continue; }
    if (wasSentBack(p)) continue;
    // null is GitHub's way of saying it has not worked it out yet. It is asked again by the next execution.
    if (b.mergeable === null || b.mergeable === undefined) { notKnown.push(p.number); continue; }
    if (b.mergeable !== false) continue;
    const head = b.head && sha(b.head.sha) ? b.head.sha : '';
    if (!head || !defaultSha || !rowsRead || !issues || updated(p.number, head) || failedOn(p.number, head)) continue;
    const backs = rows.filter((r) => isBack(r) && forPair(r, p.number, head));
    if (backs.some((r) => r.outcome === 'handed_back' || r.cause === 'hand_back_stopped')) continue;
    // A hand-back that Linear took only in part is tried again for the parts not done, three tries at most for two heads.
    const firsts = backs.filter((r) => r.outcome === 'handing_back');
    const seconds = backs.filter((r) => r.outcome !== 'handing_back');
    const done = PARTS.filter((part) => seconds.some((r) => list(partsOf(r).done).includes(part)));
    // The comment is made at most once for two heads. It may be on the issue when a try that meant to send it has no second
    // row, or sent it and got no answer the loop could read, and then it is not asked for again. It is asked again only when
    // Linear said it was not made, or when it was never sent. A second row without a list of what was sent is read as
    // having sent all it asked for.
    const commentMaybe = firsts.some((f) => {
      if (!list(partsOf(f).asked).includes('comment')) return false;
      const s = seconds.find((x) => String(x.execution_id) === String(f.execution_id));
      if (!s) return true;
      const ps = partsOf(s);
      const sent = Array.isArray(ps.sent) ? list(ps.sent) : list(ps.asked);
      return sent.includes('comment') && !list(ps.refused).includes('comment');
    });
    // The tries are used up and no row says the stop was recorded: the last try ended before its notice, or before the row
    // after it. Its notice is written now, unless the table has it already, with a row that records the stop.
    if (firsts.length >= MOST_TRIES) {
      if (noticesRead && !noticed(p.url, head)) {
        stopped = {
          key: p.key,
          number: p.number,
          url: p.url,
          head_sha: head,
          default_sha: defaultSha,
          attempt: firsts.length,
          done_before: done,
          comment_maybe_before: commentMaybe,
          row: {
            started_at: base.started_at,
            finished_at: new Date().toISOString(),
            source: 'loop',
            issue_key: p.key,
            stage: 'update',
            attempt: firsts.length,
            outcome: 'failed',
            cause: 'hand_back_stopped',
            detail: 'the last of ' + firsts.length + ' tries ended before what Linear did was written down, so a later look wrote its notice',
            hand_back_parts: JSON.stringify({ asked: [], sent: [], done, refused: [] }),
            branch: p.head_ref,
            base_sha: head,
            pr_number: p.number,
            pr_url: p.url,
            merge_default_sha: defaultSha,
            config_sha: base.config_sha,
            execution_id: String($execution.id),
          },
        };
      }
      continue;
    }
    const move = ['label', 'todo'].filter((part) => !done.includes(part));
    const commentWanted = !done.includes('comment') && !commentMaybe;
    const asked = PARTS.filter((part) => move.includes(part) || (part === 'comment' && commentWanted));
    if (asked.length === 0) continue;
    const issue = issues.find((x) => x && x.identifier === p.key);
    // Only an issue that waits on its pull request goes back, or one this hand-back moved to Todo already. One a person has
    // moved is left where it is. The loop sets In Review when it opens a pull request, and Linear's GitHub integration then
    // moves the issue to In Progress by itself (D-036), so an issue In Progress without the ready label waits as well. With
    // the label it is an attempt or an update under way, unless this hand-back put the label on and its move to Todo is not
    // done yet. Labels that cannot be read in full leave an issue In Progress not known, and it is looked at next time.
    const states = config.linear.states;
    const state = issue && issue.identifier === p.key && issue.state ? issue.state.id : '';
    const inProgress = state !== '' && state === states['In Progress'];
    const lb = issue && issue.labels && typeof issue.labels === 'object' ? issue.labels : null;
    const labelsRead = lb !== null && Array.isArray(lb.nodes) && lb.nodes.every((l) => l && typeof l.id === 'string') && !!lb.pageInfo && lb.pageInfo.hasNextPage === false;
    if (inProgress && !labelsRead) { notKnown.push(p.number); continue; }
    const ready = labelsRead && lb.nodes.some((l) => l.id === config.linear.label_ready);
    const waits = state !== '' && (state === states['In Review']
      || (inProgress && !ready)
      || (inProgress && firsts.length > 0 && done.includes('label') && !done.includes('todo'))
      || (firsts.length > 0 && done.includes('todo') && state === states['Todo']));
    if (!waits) continue;
    const tick = String.fromCharCode(96);
    const values = { label: ['label', config.linear.label_ready], todo: ['state', states['Todo']] };
    hand = {
      key: p.key,
      number: p.number,
      url: p.url,
      branch: p.head_ref,
      head_sha: head,
      default_sha: defaultSha,
      attempt: firsts.length + 1,
      asked,
      done_before: done,
      comment_maybe_before: commentMaybe,
      // The parts of the move not done yet, and only their variables, since Linear refuses a variable that is not used.
      move: move.length === 0 ? null : {
        query: 'mutation HandBack($id: String!, ' + move.map((part) => DECLARE[part]).join(', ') + ') { ' + move.map((part) => FIELD[part]).join(' ') + ' }',
        variables: Object.fromEntries([['id', issue.id]].concat(move.map((part) => values[part]))),
      },
      // The comment says the issue is back in Todo and marked as ready. It is sent only once Linear has confirmed both.
      comment: !commentWanted ? null : {
        query: 'mutation HandBackComment($id: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } }',
        variables: { id: issue.id, body: 'The pull request ' + p.url + ' no longer merges with the default branch ' + tick + config.target.default_branch + tick + '. The issue is back in Todo and marked as ready, in the queue to have the branch brought up to date.' },
      },
    };
  }
}
return [{ json: {
  known: read.known === true,
  detail: read.detail || '',
  count: read.count,
  count_known: read.known === true && read.count_known === true,
  limit,
  at_limit: atLimit,
  default_sha: defaultSha,
  // Every open pull request of the loop, drafts included, by the key of its issue, and whether a request for changes sent
  // it back.
  pull_requests: read.known === true ? read.all.map((p) => ({ ...p, default_sha: defaultSha, sent_back: wasSentBack(p) })) : [],
  review_rows_known: read.known === true && (read.none === true || reviewRowsRead),
  not_known: notKnown,
  hand_back: hand,
  stopped,
  // The claim of the issue in the control service, taken before anything of a hand-back or of a stop is written (D-154).
  // It holds no run slot, and its holder is the one this execution takes its slot under, as Ask for a slot makes it, so
  // that When the loop fails gives it back by the execution's number.
  claim: hand === null && stopped === null ? null : {
    holder: 'e' + $execution.id + '-' + String(base.started_at).replace(/[^0-9T]/g, '').slice(0, 15),
    issue_key: (hand || stopped).key,
    stage: 'hand_back',
    source: 'loop',
  },
} }];`
    }
  }
});

// A hand-back claims its issue in the control service before it writes anything (D-154, GitHub issue 181). The look read
// the Run log before it chose, so two executions that look together could both hand the same pull request back. The claim
// is one step in the control service, and the issue's rows are read again once it is held, so that a look that chose from a
// reading another hand-back has since changed stands down. The claim holds no run slot, so a hand-back is never held up by
// the runs that hold the slots.
const claimAHandBack = ifElse({
  version: 2.2,
  config: {
    name: 'Claim a hand-back?', position: at('Claim a hand-back?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.claim !== null }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const claimTheHandBack = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Claim the hand-back', position: at('Claim the hand-back'),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: expr('{{ $("Parse configuration").first().json.config.control.url }}/slots/take'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.claim) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});

// Every row of the issue as it is once the claim is held. A row of an update, or of a person's review (D-156), that the look
// did not read was written by another execution since, which holds or held the claim before this one.
const readTheHandBackRows = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the hand-back rows', position: at('Read the hand-back rows'),
    alwaysOutputData: true,
    executeOnce: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: { conditions: [
        { keyName: 'issue_key', condition: 'eq', keyValue: expr('{{ $("Choose a hand-back").first().json.claim.issue_key }}') }
      ] },
      returnAll: true
    }
  }
});

// The notices of stopped hand-backs as they are once the claim is held. A look that notices a stop writes the notice and
// then its row, so a notice whose row the Run log refused is in this table and not in the rows read above.
const readTheStopNoticesAgain = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the stop notices again', position: at('Read the stop notices again'),
    alwaysOutputData: true,
    executeOnce: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'event', condition: 'eq', keyValue: 'hand_back_stopped' }] },
      returnAll: true
    }
  }
});

const checkTheClaim = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the claim', position: at('Check the claim'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// The hand-back goes on only when the control service took this claim, for this holder and issue, and the issue has no row
// of the stage update, or of a person's review, that the look did not read. Any other answer, none included, writes nothing of the hand-back: another
// execution holds the issue, or handed it back since the look, and the next look decides again. A stop the look noticed
// stands down as well on a notice of its pull request that the look did not read, written by a look whose row was refused.
const look = $('Choose a hand-back').first().json;
const c = look.claim;
const a = ran('Claim the hand-back') ? ($('Claim the hand-back').first().json || {}) : {};
const b = a.body && typeof a.body === 'object' ? a.body : {};
const taken = a.statusCode === 200 && b.taken === true && b.holder === c.holder && b.issue_key === c.issue_key && b.stage === c.stage && b.source === c.source;
const updatesBefore = ran('Read earlier updates') ? $('Read earlier updates').all().map((i) => i.json || {}) : null;
const reviewsBefore = ran('Read the review rows') ? $('Read the review rows').all().map((i) => i.json || {}) : null;
const before = updatesBefore === null || reviewsBefore === null ? null : updatesBefore.concat(reviewsBefore);
const now = ran('Read the hand-back rows') ? $('Read the hand-back rows').all().map((i) => i.json || {}) : [{ error: 'not read' }];
const read = before !== null && !before.some((r) => r.error !== undefined) && !now.some((r) => r.error !== undefined);
const seen = new Set((before || []).map((r) => String(r.id)));
const since = read ? now.filter((r) => r.id !== undefined && r.id !== null && r.issue_key === c.issue_key && (r.stage === 'update' || r.stage === 'person_review') && !seen.has(String(r.id))) : [];
let noticed = 0;
let noticesRead = true;
if (look.stopped) {
  const earlier = ran('Read the stop notices') ? $('Read the stop notices').all().map((i) => i.json || {}) : null;
  const again = $input.all().map((i) => i.json || {});
  noticesRead = earlier !== null && !earlier.some((r) => r.error !== undefined) && !again.some((r) => r.error !== undefined);
  const known = new Set((earlier || []).map((r) => String(r.id)));
  const marker = 'Its pull request ' + look.stopped.url + ' no longer merges ';
  noticed = noticesRead ? again.filter((r) => r.id !== undefined && r.id !== null && !known.has(String(r.id)) && typeof r.text === 'string' && r.text.includes(marker)).length : 0;
}
const detail = !taken ? 'not claimed: ' + (typeof a.statusCode === 'number' ? 'status ' + a.statusCode + (typeof b.code === 'string' ? ' ' + b.code : '') : 'no answer')
  : (!read ? 'the Run log could not be read again' : (since.length > 0 ? 'the Run log has ' + since.length + ' row(s) of the issue written since the look'
    : (!noticesRead ? 'the notices could not be read again' : (noticed > 0 ? 'a notice of the stop was written since the look' : ''))));
return [{ json: { ...look, claim_held: detail === '', claim_detail: detail } }];`
    }
  }
});

const claimed = ifElse({
  version: 2.2,
  config: {
    name: 'Claimed?', position: at('Claimed?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.claim_held === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The claim is given back by its holder, before an issue is chosen, so that this execution may take a slot under the same
// holder, for the issue it handed back among others. A release of a claim that is not held answers released false and
// changes nothing, so a look that may not hold it gives it back as well. A release that fails leaves the claim to its lease,
// and a take under the same holder is then refused, which ends this execution without a row. An execution that ends before
// it asks for a slot leaves the claim to its lease, which frees it 70 minutes after it was taken.
const claimReleaseOf = (name) => node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name, position: at(name),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: expr('{{ $("Parse configuration").first().json.config.control.url }}/slots/release'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ holder: $("Choose a hand-back").first().json.claim.holder }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});
// After a look that did not get the claim, or found the issue's rows changed. It writes nothing and goes on.
const giveBackTheClaimQuietly = claimReleaseOf('Give back the claim quietly');
// After the second row of a hand-back, or of a stop, is in the Run log.
const giveBackTheClaim = claimReleaseOf('Give back the claim');

const handBack = ifElse({
  version: 2.2,
  config: {
    name: 'Hand back?', position: at('Hand back?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.hand_back !== null }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const handBackTheIssue = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Hand back the issue',
    credentials: { linearApi: newCredential('Linear account') }, position: at('Hand back the issue'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.hand_back.move) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

// The first row of a hand-back, written before anything is changed in Linear. The next execution reads it and does not
// hand the pull request back again for these two heads, whatever Linear does with this one.
const noteTheHandBack = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note the hand-back', position: at('Note the hand-back'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const base = $('Parse configuration').first().json;
const h = $('Choose a hand-back').first().json.hand_back;
return [{ json: {
  started_at: base.started_at,
  finished_at: new Date().toISOString(),
  source: 'loop',
  issue_key: h.key,
  stage: 'update',
  attempt: h.attempt,
  outcome: 'handing_back',
  cause: '',
  detail: 'GitHub says the pull request no longer merges',
  hand_back_parts: JSON.stringify({ asked: h.asked }),
  branch: h.branch,
  base_sha: h.head_sha,
  pr_number: h.number,
  pr_url: h.url,
  merge_default_sha: h.default_sha,
  config_sha: base.config_sha,
  execution_id: String($execution.id),
} }];`
    }
  }
});

// The row has to be in the Run log before Linear is asked. A row that cannot be written stops the execution, so a Run
// log that takes nothing can never let a hand-back repeat at every tick, and no issue is taken in that execution.
const writeTheHandBack = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the hand-back', position: at('Write the hand-back'),
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

// The table answers an insert with the row it took, under the id it gave it. Without that the row is not taken as written.
const checkTheHandBackRow = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the hand-back row', position: at('Check the hand-back row'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
const written = $input.all().map((i) => i.json || {});
const id = written.length === 1 ? written[0].id : undefined;
if (typeof id !== 'number' || !Number.isFinite(id)) {
  throw new Error('The Run log did not take the row of the hand-back, so nothing was changed in Linear and no issue was taken in this execution. The answer: ' + cut(JSON.stringify(written), 200));
}
return [{ json: { row_id: id, hand_back: $('Choose a hand-back').first().json.hand_back } }];`
    }
  }
});

// A try that has only the comment left asks Linear for nothing else.
const moveAsked = ifElse({
  version: 2.2,
  config: {
    name: 'Move asked?', position: at('Move asked?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Choose a hand-back").first().json.hand_back.move !== null }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The comment states only what Linear has confirmed, so it waits until the label and the move to Todo are both done, in
// this try or an earlier one for the same two heads.
const readTheMove = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Read the move', position: at('Read the move'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
const h = $('Choose a hand-back').first().json.hand_back;
const FIELD = { label: 'issueAddLabel', todo: 'issueUpdate' };
const res = ran('Hand back the issue') ? ($('Hand back the issue').first().json || {}) : null;
const data = res !== null && res.data && typeof res.data === 'object' ? res.data : null;
const confirmed = (part) => h.done_before.includes(part) || (data !== null && !!data[FIELD[part]] && data[FIELD[part]].success === true);
return [{ json: { comment_now: h.comment !== null && confirmed('label') && confirmed('todo') } }];`
    }
  }
});

const commentNow = ifElse({
  version: 2.2,
  config: {
    name: 'Comment now?', position: at('Comment now?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.comment_now === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const commentOnTheHandBack = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Comment on the hand-back',
    credentials: { linearApi: newCredential('Linear account') }, position: at('Comment on the hand-back'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Choose a hand-back").first().json.hand_back.comment) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

// What Linear did, in a second row. The first is never written again.
const noteWhatLinearDid = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note what Linear did', position: at('Note what Linear did'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// text.js: ran
const base = $('Parse configuration').first().json;
const h = $('Choose a hand-back').first().json.hand_back;
const PARTS = ['comment', 'label', 'todo'];
const FIELD = { comment: 'commentCreate', label: 'issueAddLabel', todo: 'issueUpdate' };
const MOST_TRIES = 3;
const answerOf = (name) => (ran(name) ? ($(name).first().json || {}) : null);
const move = answerOf('Hand back the issue');
const said = answerOf('Comment on the hand-back');
const moveParts = h.asked.filter((part) => part !== 'comment');
const sent = PARTS.filter((part) => (part === 'comment' ? said !== null : move !== null && moveParts.includes(part)));
// A part is done when Linear says so, and refused when its answer holds the part and says it was not done. Errors with no
// data at all are a request Linear refused before it ran any of it, such as a credential it did not take, so every part
// of it is refused. Data that is null after errors means it ran and stopped somewhere, and a part that is not in an
// answer, or an answer that cannot be read, is neither done nor refused.
const readOf = (res, parts) => {
  if (res === null) return { done: [], refused: [] };
  const data = res.data && typeof res.data === 'object' ? res.data : null;
  const nothingRan = Array.isArray(res.errors) && res.errors.length > 0 && !('data' in res);
  const yes = (part) => data !== null && !!data[FIELD[part]] && data[FIELD[part]].success === true;
  return { done: parts.filter(yes), refused: parts.filter((part) => nothingRan || (data !== null && FIELD[part] in data && !yes(part))) };
};
const m = readOf(move, moveParts);
const c = readOf(said, said !== null ? ['comment'] : []);
const refused = PARTS.filter((part) => m.refused.includes(part) || c.refused.includes(part));
const done = PARTS.filter((part) => h.done_before.includes(part) || m.done.includes(part) || c.done.includes(part));
// The comment is never asked for twice unless Linear said it was not made, so one sent and not refused counts.
const commentSettled = done.includes('comment') || h.comment_maybe_before === true || (sent.includes('comment') && !refused.includes('comment'));
const complete = done.includes('label') && done.includes('todo') && commentSettled;
const told = (res) => (res.errors ? JSON.stringify(res.errors) : (res.data && typeof res.data === 'object' ? 'not every part was done' : 'no answer'));
const answers = [move !== null ? 'move: ' + told(move) : '', said !== null ? 'comment: ' + told(said) : ''].filter((x) => x !== '').join(' ');
const waiting = h.asked.includes('comment') && !sent.includes('comment') ? ' The comment was not sent, since Linear did not confirm the label and the move to Todo.' : '';
return [{ json: {
  started_at: base.started_at,
  finished_at: new Date().toISOString(),
  source: 'loop',
  issue_key: h.key,
  stage: 'update',
  attempt: h.attempt,
  outcome: complete ? 'handed_back' : 'failed',
  // After the last try the loop stops asking for these two heads, and a person finishes the hand-back.
  cause: complete ? '' : (h.attempt >= MOST_TRIES ? 'hand_back_stopped' : 'hand_back_failed'),
  detail: complete
    ? 'GitHub says the pull request no longer merges' + (done.includes('comment') ? '' : '. Linear did not confirm the comment, which is not asked for twice')
    : cut('linear: ' + (answers || 'nothing asked') + waiting, 300),
  hand_back_parts: JSON.stringify({ asked: h.asked, sent, done, refused }),
  branch: h.branch,
  base_sha: h.head_sha,
  pr_number: h.number,
  pr_url: h.url,
  merge_default_sha: h.default_sha,
  config_sha: base.config_sha,
  execution_id: String($execution.id),
} }];`
    }
  }
});

// A hand-back that stops after its last try reaches a person through a notice, written once for the two heads, since no
// later execution asks again for them. A notice the table does not take stops the execution, so that the notice of a
// failed execution says so instead. The second row is written after it either way the notice went.
const handBackStopped = ifElse({
  version: 2.2,
  config: {
    name: 'Hand-back stopped?', position: at('Hand-back stopped?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.cause === "hand_back_stopped" }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// A stop that the look found with no row and no notice goes through the same nodes, with the row the look made.
const stoppedUnnoticed = ifElse({
  version: 2.2,
  config: {
    name: 'Stopped unnoticed?', position: at('Stopped unnoticed?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.stopped !== null }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const noteTheStoppedHandBack = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note the stopped hand-back', position: at('Note the stopped hand-back'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
const config = $('Parse configuration').first().json.config;
const look = $('Choose a hand-back').first().json;
// After a third try, or a stop the look found with no row: then only what earlier rows hold is known.
const after = ran('Note what Linear did');
const h = after ? look.hand_back : look.stopped;
const parts = after ? JSON.parse($('Note what Linear did').first().json.hand_back_parts) : { done: h.done_before, sent: [], refused: [] };
const tick = String.fromCharCode(96);
const NAME = { label: 'the ready label', todo: 'the move to Todo', comment: 'the comment on the issue' };
const and = (list) => (list.length < 2 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1]);
const done = ['label', 'todo', 'comment'].filter((part) => parts.done.includes(part));
const maybe = after && !done.includes('comment') && (h.comment_maybe_before === true || (parts.sent.includes('comment') && !parts.refused.includes('comment')));
const missing = ['label', 'todo', 'comment'].filter((part) => !done.includes(part) && !(part === 'comment' && maybe));
const text = 'The loop stopped handing back ' + h.key + ' after ' + h.attempt + ' tries. Its pull request ' + h.url + ' no longer merges with the default branch '
  + tick + config.target.default_branch + tick + ', with ' + h.head_sha.slice(0, 12) + ' at the head of the branch and ' + h.default_sha.slice(0, 12) + ' at the head of the default branch. '
  + (done.length > 0 ? 'Linear confirmed ' + and(done.map((part) => NAME[part])) + '.' : 'Linear confirmed none of it' + (after ? ', so nothing of the hand-back may show on the issue.' : '.'))
  + (missing.length > 0 ? ' It did not confirm ' + and(missing.map((part) => NAME[part])) + '.' : '')
  + (maybe ? ' The comment got no answer the loop could read, so it may be on the issue.' : '')
  + (after ? '' : ' The last try ended before what Linear did with it was written down, so more of the hand-back may show on the issue than this says.')
  + ' The loop asks Linear nothing more for these two heads. Finish the hand-back by hand as the runbook says.';
return [{ json: { at: new Date().toISOString(), event: 'hand_back_stopped', text, workflow: 'Issue to pull request', execution_id: String($execution.id), sent: false, seen: false } }];`
    }
  }
});

const writeTheHandBackNotice = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the hand-back notice', position: at('Write the hand-back notice'),
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

// Passes the row that records the stop on to be written, once the notice is in the table.
const checkTheNotice = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the notice', position: at('Check the notice'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// text.js: ran
const written = $input.all().map((i) => i.json || {});
const id = written.length === 1 ? written[0].id : undefined;
if (typeof id !== 'number' || !Number.isFinite(id)) {
  throw new Error('The Notices table did not take the notice that the hand-back stopped, and the row that records the stop was not written. The notice: '
    + cut($('Note the stopped hand-back').first().json.text, 600));
}
// The second row of the third try, or the row the look made for a stop it found with no row.
return ran('Note what Linear did') ? $('Note what Linear did').all() : [{ json: $('Choose a hand-back').first().json.stopped.row }];`
    }
  }
});

const writeWhatLinearDid = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write what Linear did', position: at('Write what Linear did'),
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

// A Run log that took the first row and not the second is failing, and an issue taken now could not be recorded either.
const checkWhatWasWritten = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check what was written', position: at('Check what was written'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
const written = $input.all().map((i) => i.json || {});
const id = written.length === 1 ? written[0].id : undefined;
if (typeof id !== 'number' || !Number.isFinite(id)) {
  throw new Error('The Run log did not take the row with what Linear did for the hand-back, or with its stop, so no issue was taken in this execution. The answer: ' + cut(JSON.stringify(written), 200));
}
return [{ json: { row_id: id } }];`
    }
  }
});

const findReadyIssues = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Find ready issues',
    credentials: { linearApi: newCredential('Linear account') }, position: at('Find ready issues'),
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

// The run slots, read once before an issue is chosen (D-152). The route answers while the loop is stopped as well. An
// answer that cannot be read takes nothing in a live run.
const readTheRunSlots = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Read the run slots', position: at('Read the run slots'),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'GET',
      url: expr('{{ $("Parse configuration").first().json.config.control.url }}/slots'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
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
      jsCode: `// text.js: cut
// text.js: ran
const base = $('Parse configuration').first().json;
const config = base.config;
const res = $('Find ready issues').first().json;
if (res.errors || !res.data) {
  throw new Error('Linear refused the query: ' + cut(JSON.stringify(res.errors || Object.keys(res)), 400));
}
const replay = base.replay;
// The run slots (D-152). A live execution takes nothing while every slot is taken or the slots cannot be read, and passes
// over an issue another live execution claims, so that a tick does not pick an issue that is claimed and not yet In
// Progress. The claim in Take a run slot is what holds, and this read only saves a turn. A replay claims nothing, and its
// take decides whether it runs.
const slotsAnswer = $input.first().json || {};
const slots = slotsAnswer.statusCode === 200 && slotsAnswer.body && typeof slotsAnswer.body === 'object' ? slotsAnswer.body : null;
const leases = slots && slots.state === 'ok' && Number.isInteger(slots.limit) && slots.limit >= 1 && Array.isArray(slots.held)
  && slots.held.every((l) => l && typeof l === 'object' && typeof l.issue_key === 'string') ? slots.held : null;
const claimedKeys = new Set((leases || []).filter((l) => l.claimed === true).map((l) => l.issue_key));
// The claim of a hand-back holds no slot (D-154), and only the leases that hold one count against the limit.
const slotLeases = (leases || []).filter((l) => l.slot !== false);
let issue;
let pull = null;
let resume = false;
if (!replay && (leases === null || slotLeases.length >= slots.limit)) return [];
if (replay) {
  issue = res.data.issue;
  // A replay takes an issue of the loop's own team and no other.
  if (!issue || issue.identifier !== replay.issue_key || !issue.team || issue.team.id !== config.linear.team_id) throw new Error('no such issue: ' + replay.issue_key);
} else if (res.data.busy.nodes.some((i) => !claimedKeys.has(i.identifier))) {
  // An issue In Progress that no slot claims may wait for the review of its change, which runs in an execution of its own
  // after CI (D-092), and Pick one issue takes it up only when the Run log says so. Any other was left by an execution
  // that stopped, and stops the execution there, so that a person looks first (D-152). One that a slot claims is at work.
  issue = res.data.busy.nodes.find((i) => !claimedKeys.has(i.identifier));
  resume = true;
} else {
  // Without the loop's open pull requests an issue that has one would be written again, so nothing is taken until GitHub answers.
  const look = ran('Choose a hand-back') ? $('Choose a hand-back').first().json : null;
  if (!look || look.known !== true) return [];
  // A pull request that a person's request for changes sent back, in an earlier look or in this one, is not brought up to
  // date: its issue is written again from its agreed tests (D-156). Without the rows that say which were sent back, an
  // issue with an open pull request is not taken.
  const review = ran('Check the review claim') ? $('Check the review claim').first().json : null;
  const sentNow = review && review.claim_held === true && review.person && review.person.kind === 'send_back' ? review.person.key : '';
  const open = new Map(look.pull_requests.filter((p) => p.sent_back !== true && p.key !== sentNow).map((p) => [p.key, p]));
  const withPull = new Set(look.pull_requests.map((p) => p.key));
  const blocked = (i) => i.inverseRelations.nodes.some((r) => r.type === 'blocks' && r.issue.state.type !== 'completed');
  let ready = res.data.ready.nodes.filter((i) => !blocked(i) && !claimedKeys.has(i.identifier) && !(look.review_rows_known === false && withPull.has(i.identifier)));
  // A live execution that holds a slot to write, or to review a write, opens a pull request at its end, so it counts with
  // those open already (D-154, GitHub issue 182). One for an issue whose pull request is open is counted once, as open: an
  // update, the review of an update, and a write between the opening of its pull request and the release of its slot. A
  // plan, a replay and the claim of a hand-back open none.
  const limit = config.merge.open_pull_requests;
  const writing = (leases || []).filter((l) => l.claimed === true && l.source === 'loop' && (l.stage === 'write' || l.stage === 'review') && !open.has(l.issue_key)).length;
  const atLimit = look.at_limit === true || (limit > 0 && (Number.isInteger(look.count) ? look.count : 0) + writing >= limit);
  // At the limit on open pull requests no new issue is taken, and those that have one are still brought up to date.
  if (atLimit) ready = ready.filter((i) => open.has(i.identifier));
  // An issue whose pull request waits to be brought up to date goes first.
  ready.sort((a, b) => (open.has(b.identifier) ? 1 : 0) - (open.has(a.identifier) ? 1 : 0) || a.number - b.number);
  if (ready.length === 0) return [];
  issue = ready[0];
  pull = open.get(issue.identifier) || null;
}
// The labels that say what became of the issue (D-142) are left out of its labels, so that the gate, the reuse of its answer
// and a takeover read the issue as they did before one was put on. Their ids are kept apart, the ids of those on the issue
// and of each in Linear, a label of the team before one of the whole workspace. A replay finds none, and says nothing in Linear.
const names = base.outcome_labels || {};
const outcomeNames = Object.values(names);
const issueLabels = (issue.labels && issue.labels.nodes) || [];
const found = !replay && res.data.outcome && Array.isArray(res.data.outcome.nodes) ? res.data.outcome.nodes.filter((l) => l && typeof l.id === 'string' && typeof l.name === 'string') : [];
const labelOf = (name) => {
  const own = found.find((l) => l.name === name && l.team && l.team.id === config.linear.team_id);
  const any = found.find((l) => l.name === name && !l.team);
  return own ? own.id : (any ? any.id : '');
};
const outcomeIds = Object.fromEntries(Object.entries(names).map(([k, n]) => [k, labelOf(n)]));
const outcome = {
  ids: outcomeIds,
  on: issueLabels.filter((l) => l && typeof l.id === 'string' && Object.values(outcomeIds).includes(l.id)).map((l) => l.id),
};
return [{ json: {
  issue: { id: issue.id, key: issue.identifier, title: issue.title, url: issue.url, text: issue.description || '', labels: issueLabels.map((l) => String(l.name)).filter((n) => !outcomeNames.includes(n)), updated_at: typeof issue.updatedAt === 'string' ? issue.updatedAt : '' },
  outcome,
  // The open pull request of the loop for this issue, if there is one. The issue is then brought up to date and not written again.
  pull_request: pull,
  // An issue already In Progress, which goes on only as the review of a change handed over by an earlier execution.
  resume,
  // The agreed acceptance tests of an issue are the tags tests/<key>/v<n> in the repository.
  tags_url: 'https://api.github.com/repos/' + config.target.repository + '/git/matching-refs/tags/tests/' + issue.identifier + '/v',
} }];`
    }
  }
});

// The rows of the issue: among them those of the planning that agreed its tests, and those of earlier attempts that found a
// tag without one. A tag is agreed tests only with such a row: one whose push got no answer the loop could read may be on
// GitHub without it. A table that cannot be read stops the execution here, before anything is held.
const readThePlannedTests = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the planned tests', position: at('Read the planned tests'),
    alwaysOutputData: true,
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: { conditions: [
        { keyName: 'issue_key', condition: 'eq', keyValue: expr('{{ $("Choose the issue").first().json.issue.key }}') }
      ] },
      returnAll: true
    }
  }
});

const findTheTestsTag = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Find the tests tag',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('Find the tests tag'),
    executeOnce: true,
    parameters: {
      method: 'GET',
      url: expr('{{ $("Choose the issue").first().json.tags_url }}'),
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
      jsCode: `// text.js: cut
// text.js: ran
// The stamp of this workflow, which the build writes from the hash of its source (D-092).
const WORKFLOW_SHA = '__WORKFLOW_SHA__';
const base = $('Parse configuration').first().json;
const config = base.config;
const replay = base.replay;
const issue = $('Choose the issue').first().json.issue;
const pull = $('Choose the issue').first().json.pull_request || null;
const res = $input.first().json;
if (res.statusCode !== 200 || !Array.isArray(res.body)) throw new Error('GitHub did not list the tags: status ' + res.statusCode);
// A stored configuration from before the merge section stops here, before anything is held.
const mc = config.merge;
if (!mc || !mc.author || !Array.isArray(mc.append_only) || !Array.isArray(mc.closed)) throw new Error('the configuration has no merge section');
// An issue In Progress goes on only when the loop's latest row for it hands the review of its change over (D-092): a write
// whose change passed its check and CI, or an update whose settled merge passed its check, in an execution that ended there.
// This execution takes the attempt up as that one left it, from what the row kept, and reviews the change. Any other issue
// In Progress is under way or waits for a person, and nothing is done.
const order = (a, b) => String(a.started_at || '').localeCompare(String(b.started_at || '')) || (Number(a.id) || 0) - (Number(b.id) || 0);
// The mark that takes the issue out of the ready queue, made from the issue as Linear gives it in this execution. Linear's
// answer names the state the issue is in afterwards, which Check the mark reads. A takeover sends it as well (D-104): its
// issue is In Progress already, and Linear answers the same update with the same state.
const markOf = (id) => ({
  query: 'mutation Start($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success issue { state { id } } } }',
  variables: { id, state: config.linear.states['In Progress'] },
});
if ($('Choose the issue').first().json.resume === true) {
  const rows = ran('Read the planned tests') ? $('Read the planned tests').all().map((i) => i.json || {}) : [];
  const latest = rows.filter((r) => r.source === 'loop' && r.issue_key === issue.key).sort(order).pop();
  if (!latest || latest.outcome !== 'review_due') return [];
  let handover = null;
  try { handover = JSON.parse(String(latest.handover || '')); } catch (e) { handover = null; }
  const was = handover && typeof handover === 'object' ? handover['Pick one issue'] : null;
  const prep = handover && typeof handover === 'object' ? handover['Prepare run'] : null;
  const sha = (v) => typeof v === 'string' && new RegExp('^[0-9a-f]{40}$').test(v);
  // A row that cannot be read stops the execution here, before anything is held, and the issue stays In Progress for a person.
  if (!was || !was.issue || was.issue.key !== issue.key || !['write', 'update'].includes(was.stage) || was.replay !== false || !prep || typeof prep.workspace_id !== 'string'
    || prep.workspace_id === '' || !sha(prep.review_base) || !Number.isSafeInteger(Number(latest.id)) || Number(latest.id) <= 0
    || !new RegExp('^[0-9]{1,20}$').test(String(latest.execution_id || ''))) {
    throw new Error('the row ' + cut(String(latest.id), 20) + ' of ' + issue.key + ' hands over a review that cannot be read');
  }
  // The gate is not asked again, so the issue must be as the gate read it in the execution that handed over (D-092).
  const judged = handover['Choose the issue'] && handover['Choose the issue'].issue;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (!judged || judged.key !== issue.key || typeof judged.title !== 'string' || typeof judged.text !== 'string' || !Array.isArray(judged.labels)) {
    throw new Error('the row ' + cut(String(latest.id), 20) + ' of ' + issue.key + ' hands over a review that cannot be read');
  }
  // A review runs under the workflow and the configuration that checked its change. The row keeps the stamp of the
  // workflow and the hash of the configuration its execution ran with, and a row from another of either is not taken up,
  // nor one of an issue whose title, text or labels changed since. Such a takeover is refused: the issue goes to the
  // backlog without the ready label, the row ends with an outcome of its own, and the loop goes on with other work.
  const otherWorkflow = typeof latest.workflow_sha !== 'string' || latest.workflow_sha === '' || latest.workflow_sha !== WORKFLOW_SHA;
  const otherConfig = typeof latest.config_sha !== 'string' || latest.config_sha === '' || latest.config_sha !== base.config_sha;
  // The labels are compared as the gate's question holds them: all but the label with which a person releases a hold, which
  // Compose the gate leaves out of what it asks (D-079). The mark of a released ask takes that label off, so the issue the
  // takeover reads no longer has it, and counted as a change it would refuse the review of every released write (D-109).
  const releaseLabel = config.gate && typeof config.gate.release_label === 'string' && config.gate.release_label !== '' ? config.gate.release_label : null;
  const asked = (labels) => labels.map(String).filter((l) => l !== releaseLabel).sort();
  const changed = [judged.title !== issue.title ? 'title' : '', judged.text !== issue.text ? 'text' : '', !same(asked(judged.labels), asked(issue.labels)) ? 'labels' : ''].filter(Boolean);
  const bt = String.fromCharCode(96);
  const refused = otherWorkflow ? 'changed_workflow' : (otherConfig ? 'changed_config' : (changed.length > 0 ? 'changed_issue' : ''));
  // What earlier tries of a send-back did: how many there were and whether the comment was posted.
  let sendBack = { tries: 0, commented: false };
  try {
    const s = JSON.parse(String(latest.send_back || '{}'));
    if (s && Number.isSafeInteger(s.tries) && s.tries >= 0) sendBack = { tries: s.tries, commented: s.commented === true };
  } catch (e) { sendBack = { tries: 0, commented: false }; }
  const comment = refused === '' ? '' : ({
    changed_workflow: 'The workflow of the loop changed after this change was checked and the review of it was handed over, so the review was not made under another workflow than the one that checked it. ',
    changed_config: 'The configuration of the loop changed after this change was checked and the review of it was handed over, so the review was not made under another configuration than the one that checked it. ',
    changed_issue: 'This issue changed after its change was checked and the review of it was handed over: its ' + changed.join(', ') + '. The review was not made, since the check that every issue passes first read the issue as it was. ',
  })[refused]
    + (was.stage === 'update' ? 'The pull request was not brought up to date. ' : 'Its branch ' + bt + String(was.branch || '') + bt + ' stays on GitHub without a pull request. ')
    + 'The issue is back in the backlog and is no longer marked as ready. With the ready label back, a new attempt starts, and the check reads the issue as it is now.';
  // The handover leaves the mark of the execution that handed over behind, so the takeover makes its own (D-104).
  return [{ json: { ...was, ask_gate: false, mark_in_progress: markOf(issue.id), takeover: { row_id: Number(latest.id), execution_id: String(latest.execution_id), workspace_id: prep.workspace_id, review_base: prep.review_base, handover,
    refused, changed, comment, send_back: sendBack } } }];
}
// The rows of the issue in the Run log, of every stage and every version of its tests.
const planned = ran('Read the planned tests') ? $('Read the planned tests').all().map((i) => i.json || {}) : [];
// Every version of the issue's acceptance tests that GitHub lists, with the commit its tag points at now. The runner pushes a
// lightweight tag, so its ref names the commit. A ref that names a tag object was made some other way, and names none here.
const prefix = 'refs/tags/tests/' + issue.key + '/v';
const versions = [];
for (const r of res.body) {
  const rest = r && typeof r.ref === 'string' && r.ref.startsWith(prefix) ? r.ref.slice(prefix.length) : '';
  if (!/^[0-9]{1,4}$/.test(rest) || Number(rest) === 0) continue;
  const object = r.object && typeof r.object === 'object' ? r.object : {};
  versions.push({ version: Number(rest), tag: 'tests/' + issue.key + '/v' + Number(rest), sha: object.type === 'commit' && /^[0-9a-f]{40}$/.test(String(object.sha)) ? object.sha : '' });
}
// A version is agreed tests only when the Run log has the row of the planning that made it: for this issue, this tag and the
// commit the tag points at, so that a tag deleted and made again by a later planning is agreed by that planning's row alone.
const agreedAt = (v) => v.sha !== '' && planned.some((r) => r.source === 'loop' && r.stage === 'plan' && r.outcome === 'planned' && r.issue_key === issue.key && r.tests_tag === v.tag && r.head_sha === v.sha);
// The highest of the versions that pass a test, the first GitHub lists of any that share a number.
const highest = (keep) => versions.reduce((best, v) => (keep(v) && (best === null || v.version > best.version) ? v : best), null);
// The live loop takes the newest version, agreed or not, and the check below refuses one that is not. A replay of a write or a
// review is measured against the newest version a planning agreed, so that a version made later by other means, which no
// planning made, neither stops it nor puts other tests into a measure that earlier replays took against the agreed ones
// (D-161). With no version agreed it takes the newest, and is refused as the live loop is.
const newest = highest(() => true);
const measured = replay && (replay.stage === 'write' || replay.stage === 'review') ? highest(agreedAt) : null;
const chosen = measured || newest;
const testsTag = chosen ? chosen.tag : '';
const testsSha = chosen ? chosen.sha : '';
// An issue without agreed tests is planned first, and written in a later execution. A replay never plans.
// An issue with an open pull request of the loop is neither planned nor written again: its branch is brought up to date.
const stage = replay ? replay.stage : (pull ? 'update' : (testsTag ? 'write' : 'plan'));
const update = stage === 'update';
// A writer starts from a tag only when it is agreed. Any other tag, such as one whose push got no answer the loop could read
// and that landed all the same, ends the attempt before the gate and before anything is held, and a person looks at it.
const agreed = testsSha !== '' && planned.some((r) => r.source === 'loop' && r.stage === 'plan' && r.outcome === 'planned' && r.issue_key === issue.key && r.tests_tag === testsTag && r.head_sha === testsSha);
// A replay of the review stage is held to the agreed tests in the same way, and to some, since the reviewer reads the plan
// behind them and the runner reads the change against their tag (D-157).
const testsNotAgreed = (stage === 'write' && testsTag !== '' && !agreed) || (stage === 'review' && !agreed);
// The comment that says so is asked for once for the issue and the tag, unless Linear ran none of the report that asked.
const testsNotAgreedSaid = testsNotAgreed && planned.some((r) => r.source === 'loop' && r.cause === 'tests_not_agreed' && r.issue_key === issue.key && r.tests_tag === testsTag
  && !String(r.detail || '').includes('linear: not run'));
// The loop's earlier attempts at writing this issue against these tests: its rows of the stage write for the issue in which a
// run was started, against this tag at the commit it points at now. A set of agreed tests is known by both, since planning
// again after the tag was deleted makes the same name at another commit, and a writer's row keeps the commit its workspace
// was made from in base_sha. This attempt is the next one. A replay and every other stage count as a first attempt.
const sameTests = (r) => r.tests_tag === testsTag && testsSha !== '' && r.base_sha === testsSha;
// The row that handed a review over and the row of the execution that took it up are one attempt, and the later row is
// the one that counts (D-092). A handover that nothing took up counts on its own.
const takenUp = new Set(planned.map((r) => Number(r.review_of)).filter((n) => Number.isSafeInteger(n) && n > 0));
// Causes whose rows are never an attempt, whatever else they record: a writer whose agreed tests the default branch broke
// since planning ends before any model, and counts against neither the writer nor the planner (D-099).
const NEVER_COUNTED = ['tests_broken_by_default'];
const earlier = stage === 'write' && !replay && testsTag !== '' ? planned.filter((r) => r.source === 'loop' && r.stage === 'write' && r.issue_key === issue.key
  && sameTests(r) && typeof r.run_id === 'string' && r.run_id !== '' && r.run_id !== 'none' && !takenUp.has(Number(r.id)) && !NEVER_COUNTED.includes(r.cause)) : [];
const attempt = earlier.length + 1;
// The most attempts the loop makes at an issue against one version of its tests. A stored configuration from before the
// cap stops here, before anything is held.
const most = config.attempts && Number.isInteger(config.attempts.max) && config.attempts.max >= 1 ? config.attempts.max : 0;
if (most === 0) throw new Error('the configuration has no attempts.max');
// The rows of earlier attempts that a fault in the repository's test set-up stopped do not count against the cap (D-085).
// Findings in the lab's records name them, and the configuration carries their ids alone. A row is left out only when its
// id is listed and it is one of the earlier attempts above, and at most MOST_NOT_COUNTED of them, so a mistake in the list
// cannot give a set of tests attempts without end. Nothing in a row but its id is read for this. A stored configuration
// from before the list leaves nothing out. Such an attempt keeps its number, and the next one takes the number after it,
// so the numbers and the branches of one set stay apart. It was held, capped and settled as every attempt is.
const MOST_NOT_COUNTED = 2;
const carried = config.attempts.not_counted;
const listed = carried === undefined ? [] : carried;
if (!Array.isArray(listed) || !listed.every((x) => Number.isInteger(x) && x > 0)) throw new Error('attempts.not_counted in the configuration is not a list of row ids');
// The rows left out are the earliest listed ones, as many as the bound allows.
const leftListed = earlier.filter((r) => listed.includes(Number(r.id))).sort(order).filter((r, i) => i < MOST_NOT_COUNTED);
const notCounted = leftListed.length;
// An attempt whose model's provider gave no answer says nothing of the writer or the tests (D-146). The earliest
// MOST_NO_ANSWER of them at a set of agreed tests do not count against the cap, and any after them do, so that a provider
// that fails on one issue alone cannot give it attempts without end. Only the cause of a row the loop wrote is read for this.
const MOST_NO_ANSWER = 2;
const leftUnanswered = earlier.filter((r) => r.cause === 'run_no_answer' && !listed.includes(Number(r.id))).sort(order).filter((r, i) => i < MOST_NO_ANSWER);
const noAnswer = leftUnanswered.length;
// Every row this attempt leaves out of the count, by id.
const leftOut = new Set(leftListed.concat(leftUnanswered).map((r) => Number(r.id)));
// An execution whose model gave no answer sends the issue back to Todo with its label only while fewer than MOST_NO_ANSWER
// earlier executions of this stage did so for the issue, for a write at these agreed tests and for an update at this tag.
// Later ones end as a failure of the stage ends, so that a request that can never be answered, such as a prompt over a
// limit of the provider, cannot bring the same issue back for ever (D-146). A planning has no tests to count against.
const noAnswerRows = replay ? [] : (stage === 'write' ? earlier.filter((r) => r.cause === 'run_no_answer')
  : planned.filter((r) => r.source === 'loop' && r.stage === stage && r.issue_key === issue.key && r.cause === 'run_no_answer' && (stage !== 'update' || r.tests_tag === testsTag)));
const noAnswerBack = !replay && noAnswerRows.length < MOST_NO_ANSWER;
const counted = attempt - notCounted - noAnswer;
// A write of a live run whose check fails, or whose change a review fails, goes round again while its attempts are under the cap.
const mayReturn = stage === 'write' && !replay && testsTag !== '' && counted < most;
// Once the attempts have reached the cap no writer starts, whatever Linear did with the label: the issue ends before the
// budget and the gate, and goes back without it. A raised cap, or new agreed tests, which start a count of their own, give more.
const attemptsUsed = stage === 'write' && !replay && testsTag !== '' && !testsNotAgreed && counted > most;
// The comment that says so is asked for once for the issue and the tests, unless Linear ran none of the report that asked.
const attemptsUsedSaid = attemptsUsed && planned.some((r) => r.source === 'loop' && r.cause === 'attempts_used' && r.issue_key === issue.key && sameTests(r)
  && !String(r.detail || '').includes('linear: not run'));
// What became of the earlier attempts. Every attempt starts again from the agreed tests with the default branch merged in,
// as a first one does, so the limits on a change, its protected paths and the agreed tests are judged on all that its branch
// holds. A review that failed a change left that change's branch on GitHub with no pull request.
const latestOf = (rows) => rows.slice().sort(order).pop() || null;
const reviewedRows = earlier.filter((r) => r.cause === 'review_blocking' || r.cause === 'review_weakened_check');
// The branches those reviews left without a pull request. One with a draft, as at the cap, is not among them.
const left = [...new Set(reviewedRows.filter((r) => !(Number(r.pr_number) > 0)).map((r) => r.branch).filter((b) => typeof b === 'string' && b !== ''))];
const reviewedRow = latestOf(reviewedRows);
// What the writer is told of the last check comes from the latest attempt that got an answer, since one that did not
// checked nothing (D-146).
const lastRow = latestOf(earlier.filter((r) => r.cause !== 'run_no_answer'));
// The output of the attempt just before this one, when its check failed, it counts against the cap and its output was kept.
// Build the record ends the attempts at these tests when this attempt's check fails the same way (D-138).
// The attempt just before is the latest that counts: the rows left out of the count above are passed over, and no others.
const lastCounted = latestOf(earlier.filter((r) => !leftOut.has(Number(r.id))));
const lastFailed = lastCounted !== null && lastCounted.cause === 'check_failed'
  && typeof lastCounted.verify_output === 'string' && lastCounted.verify_output.trim() !== '' ? lastCounted : null;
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
// An update works on the branch its pull request was opened from, whatever the issue's title has become since.
const named = config.target.branch_prefix + issue.key + '-' + slug;
// Every name an earlier attempt at this issue may have pushed, against any tests: the branch of each of its rows of the stage
// write in which a run was started, but for a check that did not pass, which comes before any push, and the branch of each
// row with a pull request. A writer never takes one of them, so its push never meets a branch an earlier attempt left. It
// takes the plain name when that is free, and otherwise the name with the first free number from its attempt on.
const used = new Set(planned.filter((r) => r.source === 'loop' && r.issue_key === issue.key && typeof r.branch === 'string' && r.branch !== ''
  && ((r.stage === 'write' && typeof r.run_id === 'string' && r.run_id !== '' && r.run_id !== 'none' && r.cause !== 'check_failed' && r.cause !== 'check_timed_out')
    || Number(r.pr_number) > 0)).map((r) => r.branch));
let free = named;
for (let n = Math.max(attempt, 2); used.has(free); n++) free = named + '-' + n;
const branch = update ? pull.head_ref : (replay ? named : free);
const values = {
  issue_key: issue.key,
  issue_title: issue.title,
  branch,
  criteria_list: criteria.join(', '),
  max_turns: caps.max_turns,
  wall_clock_minutes: Math.floor(caps.wall_clock_s / 60),
  issue_text: issue.text,
};
const fillWith = (text, vals) => text.replace(/\\{\\{(\\w+)\\}\\}/g, (m, k) => (k in vals ? String(vals[k]) : m));
const fill = (text) => fillWith(text, values);
values.acceptance_note = fill((testsTag ? config.prompts.writer_acceptance_frozen : config.prompts.writer_acceptance_none).trim());
// What the next writer is told of the earlier attempts: what the last review that failed a change found, and
// what the check printed when the last attempt failed its check. The texts are quoted between marker lines chosen now,
// after they were written, so nothing in them can close a block early, and nothing in them is filled in.
const tick = String.fromCharCode(96);
// text.js: clean
const one = (t) => cut(clean(t).replace(/\\s+/g, ' ').trim(), 1000);
const markerFor = (texts) => {
  let m = '';
  for (let i = 0; i < 20 && (m === '' || texts.some((t) => t.includes(m))); i++) m = Array.from({ length: 4 }, () => Math.random().toString(36).slice(2)).join('').replace(/[^a-z0-9]/g, '').padEnd(16, 'x').slice(0, 16);
  return m;
};
// Each note has the form that quotes what was found, when there is anything to quote, and the form that says it is not
// available. The quoting form goes to the runner's scan word for word, in Scan the earlier notes, and Prepare run gives the
// writer the task in which a note is quoted only when that scan answered and found nothing in it.
const notes = [];
if (reviewedRow !== null) {
  // The findings alone. The review's next_attempt is a judgement about who should write next, not a request to the writer,
  // and it is never put to one.
  let findings = [];
  try { findings = JSON.parse(reviewedRow.review_findings || '[]'); } catch (e) { findings = []; }
  if (!Array.isArray(findings)) findings = [];
  // The ways a file can weaken a check, in the words Assess the review uses (D-077).
  // text.js: weakenedWays as ways
  const basis = (r) => {
    if (!r || typeof r !== 'object') return '';
    if (r.kind === 'acceptance_criterion') return ' It rests on criterion ' + one(r.criterion) + '.';
    if (r.kind === 'test') return ' It rests on the test "' + one(r.name) + '" in ' + tick + one(r.file).split(tick).join("'") + tick + '.';
    if (r.kind === 'behavioural_defect') return ' Expected: ' + one(r.expected).replace(/[.]+$/, '') + '. Observed: ' + one(r.observed).replace(/[.]+$/, '') + '.';
    if (r.kind === 'policy_rule') return ' It rests on the rule ' + one(r.rule) + '.';
    if (r.kind === 'weakened_check' && Object.prototype.hasOwnProperty.call(ways, r.does)) return ' It rests on a weakened check: ' + tick + one(r.file).split(tick).join("'") + tick + ' ' + ways[r.does] + '.';
    return '';
  };
  const lines = [];
  let size = 0;
  for (const f of findings) {
    if (!f || typeof f !== 'object' || typeof f.message !== 'string' || one(f.message) === '') continue;
    const where = typeof f.path === 'string' && f.path ? ', in ' + tick + one(f.path).split(tick).join("'") + tick + (Number.isInteger(f.line) ? ' at line ' + f.line : '') : '';
    const line = '- ' + (f.severity === 'blocking' ? 'blocking' : 'comment') + where + ': ' + one(f.message) + basis(f.rests_on);
    if (size + line.length > 8000) { lines.push('- and more findings that do not fit here'); break; }
    lines.push(line);
    size += line.length + 1;
  }
  const reviewText = lines.join('\\n');
  notes.push({ name: 'earlier_review', shown: lines.length > 0 ? fillWith(config.prompts.writer_earlier_review.trim(), { review_text: reviewText, marker: markerFor([reviewText]) }) : null,
    unshown: config.prompts.writer_earlier_review_unshown.trim() });
}
if (lastRow !== null && (lastRow.cause === 'check_failed' || lastRow.cause === 'check_timed_out')) {
  // Cleaned again and held to the same bound, so that an output an earlier version kept is quoted as one kept now would be:
  // at most the last 4,000 characters, from the start of a line.
  let output = typeof lastRow.verify_output === 'string' ? clean(lastRow.verify_output).replace(/\\s+$/, '') : '';
  if (output.length > 4000) {
    output = output.slice(output.length - 4000);
    if (/^[\\udc00-\\udfff]/.test(output)) output = output.slice(1);
    const nl = output.indexOf('\\n');
    if (nl >= 0 && nl < output.length - 1) output = output.slice(nl + 1);
  }
  const result = lastRow.cause === 'check_timed_out' ? 'did not finish in the time it is given' : 'failed';
  notes.push({ name: 'earlier_check', shown: output !== '' ? fillWith(config.prompts.writer_earlier_check.trim(), { check_result: result, check_output: output, marker: markerFor([output]) }) : null,
    unshown: fillWith(config.prompts.writer_earlier_check_unshown.trim(), { check_result: result }) });
}
// What a person asked for in a review of the pull request that an earlier attempt at these tests opened, when an owner's
// request for changes sent the issue back (D-156). The text is the one its row kept, made plain and scanned when it was
// read from GitHub, and it is quoted only once Scan the earlier notes has found it clean as well.
const openedHere = new Set(earlier.map((r) => Number(r.pr_number)).filter((n) => Number.isSafeInteger(n) && n > 0));
const requestRow = latestOf(planned.filter((r) => r.source === 'loop' && r.stage === 'person_review' && r.outcome === 'sending_back' && r.issue_key === issue.key
  && openedHere.has(Number(r.pr_number))));
if (requestRow !== null) {
  if (typeof config.prompts.writer_earlier_person_review !== 'string' || typeof config.prompts.writer_earlier_person_review_unshown !== 'string') {
    throw new Error('the stored configuration has no prompt for a request for changes: push the loop configuration again');
  }
  let asked = '';
  try { const v = JSON.parse(String(requestRow.person_review || '')); asked = v && typeof v.text === 'string' ? v.text : ''; } catch (e) { asked = ''; }
  asked = cut(clean(asked).replace(/\\s+$/, ''), 4100);
  notes.push({ name: 'earlier_person_review', shown: asked !== '' ? fillWith(config.prompts.writer_earlier_person_review.trim(), { review_text: asked, marker: markerFor([asked]) }) : null,
    unshown: config.prompts.writer_earlier_person_review_unshown.trim() });
}
// The task for every choice of the notes to quote, under the names of those quoted, sorted and joined by commas. A writer who
// settles a merge gets its task once the files in conflict are known, after the workspace is made.
const quotable = notes.filter((n) => n.shown !== null);
const taskQuoting = (names) => {
  values.earlier_note = notes.map((n) => '\\n\\n' + (n.shown !== null && names.includes(n.name) ? n.shown : n.unshown)).join('');
  return update ? '' : fill(stage === 'plan' ? config.prompts.planner_task : config.prompts.writer_task);
};
const prompts = {};
for (let k = 0; k < Math.pow(2, quotable.length); k++) {
  const names = quotable.filter((n, i) => Math.floor(k / Math.pow(2, i)) % 2 === 1).map((n) => n.name).sort();
  prompts[names.join(',')] = taskQuoting(names);
}
// The task in which no note is quoted is the one a run gets unless Prepare run finds the scan of its notes clean.
const prompt = taskQuoting([]);
// Everything it is told comes from the issue as Linear gives it now, which the gate reads in this execution, and from the
// runner. The branch is the one the Run log says the loop opened the pull request from. No text of the pull request is used.
const settleValues = update ? {
  branch,
  issue_key: issue.key,
  issue_title: issue.title,
  default_branch: config.target.default_branch,
  max_turns: caps.max_turns,
  wall_clock_minutes: Math.floor(caps.wall_clock_s / 60),
} : null;
// A writer that starts from agreed tests starts from the default branch as it is now, merged into the tests. An update merges
// the default branch into the pull request's branch. A replay starts from the tag as it was, so that every model it puts to an
// issue gets the same start.
const withMerge = update || (stage === 'write' && testsTag !== '' && !replay);
// A replay of the review stage starts from the commit its prepared change was first made on, as it was (D-157).
const prepared = stage === 'review';
const workspaceBody = { repo: config.target.repository, ref: update ? pull.head_ref : (prepared ? replay.start_sha : (testsTag || config.target.default_branch)) };
if (withMerge) workspaceBody.merge = { author: mc.author, append_only: mc.append_only, closed: mc.closed };
// The planner may add files in the issue's acceptance directory and nowhere else. A writer may not touch that directory.
const policy = stage === 'plan'
  ? { ...config.change_limits, allowed_paths: ['test/acceptance/' + issue.key + '/**'], forbidden_paths: config.change_limits.forbidden_paths.filter((p) => p !== 'test/acceptance/**') }
  : config.change_limits;
// A planner is told that it may add a hold to its plan when the issue should not go ahead as written, with a kind and a
// reason, and that it still hands over its tests and plan as usual (D-052, D-151). It is told so in shadow mode, where
// Build the record keeps the hold on the planned row, and with mode on, and never with the router off. The sentence says
// nothing of what follows a hold, since in shadow mode nothing does. A stored configuration from before the sentence stops a
// planning run here, before anything is held, so that no plan is made in shadow mode without it.
const routerMode = config.router && typeof config.router.mode === 'string' ? config.router.mode : 'off';
const holdTold = stage === 'plan' && !replay && ['shadow', 'on'].includes(routerMode);
if (holdTold && (typeof config.prompts.planner_hold !== 'string' || config.prompts.planner_hold.trim() === '')) {
  throw new Error('the stored configuration has no prompts.planner_hold, which a planning run in shadow mode needs: push the configuration');
}
const plannerSystem = holdTold ? config.prompts.planner_system + '\\n' + config.prompts.planner_hold : config.prompts.planner_system;
const runBody = {
  role: stage === 'plan' ? 'planner' : 'writer',
  upstream: model.upstream,
  auth_header: model.auth_header,
  model: model.api_model,
  prices: model.prices,
  caps,
  allowed_betas: run.allowed_betas,
  drop_system_blocks: run.drop_system_blocks,
  system_prompt: stage === 'plan' ? plannerSystem : (update ? config.prompts.writer_settle_system : config.prompts.writer_system),
  prompt,
  git_author: author,
  effort,
  max_output_tokens: run.max_output_tokens,
  disable_experimental_betas: run.disable_experimental_betas,
  policy,
  identity_terms: config.identity_terms,
};
if (model.long_prompt) runBody.long_prompt = model.long_prompt;
// A prepared change is applied with what the runner inspects a writer's patches under and the pseudonym its commit carries,
// and with nothing a model would be given, since none is (D-157).
const applyBody = prepared ? { change: replay.change, git_author: author, policy, identity_terms: config.identity_terms } : null;
// A planning run's answer is checked during the run by the control service, through the runner, and the session is asked for
// it again while a check finds a fault (D-074). The runner refuses a run whose check it could not make, so an issue whose key
// or criteria it would not take runs without one, as before, and its plan is checked after the run alone. No tries, as in a
// stored configuration from before the check, sends none.
const answerTries = config.planner.answer_tries;
if (stage === 'plan' && Number.isInteger(answerTries) && answerTries > 0 && criteria.length >= 1 && criteria.length <= 50
  && new Set(criteria).size === criteria.length && /^[A-Z][A-Z0-9]{0,9}-[0-9]{1,6}$/.test(issue.key)) {
  runBody.answer_check = { kind: 'plan', issue_key: issue.key, criteria, tries: answerTries, again_prompt: config.prompts.planner_again };
}
return [{ json: {
  issue: { id: issue.id, key: issue.key, title: issue.title, url: issue.url, updated_at: issue.updated_at || '' },
  stage,
  // The gate is asked in a live run, an update included, and in a replay of the gate. A replay of a writer starts from an
  // issue its operator chose.
  ask_gate: replay === null || stage === 'gate',
  no_criteria: noCriteria,
  tests_not_agreed: testsNotAgreed,
  tests_not_agreed_said: testsNotAgreedSaid,
  attempts_used: attemptsUsed,
  attempts_used_said: attemptsUsedSaid,
  attempt,
  attempts_max: most,
  // How many earlier attempts at these tests do not count against the cap, so that what Linear is told counts as the loop does.
  attempts_not_counted: notCounted,
  // How many earlier attempts at these tests ended without an answer from the model and do not count (D-146).
  attempts_no_answer: noAnswer,
  // Whether an end for want of an answer sends the issue back to Todo, or ends as a failure of the stage (D-146).
  no_answer_back: noAnswerBack,
  // The number this attempt counts as against the cap. It is the number an ask to the router carries, so that the last
  // counted attempt is the one that goes to the reference (D-082, D-085).
  attempt_counted: counted,
  may_return: mayReturn,
  // What the check of the attempt just before printed, and its row, when that check failed (D-138).
  earlier_failure: lastFailed ? lastFailed.verify_output : '',
  earlier_failure_row: lastFailed ? Number(lastFailed.id) : null,
  // The branches that reviews which failed earlier attempts left on GitHub without a pull request.
  left_branches: left,
  branch,
  pr_title: issue.title + ' (' + issue.key + ')',
  pull_request: pull,
  settle_values: settleValues,
  workspace_body: workspaceBody,
  model_id: modelId,
  provider: model.provider,
  pseudonym: author.name,
  effort,
  replay: replay !== null,
  // A writer starts from the agreed tests when there are any, the planner from the default branch, and an update from its branch.
  ref: workspaceBody.ref,
  // The commit a replay of the review stage starts from, and otherwise none.
  start_sha: prepared ? replay.start_sha : '',
  tests_tag: testsTag,
  tests_sha: testsSha,
  tag_next: 'tests/' + issue.key + '/v1',
  criteria,
  runner: config.runner.url,
  control: config.control.url,
  repository: config.target.repository,
  default_branch: config.target.default_branch,
  required_check: config.target.required_check,
  run_body: prepared ? applyBody : runBody,
  earlier_notes: quotable.map((n) => ({ name: n.name, text: n.shown })),
  prompts,
  notes_scan: { terms: config.identity_terms, texts: Object.fromEntries(quotable.map((n) => [n.name, n.shown])) },
  mark_in_progress: markOf(issue.id),
} }];`
    }
  }
});

// The pause of a provider that does not answer (D-146). The rows of the last day are read before a takeover marks its row
// and before anything is held, so a paused execution takes nothing, holds nothing and writes no row. A table that cannot
// be read stops the execution here, since without it no run of tries can be told from one that is over.
const readTheRecentRows = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the recent rows', position: at('Read the recent rows'),
    alwaysOutputData: true,
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: { conditions: [
        { keyName: 'started_at', condition: 'gte', keyValue: expr('{{ new Date(Date.now() - 86400000).toISOString() }}') }
      ] },
      returnAll: true
    }
  }
});

// The notices of pauses already written, so that a run of tries is told of once and its end once. A table that cannot be
// read counts as nothing told, since one notice too many is the smaller harm.
const readTheProviderNotices = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the provider notices', position: at('Read the provider notices'),
    alwaysOutputData: true,
    executeOnce: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      matchType: 'anyCondition',
      filters: { conditions: [
        { keyName: 'event', condition: 'eq', keyValue: 'provider_paused' },
        { keyName: 'event', condition: 'eq', keyValue: 'provider_back' }
      ] },
      returnAll: true
    }
  }
});

const weighTheProviders = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Weigh the providers', position: at('Weigh the providers'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// Whether a provider this execution would ask has gone without an answer in too many executions in a row (D-146). The
// rows of the Run log say it: provider_away names the provider whose stage ended an execution for want of an answer, and
// providers_answered the providers that answered at least once in it. For each provider, the rows are walked from the
// newest. A row that names it as away adds to the run of tries, a row in which it answered and was not away ends the run,
// and every other row is passed over. The execution is paused while the run is at least provider_pause.after_executions
// long and its newest row ended less than provider_pause.minutes ago. Nothing a model wrote is read for this.
const config = $('Parse configuration').first().json.config;
const pick = $('Pick one issue').first().json;
const pp = config.provider_pause;
const whole = (v, low, top) => typeof v === 'number' && Number.isInteger(v) && v >= low && v <= top;
// A stored configuration from before the pause stops here, before anything is held.
if (!pp || typeof pp !== 'object' || !whole(pp.after_executions, 1, 50) || !whole(pp.minutes, 0, 1440)) throw new Error('the configuration has no usable provider_pause');
const now = Date.now();
const DAY = 86400000;
const providerOf = (id) => (config.models[id] && typeof config.models[id].provider === 'string' ? config.models[id].provider : '');
// The providers this execution would ask: the reviewer's alone for a takeover, and otherwise the gate's classifier when the
// gate is asked, the provider of the run and, for a write, the reviewer's. A replay of the review stage asks the reviewer's
// alone, since no model writes its change. An issue that ends before anything is asked asks none.
const asks = [];
if (pick.attempts_used !== true && pick.tests_not_agreed !== true) {
  if (pick.takeover) asks.push(providerOf(config.reviewer.model));
  else {
    if (pick.ask_gate === true) asks.push(providerOf(pick.stage === 'gate' ? pick.model_id : config.gate.classifier.model));
    if (['write', 'update'].includes(pick.stage) || (pick.stage === 'plan' && pick.no_criteria !== true)) asks.push(String(pick.provider || ''));
    if (pick.stage === 'write' || pick.stage === 'review') asks.push(providerOf(config.reviewer.model));
  }
}
const providers = [...new Set(asks.filter((p) => p !== ''))].sort();
// The rows of the last day, newest first, whatever the read gave. A row dated after now, which no row should be, is left out,
// so that a wrong clock can neither pause a provider nor keep a pause alive. Once its time has passed it counts as any row.
const timeOf = (r) => Date.parse(String(r.finished_at || r.started_at || ''));
const rows = (ran('Read the recent rows') ? $('Read the recent rows').all().map((i) => i.json || {}) : [])
  .filter((r) => Number.isSafeInteger(Number(r.id)) && Number(r.id) > 0 && Number.isFinite(timeOf(r)) && timeOf(r) <= now && now - timeOf(r) < DAY)
  .sort((a, b) => Number(b.id) - Number(a.id));
const named = (v, p) => String(v || '').split(',').map((x) => x.trim()).includes(p);
// The newest run of tries without an answer from p, newest first: the rows that name it as away, from the newest row that
// asked it back to the first in which it answered.
const runOf = (p) => {
  const streak = [];
  for (const r of rows) {
    if (named(r.provider_away, p)) { streak.push(r); continue; }
    if (named(r.providers_answered, p)) break;
  }
  return streak;
};
// Whether the newest row that asked p is one in which it answered. A row in which it answered and then went away is not.
const answersNow = (p) => {
  const r = rows.find((x) => named(x.provider_away, p) || named(x.providers_answered, p));
  return r !== undefined && !named(r.provider_away, p) ? r : null;
};
// The notices of pauses and of their ends. A pause is open while the latest notice of the provider is one of a pause, and
// no other notice of a pause is written for it until a notice says it is back, however long the outage lasts.
const told = (ran('Read the provider notices') ? $('Read the provider notices').all().map((i) => i.json || {}) : [])
  .filter((n) => typeof n.text === 'string' && (n.event === 'provider_paused' || n.event === 'provider_back'))
  .sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')) || (Number(a.id) || 0) - (Number(b.id) || 0));
const ofProvider = (n, p) => new RegExp('(^|[^a-z0-9_.-])provider ' + p + '([^a-z0-9_.-]|$)', 'i').test(n.text);
const openPause = (p) => {
  const mine = told.filter((n) => ofProvider(n, p));
  return mine.length > 0 && mine[mine.length - 1].event === 'provider_paused' ? mine[mine.length - 1] : null;
};
// An open notice still tells of the run of tries now under way only while that run reaches back to the notice, or to the start
// of the rows read with no more than a pause and an hour between them. A run that began well after the notice, once the run
// it told of has aged out of the day, is a new outage and gets a notice of its own, even when no notice said the provider
// was back in between.
const GAP = (pp.minutes + 60) * 60000;
const stillTold = (open, streak) => open !== null && streak.length > 0
  && timeOf(streak[streak.length - 1]) <= Math.max(Date.parse(String(open.at || '')) || 0, now - DAY) + GAP;
const at = new Date(now).toISOString();
const noticeOf = (event, text) => ({ at, event, text, workflow: 'Issue to pull request', execution_id: String($execution.id), sent: false, seen: false });
const when = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const notices = [];
let paused = null;
// A replay always asks and is never paused, and it writes no notice. Its rows count all the same.
if (pick.replay !== true) {
  for (const p of providers) {
    if (!new RegExp('^[a-z0-9][a-z0-9_.-]{0,40}$').test(p)) continue;
    const open = openPause(p);
    const back = answersNow(p);
    if (back !== null) {
      if (open !== null) notices.push(noticeOf('provider_back', 'The provider ' + p + ' answers again, in row ' + Number(back.id) + ', after the pause told of at '
        + when(Date.parse(String(open.at || '')) || now) + '. The loop takes work that needs it as before.'));
      continue;
    }
    const streak = runOf(p);
    if (streak.length < pp.after_executions) continue;
    const lastRow = streak[0];
    const firstRow = streak[streak.length - 1];
    const until = timeOf(lastRow) + pp.minutes * 60000;
    if (pp.minutes === 0 || now >= until) continue;
    if (paused === null) paused = { provider: p, until: new Date(until).toISOString() };
    if (!stillTold(open, streak)) notices.push(noticeOf('provider_paused', streak.length + ' executions in a row ended for want of an answer from the provider ' + p + ', from row '
      + Number(firstRow.id) + ' to row ' + Number(lastRow.id) + ', the last at ' + when(timeOf(lastRow)) + '. Since ' + pp.after_executions + ' executions in a row pause it, the loop takes no work that needs '
      + p + ' until ' + when(until) + ', ' + pp.minutes + ' minutes after the last of them, and writes no row while it waits. A try after that which gets no answer either pauses it again,'
      + ' and no further notice is written until the provider answers. To end the pause early, set provider_pause.minutes to 0 in config/loop.yaml, build the configuration and push it.'));
  }
}
return [{ json: { paused: paused !== null, provider: paused ? paused.provider : '', until: paused ? paused.until : '', providers, notices } }];`
    }
  }
});

const providerNotice = ifElse({
  version: 2.2,
  config: {
    name: 'Provider notice?', position: at('Provider notice?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.notices.length > 0 }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// Each notice as the table takes it, one item each.
const noteTheProviderNotices = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note the provider notices', position: at('Note the provider notices'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `return $('Weigh the providers').first().json.notices.map((n) => ({ json: n }));`
    }
  }
});

// A notice that cannot be written does not hold up the execution.
const writeTheProviderNotice = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the provider notice', position: at('Write the provider notice'),
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

// A paused execution ends here, with no row and nothing in Linear (D-146).
const providerPaused = ifElse({
  version: 2.2,
  config: {
    name: 'Provider paused?', position: at('Provider paused?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Weigh the providers").first().json.paused === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The issue goes on as Pick one issue gave it, as one item, whatever notices were written before.
const goOnWithTheIssue = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Go on with the issue', position: at('Go on with the issue'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `return [{ json: $('Pick one issue').first().json }];`
    }
  }
});

// The run slot (D-152). An execution takes a slot in the control service after the pause of a provider and before the
// takeover marks its row or anything is held, and a live execution claims its issue with it in the same step. The holder
// is the execution and the time it started, as the refs it holds in the ledger begin, so that When the loop fails gives
// back its slot by the execution's number.
const askForASlot = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Ask for a slot', position: at('Ask for a slot'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const base = $('Parse configuration').first().json;
const pick = $('Pick one issue').first().json;
const stamp = String(base.started_at).replace(/[^0-9T]/g, '').slice(0, 15);
const holder = 'e' + $execution.id + '-' + stamp;
const replay = pick.replay === true;
// A live plan, write or update takes a slot, and so does the takeover of a review, for the review. A replay of a write runs
// a writer and a reviewer one after the other under one slot. A replay of the gate holds little and starts no run, and a pass
// of the weekly checks starved by live work would end incomplete, so it takes none. A replay of the review stage runs a reviewer
// under one slot, and takes it as a replay of a write, the one stage the control service takes from a replay (D-157).
const need = !replay || pick.stage === 'write' || pick.stage === 'review';
const take = need ? { holder, issue_key: pick.issue.key, stage: pick.takeover ? 'review' : (replay ? 'write' : pick.stage), source: replay ? 'replay' : 'loop' } : null;
return [{ json: { need, holder, take } }];`
    }
  }
});

const takeASlot = ifElse({
  version: 2.2,
  config: {
    name: 'Take a slot?', position: at('Take a slot?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.need === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The take checks and claims in one step in the control service. A second live take of a claimed issue is refused with
// issue_claimed and a take past the limit with no_slot.
const takeARunSlot = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Take a run slot', position: at('Take a run slot'),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.control }}/slots/take'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.take) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});

const assessTheSlot = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Assess the slot', position: at('Assess the slot'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// A slot counts as taken only when the control service says so for this holder, issue, stage and source. Every slot taken,
// or the issue claimed by another live execution, is no_run_slot. Any other answer, none included, is slot_unavailable.
// run_slot says how many slots were held with the limit, as taken 1/2, refused 2/2, or none for an execution that takes none.
const ask = $('Ask for a slot').first().json;
if (ask.need !== true) return [{ json: { ok: true, taken: false, cause: '', detail: '', run_slot: 'none' } }];
const a = ran('Take a run slot') ? ($('Take a run slot').first().json || {}) : {};
const b = a.body && typeof a.body === 'object' ? a.body : {};
const t = ask.take;
const whole = (v) => Number.isInteger(v) && v >= 0;
const count = whole(b.held) && whole(b.limit) && b.limit >= 1 ? ' ' + b.held + '/' + b.limit : '';
if (a.statusCode === 200 && b.taken === true && b.holder === t.holder && b.issue_key === t.issue_key && b.stage === t.stage && b.source === t.source) {
  return [{ json: { ok: true, taken: true, cause: '', detail: '', run_slot: 'taken' + count } }];
}
if (a.statusCode === 409 && b.taken === false && (b.code === 'no_slot' || b.code === 'issue_claimed')) {
  const said = b.code === 'no_slot' ? 'every run slot was taken' : 'another live execution holds the issue';
  return [{ json: { ok: false, taken: false, cause: 'no_run_slot', detail: b.code + ': ' + said + (count ? ' (' + count.trim() + ')' : ''), run_slot: 'refused' + count } }];
}
const code = typeof b.code === 'string' && new RegExp('^[a-z_]{1,40}$').test(b.code) ? ' ' + b.code : '';
return [{ json: { ok: false, taken: false, cause: 'slot_unavailable', detail: typeof a.statusCode === 'number' ? 'status ' + a.statusCode + code : 'no answer', run_slot: 'refused' } }];`
    }
  }
});

const slotHeld = ifElse({
  version: 2.2,
  config: {
    name: 'Slot held?', position: at('Slot held?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// A live execution with no slot ends without a row, as a stopped loop and a paused provider do, and the next tick asks
// again. A replay is answered when it is received, so it writes the row that says why it did not run (D-152, point 3).
const replayWithoutASlot = ifElse({
  version: 2.2,
  config: {
    name: 'Replay without a slot?', position: at('Replay without a slot?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.replay === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The slot is given back by its holder. A release of a slot that is not held answers released false and changes nothing,
// so an end that may not have taken one, after a take that got no answer, gives it back as well. A release that fails
// leaves the lease, which frees itself 70 minutes after the take (D-152, point 7).
const releaseOf = (name) => node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name, position: at(name),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.control }}/slots/release'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ holder: $("Ask for a slot").first().json.holder }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});
// On each end without a row after a take: a live execution with no slot, a takeover whose mark of its row did not stand,
// and the end of a send-back.
const giveBackTheSlotQuietly = releaseOf('Give back the slot quietly');
// At the end after freed holds, before they are freed, since an execution whose every hold was refused frees none.
const giveBackTheSlotOfTheFreedHolds = releaseOf('Give back the slot of the freed holds');
// At the end of the record, after the workspace is removed, so that the claim lasts until Linear has been told.
const giveBackTheSlot = releaseOf('Give back the slot');

const mayStart = ifElse({
  version: 2.2,
  config: {
    name: 'Agreed and under the cap?', position: at('Agreed and under the cap?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.tests_not_agreed !== true && $json.attempts_used !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The router in shadow mode (D-082, D-145). A live plan, write or update asks the control service which variant the routing
// rules name for it, once, before Plan the spend, so that the headroom the router reads is the ledger's before this execution
// holds anything and an ask that fails costs nothing. The answer goes into the Run log row through Build the record and is
// read by nothing else. A replay and a takeover do not ask: a replay names its own model, and a takeover's row carries the
// answer of the row it took up. With the mode off this guard still runs and is false, and Build the record still writes the
// ten route columns, empty, or for a takeover copied from the handover row, so the Run log needs the columns before this
// workflow is in n8n. Mode on reaches Compose the route ask, which stops a live plan, write or update. A replay or a takeover
// under mode on goes on as with off.
const askTheRouterQ = ifElse({
  version: 2.2,
  config: {
    name: 'Ask the router?', position: at('Ask the router?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ ["shadow", "on"].includes((($("Parse configuration").first().json.config || {}).router || {}).mode) && $("Pick one issue").first().json.replay === false && !$("Pick one issue").first().json.takeover && ["plan", "write", "update"].includes($("Pick one issue").first().json.stage) }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The ask, made of the stage, the difficulty the planning gave, the attempt as it counts against attempts.max, the attempt
// before it and the variant that opened a pull request. It names no issue, branch or text, and Pick one issue is read and
// not changed. When no ask can be composed from the rows, the ask is null and the reason is given as the detail, which
// Weigh the route records as the router's error.
const composeTheRouteAsk = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Compose the route ask', position: at('Compose the route ask'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
const config = $('Parse configuration').first().json.config;
const pick = $('Pick one issue').first().json;
// Only shadow mode is built. Under mode on the answer would be applied, which this workflow does not do, so the execution
// stops here, before anything is held (D-145).
const mode = config.router && typeof config.router.mode === 'string' ? config.router.mode : 'off';
if (mode !== 'shadow') throw new Error('router.mode ' + cut(mode, 20) + ' is not built in this workflow, so nothing is held or started');
const rows = $('Read the planned tests').all().map((i) => i.json || {});
const key = pick.issue.key;
const order = (a, b) => String(a.started_at || '').localeCompare(String(b.started_at || '')) || (Number(a.id) || 0) - (Number(b.id) || 0);
const latest = (list) => list.slice().sort(order).pop() || null;
const MODEL = new RegExp('^[a-z0-9][a-z0-9.-]{0,63}$');
const CAUSE = new RegExp('^[a-z][a-z_]{0,39}$');
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const WORDS = ['', 'same_author', 'stronger_author'];
const DIFFICULTIES = ['simple', 'medium', 'hard'];
const variantOf = (r) => (r && typeof r.model === 'string' && MODEL.test(r.model) && EFFORTS.includes(r.effort) ? { model: r.model, effort: r.effort } : null);
// The difficulty the planner gave a set of agreed tests, from the row of the live planning of this issue that made the tag
// at that commit, and none when there is no such row or its plan gives none of the three.
const difficultyOf = (tag, commit) => {
  if (typeof tag !== 'string' || tag === '' || typeof commit !== 'string' || commit === '') return null;
  const row = latest(rows.filter((r) => r.source === 'loop' && r.stage === 'plan' && r.outcome === 'planned' && r.issue_key === key && r.tests_tag === tag && r.head_sha === commit));
  if (!row) return null;
  let plan = null;
  try { plan = JSON.parse(String(row.plan || '')); } catch (e) { plan = null; }
  return plan && typeof plan === 'object' && DIFFICULTIES.includes(plan.difficulty) ? plan.difficulty : null;
};
let detail = '';
let difficulty = null;
let attempt = 1;
let earlier = null;
let writer = null;
if (pick.stage === 'write') {
  difficulty = difficultyOf(pick.tests_tag, pick.tests_sha);
  // The number the attempt counts as against attempts.max (D-085).
  attempt = pick.attempt_counted;
  // The earlier attempts at these tests, chosen as Pick one issue chooses them: live writes of the issue against this tag at
  // the commit it points at, in which a run was started, without a handover that a later row took up or a row whose tests the
  // default branch broke. When they are not as many as Pick one issue counted, no ask is made.
  const takenUp = new Set(rows.map((r) => Number(r.review_of)).filter((n) => Number.isSafeInteger(n) && n > 0));
  const made = rows.filter((r) => r.source === 'loop' && r.stage === 'write' && r.issue_key === key && r.tests_tag === pick.tests_tag && pick.tests_sha !== ''
    && r.base_sha === pick.tests_sha && typeof r.run_id === 'string' && r.run_id !== '' && r.run_id !== 'none' && !takenUp.has(Number(r.id)) && r.cause !== 'tests_broken_by_default');
  if (made.length + 1 !== pick.attempt) detail = 'the earlier attempts are not those Pick one issue counted';
  else if (attempt > 1) {
    // The attempt before is the latest that counts against the cap (D-085), and never one that ended at the gate or the budget,
    // which says nothing of the writer (D-082). The rows that do not count are those Pick one issue leaves out: the earliest
    // listed in attempts.not_counted, as many as it left out, so that a row listed past its limit counts here as it does
    // there. A handover whose review no later row took up, still review_due or reviewing, is passed over too: Pick one issue
    // counts it, but its change was never reviewed, so it says nothing of how the writer did. A row with no cause is named by
    // its outcome, such as a pull request after which a person put the ready label back, and the router answers that a
    // person decides.
    const listed = Array.isArray((config.attempts || {}).not_counted) ? config.attempts.not_counted : [];
    // The earliest attempts whose model gave no answer that Pick one issue left out are passed over the same way (D-146).
    const unansweredLeft = made.filter((r) => r.cause === 'run_no_answer' && !listed.includes(Number(r.id))).sort(order).filter((r, i) => i < (Number(pick.attempts_no_answer) || 0));
    const leftOut = new Set(made.filter((r) => listed.includes(Number(r.id))).sort(order).filter((r, i) => i < (Number(pick.attempts_not_counted) || 0)).concat(unansweredLeft).map((r) => Number(r.id)));
    const unreviewed = (r) => !r.cause && (r.outcome === 'review_due' || r.outcome === 'reviewing');
    const last = latest(made.filter((r) => !leftOut.has(Number(r.id)) && !unreviewed(r) && !String(r.cause || '').startsWith('gate_') && !String(r.cause || '').startsWith('budget_')));
    const v = variantOf(last);
    const cause = last ? String(last.cause || last.outcome || '') : '';
    const word = last && last.review_next_attempt !== null && last.review_next_attempt !== undefined ? String(last.review_next_attempt) : '';
    if (!last) detail = 'no earlier attempt counts and ended in a way the router can be told of, so the attempt before this one cannot be named';
    else if (!v || !CAUSE.test(cause) || !WORDS.includes(word)) detail = 'the row ' + cut(String(last.id), 20) + ' of the attempt before names no model, effort, cause or word the router takes';
    else earlier = { model: v.model, effort: v.effort, cause, review_next_attempt: word };
  }
} else if (pick.stage === 'update') {
  // The variant that wrote the pull request is that of the live write that opened it, from the branch it was opened from, and
  // the difficulty is that of the set of agreed tests the write worked against.
  const pull = pick.pull_request || {};
  const opening = latest(rows.filter((r) => r.source === 'loop' && r.stage === 'write' && r.issue_key === key && Number(r.pr_number) > 0
    && Number(r.pr_number) === Number(pull.number) && r.branch === pull.head_ref));
  writer = variantOf(opening);
  if (!opening) detail = 'the Run log holds no row of the write that opened the pull request';
  else if (!writer) detail = 'the row ' + cut(String(opening.id), 20) + ' that opened the pull request names no model and effort the router takes';
  else difficulty = difficultyOf(opening.tests_tag, opening.base_sha);
}
const ask = detail === '' ? { source: 'loop', mode: 'shadow', stage: pick.stage, difficulty, attempt, earlier, pull_request_writer: writer } : null;
return [{ json: { ask, detail: cut(detail, 300) } }];`
    }
  }
});

// No credential: the control service is reached inside the Docker network. Whatever the answer, or none, the execution goes on.
// When no ask could be composed, the node still sends null, the control service refuses it, and Weigh the route records the
// detail Compose the route ask gave, not the refusal.
const askTheRouter = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Ask the router', position: at('Ask the router'),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.control }}/route'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Compose the route ask").first().json.ask) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 10000 }
    }
  }
});

// The answer is taken only when it has the form of schemas/route.schema.json and names a configured model. Anything else is
// recorded as the rule error with a detail the workflow writes. Nothing here has an ok or a cause, so the route never ends
// or changes the attempt.
const weighTheRoute = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Weigh the route', position: at('Weigh the route'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
const config = $('Parse configuration').first().json.config;
const composed = $('Compose the route ask').first().json;
const ask = composed.ask && typeof composed.ask === 'object' ? composed.ask : null;
const res = $input.first().json || {};
const body = res.body;
const RULES = ['default', 'no_choice', 'same_variant', 'stronger_variant', 'reference_last', 'pull_request_writer', 'person', 'planner_reference', 'budget'];
const WHYS = ['held_out', 'candidate', 'not_configured', 'budget'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const KEYS = ['rule', 'model', 'effort', 'provider', 'cost_cap_usd', 'passed_over', 'table'];
const MODEL = new RegExp('^[a-z0-9][a-z0-9.-]{0,63}$');
const PROVIDER = new RegExp('^[a-z][a-z0-9_-]{0,31}$');
const VERSION = new RegExp('^[0-9]{1,16}-[0-9a-f]{12}$');
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const exactly = (o, keys) => !!o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every((k) => own(o, k));
const isRoute = (b) => {
  if (!exactly(b, KEYS) || !RULES.includes(b.rule) || typeof b.table !== 'string' || !VERSION.test(b.table)) return false;
  // A variant passed over may be one the configuration lacks, which is what the reason not_configured says.
  if (!Array.isArray(b.passed_over) || b.passed_over.length > 66 || !b.passed_over.every((p) => exactly(p, ['model', 'effort', 'why'])
    && typeof p.model === 'string' && MODEL.test(p.model) && EFFORTS.includes(p.effort) && WHYS.includes(p.why))) return false;
  if (b.rule === 'person' || b.rule === 'budget') return b.model === null && b.effort === null && b.provider === null && b.cost_cap_usd === null;
  return typeof b.model === 'string' && own(config.models, b.model) && EFFORTS.includes(b.effort) && typeof b.provider === 'string' && PROVIDER.test(b.provider)
    && typeof b.cost_cap_usd === 'number' && Number.isFinite(b.cost_cap_usd) && b.cost_cap_usd > 0 && b.cost_cap_usd <= 100000;
};
// The control service's own text of an error, on one line, and only when it is text.
const plain = (t) => String(t).replace(/[\\u0000-\\u001f\\u007f-\\u009f]+/g, ' ').replace(/\\s+/g, ' ').trim();
let detail = '';
if (!ask) detail = composed.detail || 'no ask was made';
else if (typeof res.statusCode !== 'number') detail = 'no answer from the control service';
else if (res.statusCode !== 200) detail = 'status ' + res.statusCode + (body && typeof body === 'object' && typeof body.error === 'string' ? ': ' + plain(body.error) : '');
else if (!isRoute(body)) detail = 'status 200, and the answer is not a route';
const b = detail === '' ? body : null;
return [{ json: {
  route_mode: 'shadow',
  route_rule: b ? b.rule : 'error',
  route_model: b && b.model !== null ? b.model : '',
  route_effort: b && b.effort !== null ? b.effort : '',
  route_cost_cap_usd: b ? b.cost_cap_usd : null,
  route_difficulty: ask && typeof ask.difficulty === 'string' ? ask.difficulty : '',
  route_ask: ask ? JSON.stringify(ask) : '',
  route_passed_over: b ? JSON.stringify(b.passed_over.map((p) => ({ model: p.model, effort: p.effort, why: p.why }))) : '',
  route_table: b ? b.table : '',
  route_detail: cut(detail, 300),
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
if (!(config.reviewer.caps && config.reviewer.caps.cost_usd > 0)) throw new Error('the configuration has no reviewer.caps');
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
// The review is a run as well, at the reviewer's cap (D-092). A live write's review runs in an execution of its own after CI,
// which holds it then, so here it is held only for a replay, which reviews in the same execution, and for that later one.
if (pick.takeover) add('review', config.reviewer.model, config.reviewer.caps.cost_usd);
else if (pick.stage === 'plan' && pick.no_criteria !== true) add('run', pick.model_id, pick.run_body.caps.cost_usd);
else if (pick.stage === 'write') {
  add('run', pick.model_id, pick.run_body.caps.cost_usd);
  if (pick.replay === true) add('review', config.reviewer.model, config.reviewer.caps.cost_usd);
}
// A replay of the review stage applies a prepared change, which costs nothing, and holds its review alone (D-157).
else if (pick.stage === 'review' && pick.replay === true) add('review', config.reviewer.model, config.reviewer.caps.cost_usd);
// A ref names this execution and what is held under it, with the time the execution started, so that no two executions share
// one. The run has a ref of its own: the runner asks the ledger about the ref a run names and caps the run at all that is held
// under it, so nothing but the run may be held there (D-064). So has the review's run. The gate has one ref for each provider.
const stamp = String(base.started_at).replace(/[^0-9T]/g, '').slice(0, 15);
const groupOf = (x) => (x.what === 'run' || x.what === 'review' ? x.what : x.provider);
const groups = [...new Set(parts.map(groupOf))].sort();
const holds = groups.map((group) => {
  const mine = parts.filter((x) => groupOf(x) === group);
  // A note for whoever reads the ledger, in the letters the ledger takes.
  const note = [...new Set(mine.map((x) => x.model))].join('/').slice(0, 100);
  return {
    ref: 'e' + $execution.id + '-' + stamp + '-' + group,
    kind: group === 'run' || group === 'review' ? 'run' : 'requests',
    provider: mine[0].provider,
    usd: Math.ceil(mine.reduce((sum, x) => sum + x.usd, 0) * 1e6) / 1e6,
    parts: mine,
    model: new RegExp('^[a-z0-9][a-z0-9./_-]*$').test(note) ? note : 'other',
    issue_key: pick.issue.key,
    source: pick.replay === true ? 'replay' : 'loop',
  };
});
// An update holds the gate's request here and nothing more. A writer who settles a merge is held for once the merge is known
// to be in conflict, and the review of what it settled in the execution that takes the review up.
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
      jsCode: `// text.js: ran
// One notice for each provider and month. A month already told of is not told of again, and a table that could not be
// read counts as nothing told, since one notice too many is the smaller harm. The refusal is that of the hold for settling
// a merge when that hold was asked for and refused, and otherwise that of the hold before the gate (D-146).
const settling = ran('Assess the settling budget') ? $('Assess the settling budget').first().json : null;
const fromSettling = settling !== null && settling.ok !== true;
const budget = fromSettling ? settling : $('Assess the budget').first().json;
const pick = $('Pick one issue').first().json;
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
// Once every month the line refused is told of, a live plan or write refused before the gate ends with no row (D-146). What
// it held at another provider is closed at nothing first. A replay writes its row for its set, a takeover sends its issue
// back to Todo, an update's rows are what the look at open pull requests reads, a refusal of the settling hold comes after
// the gate asked, and a hold that may have been made is closed from the record, so each of them writes its row.
if (fresh.length === 0) {
  const quiet = !fromSettling && budget.cause === 'budget_month' && pick.replay !== true && !pick.takeover && ['plan', 'write'].includes(pick.stage)
    && Array.isArray(budget.lost) && budget.lost.length === 0;
  return [{ json: { none: true, quiet } }];
}
const text = fresh.map((f) => 'The budget ' + f.mark + 'is spent to its stop line: USD ' + f.asked_usd + ' was asked for one attempt and ' + (typeof f.free_usd === 'number' ? 'USD ' + f.free_usd : f.free_usd) + ' is free this month.').join(' ')
  + ' The loop starts nothing that needs ' + [...new Set(fresh.map((f) => f.provider))].join(' or ') + ' until the month turns in UTC or the line is raised in the configuration. It asks again every five minutes. A later plan or write that this line refuses before the check that every issue passes writes no row, and other refusals write one each time.';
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

// A month already told of, refused before the gate in a live plan or write, ends here with no row and nothing in Linear (D-146).
const toldAlready = ifElse({
  version: 2.2,
  config: {
    name: 'Told already?', position: at('Told already?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.quiet === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// What the refused execution held at another provider was never used, since nothing was asked, so it is closed at nothing.
const freeTheHolds = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Free the holds', position: at('Free the holds'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const budget = $('Assess the budget').first().json;
return (Array.isArray(budget.held) ? budget.held : []).map((h) => ({ json: { ref: h.ref, provider: h.provider, usd: 0, model: h.model, issue_key: h.issue_key, source: h.source } }));`
    }
  }
});

// A close that fails leaves the hold in the ledger, where scripts/ledger.py open lists it for a person to settle.
const settleTheFreedHolds = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Settle the freed holds', position: at('Settle the freed holds'),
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

// A hold that could not be closed at nothing is told of, since the execution writes no row from which a person would see it.
const checkTheFreedHolds = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the freed holds', position: at('Check the freed holds'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
const freed = $('Free the holds').all().map((i) => i.json);
// What the ledger answered, read by name.
const answers = $('Settle the freed holds').all().map((i) => i.json);
const open = [];
freed.forEach((h, i) => {
  const a = answers[i] && typeof answers[i] === 'object' ? answers[i] : {};
  const b = a.body && typeof a.body === 'object' ? a.body : {};
  if (!(a.statusCode === 200 && b.settled === true && b.ref === h.ref)) open.push(h.ref + ' at ' + h.provider + ' (' + (typeof a.statusCode === 'number' ? 'status ' + a.statusCode : 'no answer') + ')');
});
if (open.length === 0) return [];
const pick = $('Pick one issue').first().json;
const text = 'The ' + pick.stage + ' of ' + pick.issue.key + ' was refused by a month' + String.fromCharCode(39) + 's line already told of and ended without a row, and '
  + (open.length === 1 ? 'one hold it made' : open.length + ' holds it made') + ' could not be closed at nothing: ' + cut(open.join(', '), 600)
  + '. Settle each at USD 0 with scripts/ledger.py, after scripts/ledger.py open has shown it still held.';
return [{ json: { at: new Date().toISOString(), event: 'holds_not_freed', text, workflow: 'Issue to pull request', execution_id: String($execution.id), sent: false, seen: false } }];`
    }
  }
});

const writeTheFreedHoldsNotice = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the freed holds notice', position: at('Write the freed holds notice'),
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
      jsCode: `// text.js: cut
const base = $('Parse configuration').first().json;
const config = base.config;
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
const fillWith = (text, vals) => text.replace(/\\{\\{(\\w+)\\}\\}/g, (m, k) => (k in vals ? String(vals[k]) : m));
const fill = (text) => fillWith(text, values);
// SHA-256 of a text's UTF-8 bytes, written out here because a Code node may not load modules.
const sha256 = (text) => {
  const bytes = [];
  for (let i = 0; i < text.length; i++) {
    let c = text.charCodeAt(i);
    if (c >= 0xd800 && c < 0xdc00 && i + 1 < text.length) {
      const d = text.charCodeAt(i + 1);
      if (d >= 0xdc00 && d < 0xe000) { c = 0x10000 + ((c - 0xd800) * 1024) + (d - 0xdc00); i++; }
    }
    if (c >= 0xd800 && c < 0xe000) c = 0xfffd;
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  const bits = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? Math.floor(bits / Math.pow(2, i * 8)) & 255 : (bits >>> (i * 8)) & 255);
  const K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const r = (x, n) => (x >>> n) | (x << (32 - n));
  const w = new Array(64);
  for (let o = 0; o < bytes.length; o += 64) {
    for (let t = 0; t < 16; t++) w[t] = ((bytes[o + 4 * t] << 24) | (bytes[o + 4 * t + 1] << 16) | (bytes[o + 4 * t + 2] << 8) | bytes[o + 4 * t + 3]) | 0;
    for (let t = 16; t < 64; t++) {
      const s0 = r(w[t - 15], 7) ^ r(w[t - 15], 18) ^ (w[t - 15] >>> 3);
      const s1 = r(w[t - 2], 17) ^ r(w[t - 2], 19) ^ (w[t - 2] >>> 10);
      w[t] = (w[t - 16] + s0 + w[t - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const t1 = (h + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[t] + w[t]) | 0;
      const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  }
  return H.map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
};
// The label with which a person releases a hold of the classifier (D-079). It is left out of the question, so that putting
// it on does not change the question whose hold it releases.
const releaseLabel = typeof g.release_label === 'string' && g.release_label !== '' ? g.release_label : null;
// What the gate reads, the random marker left out: the issue as the rules and the classifier get it, all its labels but the
// release label, the classifier, its settings and its instructions. An execution that asks keeps the hash of this with the
// hash of the policy the control service applied, and a later one that would ask the very same question may take an allow it
// got, or go ahead on a release of the hold it got.
const inputSha = sha256(JSON.stringify({
  issue: { key: issue.key, kind, requester, title: issue.title, text: issue.text },
  labels: issue.labels.map(String).filter((l) => l !== releaseLabel).sort(),
  classifier: { model: modelId, api_model: model.api_model, upstream: model.upstream, api_version: g.classifier.api_version, max_tokens: g.classifier.max_output_tokens },
  system: config.prompts.gate_system,
  task: fillWith(config.prompts.gate_task, { ...values, marker: '' }),
}));
// The allow that may be reused: the latest one that an execution of the loop asked the classifier for, about this issue,
// with the same hash, within gate.reuse_hours. A hold, a refusal and an answer that was itself reused are never taken. A
// replay and a stored configuration without reuse_hours ask every time.
const hours = typeof g.reuse_hours === 'number' && Number.isFinite(g.reuse_hours) && g.reuse_hours > 0 ? g.reuse_hours : 0;
const now = Date.parse(base.started_at);
const at = (r) => (typeof r.started_at === 'string' ? Date.parse(r.started_at) : NaN);
const live = base.replay === null && pick.replay === false && ['plan', 'write', 'update'].includes(pick.stage);
// Only a row that shows the classifier really answered is a source: its own word was allow, and it carries the classifier's
// tokens or cost. A row that reused an answer has neither, so it is never taken for one, even when its gate_reused_from
// reads back empty, and an answer lasts reuse_hours from the execution that asked for it.
const answered = (r) => r.gate_classifier === 'allow' && (Number(r.gate_cost_usd) > 0 || Number(r.gate_input_tokens) > 0 || Number(r.gate_output_tokens) > 0);
// The row of an execution that took a review over carries the gate's answer of the execution that handed it over, which
// asked. It asked nothing itself, so it is never a source, and the answer lasts from the row that asked (D-104).
const tookOver = (r) => Number(r.review_of) > 0;
// Rows that cannot be read leave nothing to reuse.
// text.js: ran
const reusable = live && hours > 0 && Number.isFinite(now) && ran('Read the planned tests') ? $('Read the planned tests').all().map((i) => i.json).filter((r) => r.source === 'loop'
  && ['plan', 'write', 'update'].includes(r.stage) && r.issue_key === issue.key && r.gate_outcome === 'allow' && !(Number(r.gate_reused_from) > 0) && answered(r) && !tookOver(r)
  && Number.isInteger(r.id) && r.id > 0 && typeof r.gate_hash === 'string' && new RegExp('^[0-9a-f]{64}:[0-9a-f]{64}:[0-9a-f]{64}$').test(r.gate_hash)
  && r.gate_hash.slice(0, 64) === inputSha && Number.isFinite(at(r)) && at(r) <= now && now - at(r) <= hours * 3600000)
  .sort((x, y) => at(x) - at(y) || x.id - y.id) : [];
const reuse = reusable.length > 0 ? reusable[reusable.length - 1] : null;
// A hold that a person may release (D-079), when the issue carries the release label in a live run. It is the latest row of
// this issue in which the gate decided, at the plan, write or update stage of the loop, and only if there the classifier
// itself asked for a person while the written rules allowed the issue, no answer was reused or hold released, and no later
// row released it already. The question asked then must be the question now. A refusal, a hold by a rule, an answer that
// could not be read and a gate that gave no decision are never released. Neither is a hold whose concerns include one
// outside these, which leaves out credentials, CI and releases (the closed areas a classifier can name), text that tries
// to instruct the agent, work the package leaves out and any concern not known here.
const RELEASABLE = ['unclear_request', 'specification_or_recordings', 'licence', 'dependencies', 'other_host', 'service_terms'];
const rowsRead = live && ran('Read the planned tests') ? $('Read the planned tests').all().map((i) => i.json) : [];
const decided = rowsRead.filter((r) => r.source === 'loop' && ['plan', 'write', 'update'].includes(r.stage) && r.issue_key === issue.key
  && Number.isInteger(r.id) && r.id > 0 && ['allow', 'person', 'refuse'].includes(r.gate_outcome)).sort((x, y) => x.id - y.id);
const latest = decided.length > 0 ? decided[decided.length - 1] : null;
const releasedAlready = (id) => rowsRead.some((r) => r.overruled === 'gate' && Number(r.overruled_row) === id);
const held = releaseLabel !== null && issue.labels.map(String).includes(releaseLabel) && latest !== null
  && latest.outcome === 'gate_person' && latest.gate_outcome === 'person' && latest.gate_cause === 'classifier' && latest.gate_classifier === 'person'
  && !(Number(latest.gate_reused_from) > 0) && !(typeof latest.overruled === 'string' && latest.overruled !== '') && !releasedAlready(latest.id)
  && typeof latest.gate_hash === 'string' && new RegExp('^[0-9a-f]{64}:[0-9a-f]{64}:[0-9a-f]{64}$').test(latest.gate_hash) && latest.gate_hash.slice(0, 64) === inputSha
  && typeof latest.finished_at === 'string' && Number.isFinite(Date.parse(latest.finished_at))
  && (String(latest.gate_concerns || '') === '' ? [] : String(latest.gate_concerns).split(',')).every((x) => RELEASABLE.includes(x)) ? latest : null;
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
  input_sha: inputSha,
  // The row whose allow may be reused, once the written rules have been applied again, or 0.
  reuse_from: reuse ? reuse.id : 0,
  reuse_hash: reuse ? reuse.gate_hash : '',
  // The row whose hold a person may have released, or 0, with what the hold was of and when its execution ended. A release
  // counts only when Linear shows that a person put the label on after that.
  release_from: held ? held.id : 0,
  release_hash: held ? held.gate_hash : '',
  release_after: held ? held.finished_at : '',
  release_concerns: held ? cut(String(held.gate_concerns || ''), 300) : '',
  started_ms: Date.now(),
} }];`
    }
  }
});

// An allow that may be reused is taken only when the written rules, applied again now, allow the issue under the policy
// that allowed it then. A hold that a person may have released goes the same way first (D-079). The rules involve no model.
const reusePossible = ifElse({
  version: 2.2,
  config: {
    name: 'Reuse possible?', position: at('Reuse possible?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.reuse_from > 0 || $json.release_from > 0 }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const checkTheRules = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Check the rules', position: at('Check the rules'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.control }}/gate/rules'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.issue) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const weighTheEarlierAnswer = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Weigh the earlier answer', position: at('Weigh the earlier answer'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
const compose = $('Compose the gate').first().json;
const res = $input.first().json;
const b = res.statusCode === 200 && res.body && typeof res.body === 'object' ? res.body : null;
const policy = b && typeof b.policy_sha256 === 'string' && new RegExp('^[0-9a-f]{64}$').test(b.policy_sha256) ? b.policy_sha256 : '';
// The hash of what else decides in the control service: its compiled code, the schema files it reads, the version of node
// and its manifest, which pins the exact version of each package the service names. The manifest is its package.json. A new
// image with other code, schemas, pins or node gives another, and an answer without one is never matched. The hash does not
// read the installed packages, nor the root package-lock.json, which alone pins what those packages depend on in turn, so an
// image rebuilt with only such a package changed gives the same hash.
const service = b && typeof b.service_sha256 === 'string' && new RegExp('^[0-9a-f]{64}$').test(b.service_sha256) ? b.service_sha256 : '';
// The rules allow the issue now, and the policy, the service and the question are those of the allow that may be reused.
const allows = b !== null && b.outcome === 'allow' && Array.isArray(b.rules);
const hash = policy && service ? compose.input_sha + ':' + policy + ':' + service : '';
const reuse = allows && hash !== '' && hash === compose.reuse_hash;
// A hold a person may have released goes further only when the rules allow the issue now and the question and the policy
// are those of the hold (D-079). The service's own hash is not compared: a person read the issue as it was asked about, and
// the rules of the service run again now. Who put the label on, and when, is read from Linear next.
const heldParts = typeof compose.release_hash === 'string' ? compose.release_hash.split(':') : [];
const releasePossible = !reuse && allows && compose.release_from > 0 && policy !== '' && heldParts.length === 3
  && heldParts[0] === compose.input_sha && heldParts[1] === policy;
// A query and nothing else: the labels the issue carries, by id and name, and its newest changes, with who made each.
const releaseQuery = releasePossible ? {
  query: 'query Release($id: String!) { issue(id: $id) { labels(first: 100) { nodes { id name } } history(first: 250, orderBy: createdAt) { pageInfo { hasNextPage } nodes { createdAt addedLabelIds removedLabelIds actor { name app } botActor { type } } } } }',
  variables: { id: String($('Choose the issue').first().json.issue.id) },
} : null;
// What goes on to the classifier, when the answer is not taken, is what Compose the gate made.
return [{ json: { ...compose, reuse, release_possible: releasePossible, release_query: releaseQuery, gate_hash: hash, policy_sha256: policy,
  rules: allows ? cut(b.rules.map(String).join(','), 500) : '' } }];`
    }
  }
});

const reuseTheAnswer = ifElse({
  version: 2.2,
  config: {
    name: 'Reuse the answer?', position: at('Reuse the answer?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.reuse === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// A person releases a hold of the classifier with a label in Linear (D-079). Nobody else is asked: the loop's agents have no
// access to Linear, and no node of any workflow puts that label on an issue.
const releasePossible = ifElse({
  version: 2.2,
  config: {
    name: 'Release possible?', position: at('Release possible?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.release_possible === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const readTheRelease = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Read the release',
    credentials: { linearApi: newCredential('Linear account') }, position: at('Read the release'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.release_query) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

const weighTheRelease = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Weigh the release', position: at('Weigh the release'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
const weighed = $('Weigh the earlier answer').first().json;
const config = $('Parse configuration').first().json.config;
const name = config.gate.release_label;
const res = $input.first().json || {};
// Linear's answer: the labels the issue carries now and its changes. An answer with errors, or none, releases nothing. A
// release is weighed only on the whole history, so an issue with more changes than one page holds, or an answer that does
// not say whether more follow, releases nothing, whichever end of the history the page holds.
const got = !res.errors && res.data && res.data.issue && typeof res.data.issue === 'object' ? res.data.issue : null;
const issue = got && got.history && got.history.pageInfo && got.history.pageInfo.hasNextPage === false ? got : null;
const nodes = (c) => (c && Array.isArray(c.nodes) ? c.nodes : []);
// The release label as the issue carries it now, by its id. A label of another name, or one taken off since, is not it.
const ids = issue ? nodes(issue.labels).filter((l) => l && typeof l.id === 'string' && l.id !== '' && typeof name === 'string' && name !== '' && l.name === name).map((l) => l.id) : [];
const at = (e) => (e && typeof e.createdAt === 'string' ? Date.parse(e.createdAt) : NaN);
// The newest change that put it on. Linear names the user whose account made a change as its actor, with app false for
// an account that is no installed application, and names an automation or an integration that made a change as its bot,
// with no actor. A change with a named actor, app false and no bot is counted. That keeps out Linear's automations and
// integrations and nothing else: a change made with the loop's own key and one made by a session through a connector
// show the same account, app false and no bot, so this cannot tell either from a change by hand. That no code and no
// session puts this label on is a rule of the runbook, and a test holds the loop's code to it. Changes of the same time
// come back in either order, so when several put it on at the newest time, each must pass.
const puts = (issue ? nodes(issue.history) : []).filter((e) => e && Array.isArray(e.addedLabelIds) && e.addedLabelIds.some((id) => ids.includes(id)) && Number.isFinite(at(e)));
const newest = puts.length > 0 ? Math.max(...puts.map(at)) : NaN;
const lastPuts = puts.filter((e) => at(e) === newest);
// text.js: plainName as plain
const nameOf = (e) => (e.actor && typeof e.actor === 'object' && typeof e.actor.name === 'string' ? plain(e.actor.name) : '');
const counted = (e) => nameOf(e) !== '' && e.actor.app === false && (e.botActor === null || e.botActor === undefined);
const put = lastPuts.length > 0 ? lastPuts[0] : null;
const by = put ? nameOf(put) : '';
const person = lastPuts.length > 0 && lastPuts.every(counted) && lastPuts.every((e) => nameOf(e) === by);
// It releases the hold only when it was put on after the execution that held the issue had ended, and strictly after the
// newest change that took the ready label off, which is the hold's own report as Linear dates it by its own clock. A label
// put on in the same request as that change has the same time and does not count, whatever order Linear returns them in. n8n's clock
// and Linear's need not agree, and a history without that change releases nothing.
const after = Date.parse(weighed.release_after);
const ready = config.linear && typeof config.linear.label_ready === 'string' ? config.linear.label_ready : '';
const offs = (issue ? nodes(issue.history) : []).filter((e) => e && ready !== '' && Array.isArray(e.removedLabelIds) && e.removedLabelIds.includes(ready) && Number.isFinite(at(e)))
  .sort((x, y) => at(y) - at(x));
const heldAt = offs.length > 0 ? at(offs[0]) : NaN;
const release = weighed.release_possible === true && person && Number.isFinite(after) && at(put) > after && Number.isFinite(heldAt) && at(put) > heldAt;
return [{ json: { ...weighed, release, release_by: release ? by : '', release_at: release ? new Date(at(put)).toISOString() : '',
  release_label_id: release ? put.addedLabelIds.find((id) => ids.includes(id)) : '' } }];`
    }
  }
});

const takeTheRelease = ifElse({
  version: 2.2,
  config: {
    name: 'Take the release?', position: at('Take the release?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.release === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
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
    name: 'Ask the classifier with the Anthropic key',
    credentials: { anthropicApi: newCredential('Anthropic account') }, position: at('Ask the classifier with the Anthropic key'),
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
    name: 'Ask the classifier with the Fireworks key',
    credentials: { httpBearerAuth: newCredential('Bearer Auth account') }, position: at('Ask the classifier with the Fireworks key'),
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
      jsCode: `// text.js: cut
// text.js: ran
const first = (name) => (ran(name) ? $(name).first().json : null);
const config = $('Parse configuration').first().json.config;
const compose = $('Compose the gate').first().json;
const asked = first('Ask the classifier with the Anthropic key') || first('Ask the classifier with the Fireworks key');
const res = $input.first().json;
// A hold of the classifier that a person released (D-079), which the written rules allowed again under the policy of the
// hold, on the same question. Nothing was asked of a model, so the row carries no cost, no tokens and no word of the
// classifier. It names the row that held, the person Linear gives for the label and the classifier's concerns there. The
// mark that takes the issue also takes the label off, so the release serves this ask alone.
const released = first('Weigh the release');
if (released !== null && released.release === true) {
  const pick = $('Pick one issue').first().json;
  const mark = pick.mark_in_progress;
  return [{ json: { ok: true, retry: false, cause: '', detail: '', note: '',
    mark: {
      query: 'mutation Start($id: String!, $state: String!, $label: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success issue { state { id } } } issueRemoveLabel(id: $id, labelId: $label) { success } }',
      variables: { id: mark.variables.id, state: mark.variables.state, label: released.release_label_id },
    },
    gate: {
      outcome: 'allow', cause: '', rules: released.rules, classifier: '', concerns: '', errors: '', model: compose.model_id, cost_usd: null, input_tokens: null, output_tokens: null,
      seconds: Math.round((Date.now() - compose.started_ms) / 1000), policy: released.policy_sha256.slice(0, 12), hash: released.gate_hash, reused_from: null,
      overruled: { of: 'gate', row: compose.release_from, by: released.release_by, at: released.release_at, reason: compose.release_concerns },
    } } }];
}
// An allow reused from an earlier row, which the written rules allowed again under the same policy. Nothing was asked of
// a model, so the row carries no cost, no tokens and no word of the classifier, and names the row that asked.
const weighed = first('Weigh the earlier answer');
if (weighed !== null && weighed.reuse === true) {
  return [{ json: { ok: true, retry: false, cause: '', detail: '', note: '', gate: {
    outcome: 'allow', cause: '', rules: weighed.rules, classifier: '', concerns: '', errors: '', model: compose.model_id, cost_usd: null, input_tokens: null, output_tokens: null,
    seconds: Math.round((Date.now() - compose.started_ms) / 1000), policy: weighed.policy_sha256.slice(0, 12), hash: weighed.gate_hash, reused_from: weighed.reuse_from,
    overruled: null,
  } } }];
}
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
  // The hash of what was asked with the policy's, kept so that a later execution can tell the same question.
  hash: '',
  reused_from: null,
  // A person's release of a hold, when there was one.
  overruled: null,
  // Whether the classifier was asked, and the status of its answer, null for none. Build the record names its provider in
  // the row when it gave no answer (D-146).
  asked: !!asked,
  asked_status: asked && typeof asked.statusCode === 'number' ? asked.statusCode : null,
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
  gate.rules = cut((v.rules && Array.isArray(v.rules.rules) ? v.rules.rules : []).map(String).join(','), 500);
  // What the classifier said when its answer could be read, and otherwise what was the matter with it.
  gate.classifier = c.model_output === 'valid' ? String(c.outcome) : String(c.model_output || '');
  gate.concerns = cut((Array.isArray(c.concerns) ? c.concerns : []).map(String).join(','), 300);
  // Which checks an answer that could not be used failed, and at which field. Both are names the control service
  // takes from its own schema. The answer itself stays there.
  gate.errors = cut([...new Set((Array.isArray(c.errors) ? c.errors : []).map((e) => {
    const rule = e && typeof e.rule === 'string' && /^[A-Za-z_]{1,40}$/.test(e.rule) ? e.rule : '';
    const at = e && typeof e.pointer === 'string' && new RegExp('^(/[A-Za-z0-9_()]{1,40}){1,6}$').test(e.pointer) ? e.pointer : '';
    return rule ? rule + at : '';
  }).filter((x) => x !== ''))].slice(0, 10).join(','), 300);
  gate.policy = cut(v.policy_sha256 || '', 12);
  // What was asked, the policy and the rest of what decides in the control service. Without both hashes no later
  // execution can reuse the answer.
  const hex = (x) => typeof x === 'string' && new RegExp('^[0-9a-f]{64}$').test(x);
  gate.hash = hex(v.policy_sha256) && hex(v.service_sha256) ? compose.input_sha + ':' + v.policy_sha256 + ':' + v.service_sha256 : '';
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
    name: 'Mark in progress',
    credentials: { linearApi: newCredential('Linear account') }, position: at('Mark in progress'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      // An issue whose hold a person released has the label of the release taken off in the same request (D-079).
      jsonBody: expr('{{ JSON.stringify(($("Assess the gate").isExecuted && $("Assess the gate").first().json.mark) || $("Pick one issue").first().json.mark_in_progress) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

// Nothing is made or started for an issue that Linear did not take out of the ready queue: with it still there, the next
// execution would take it again while this one's writer runs, under the same number. The budget and the gate come first,
// since the gate decides before an issue is marked (D-041). The run's hold is then closed at nothing.
const checkTheMark = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the mark', position: at('Check the mark'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
const config = $('Parse configuration').first().json.config;
const res = $('Mark in progress').first().json || {};
const u = res.data && res.data.issueUpdate && typeof res.data.issueUpdate === 'object' ? res.data.issueUpdate : null;
const state = u && u.issue && u.issue.state && typeof u.issue.state.id === 'string' ? u.issue.state.id : '';
// The mark of a released hold also takes the release label off (D-079). Linear's schema lets neither field of that
// mutation be null, so an error in the removal empties the whole answer, and the attempt ends here as for any mark that
// was not confirmed. The row of the attempt still records the release as used.
// The mark of a released ask counts only when Linear says the label came off. Two executions started together can weigh
// the same release, and the second then finds it off already.
const released = (() => { try { return $('Assess the gate').isExecuted === true && !!$('Assess the gate').first().json.mark; } catch (e) { return false; } })();
const removed = !released || !!(res.data && res.data.issueRemoveLabel && res.data.issueRemoveLabel.success === true);
const ok = !res.errors && u !== null && u.success === true && state === config.linear.states['In Progress'] && removed;
let detail = '';
if (!ok) {
  const said = res.errors ? 'errors ' + cut(JSON.stringify(res.errors), 200)
    : !removed && u !== null && u.success === true && state === config.linear.states['In Progress'] ? 'the release label was not taken off'
    : (u === null ? 'no answer that could be read' : 'success ' + String(u.success) + ', ' + (state ? 'another state' : 'no state'));
  detail = 'Linear did not confirm the issue In Progress: ' + said;
}
return [{ json: { ok, cause: ok ? '' : 'mark_not_taken', detail } }];`
    }
  }
});

const marked = ifElse({
  version: 2.2,
  config: {
    name: 'Marked?', position: at('Marked?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The notes of earlier attempts as the writer would get them, read by the runner's scan before anything is made. Prepare run
// quotes a note only when this answered and found nothing in it.
const scanTheEarlierNotes = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Scan the earlier notes', position: at('Scan the earlier notes'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/identity-scan'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Pick one issue").first().json.notes_scan) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

const createWorkspace = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Create workspace',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('Create workspace'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Pick one issue").first().json.workspace_body) }}'),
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
      jsCode: `// text.js: cut
// text.js: ran
const pick = $('Pick one issue').first().json;
const res = $input.first().json;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const made = res.statusCode === 201 && typeof body.workspace_id === 'string';
const update = pick.stage === 'update';
// A replay of the review stage applies a prepared change in place of a writer's run, and holds nothing for one (D-157).
const prepared = pick.stage === 'review';
const asked = !!(pick.workspace_body && pick.workspace_body.merge);
const sha = (v) => typeof v === 'string' && new RegExp('^[0-9a-f]{40}([0-9a-f]{24})?$').test(v);
const paths = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : null);
// The runner's account of the merge it was asked for. One that cannot be read is no merge.
const m = made && asked && body.merge && typeof body.merge === 'object' ? body.merge : null;
let merge = null;
// A merge of any other branch than the configured default branch is no merge of it, and the attempt ends.
const otherBranch = m !== null && m.default_branch !== pick.default_branch;
if (m && !otherBranch && ['up_to_date', 'merged', 'conflict'].includes(m.outcome) && sha(m.default_sha) && sha(m.head_sha) && paths(m.conflicts) && paths(m.appended)
  && (m.outcome !== 'conflict' || (Number.isInteger(m.marker_size) && m.marker_size >= 7 && m.marker_size < 200 && m.conflicts.length > 0))) {
  merge = { outcome: m.outcome, default_branch: m.default_branch, default_sha: m.default_sha, head_sha: m.head_sha, conflicts: paths(m.conflicts), appended: paths(m.appended), marker_size: m.outcome === 'conflict' ? m.marker_size : null };
}
// A merge the runner refused names its reason in a code of its own, and the paths concerned. Every such code ends the
// attempt, a code this workflow does not know as well, and nothing is left of the workspace.
const refusedCode = !made && res.statusCode === 409 && typeof body.code === 'string' && new RegExp('^merge_[a-z0-9_]{1,60}$').test(body.code) ? body.code : '';
const refusedPaths = refusedCode ? (paths(body.paths) || []) : [];
// The body that starts the run names the reservation made for it. The runner takes the run's cost cap from what the ledger
// holds under that ref, so no cap for the cost is sent, and a run without a reservation is not asked for at all. A replay of a
// write also holds its review under a hold of the kind run, so the writer's hold is the one that holds the run's part, and
// never the first of its kind (D-149).
const hold = $('Plan the spend').all().map((i) => i.json).find((h) => h.kind === 'run' && Array.isArray(h.parts) && h.parts.some((p) => p.what === 'run'));
// A note of an earlier attempt is quoted to the writer only when the runner's scan read it word for word as it is quoted, in
// Scan the earlier notes, and found nothing in it. A scan that gave no answer that can be read, or a finding that names no
// note, leaves every note out, and the writer is told that what was found is not available.
const notes = Array.isArray(pick.earlier_notes) ? pick.earlier_notes : [];
const scanRes = notes.length > 0 && ran('Scan the earlier notes') ? ($('Scan the earlier notes').first().json || {}) : null;
const scanBody = scanRes && scanRes.statusCode === 200 && scanRes.body && typeof scanRes.body === 'object' ? scanRes.body : null;
const scanned = scanBody !== null && Array.isArray(scanBody.findings) && Array.isArray(scanBody.mixed_script);
const flagged = scanned ? scanBody.findings.concat(scanBody.mixed_script).map((f) => (f && typeof f.name === 'string' ? f.name : '')) : [];
const quoted = scanned && !flagged.includes('') ? notes.map((n) => n.name).filter((n) => !flagged.includes(n)).sort() : [];
const notesLeftOut = notes.filter((n) => !quoted.includes(n.name)).map((n) => n.name + (scanned ? ': the scan found something in it' : ': the scan gave no answer'));
const task = pick.prompts && typeof pick.prompts[quoted.join(',')] === 'string' ? pick.prompts[quoted.join(',')] : (pick.run_body || {}).prompt;
const caps = { ...((pick.run_body && pick.run_body.caps) || {}) };
delete caps.cost_usd;
const maxFiles = pick.run_body && pick.run_body.policy ? pick.run_body.policy.max_files : null;
let cause = '';
let detail = '';
if (refusedCode) { cause = refusedCode; detail = refusedPaths.length === 0 ? 'no paths named' : cut('paths: ' + JSON.stringify(refusedPaths.slice(0, 20)) + (refusedPaths.length > 20 ? ' and ' + (refusedPaths.length - 20) + ' more' : ''), 600); }
else if (!made) { cause = 'workspace_failed'; detail = 'status ' + res.statusCode + ' ' + cut(body.error || '', 300); }
else if (asked && otherBranch) {
  cause = 'workspace_failed';
  detail = typeof m.default_branch === 'string' ? 'the runner merged ' + cut(JSON.stringify(m.default_branch), 120) + ', not the default branch ' + pick.default_branch : 'the runner did not name the branch it merged';
}
else if (asked && !merge) { cause = 'workspace_failed'; detail = 'the runner gave no account of the merge it was asked for'; }
// A writer starts only from the commit of the agreed tests, which its row keeps in base_sha and by which its attempt is
// counted. A workspace whose start commit is not given, or is another, ends the attempt before a run is asked for.
else if (pick.stage === 'write' && !(sha(body.base_sha) && body.base_sha === pick.tests_sha)) {
  cause = 'workspace_not_at_tests';
  detail = (sha(body.base_sha) ? 'the workspace starts at ' + body.base_sha.slice(0, 12) : 'the runner gave no start commit') + ', and the agreed tests are at ' + String(pick.tests_sha || 'no commit').slice(0, 12);
}
// A prepared change is applied only at the commit it was first made on, so that it applies as it was made and the review reads
// it from there.
else if (prepared && !(sha(body.base_sha) && body.base_sha === pick.start_sha)) {
  cause = 'workspace_not_at_start';
  detail = (sha(body.base_sha) ? 'the workspace starts at ' + body.base_sha.slice(0, 12) : 'the runner gave no start commit') + ', and the change was made on ' + String(pick.start_sha || 'no commit').slice(0, 12);
}
// A writer starts only from a merge that is done. One in conflict is left for a person, and nothing is started.
else if (!update && merge && merge.outcome === 'conflict') { cause = 'merge_conflict'; detail = merge.conflicts.length + (merge.conflicts.length === 1 ? ' file' : ' files') + ' in conflict'; }
// A settling run may change no more files than its policy allows, so a conflict in more of them could never be settled. It
// ends here, before anything is held for settling, as the runner's own refusal of too many conflicts does.
else if (update && merge && merge.outcome === 'conflict' && Number.isInteger(maxFiles) && merge.conflicts.length > maxFiles) {
  cause = 'merge_too_many_conflicts';
  detail = merge.conflicts.length + ' files in conflict, more than the ' + maxFiles + ' a settling run may change';
}
else if (!update && !prepared && !hold) { cause = 'run_not_reserved'; detail = 'no reservation was planned for the run'; }
const ok = cause === '';
return [{ json: {
  ok,
  cause,
  detail,
  workspace_id: made ? body.workspace_id : '',
  // The ref's head. After a merge the workspace's head is the merge, and base_sha stays where the ref was.
  base_sha: made && sha(body.base_sha) ? body.base_sha : '',
  provider: pick.provider,
  merge,
  merge_paths: refusedPaths,
  // Where the diff for a review starts. A writer's change is read from where the writer started, the merge when there was
  // one, so that what the default branch brought is not shown as the writer's. An update is read against the default
  // branch's head, so that the review sees all that the pull request adds.
  review_base: update ? (merge ? merge.default_sha : '') : (merge && merge.outcome === 'merged' ? merge.head_sha : (made ? String(body.base_sha || '') : '')),
  // The same check as a written change gets, for an update that has nothing else.
  verify_body: { command: ['npm', 'run', 'check'], timeout_s: 900 },
  // A prepared change is applied with the body Pick one issue built for it, under no reservation, since nothing is spent.
  start_body: ok && !update ? (prepared ? { ...pick.run_body } : { ...pick.run_body, prompt: task, caps, reservation_ref: hold.ref }) : null,
  notes_left_out: notesLeftOut,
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
    name: 'Start writer with the Anthropic key',
    credentials: { anthropicApi: newCredential('Anthropic account') }, position: at('Start writer with the Anthropic key'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $json.workspace_id }}/agent-runs'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'anthropicApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      // The run a writer makes on a new workspace, or the one that settles a merge, as the node before has built it.
      jsonBody: expr('{{ JSON.stringify($json.start_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

const startWriterFireworks = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Start writer with the Fireworks key',
    credentials: { httpBearerAuth: newCredential('Bearer Auth account') }, position: at('Start writer with the Fireworks key'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $json.workspace_id }}/agent-runs'),
      authentication: 'genericCredentialType',
      genericAuthType: 'httpBearerAuth',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      // The run a writer makes on a new workspace, or the one that settles a merge, as the node before has built it.
      jsonBody: expr('{{ JSON.stringify($json.start_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

// A replay of the review stage applies a prepared change in place of a writer's run (D-157). The runner reads it by name from a
// folder that no container it starts can see, applies it to the workspace head and inspects it as a writer's patches, and
// answers as for a run it started, so the run is followed as a writer's is. Nothing is sent to a model, so no key goes with it.
const preparedChange = ifElse({
  version: 2.2,
  config: {
    name: 'Prepared change?', position: at('Prepared change?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.stage === "review" }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const applyThePreparedChange = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Apply the prepared change', position: at('Apply the prepared change'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $json.workspace_id }}/prepared-changes'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.start_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 120000 }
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
      jsCode: `// text.js: cut
const res = $input.first().json;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const started = res.statusCode === 202 && typeof body.run_id === 'string';
return [{ json: {
  started,
  run_id: started ? body.run_id : 'none',
  start_status: res.statusCode,
  // The runner names its reason when it starts nothing because of the reservation, the ledger or its table of models.
  start_code: !started && typeof body.code === 'string' && new RegExp('^[a-z_]{1,40}$').test(body.code) ? body.code : '',
  start_error: started ? '' : cut(body.error || '', 300),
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
      jsCode: `// text.js: cut
// text.js: unanswered
const pick = $('Pick one issue').first().json;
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
// A run whose model's provider stopped answering says nothing of the writer, and its change, if any, is not checked (D-146).
// Its row names the provider, which Build the record takes from Pick one issue, so nothing here names one.
const log = Array.isArray(usage.log) ? usage.log.filter((e) => e && typeof e === 'object') : [];
// Only a run that ended for want of an answer counts. A run the runner failed, one that ran out of its own time, memory or
// disk, and one that reached its cap all name a fault of their own, whatever their last request got.
const capped = !!(usage.cap && (usage.cap.cost_cap_reached === true || usage.cap.request_cap_reached === true));
const ownStop = run === null || run.status !== 'done' || (typeof run.cause === 'string' && run.cause !== '') || capped
  || !!(run.exit && (run.exit.timed_out === true || run.exit.oom_killed === true || run.exit.stopped === true || !!run.exit.cause));
// A provider that hangs is cut off by the run's wall clock before the proxy's timeouts and the harness's retries run out
// (D-150). A run that the clock alone stopped, that made no commit and whose last request got no answer counts as one
// without an answer as well. One that committed is judged on its work, and the clock with any other stop of its own is not.
const wallClock = run !== null && run.status === 'done' && !(typeof run.cause === 'string' && run.cause !== '') && !capped
  && !!run.exit && run.exit.timed_out === true && run.exit.oom_killed !== true && !run.exit.cause;
const nothingMade = run !== null && (!!run.no_change || !run.applied || !run.head_sha);
const noAnswer = note.started === true && (!ownStop || (wallClock && nothingMade)) && unanswered(usage, result);
const answered = log.some((e) => e.status === 200);
if (!note.started) { cause = 'run_not_started'; detail = 'status ' + note.start_status + ' ' + (note.start_code ? note.start_code + ' ' : '') + note.start_error; }
else if (!run) { cause = 'run_lost'; detail = 'status ' + res.statusCode; }
// A run the runner ended before its proxy was armed names why, in a word from its own list.
else if (run.status !== 'done') { cause = 'run_failed'; detail = cut((typeof run.cause === 'string' && new RegExp('^[a-z_]{1,40}$').test(run.cause) ? run.cause + ' ' : '') + String(run.error || ''), 300); }
else if (findings.concat(summaryFindings).some((f) => f.rule === 'identity_term')) { cause = 'identity_leak'; }
// A letter outside the accepted alphabets is not proof of anything, so it has a cause of its own.
else if (findings.length + summaryFindings.length > 0 && findings.concat(summaryFindings).every((f) => f.rule === 'unusual_letter')) { cause = 'letters_not_allowed'; }
else if (findings.length + summaryFindings.length > 0) { cause = 'change_not_allowed'; }
else if (noAnswer) {
  cause = 'run_no_answer';
  const last = log.reduce((a, e) => (a === null || Number(e.id) > Number(a.id) ? e : a), null);
  detail = (wallClock ? 'the run reached its time limit, and ' : '') + 'the last logged of ' + (usage.requests && usage.requests.forwarded) + ' requests got '
    + (last && typeof last.status === 'number' ? 'status ' + last.status : 'no response')
    + (last && typeof last.status === 'number' && Array.isArray(last.flags) && last.flags.includes('upstream_timeout') ? ' and then ran out of time at the proxy' : '');
}
else if (run.no_change || !run.applied || !run.head_sha) { cause = 'no_change'; }
const rules = {};
for (const f of findings) rules[f.rule] = (rules[f.rule] || 0) + 1;
for (const f of summaryFindings) rules['summary:' + f.rule] = (rules['summary:' + f.rule] || 0) + 1;
if (cause === 'change_not_allowed' || cause === 'identity_leak' || cause === 'letters_not_allowed') detail = JSON.stringify(rules);
const summary = typeof result.final_message === 'string' ? cut(result.final_message, 12000) : '';
// The skill set the run had (D-087), as the runner read it from the commit the run began at: the git tree id of .claude/skills
// and the skills in it. Null for a run whose record has none, and a tree of null for a commit without the folder.
const skillSet = run && run.skills && typeof run.skills === 'object'
  ? {
    tree: typeof run.skills.tree === 'string' && /^[0-9a-f]{40,64}$/.test(run.skills.tree) ? run.skills.tree : null,
    names: Array.isArray(run.skills.names) ? run.skills.names.filter((s, i) => i < 32 && typeof s === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(s)) : [],
  }
  : null;
// What the run record keeps of the checks of a planning run's answer (D-074): for each answer its number, whether it was taken
// and the rules that failed. Nothing else of the checks reaches the Run log, and a run without any has null.
const answerChecks = run && Array.isArray(run.answer_checks) && run.answer_checks.length > 0
  ? run.answer_checks.slice(0, 3).map((c) => {
    const e = c && typeof c === 'object' ? c : {};
    return {
      n: Number.isInteger(e.n) ? e.n : null,
      valid: typeof e.valid === 'boolean' ? e.valid : null,
      rules: Array.isArray(e.rules) ? e.rules.filter((r) => typeof r === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(r)).slice(0, 20) : [],
    };
  })
  : null;
return [{ json: {
  ok: cause === '',
  cause,
  detail,
  // Whether the run ended for want of an answer from its model's provider, and whether that provider answered it at all.
  no_answer: cause === 'run_no_answer',
  answered,
  head_sha: run && run.head_sha ? run.head_sha : '',
  summary,
  // The planner's last message is its plan, which can be longer than a summary may be.
  final_message: typeof result.final_message === 'string' ? cut(result.final_message, 60000) : '',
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
    answer_checks: answerChecks,
    skills: skillSet,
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
      jsCode: `// text.js: cut
// text.js: diffFiles
const pick = $('Pick one issue').first().json;
const assess = $('Assess run').first().json;
const res = $('Validate the plan').first().json;
const got = $input.first().json;
const b = res.body && typeof res.body === 'object' ? res.body : {};
const d = got.body && typeof got.body === 'object' ? got.body : {};
let cause = '';
let detail = '';
if (res.statusCode !== 200) { cause = 'plan_check_error'; detail = 'status ' + res.statusCode + ' ' + cut(b.error || '', 300); }
else if (!b.valid || !b.value) { cause = 'plan_invalid'; detail = cut(JSON.stringify(b.errors || []), 600); }
else if (got.statusCode !== 200 || typeof d.diff !== 'string') { cause = 'plan_check_error'; detail = 'the tests could not be read: status ' + got.statusCode; }
else if (d.head !== assess.head_sha) { cause = 'head_moved'; detail = 'the tests read are not the commit inspected'; }
else {
  // Every test the plan names has to be in the files that were committed. A file whose path git quoted is read back, and the
  // lines of a file are never counted for the file before it (D-137).
  const added = Object.create(null);
  const listed = Array.isArray(d.files) ? d.files.map((f) => f && f.path) : null;
  for (const f of diffFiles(d.diff, listed)) if (f.path !== null) added[f.path] = (added[f.path] || []).concat(f.added);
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
  if (missing.length > 0) { cause = 'plan_tests_missing'; detail = cut(JSON.stringify(missing), 600); }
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
    name: 'Tag the tests',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('Tag the tests'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $("Prepare run").first().json.workspace_id }}/tag'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      // The check of the tests stands between the plan's check and the tag, so the body is read from the node that makes it.
      jsonBody: expr('{{ JSON.stringify($("Check the plan").first().json.tag_body) }}'),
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
      jsCode: `// text.js: cut
const res = $input.first().json;
const expected = $('Assess run').first().json.head_sha;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const ok = typeof res.statusCode === 'number' && res.statusCode >= 200 && res.statusCode < 300 && body.sha === expected;
// A refusal the runner explains pushed nothing. No answer, or one the loop cannot read, says nothing of whether the tag landed.
const refused = typeof res.statusCode === 'number' && res.statusCode >= 400 && typeof body.error === 'string';
const answered = typeof res.statusCode === 'number' && res.statusCode >= 200 && res.statusCode < 300 && typeof body.sha === 'string';
const cause = ok ? '' : (refused || answered ? 'tag_refused' : 'tag_not_known');
return [{ json: {
  ok,
  cause,
  detail: ok ? '' : (cause === 'tag_not_known' ? (typeof res.statusCode === 'number' ? 'status ' + res.statusCode + ' with no answer the loop could read' : 'no answer') + ', so it is not known whether the tag landed'
    : 'status ' + res.statusCode + ' ' + cut(body.error || '', 300)),
  tag: ok ? body.tag : '',
} }];`
    }
  }
});

// The agreed tests are run before they are frozen, and again before a writer starts when the default branch has moved
// since they were planned (D-099). The runner runs the suite on the default branch alone and on the workspace's head, and
// says how each test of the set ended, from the test runner's report and not from the planner's words. A set with an
// undefined or ambiguous step, a file that does not load for another reason than a module of the node that is missing, a
// skipped test, no test at all, or a test outside it that it breaks, is not fit. A planned set that is not fit is not
// tagged, and the issue goes to a person. A writer's set that the default branch has broken since it was planned ends the
// attempt before any model is started, counted against neither, and the issue goes to a person as well.
const recheckTheTests = ifElse({
  version: 2.2,
  config: {
    name: 'Recheck the tests?', position: at('Recheck the tests?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.stage === "write" && ($("Prepare run").first().json.merge || {}).outcome === "merged" }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const checkTheTests = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Check the tests', position: at('Check the tests'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $("Prepare run").first().json.workspace_id }}/tests-before'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      // A plan's check has the longer time. A writer's recheck has its own short one, so the attempt keeps to the hour (D-099).
      jsonBody: expr('{{ JSON.stringify({ key: $("Pick one issue").first().json.issue.key, timeout_s: $("Pick one issue").first().json.stage === "plan" ? $("Parse configuration").first().json.config.tests_before.timeout_s : $("Parse configuration").first().json.config.tests_before.recheck_timeout_s }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: expr('{{ $("Parse configuration").first().json.config.tests_before.request_timeout_ms[$("Pick one issue").first().json.stage === "plan" ? "plan" : "write"] }}') }
    }
  }
});

const assessTheTests = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Assess the tests', position: at('Assess the tests'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
const pick = $('Pick one issue').first().json;
const res = $input.first().json;
const b = res.body && typeof res.body === 'object' && !Array.isArray(res.body) ? res.body : {};
const plan = pick.stage === 'plan';
const int = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
const KINDS = ['passed', 'assertion', 'missing_module', 'undefined_step', 'ambiguous_step', 'load', 'skipped', 'unclassified'];
const kinds = {};
for (const k of KINDS) kinds[k] = b.kinds && typeof b.kinds === 'object' ? int(b.kinds[k]) : 0;
const sha = (v) => (typeof v === 'string' && new RegExp('^[0-9a-f]{40}$').test(v) ? v : '');
const word = (v) => (typeof v === 'string' && new RegExp('^[a-z_]{1,40}$').test(v) ? v : '');
// What the record keeps: the commits, the counts and the reasons, and no name a planner wrote.
const summary = {
  stage: pick.stage,
  base_sha: sha(b.base_sha),
  head_sha: sha(b.head_sha),
  duration_ms: int(b.duration_ms),
  tests: int(b.tests),
  kinds,
  outside_broken: int(b.outside_broken),
  reasons: Array.isArray(b.reasons) ? b.reasons.map(word).filter((r) => r !== '').slice(0, 10) : [],
  error: word(b.error),
};
// The tests behind a refusal, by file and name, for the Run log's detail alone.
const named = (list) => (Array.isArray(list) ? list : []).slice(0, 20).map((t) => (t && typeof t === 'object' ? String(t.kind || '') + ' ' + String(t.file || '') + (t.name ? ' > ' + String(t.name) : '') : ''));
let cause = '';
let detail = '';
if (res.statusCode !== 200 || (typeof b.fit !== 'boolean' && summary.error === '')) {
  cause = 'tests_check_error';
  detail = 'status ' + (res.statusCode || 'none') + ' ' + cut(typeof b.error === 'string' ? b.error : '', 200);
} else if (summary.error !== '') {
  cause = 'tests_check_error';
  detail = 'the suite could not be read: ' + summary.error;
} else if (b.fit !== true) {
  cause = plan ? 'tests_unfit' : 'tests_broken_by_default';
  detail = cut(summary.reasons.join(', ') + ': ' + named(b.refused).join('; '), 600);
}
// A writer's set that is fit goes on to "Anthropic model?" and the start of the writer, which read the provider, the
// workspace and the body of the run from the item before them, as "Prepare run" made it.
const prep = plan ? null : $('Prepare run').first().json;
const start = prep ? { workspace_id: prep.workspace_id, provider: prep.provider, start_body: prep.start_body } : {};
return [{ json: { ok: cause === '', cause, detail, plan, tests_before: summary, unclassified: named(b.unclassified), ...start } }];`
    }
  }
});

const testsFit = ifElse({
  version: 2.2,
  config: {
    name: 'Tests fit?', position: at('Tests fit?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const testsForAPlan = ifElse({
  version: 2.2,
  config: {
    name: 'Tests for a plan?', position: at('Tests for a plan?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.stage }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'plan' }],
        combinator: 'and'
      }
    }
  }
});

// The update (D-063). The branch of an open pull request is brought up to date with the default branch, after the gate has
// read the issue as it is now. A merge without a conflict is checked and pushed and asks no model beyond the gate. A conflict is settled by one writer, under a hold made for it once
// the conflict is known, and the settled branch is checked and reviewed before it is pushed. A push only moves the branch
// forward, and the pull request keeps its title and description.
// The condition of each node that asks whether this execution is an update. Every node is written out with its name.
const isUpdateCondition = () => ({
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
    conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.stage }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'update' }],
    combinator: 'and'
  }
});
const bringUpToDate = ifElse({
  version: 2.2,
  config: {
    name: 'Bring up to date?', position: at('Bring up to date?'),
    parameters: isUpdateCondition()
  }
});
const settlingAMerge = ifElse({
  version: 2.2,
  config: {
    name: 'Settling a merge?', position: at('Settling a merge?'),
    parameters: isUpdateCondition()
  }
});
const anUpdate = ifElse({
  version: 2.2,
  config: {
    name: 'An update?', position: at('An update?'),
    parameters: isUpdateCondition()
  }
});

const mergeWasCondition = (outcome) => ({
  conditions: {
    options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
    conditions: [{ leftValue: expr('{{ $("Prepare run").first().json.merge !== null && $("Prepare run").first().json.merge.outcome === "' + outcome + '" }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
    combinator: 'and'
  }
});
const mergedCleanly = ifElse({
  version: 2.2,
  config: {
    name: 'Merged?', position: at('Merged?'),
    parameters: mergeWasCondition('merged')
  }
});
const inConflict = ifElse({
  version: 2.2,
  config: {
    name: 'In conflict?', position: at('In conflict?'),
    parameters: mergeWasCondition('conflict')
  }
});

// What settling the conflict can cost: one writer's run at its cost cap, under a reservation of its own. The review of what
// it settled runs in an execution of its own, which holds it (D-092).
const planTheSettlingSpend = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Plan the settling spend', position: at('Plan the settling spend'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const base = $('Parse configuration').first().json;
const config = base.config;
const pick = $('Pick one issue').first().json;
const parts = [];
const add = (what, modelId, usd) => {
  if (typeof usd !== 'number' || !Number.isFinite(usd) || !(usd > 0)) throw new Error('no amount to hold for the ' + what);
  const m = config.models[modelId];
  parts.push({ what, model: modelId, provider: m && typeof m.provider === 'string' ? m.provider : '', usd: Math.ceil(usd * 1e6) / 1e6 });
};
add('run', pick.model_id, pick.run_body.caps.cost_usd);
// The refs follow the scheme of Plan the spend. The run's ref is free, since an update holds no run before its merge is known.
const stamp = String(base.started_at).replace(/[^0-9T]/g, '').slice(0, 15);
const groupOf = (x) => (x.what === 'run' ? 'run' : x.provider);
const groups = [...new Set(parts.map(groupOf))].sort();
return groups.map((group) => {
  const mine = parts.filter((x) => groupOf(x) === group);
  const note = [...new Set(mine.map((x) => x.model))].join('/').slice(0, 100);
  return { json: {
    ref: 'e' + $execution.id + '-' + stamp + (group === 'run' ? '-run' : '-settle-' + group),
    kind: group === 'run' ? 'run' : 'requests',
    provider: mine[0].provider,
    usd: Math.ceil(mine.reduce((sum, x) => sum + x.usd, 0) * 1e6) / 1e6,
    parts: mine,
    model: new RegExp('^[a-z0-9][a-z0-9./_-]*$').test(note) ? note : 'other',
    issue_key: pick.issue.key,
    source: 'loop',
  } };
});`
    }
  }
});

const reserveTheSettlingBudget = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Reserve the settling budget', position: at('Reserve the settling budget'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.control }}/ledger/reserve'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ ref: $json.ref, provider: $json.provider, usd: $json.usd, model: $json.model, issue_key: $json.issue_key, source: $json.source, kind: $json.kind === "run" ? "run" : undefined }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});

// Every hold has to be held, as before the gate. With them, the run that settles the merge is built: the writer the write
// stage would take, under its own made-up name, with the prompts for settling a merge.
const assessTheSettlingBudget = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Assess the settling budget', position: at('Assess the settling budget'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `const config = $('Parse configuration').first().json.config;
const pick = $('Pick one issue').first().json;
const prep = $('Prepare run').first().json;
const holds = $('Plan the settling spend').all().map((i) => i.json);
const answers = $input.all().map((i) => i.json);
const held = [];
const lost = [];
const refused = [];
const away = [];
// A month's line that refused the settling hold is told of once, as one that refused the hold before the gate (D-146).
const months = [];
let totals = 0;
holds.forEach((h, i) => {
  const a = answers[i] && typeof answers[i] === 'object' ? answers[i] : {};
  const b = a.body && typeof a.body === 'object' ? a.body : {};
  if (a.statusCode === 200 && b.allowed === true && b.ref === h.ref && b.provider === h.provider) held.push(h);
  else if (a.statusCode === 409 && b.allowed === false) {
    const free = b.ledger && typeof b.ledger === 'object' && typeof b.ledger.free_usd === 'number' ? b.ledger.free_usd : 'an unknown amount';
    const month = b.line === 'month' && b.ledger && b.ledger.month && new RegExp('^[0-9]{4}-[0-9]{2}$').test(String(b.ledger.month.month)) ? String(b.ledger.month.month) : '';
    refused.push(h.provider + ': ' + h.usd + ' asked, ' + free + ' free' + (b.line === 'month' ? ' this month' : ''));
    if (b.line === 'month') months.push({ provider: h.provider, month, asked_usd: h.usd, free_usd: free });
    else totals += 1;
  } else {
    away.push(h.provider + ': ' + (typeof a.statusCode === 'number' ? 'status ' + a.statusCode : 'no answer'));
    // An answer that never came, or a fault inside the ledger, may hide a reservation that was made. It is closed at the end.
    if (typeof a.statusCode !== 'number' || a.statusCode >= 500 || a.statusCode === 200) lost.push(h);
  }
});
const hold = held.find((h) => h.kind === 'run');
const ok = holds.length > 0 && held.length === holds.length && hold !== undefined;
let startBody = null;
if (ok) {
  const tick = String.fromCharCode(96);
  // A path is shown as code. One that code cannot show as it is, with a backtick or a control character in it, is written as a JSON string.
  const shown = (p) => (new RegExp('^[^\\\\u0000-\\\\u001f\\\\u007f' + tick + ']+$').test(p) ? tick + p + tick : JSON.stringify(p));
  const values = { ...pick.settle_values, conflict_list: prep.merge.conflicts.map((p) => '- ' + shown(p)).join('\\n'), marker_size: prep.merge.marker_size };
  const fill = (text) => text.replace(/\\{\\{(\\w+)\\}\\}/g, (m, k) => (k in values ? String(values[k]) : m));
  const caps = { ...pick.run_body.caps };
  delete caps.cost_usd;
  startBody = { ...pick.run_body, caps, system_prompt: config.prompts.writer_settle_system, prompt: fill(config.prompts.writer_settle_task), reservation_ref: hold.ref };
}
return [{ json: {
  ok,
  cause: ok ? '' : (refused.length > 0 ? (totals === 0 ? 'budget_month' : 'budget_stop') : 'budget_unavailable'),
  months: ok ? [] : months,
  detail: ok ? '' : refused.concat(away).join(', ').slice(0, 300),
  held,
  lost,
  reserved_usd: Math.ceil(held.reduce((sum, h) => sum + h.usd, 0) * 1e6) / 1e6,
  workspace_id: prep.workspace_id,
  provider: pick.provider,
  start_body: startBody,
} }];`
    }
  }
});

const settlingBudgetHeld = ifElse({
  version: 2.2,
  config: {
    name: 'Settling budget held?', position: at('Settling budget held?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// After a run that settled a merge the workspace says whether the merge is settled. A run whose change was refused leaves it in conflict.
const readTheSettledWorkspace = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Read the settled workspace', position: at('Read the settled workspace'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $("Prepare run").first().json.workspace_id }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const checkTheSettling = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the settling', position: at('Check the settling'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
const res = $input.first().json;
const made = $('Assess run').first().json.head_sha;
const b = res.statusCode === 200 && res.body && typeof res.body === 'object' ? res.body : null;
const m = b && b.merge && typeof b.merge === 'object' ? b.merge : null;
let cause = '';
let detail = '';
if (!b) { cause = 'merge_unsettled'; detail = 'the workspace could not be read: status ' + res.statusCode; }
else if (!m || m.status !== 'settled') { cause = 'merge_unsettled'; detail = 'the merge is ' + (m && typeof m.status === 'string' ? cut(m.status, 40) : 'not recorded'); }
// The head the runner moved to has to be the commit the run made, which is the one that was inspected.
else if (b.head_sha !== made) { cause = 'head_moved'; detail = 'the settled head is not the commit the run made'; }
return [{ json: { ok: cause === '', cause, detail, head_sha: cause === '' ? b.head_sha : '' } }];`
    }
  }
});

const settled = ifElse({
  version: 2.2,
  config: {
    name: 'Settled?', position: at('Settled?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const verifyTheUpdate = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Verify the update', position: at('Verify the update'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $("Prepare run").first().json.workspace_id }}/verify'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Prepare run").first().json.verify_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 1000000 }
    }
  }
});

const assessTheUpdate = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Assess the update', position: at('Assess the update'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// text.js: ran
const pick = $('Pick one issue').first().json;
const prep = $('Prepare run').first().json;
const verify = $input.first().json;
// The head is the runner's merge commit, or the commit that settled the merge.
const settledBy = ran('Check the settling');
const head = settledBy ? $('Check the settling').first().json.head_sha : prep.merge.head_sha;
const v = verify.body && typeof verify.body === 'object' ? verify.body : {};
let cause = '';
let detail = '';
if (verify.statusCode !== 200) { cause = 'verify_error'; detail = 'status ' + verify.statusCode + ' ' + (typeof v.code === 'string' ? cut(v.code, 60) + ' ' : '') + cut(v.error || '', 300); }
else if (v.timed_out) { cause = 'check_timed_out'; }
else if (v.exit_code !== 0) { cause = 'check_failed'; detail = 'exit ' + v.exit_code + (v.cause ? ' ' + v.cause : ''); }
else if (v.head_sha !== head) { cause = 'head_moved'; detail = 'checked another commit than the merge'; }
return [{ json: {
  ok: cause === '',
  cause,
  detail,
  verify_exit: typeof v.exit_code === 'number' ? v.exit_code : null,
  verify_ms: typeof v.duration_ms === 'number' ? v.duration_ms : null,
  head_sha: head,
  settled: settledBy,
  // Never forced. The runner refuses to force a push from a workspace made with a merge in any case.
  push_body: { branch: pick.branch, expect_sha: head },
} }];`
    }
  }
});

const updateVerified = ifElse({
  version: 2.2,
  config: {
    name: 'Update verified?', position: at('Update verified?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// A merge that git and the runner's rule made alone has nothing in it to review. One a writer settled is reviewed first.
const reviewTheUpdate = ifElse({
  version: 2.2,
  config: {
    name: 'Review the update?', position: at('Review the update?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.settled === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// Only a review that passed lets a settled merge out. A pass the rule made of the reviewer's fail does not.
const reviewPassed = ifElse({
  version: 2.2,
  config: {
    name: 'Review passed?', position: at('Review passed?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok === true && $json.review.made === true && $json.review.outcome === "pass" && $json.review.overruled !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const pushTheUpdate = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Push the update',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('Push the update'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ ($("Pick one issue").first().json.takeover || $("Prepare run").first().json).workspace_id }}/push'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify(($("Pick one issue").first().json.takeover ? $("Pick one issue").first().json.takeover.handover["Assess the update"] : $("Assess the update").first().json).push_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 120000 }
    }
  }
});

const checkTheUpdatePush = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the update push', position: at('Check the update push'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// text.js: handed
// text.js: cut
const res = $input.first().json;
const expected = handed('Assess the update').head_sha;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const accepted = typeof res.statusCode === 'number' && res.statusCode >= 200 && res.statusCode < 300 && typeof body.sha === 'string';
const ok = accepted && body.sha === expected;
// A refusal the runner explains pushed nothing. No answer, or one the loop cannot read, says nothing of whether the push landed.
const refused = typeof res.statusCode === 'number' && res.statusCode >= 400 && typeof body.error === 'string';
let cause = '';
if (!ok) {
  // The branch moved on GitHub after the workspace was made. Nothing is forced over it.
  if (res.statusCode === 409 && body.code === 'merge_not_fast_forward') cause = 'merge_not_fast_forward';
  else cause = accepted ? 'pushed_other_commit' : (refused ? 'push_refused' : 'push_not_known');
}
return [{ json: {
  ok,
  cause,
  detail: ok ? '' : (accepted ? 'the pushed commit is not the one that was checked'
    : (cause === 'push_not_known' ? (typeof res.statusCode === 'number' ? 'status ' + res.statusCode + ' with no answer the loop could read' : 'no answer') + ', so it is not known whether the push landed'
      : 'status ' + res.statusCode + ' ' + (typeof body.code === 'string' ? cut(body.code, 60) + ' ' : '') + cut(body.error || '', 300))),
  sha: ok ? body.sha : '',
} }];`
    }
  }
});

const updatePushed = ifElse({
  version: 2.2,
  config: {
    name: 'Update pushed?', position: at('Update pushed?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.ok }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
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

const readTheCheckOutput = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Read the check output', position: at('Read the check output'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// The end of what the check printed, kept only when the check did not pass. It comes from code a writer wrote, so it is
// made plain here and scanned with the change's other texts before anything keeps it. The escape sequences of a terminal
// and every control character but the line break and the tab are taken out, and so are the characters that turn or hide
// text. At most the last 4,000 characters are kept, from the start of a line.
const verify = $input.first().json;
const v = verify && verify.body && typeof verify.body === 'object' ? verify.body : {};
const failed = verify.statusCode === 200 && (v.timed_out === true || v.exit_code !== 0);
let text = failed && typeof v.output === 'string' ? v.output : '';
text = text
  .replace(/\\u001b\\[[0-?]*[ -\\/]*[@-~]/g, '')
  .replace(/\\u009b[0-?]*[ -\\/]*[@-~]/g, '')
  .replace(/\\u001b[\\]PX^_][^\\u0007\\u001b]{0,4000}(\\u0007|\\u001b\\\\)?/g, '')
  .replace(/\\u001b[ -\\/]*[0-~]?/g, '')
  .replace(/\\r\\n/g, '\\n')
  .replace(/[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u{2028}\\u{2029}\\p{Default_Ignorable_Code_Point}\\p{Cf}\\u{00ad}\\u{034f}\\u{0600}-\\u{0605}\\u{061c}\\u{06dd}\\u{070f}\\u{0890}\\u{0891}\\u{08e2}\\u{115f}\\u{1160}\\u{17b4}\\u{17b5}\\u{180b}-\\u{180f}\\u{200b}-\\u{200f}\\u{202a}-\\u{202e}\\u{2060}-\\u{206f}\\u{3164}\\u{fe00}-\\u{fe0f}\\u{feff}\\u{ffa0}\\u{fff0}-\\u{fffb}\\u{110bd}\\u{110cd}\\u{13430}-\\u{1343f}\\u{1bca0}-\\u{1bca3}\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e0fff}]/gu, '')
  .replace(/\\s+$/, '');
const most = 4000;
if (text.length > most) {
  text = text.slice(text.length - most);
  // A character cut in two, and the line cut short, are left out.
  if (/^[\\udc00-\\udfff]/.test(text)) text = text.slice(1);
  const line = text.indexOf('\\n');
  if (line >= 0 && line < text.length - 1) text = text.slice(line + 1);
}
const assess = $('Assess run').first().json;
return [{ json: {
  check_output: text,
  scan_body: { terms: assess.scan_body.terms, texts: Object.assign({}, assess.scan_body.texts, { check_output: text }) },
} }];`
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
      jsonBody: expr('{{ JSON.stringify($json.scan_body) }}'),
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
      jsCode: `// text.js: cut
const verify = $('Verify change').first().json;
const assessed = $('Assess run').first().json.head_sha;
const kept = $('Read the check output').first().json;
const scan = $input.first().json;
const v = verify.body && typeof verify.body === 'object' ? verify.body : {};
const s = scan.body && typeof scan.body === 'object' ? scan.body : {};
// What the scan found in the change's own texts. The check's output is scanned with them and judged apart.
const own = (list) => (Array.isArray(list) ? list : []).filter((f) => f && f.name !== 'check_output');
let cause = '';
let detail = '';
if (verify.statusCode !== 200) { cause = 'verify_error'; detail = 'status ' + verify.statusCode + ' ' + cut(v.error || '', 300); }
else if (v.timed_out) { cause = 'check_timed_out'; }
else if (v.exit_code !== 0) { cause = 'check_failed'; detail = 'exit ' + v.exit_code + (v.cause ? ' ' + v.cause : ''); }
// The commit that was checked has to be the commit that was inspected.
else if (v.head_sha !== assessed) { cause = 'head_moved'; detail = 'checked another commit than the one inspected'; }
else if (scan.statusCode !== 200) { cause = 'scan_error'; detail = 'status ' + scan.statusCode; }
else if (own(s.findings).length > 0) {
  cause = 'identity_leak';
  detail = JSON.stringify({ texts: [...new Set(own(s.findings).map((f) => f.name))] });
}
// The runner lists lines with a letter outside the accepted alphabets under this name.
else if (own(s.mixed_script).length > 0) {
  cause = 'letters_not_allowed';
  detail = JSON.stringify({ texts: [...new Set(own(s.mixed_script).map((f) => f.name))] });
}
// The output of a check that did not pass, for the Run log. A line in which the scan found the name of a model or a vendor,
// or a letter from outside the alphabets, is left out, and without the scan's answer none of it is kept.
let verifyOutput = '';
if (typeof kept.check_output === 'string' && kept.check_output !== '' && scan.statusCode === 200 && Array.isArray(s.findings) && Array.isArray(s.mixed_script)) {
  const flagged = new Set(s.findings.concat(s.mixed_script).filter((f) => f && f.name === 'check_output').map((f) => f.line));
  verifyOutput = kept.check_output.split('\\n').map((l, i) => (flagged.has(i + 1) ? '[line left out]' : l)).join('\\n');
}
// A line left out is longer than a short line, so the bound on what is kept is applied again after the lines are replaced:
// at most the last 4,000 characters, from the start of a line.
const most = 4000;
if (verifyOutput.length > most) {
  verifyOutput = verifyOutput.slice(verifyOutput.length - most);
  if (/^[\\udc00-\\udfff]/.test(verifyOutput)) verifyOutput = verifyOutput.slice(1);
  const line = verifyOutput.indexOf('\\n');
  if (line >= 0 && line < verifyOutput.length - 1) verifyOutput = verifyOutput.slice(line + 1);
}
return [{ json: {
  ok: cause === '',
  cause,
  detail,
  verify_output: verifyOutput,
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
    name: 'Push branch',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('Push branch'),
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
      jsCode: `// text.js: cut
const res = $input.first().json;
const expected = $('Assess run').first().json.head_sha;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const accepted = typeof res.statusCode === 'number' && res.statusCode >= 200 && res.statusCode < 300 && typeof body.sha === 'string';
// The runner refuses to push any other commit. This is the second check of the same thing.
const ok = accepted && body.sha === expected;
// A branch made with a merge is only moved forward. One that is already on GitHub with other commits is not pushed over.
const behind = res.statusCode === 409 && body.code === 'merge_not_fast_forward';
// A refusal the runner explains pushed nothing. No answer, or one the loop cannot read, says nothing of whether the push landed.
const refused = typeof res.statusCode === 'number' && res.statusCode >= 400 && typeof body.error === 'string';
const cause = ok ? '' : (accepted ? 'pushed_other_commit' : (behind ? 'merge_not_fast_forward' : (refused ? 'push_refused' : 'push_not_known')));
return [{ json: {
  ok,
  cause,
  detail: ok ? '' : (accepted ? 'the pushed commit is not the one that was checked'
    : (cause === 'push_not_known' ? (typeof res.statusCode === 'number' ? 'status ' + res.statusCode + ' with no answer the loop could read' : 'no answer') + ', so it is not known whether the push landed'
      : 'status ' + res.statusCode + ' ' + cut(body.error || '', 300))),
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
    name: 'Get check runs',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('Get check runs'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      // The commit that was pushed: a written change's, or the one an update moved the branch to.
      url: expr('https://api.github.com/repos/{{ $("Pick one issue").first().json.repository }}/commits/{{ $("Pick one issue").first().json.stage === "update" ? $("Check the update push").first().json.sha : $("Check push").first().json.sha }}/check-runs'),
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
// The conclusions GitHub gives a check run. Anything else is not taken as it is, since the text goes into Linear.
const CONCLUSIONS = ['success', 'failure', 'neutral', 'cancelled', 'skipped', 'timed_out', 'action_required', 'stale', 'startup_failure'];
if (check && check.status === 'completed') { done = true; conclusion = CONCLUSIONS.includes(check.conclusion) ? check.conclusion : 'unknown'; }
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

// After an update's push, CI is awaited as after a written change's, and then the update ends. Nothing more is reviewed.
const ciOfAnUpdate = ifElse({
  version: 2.2,
  config: {
    name: 'CI of an update?', position: at('CI of an update?'),
    parameters: isUpdateCondition()
  }
});

// A live write's change is reviewed in an execution of its own after CI, and a settled update's before it is pushed (D-092).
// The writer, the check and CI, or the settling writer and the check, take most of the hour that n8n allows one execution,
// and the review's run may take a quarter of it. This execution ends with a row that hands the review over, and the next
// that finds the issue In Progress with that row takes it up. A replay reviews in the same execution, since it pushes
// nothing and waits for no CI.
const reviewElsewhere = ifElse({
  version: 2.2,
  config: {
    name: 'Review in an execution of its own?', position: at('Review in an execution of its own?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.replay === false && !$("Pick one issue").first().json.takeover && ($("Pick one issue").first().json.stage === "update" || $("Read CI").last().json.conclusion === "success") }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// What the execution that takes the review up needs of this one: the output of each node it reads and did not run itself.
// The texts it never reads are left out of Pick one issue, so that the row stays small. The workspace stays, and the
// execution that takes the review up removes it.
const handOverTheReview = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Hand over the review', position: at('Hand over the review'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
const pick = { ...$('Pick one issue').first().json };
for (const k of ['prompts', 'earlier_notes', 'notes_scan', 'mark_in_progress', 'earlier_failure']) delete pick[k];
pick.run_body = { ...pick.run_body };
for (const k of ['system_prompt', 'prompt', 'identity_terms', 'policy']) delete pick.run_body[k];
const handover = { 'Pick one issue': pick };
// The issue as this execution read it, which the gate judged. The execution that takes the review over gives the reviewer this
// text, and goes on only while Linear still shows the same title, text and labels, the release label of a hold left out (D-109).
const read = $('Choose the issue').first().json.issue;
handover['Choose the issue'] = { issue: { key: read.key, title: read.title, text: read.text, labels: read.labels.map(String) } };
const NODES = ['Prepare run', 'Note the run', 'Assess run', 'Assess checks', 'Check push', 'Read CI', 'Assess the gate', 'Count the tries',
  'Check the settling', 'Assess the settling budget', 'Assess the update', 'Check the plan', 'Check the tag', 'Assess the tests'];
for (const name of NODES) if (ran(name)) handover[name] = $(name).last().json;
// The workspace is kept with only what the execution that takes the review over reads of it: Pick one issue the workspace and
// the base of the review, Compose the review the merge, and Build the record the outcome, the start and the merge. The body
// of the writer's run, with its task, and the provider stay behind, and so does what only the writer's start and the checks
// before the handover read.
if (handover['Prepare run']) {
  const p = handover['Prepare run'];
  handover['Prepare run'] = { ok: p.ok, cause: p.cause, detail: p.detail, workspace_id: p.workspace_id, base_sha: p.base_sha, review_base: p.review_base,
    merge: p.merge, merge_paths: p.merge_paths };
}
// The hold for settling a merge is kept for its outcome alone, which Build the record reads. The settling writer's task and
// the provider stay behind.
if (handover['Assess the settling budget']) {
  const s = handover['Assess the settling budget'];
  handover['Assess the settling budget'] = { ok: s.ok, cause: s.cause, detail: s.detail };
}
// The check of the agreed tests is kept for the record of the execution that takes the review over, without the writer's
// task it handed on and without the names of tests.
if (handover['Assess the tests']) {
  const t = handover['Assess the tests'];
  handover['Assess the tests'] = { ok: t.ok, cause: t.cause, detail: t.detail, plan: t.plan, tests_before: t.tests_before };
}
// The gate's answer is kept without the request that was put to it.
if (handover['Assess the gate']) { handover['Assess the gate'] = { ...handover['Assess the gate'] }; delete handover['Assess the gate'].request; }
return [{ json: { handover } }];`
    }
  }
});

// An execution that found the issue In Progress with a row that hands its review over marks the row as taken up before
// anything is held, so that the next execution does not take it up as well. The row is read back to see that it was.
const takeOverAReview = ifElse({
  version: 2.2,
  config: {
    name: 'Take over a review?', position: at('Take over a review?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ !!$json.takeover }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const handedOverRow = (value) => ({ conditions: [
  { keyName: 'issue_key', condition: 'eq', keyValue: expr('{{ $("Pick one issue").first().json.issue.key }}') },
  { keyName: 'execution_id', condition: 'eq', keyValue: expr('{{ $("Pick one issue").first().json.takeover.execution_id }}') },
  { keyName: 'outcome', condition: 'eq', keyValue: value }
] });

const markTheReviewTaken = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Mark the review taken', position: at('Mark the review taken'),
    alwaysOutputData: true,
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'update',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: handedOverRow('review_due'),
      columns: { mappingMode: 'defineBelow', value: { outcome: 'reviewing', taken_by: expr('{{ String($execution.id) }}') }, matchingColumns: [], schema: [{ id: 'outcome', displayName: 'outcome', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false }, { id: 'taken_by', displayName: 'taken_by', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false }] }
    }
  }
});

const readTheTakenRow = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the taken row', position: at('Read the taken row'),
    alwaysOutputData: true,
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: handedOverRow('reviewing'),
      returnAll: true
    }
  }
});

const checkTheTakeover = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the takeover', position: at('Check the takeover'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// The row that handed the review over, and no other, now says it is taken up. Otherwise nothing is held or done, the run
// slot is given back, and the issue stays In Progress for a person, as after an execution that stopped.
const pick = $('Pick one issue').first().json;
// The row names the execution that took it, so that of two executions that overlap only the one whose mark stood goes on.
const rows = $input.all().map((i) => i.json || {}).filter((r) => Number(r.id) === pick.takeover.row_id && r.outcome === 'reviewing' && String(r.taken_by) === String($execution.id));
return [{ json: { ...pick, taken_up: rows.length === 1 } }];`
    }
  }
});

// A takeover that is refused (D-092). The issue leaves the queue before the handover row ends: Linear is read first, and
// only what is still needed is asked for, so that a try may be repeated. The comment is posted once, and the row records
// that it was. After three tries that did not finish, the row ends as review_refused_stuck for a person, and no execution
// tries again.
// A takeover goes on only when its mark of the row stood. Otherwise it gives its run slot back and ends without a row.
const reviewTakenUp = ifElse({
  version: 2.2,
  config: {
    name: 'Review taken up?', position: at('Review taken up?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.taken_up === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const takeoverRefused = ifElse({
  version: 2.2,
  config: {
    name: 'Takeover refused?', position: at('Takeover refused?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.takeover.refused !== "" }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const readTheRefusedIssue = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Read the refused issue',
    credentials: { linearApi: newCredential('Linear account') }, position: at('Read the refused issue'),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ query: "query Refused($id: String!) { issue(id: $id) { state { id } labels { nodes { id } } } }", variables: { id: $("Pick one issue").first().json.issue.id } }) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

const planTheSendBack = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Plan the send-back', position: at('Plan the send-back'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// What is still needed: the comment unless an earlier try posted it, the label off while it is on, and the move to the
// backlog while the issue is elsewhere. A label that is gone already is done. An issue Linear did not answer for is a try
// that did not finish.
const config = $('Parse configuration').first().json.config;
const pick = $('Pick one issue').first().json;
const got = $input.first().json || {};
const now = got.data && got.data.issue && got.data.issue.state && got.data.issue.labels && Array.isArray(got.data.issue.labels.nodes) ? got.data.issue : null;
const prior = pick.takeover.send_back;
const backlog = config.linear.states['Backlog'];
const label = config.linear.label_ready;
const need = {
  comment: now !== null && prior.commented !== true,
  label: now !== null && now.labels.nodes.some((l) => l && l.id === label),
  move: now !== null && now.state.id !== backlog,
};
const parts = [];
const args = ['$id: String!'];
const variables = { id: pick.issue.id };
if (need.comment) { parts.push('commentCreate(input: { issueId: $id, body: $body }) { success }'); args.push('$body: String!'); variables.body = pick.takeover.comment; }
if (need.label) { parts.push('issueRemoveLabel(id: $id, labelId: $label) { success }'); args.push('$label: String!'); variables.label = label; }
if (need.move) { parts.push('issueUpdate(id: $id, input: { stateId: $state }) { success }'); args.push('$state: String!'); variables.state = backlog; }
return [{ json: {
  read: now !== null,
  tries: prior.tries + 1,
  commented: prior.commented === true,
  need,
  request: parts.length > 0 ? { query: 'mutation SendBack(' + args.join(', ') + ') { ' + parts.join(' ') + ' }', variables } : null,
} }];`
    }
  }
});

const anythingToSendBack = ifElse({
  version: 2.2,
  config: {
    name: 'Anything to send back?', position: at('Anything to send back?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.request !== null }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const sendTheChangedIssueBack = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Send the changed issue back',
    credentials: { linearApi: newCredential('Linear account') }, position: at('Send the changed issue back'),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Plan the send-back").first().json.request) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

const checkTheSendBack = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the send-back', position: at('Check the send-back'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// The send-back is done when Linear was read and took every part that was asked for. Then the row ends with the outcome
// of the refusal. Otherwise it keeps handing the review over, with the try counted and the comment marked as posted when
// it was, and the next execution tries again, up to the third try, after which the row ends as review_refused_stuck.
const MOST_TRIES = 3;
const pick = $('Pick one issue').first().json;
const plan = $('Plan the send-back').first().json;
const sent = ran('Send the changed issue back') ? $('Send the changed issue back').first().json : null;
const d = sent && sent.data && typeof sent.data === 'object' ? sent.data : {};
const took = (k) => !!(d[k] && d[k].success === true);
const commented = plan.commented || (plan.need.comment && took('commentCreate'));
const done = plan.read && (!plan.need.comment || took('commentCreate')) && (!plan.need.label || took('issueRemoveLabel')) && (!plan.need.move || took('issueUpdate'));
const outcome = done ? 'review_refused_' + pick.takeover.refused : (plan.tries >= MOST_TRIES ? 'review_refused_stuck' : 'review_due');
return [{ json: { outcome, done, tries: plan.tries, send_back: JSON.stringify({ tries: plan.tries, commented }) } }];`
    }
  }
});

const endTheHandover = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'End the handover', position: at('End the handover'),
    alwaysOutputData: true,
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'update',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: handedOverRow('review_due'),
      columns: { mappingMode: 'defineBelow', value: { outcome: expr('{{ $("Check the send-back").first().json.outcome }}'), send_back: expr('{{ $("Check the send-back").first().json.send_back }}') }, matchingColumns: [], schema: [{ id: 'outcome', displayName: 'outcome', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false }, { id: 'send_back', displayName: 'send_back', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: false }] }
    }
  }
});

const readTheEndedHandover = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Read the ended handover', position: at('Read the ended handover'),
    alwaysOutputData: true,
    executeOnce: true,
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: handedOverRow(expr('{{ $("Check the send-back").first().json.outcome }}')),
      returnAll: true
    }
  }
});

const checkTheEndedHandover = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the ended handover', position: at('Check the ended handover'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// A try that did not finish ends quietly, and the next execution tries again. Either way the run slot is given back. A row that did not take what this try
// wrote, or a row that ends as stuck, stops the execution once, for a person.
const pick = $('Pick one issue').first().json;
const result = $('Check the send-back').first().json;
const rows = $input.all().map((i) => i.json || {}).filter((r) => Number(r.id) === pick.takeover.row_id && r.outcome === result.outcome && r.send_back === result.send_back);
if (rows.length !== 1) throw new Error('the Run log did not take the try ' + result.tries + ' of the send-back of the handover row ' + pick.takeover.row_id + ' of ' + pick.issue.key + ': set its outcome to ' + result.outcome + ' and its send_back to ' + result.send_back + ' by hand.');
if (result.outcome === 'review_refused_stuck') throw new Error('the send-back of ' + pick.issue.key + ', whose review was handed over and refused (' + pick.takeover.refused + '), did not finish in ' + result.tries + ' tries. The handover row ' + pick.takeover.row_id + ' ends as review_refused_stuck, and a person moves the issue.');
// One item goes on, so that the run slot is given back.
return [{ json: { ended: true, outcome: result.outcome } }];`
    }
  }
});

const reviewHandedOver = ifElse({
  version: 2.2,
  config: {
    name: 'Review handed over?', position: at('Review handed over?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ !!$("Pick one issue").first().json.takeover }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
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
      // From where the work started: the merge a writer started from, or the default branch's head for an update. An
      // execution that took the review over reads the workspace the earlier one kept, from the same commit.
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ ($("Pick one issue").first().json.takeover || $("Prepare run").first().json).workspace_id }}/diff?for=review&base={{ ($("Pick one issue").first().json.takeover || $("Prepare run").first().json).review_base }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

// The plan of the issue, for the names of its agreed tests: the row of the planning that made the commit the tag points at.
// An issue without agreed tests has none, and the lane goes on.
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
        { keyName: 'tests_tag', condition: 'eq', keyValue: expr('{{ $("Pick one issue").first().json.tests_tag || "none" }}') },
        { keyName: 'head_sha', condition: 'eq', keyValue: expr('{{ $("Pick one issue").first().json.tests_sha || "none" }}') }
      ] },
      returnAll: false,
      limit: 1
    }
  }
});

// The reviewer is an agent run through the runner (D-092). It reads the repository at the change's head, with Read, Glob,
// Grep and Skill, and what it is told about the change is written to a folder of material: the issue, the change as the
// runner gives it and the agreed tests. The runner scans the material, the commits and every added line before the agent
// starts, and checks the verdict during the run.
const composeTheReview = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Compose the review', position: at('Compose the review'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// text.js: handed
const config = $('Parse configuration').first().json.config;
const pick = $('Pick one issue').first().json;
// After a takeover the reviewer reads the issue as the execution that handed over read it, which its gate judged.
const issue = pick.takeover ? pick.takeover.handover['Choose the issue'].issue : $('Choose the issue').first().json.issue;
const got = $('Get the change for review').first().json;
const planRow = $input.first().json || {};
const ci = handed('Read CI');
const reviewer = config.reviewer;
const sha = (v) => typeof v === 'string' && new RegExp('^[0-9a-f]{40}$').test(v);
const change = got.statusCode === 200 && got.body && typeof got.body.diff === 'string' && Array.isArray(got.body.files) && Array.isArray(got.body.commits) && sha(got.body.head) ? got.body : null;
const reviewBase = (pick.takeover || handed('Prepare run') || {}).review_base;
let cause = '';
let detail = '';
if (!change) { cause = 'review_error'; detail = 'the change could not be read: status ' + (got.statusCode || 'none'); }
// The commit reviewed is the one that passed the check. After a takeover it is also the commit the earlier execution pushed,
// for a write, so that the review is of what CI ran on.
const checked = pick.stage === 'update' ? (handed('Assess the update') || {}).head_sha : (handed('Assess checks') ? (handed('Assess run') || {}).head_sha : '');
const pushed = pick.stage === 'write' && pick.takeover ? (handed('Check push') || {}).sha : '';
if (!cause && (!sha(checked) || change.head !== checked || (pick.takeover && pick.stage === 'write' && change.head !== pushed))) {
  cause = 'review_error'; detail = 'the workspace is at ' + change.head.slice(0, 12) + ', not at the commit that was checked';
}
// The agreed tests are those the plan named for each criterion. Nothing else of the plan is used.
const tests = [];
if (pick.tests_tag && planRow.tests_tag === pick.tests_tag && pick.tests_sha && planRow.head_sha === pick.tests_sha && typeof planRow.plan === 'string' && planRow.plan !== '') {
  try {
    for (const c of JSON.parse(planRow.plan).criteria) {
      for (const t of c.tests) tests.push({ criterion: String(c.criterion), file: String(t.file), name: String(t.name) });
    }
  } catch (e) { tests.length = 0; }
}
// Without the plan the reviewer would be told that no tests were agreed, which would be false.
if (!cause && pick.tests_tag && tests.length === 0) { cause = 'review_error'; detail = 'the plan behind ' + pick.tests_tag + ' was not found'; }
// With no names to look for, the runner's scans would pass anything.
if (!cause && !(Array.isArray(config.identity_terms) && config.identity_terms.length > 0)) { cause = 'review_request_refused'; detail = 'no identity terms are configured'; }
if (!cause && !sha(reviewBase)) { cause = 'review_error'; detail = 'no commit to read the change from'; }
// The run is held under a reservation of its own, made in this execution.
const hold = ran('Plan the spend') ? $('Plan the spend').all().map((i) => i.json).find((h) => h.kind === 'run' && h.parts.some((p) => p.what === 'review')) : null;
if (!cause && !hold) { cause = 'review_error'; detail = 'no reservation was planned for the review'; }
// A change whose CI did not pass is not sent to review, whatever else is the matter. A replay pushes nothing, and a settled
// update is reviewed before it is pushed, so no CI has run on either. The check on a clean copy has passed for both, on the
// commit that is reviewed, as for every change that reaches here. An update's CI is awaited after its push and recorded.
const ciPassed = pick.replay === true || pick.stage === 'update' || (ci !== null && ci.conclusion === 'success');
if (!ciPassed) { cause = ''; detail = ''; }
const sendable = cause === '' && ciPassed;
const tick = String.fromCharCode(96);
// A path as the reviewer reads it in the list of files, one to a line. The runner lets into a change names that would not
// show plainly there, so a name with a control character, a format character or a line separator, a space at either end, or
// a double quote in front, is given as a JSON string with each such character escaped. The reviewer names it by that string,
// which a verdict reads back as the path itself. Every other name is shown as it is.
const odd = /[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]/u;
const listed = (p) => (odd.test(p) || /^\\s|\\s$|^"/u.test(p)
  ? JSON.stringify(p).replace(/[\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]/gu, (c) => c.split('').map((u) => '\\\\u' + u.charCodeAt(0).toString(16).padStart(4, '0')).join(''))
  : p);
// UTF-8 bytes. The runner takes a file of material of at most 256 KiB.
const bytes = (t) => { let n = 0; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); n += c < 128 ? 1 : (c < 2048 || (c >= 55296 && c <= 57343) ? 2 : 3); } return n; };
const MOST = 256 * 1024;
let startBody = null;
if (sendable) {
  const values = { issue_key: pick.issue.key, criteria_list: pick.criteria.join(', ') };
  const fill = (text) => text.replace(/\\{\\{(\\w+)\\}\\}/g, (m, k) => (k in values ? String(values[k]) : m));
  values.tests_note = fill((tests.length > 0 ? config.prompts.reviewer_tests_agreed : config.prompts.reviewer_tests_none).trim());
  const commits = change.commits.map((c) => '## ' + c.date + '\\n\\nAuthor: ' + c.author_name + '\\n\\n' + String(c.message).trim()).join('\\n\\n');
  const files = change.files.map((f) => f.status + ' ' + listed(f.path)).join('\\n');
  const head = '# The change\\n\\n' + (ci !== null ? 'CI ended as ' + ci.conclusion + ' on this commit.\\n\\n' : '')
    + '# Its commits\\n\\n' + commits + '\\n\\n# The files it touches\\n\\nEach line gives how the change touches a file, and its path. A path that would not show plainly on one line, because it holds a control character, a format character or a line separator, has a space at either end or starts with a double quote, is given as a JSON string in double quotes, and a finding names it by that string.\\n\\n'
    + files + '\\n\\n# The diff\\n\\n';
  // A diff too long for the file is cut at a line, and the file says so. The reviewer reads the rest in the repository.
  let diff = change.diff;
  const room = MOST - bytes(head) - 400;
  let whole = true;
  if (bytes(diff) > room) {
    whole = false;
    let n = Math.max(0, Math.min(diff.length, room));
    while (n > 0 && bytes(diff.slice(0, n)) > room) n = Math.floor(n * 0.9);
    diff = diff.slice(0, diff.lastIndexOf('\\n', n) + 1);
  }
  const material = {
    'issue.md': '# ' + pick.issue.key + ': ' + issue.title + '\\n\\n' + issue.text + '\\n',
    'change.md': head + diff + (whole ? '' : '\\n# The rest of the diff\\n\\nThe diff is cut here, since it is longer than this file may be. Read the files of the change in the repository.\\n'),
    'tests.md': tests.length > 0 ? '# The agreed acceptance tests\\n\\n' + tests.map((t) => '- criterion ' + t.criterion + ': "' + t.name + '" in ' + tick + t.file + tick).join('\\n') + '\\n'
      : '# The agreed acceptance tests\\n\\nNone were agreed for this issue.\\n',
  };
  // A settled merge names the files that were in conflict, which are where the settling writer's work is.
  const merge = (handed('Prepare run') || {}).merge;
  if (pick.stage === 'update' && merge && Array.isArray(merge.conflicts)) material['conflicts.md'] = '# The files that were in conflict\\n\\n' + merge.conflicts.map((p) => '- ' + listed(p)).join('\\n') + '\\n';
  const tooLarge = Object.entries(material).find(([, text]) => bytes(text) > MOST);
  if (tooLarge) { cause = 'review_request_refused'; detail = tooLarge[0] + ' is over ' + MOST + ' bytes'; }
  else {
    const model = config.models[reviewer.model];
    const caps = { ...reviewer.caps };
    delete caps.cost_usd;
    const review = { base_sha: reviewBase, head_sha: change.head, material };
    if (pick.tests_tag) review.tests_tag = pick.tests_tag;
    startBody = {
      role: 'reviewer',
      upstream: model.upstream,
      auth_header: model.auth_header,
      model: model.api_model,
      prices: model.prices,
      caps,
      allowed_betas: config.run.allowed_betas,
      drop_system_blocks: config.run.drop_system_blocks,
      system_prompt: config.prompts.reviewer_system,
      prompt: fill(config.prompts.reviewer_task),
      // A reviewer commits nothing. The name is the one the runner's merges carry, which says nothing of any model.
      git_author: config.merge.author,
      effort: reviewer.effort,
      max_output_tokens: config.run.max_output_tokens,
      disable_experimental_betas: config.run.disable_experimental_betas,
      policy: config.change_limits,
      identity_terms: config.identity_terms,
      reservation_ref: hold.ref,
      review,
      // The verdict is checked during the run, and the session is asked again while the check finds a fault (D-074).
      answer_check: { kind: 'review', criteria: pick.criteria, tests: tests.map((t) => ({ file: t.file, name: t.name })), tries: reviewer.answer_tries, again_prompt: config.prompts.reviewer_again },
    };
    if (model.long_prompt) startBody.long_prompt = model.long_prompt;
  }
}
return [{ json: {
  wanted: startBody !== null,
  cause,
  detail,
  skipped: cause === '' && !ciPassed ? 'ci' : '',
  workspace_id: (pick.takeover || handed('Prepare run') || {}).workspace_id || '',
  start_body: startBody,
  terms: config.identity_terms,
  check: {
    criteria: pick.criteria,
    tests: tests.map((t) => ({ file: t.file, name: t.name })),
    changed_paths: change ? change.files.map((f) => f.path) : [],
  },
  reviewer: { model: reviewer.model, effort: reviewer.effort },
  started_ms: Date.now(),
} }];`
    }
  }
});

const startTheReview = ifElse({
  version: 2.2,
  config: {
    name: 'Start the review?', position: at('Start the review?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.wanted === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// Like the other requests of this lane it goes on when it fails, and Assess the review reads the failure, so that the attempt
// still ends in a pull request for a person and a row.
const startTheReviewer = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Start the reviewer',
    credentials: { anthropicApi: newCredential('Anthropic account') }, position: at('Start the reviewer'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $json.workspace_id }}/agent-runs'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'anthropicApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.start_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});

const noteTheReviewRun = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note the review run', position: at('Note the review run'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
const res = $input.first().json;
const body = res.body && typeof res.body === 'object' ? res.body : {};
const started = res.statusCode === 202 && typeof body.run_id === 'string';
return [{ json: {
  started,
  run_id: started ? body.run_id : 'none',
  start_status: res.statusCode,
  start_code: !started && typeof body.code === 'string' && new RegExp('^[a-z_]{1,40}$').test(body.code) ? body.code : '',
  start_error: started ? '' : cut(body.error || '', 300),
} }];`
    }
  }
});

const reviewStarted = ifElse({
  version: 2.2,
  config: {
    name: 'Review started?', position: at('Review started?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.started === true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const waitForTheReviewer = node({
  type: 'n8n-nodes-base.wait',
  version: 1.2,
  config: { name: 'Wait for the reviewer', position: at('Wait for the reviewer'), parameters: { resume: 'timeInterval', amount: 20, unit: 'seconds' } }
});

const getTheReviewRun = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Get the review run', position: at('Get the review run'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'GET',
      url: expr('{{ $("Pick one issue").first().json.runner }}/agent-runs/{{ $("Note the review run").first().json.run_id }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const reviewFinished = ifElse({
  version: 2.2,
  config: {
    name: 'Review finished?', position: at('Review finished?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.statusCode !== 200 || ["done", "failed"].includes($json.body.status) }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

// The runner checked the verdict during the run. It is checked again here, as the final message the run ended with, so that
// what counts is what this workflow itself saw validated.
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
      jsonBody: expr('{{ JSON.stringify({ output: ($json.body && $json.body.result && typeof $json.body.result.final_message === "string" ? $json.body.result.final_message : ""), criteria: $("Compose the review").first().json.check.criteria, tests: $("Compose the review").first().json.check.tests, changed_paths: $("Compose the review").first().json.check.changed_paths }) }}'),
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
      jsonBody: expr('{{ JSON.stringify({ terms: $("Compose the review").first().json.terms, texts: [[]].map((out) => (JSON.stringify(($json.body && $json.body.effective) || {}, (k, x) => (out.push(typeof x === "string" ? k + "\\n" + x : k), x)), out.join("\\n"))).map((verdict) => ({ verdict, bare: verdict.split("\\n").map((l) => [l, l.replace(new RegExp("[\\\\u0000-\\\\u0008\\\\u000b-\\\\u001f\\\\u007f-\\\\u009f\\\\u{2028}\\\\u{2029}\\\\p{Default_Ignorable_Code_Point}\\\\p{Cf}\\\\u{00ad}\\\\u{034f}\\\\u{0600}-\\\\u{0605}\\\\u{061c}\\\\u{06dd}\\\\u{070f}\\\\u{0890}\\\\u{0891}\\\\u{08e2}\\\\u{115f}\\\\u{1160}\\\\u{17b4}\\\\u{17b5}\\\\u{180b}-\\\\u{180f}\\\\u{200b}-\\\\u{200f}\\\\u{202a}-\\\\u{202e}\\\\u{2060}-\\\\u{206f}\\\\u{3164}\\\\u{fe00}-\\\\u{fe0f}\\\\u{feff}\\\\u{ffa0}\\\\u{fff0}-\\\\u{fffb}\\\\u{110bd}\\\\u{110cd}\\\\u{13430}-\\\\u{1343f}\\\\u{1bca0}-\\\\u{1bca3}\\\\u{1d173}-\\\\u{1d17a}\\\\u{e0000}-\\\\u{e0fff}]", "gu"), "")]).filter((p) => p[0] !== p[1]).map((p) => p[1]).join("\\n") }))[0] }) }}'),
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
      jsCode: `// text.js: cut
// text.js: ran
// text.js: unanswered
const first = (name) => (ran(name) ? $(name).first().json : null);
const config = $('Parse configuration').first().json.config;
const compose = $('Compose the review').first().json;
const begun = first('Note the review run');
const got = ran('Get the review run') ? $('Get the review run').last().json : null;
const validated = first('Validate the verdict');
const verdictScan = first('Scan the verdict');
const scanned = (r) => r !== null && r.statusCode === 200 && r.body && Array.isArray(r.body.findings) && Array.isArray(r.body.mixed_script);
// A scan is clean when it found no name and no letter from outside the allowed alphabets.
const hits = (r) => r.body.findings.concat(r.body.mixed_script);
// The ways a file can weaken a check, in fixed words (D-077). A blocking finding on any other way is not taken for one here,
// whatever the control service let stand, and counts as blocking like any other.
// text.js: weakenedWays as ways
const isWay = (d) => typeof d === 'string' && Object.prototype.hasOwnProperty.call(ways, d);
let cause = compose.cause;
let detail = compose.detail;
const review = {
  made: false,
  // The reviewer is an agent run since D-092. Rows from before it hold a review made by one request.
  kind: 'agent',
  run_id: '',
  outcome: '',
  next_attempt: '',
  model: '',
  effort: '',
  cost_usd: null,
  requests: null,
  requests_unmetered: null,
  input_tokens: null,
  output_tokens: null,
  turns: null,
  seconds: null,
  blocking: null,
  comments: null,
  downgraded: null,
  model_outcome: '',
  overruled: false,
  findings: [],
  weakened: [],
  // Whether the review run ended for want of an answer from the reviewer's provider, and whether that provider answered it
  // at all (D-146). Build the record names the provider in the row.
  no_answer: false,
  answered: false,
};
// The runner's refusals of a review before the agent starts. The first two mean that something the reviewer would read did
// not pass the scan that runs before it, as a request that failed its scan did before D-092.
const BEFORE = { review_material_named: 'review_request_refused', review_file_unscanned: 'review_request_refused', review_head_moved: 'review_error',
  review_base_not_ancestor: 'review_error', review_base_not_recorded: 'review_error', review_tag_not_ancestor: 'review_error' };
if (compose.wanted) {
  review.model = compose.reviewer.model;
  review.effort = compose.reviewer.effort;
  if (!begun || !begun.started) { cause = 'review_error'; detail = cut('the review was not started: status ' + (begun ? begun.start_status : 'none') + ' ' + (begun ? (begun.start_code ? begun.start_code + ' ' : '') + begun.start_error : ''), 300); }
  else {
    review.run_id = begun.run_id;
    review.seconds = Math.round((Date.now() - compose.started_ms) / 1000);
    const run = got && got.statusCode === 200 && got.body && typeof got.body === 'object' ? got.body : null;
    const result = run && run.result && typeof run.result === 'object' ? run.result : {};
    const usage = run && run.usage && typeof run.usage === 'object' ? run.usage : {};
    const tokens = (usage.totals && usage.totals.tokens) || {};
    const r = usage.requests && typeof usage.requests === 'object' ? usage.requests : null;
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
    // What the proxy metered, as for a writer's run. A run whose requests were not all metered is settled at what was held.
    review.cost_usd = run && run.cost_usd !== null && run.cost_usd !== undefined && Number.isFinite(Number(run.cost_usd)) ? Number(run.cost_usd) : null;
    review.requests = r ? n(r.forwarded) : null;
    const counts = ['in_flight', 'upstream_failures', 'unmetered_success_responses', 'incomplete_streams'].map((k) => (r ? n(r[k]) : null));
    review.requests_unmetered = counts.some((x) => x === null) ? null : counts.reduce((a, b) => a + b, 0);
    const input = [tokens.input, tokens.cache_read, tokens.cache_write_5m, tokens.cache_write_1h].map(n);
    review.input_tokens = input[0] === null ? null : input.reduce((a, b) => a + (b || 0), 0);
    review.output_tokens = n(tokens.output);
    review.turns = n(result.turns);
    const code = run && typeof run.cause === 'string' ? run.cause : '';
    const v = validated && validated.body && typeof validated.body === 'object' ? validated.body : {};
    const capped = usage.cap && (usage.cap.cost_cap_reached === true || usage.cap.request_cap_reached === true);
    review.answered = Array.isArray(usage.log) && usage.log.some((e) => e && typeof e === 'object' && e.status === 200);
    if (!run) { cause = 'review_error'; detail = 'the review run could not be followed: status ' + (got ? got.statusCode : 'none'); }
    else if (run.status !== 'done' && Object.prototype.hasOwnProperty.call(BEFORE, code)) { cause = BEFORE[code]; detail = cut(code + ' ' + JSON.stringify((Array.isArray(run.findings) ? run.findings : []).slice(0, 20)), 600); }
    // A reviewer whose provider stopped answering gave no verdict, and the change goes to a person as after a failed review run.
    // Only a review run that ended for want of an answer counts, and never one that failed, ran out of its own time, memory
    // or disk, or reached its cap.
    else if (run.status === 'done' && !capped && !(typeof run.cause === 'string' && run.cause !== '')
      && !(run.exit && (run.exit.timed_out === true || run.exit.oom_killed === true || run.exit.stopped === true || !!run.exit.cause))
      && unanswered(usage, result)) { cause = 'review_no_answer'; review.no_answer = true; detail = 'the last request of the review run got no answer'; }
    else if (run.status !== 'done') { cause = 'review_error'; detail = cut((new RegExp('^[a-z_]{1,40}$').test(code) ? code + ' ' : '') + String(run.error || 'the review run failed'), 300); }
    // A run that ran out of turns, of its cost cap or of time gave no verdict that can be trusted to be finished.
    else if (result.outcome === 'max_turns' || capped || (run.exit && run.exit.timed_out === true)) { cause = 'review_cut_short'; }
    else if (result.outcome !== 'completed') { cause = 'review_error'; detail = 'the review ended as ' + cut(String(result.outcome), 40); }
    else if (!validated || validated.statusCode !== 200) { cause = 'review_check_error'; detail = 'status ' + ((validated && validated.statusCode) || 'none') + ' ' + cut(v.error || '', 300); }
    else if (!v.valid || !v.effective) { cause = 'review_invalid'; detail = cut(JSON.stringify(v.errors || []), 600); }
    else if (!scanned(verdictScan)) { cause = 'review_check_error'; detail = 'the verdict could not be scanned: status ' + ((verdictScan && verdictScan.statusCode) || 'none'); }
    // A verdict that names a model or a vendor, or holds a letter from outside the allowed alphabets, is shown to nobody. The
    // runner's scan of the final message counts as well as this workflow's.
    else if (hits(verdictScan).length > 0 || !Array.isArray(run.verdict_findings) || run.verdict_findings.length > 0) { cause = 'review_withheld'; }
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
      // A blocking finding that the control service let stand on a weakened check: a file of the change and one of its
      // listed ways (D-077). Such a change goes to a person and is not sent round.
      review.weakened = review.findings.filter((f) => f.severity === 'blocking' && f.rests_on && f.rests_on.kind === 'weakened_check' && isWay(f.rests_on.does))
        .map((f) => ({ file: String(f.rests_on.file), does: f.rests_on.does }));
      if (review.outcome !== 'pass' && review.weakened.length > 0) { cause = 'review_weakened_check'; detail = review.blocking + ' blocking, ' + review.weakened.length + ' on a weakened check'; }
      else if (review.outcome !== 'pass') { cause = 'review_blocking'; detail = review.blocking + ' blocking'; }
    }
  }
}
// A review that fails the change of a write that may go round again opens no pull request. The branch stays on GitHub for
// the next attempt, and the issue goes back to Todo with its label.
const returned = $('Pick one issue').first().json.may_return === true && cause === 'review_blocking';
const count = (k, one, many) => k + ' ' + (k === 1 ? one : many);
const notes = {
  review_blocking: 'A review of the change against the issue found ' + count(review.blocking || 0, 'blocking finding', 'blocking findings') + '.',
  review_request_refused: 'No review was made, because what the reviewer would read did not pass the check that runs before it starts.',
  review_error: 'No review was made, because the review run failed.',
  review_no_answer: 'No review was made, because the model that reviews gave no answer.',
  review_cut_short: 'No review was made, because the review run reached one of its limits before it gave a verdict.',
  review_invalid: 'No review was made, because the answer did not hold up as a verdict.',
  review_check_error: 'No review was made, because the answer could not be checked.',
  review_withheld: 'A review was made and is withheld, because its text did not pass the check that runs before anyone reads it.',
};
const tick = String.fromCharCode(96);
// A path from a verdict is printed as Compose pull request prints the paths of its findings, word for word: as code on one
// line, with nothing in it that can end the code, mention anyone, link anywhere or start a line.
const pick = $('Pick one issue').first().json;
const team = pick.issue.key.split('-')[0];
// text.js: inert
// A finding is the reviewer's text, and goes in as one such line, without the characters that clean takes out of a writer's
// note: every control character but the line break and the tab, which become spaces here, the line and paragraph separators,
// and every character that hides or turns text.
// text.js: plainInert as plain
// A path comes from git. It is shown as code, on one line, and cannot close its own quotes.
// text.js: shown
// Each file the review names on a weakened check, once, with each of its ways once, in the order the review gave them.
// Five are named, and the files past them are counted.
const byFile = [];
for (const w of review.weakened) {
  let entry = byFile.find((e) => e.file === w.file);
  if (!entry) { entry = { file: w.file, ways: [] }; byFile.push(entry); }
  if (!entry.ways.includes(w.does)) entry.ways.push(w.does);
}
const weakenedText = byFile.slice(0, 5).map((e) => ' ' + shown(e.file) + ' ' + e.ways.map((d) => ways[d]).join('. It also ') + '.').join('')
  + (byFile.length > 5 ? ' The review names ' + count(byFile.length - 5, 'more file', 'more files') + ' on a weakened check.' : '');
let note = '';
if (cause === 'review_weakened_check') note = 'A review of the change against the issue found ' + count(review.blocking, 'blocking finding', 'blocking findings') + ', '
  + (review.weakened.length === review.blocking ? (review.blocking === 1 ? 'which rests' : 'all of which rest') : (review.weakened.length === 1 ? 'one of which rests' : review.weakened.length + ' of which rest'))
  + ' on a weakened check.' + weakenedText;
else if (review.made && review.overruled) note = 'A review of the change against the issue did not end as a pass, and no blocking finding in it rested on something that could be checked. What it found is shown as ' + count(review.comments, 'comment', 'comments') + ', for a person to read.';
else if (review.made && review.outcome === 'pass') note = 'A review of the change against the issue passed, with ' + count(review.comments, 'comment', 'comments') + '.';
else if (cause) note = notes[cause] || 'No review was made.';
else if (compose.skipped === 'ci') note = 'No review was made, because CI did not pass.';
return [{ json: { ok: cause === '', cause, detail, note, weakened_text: cause === 'review_weakened_check' ? weakenedText : '', skipped: compose.skipped, returned, review } }];`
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
        conditions: [{ leftValue: expr('{{ $("Pick one issue").first().json.replay === false && $("Assess the review").first().json.returned !== true }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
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
      jsCode: `// text.js: cut
// text.js: ran
// In an execution that took the review over, the writer's run, the check, the push and CI are those of the one that handed
// it over (D-092).
// text.js: handed
const pick = $('Pick one issue').first().json;
const assess = handed('Assess run');
const checks = handed('Assess checks');
const push = handed('Check push');
const ci = handed('Read CI');
const reviewed = $('Assess the review').first().json;
const review = reviewed.review;
const tick = String.fromCharCode(96);
const m = assess.metrics;
// Text a model wrote goes in so that it can mention nobody, link nothing, load nothing and close nothing:
// no HTML, no mention, no issue or pull request number, no address, no Markdown link or image,
// and no key of another issue of the team, in any case, which the tracker would link after a word such as closes.
const team = pick.issue.key.split('-')[0];
// text.js: inert
// The author's summary keeps its lines, so it goes last and inside a quote: every line is quoted, a line that
// would be a heading or a rule is escaped, and nothing it opens can swallow a section, because none follows it.
// The three other characters that some readers take for a line break are written as numbers, never as themselves.
const odd = [133, 8232, 8233].map((c) => String.fromCharCode(c));
const quoted = (t) => odd.reduce((s, c) => s.split(c).join('\\n'), inert(t)).split(/\\r\\n|[\\r\\n\\v\\f]/)
  .map((l) => '> ' + l.replace(/^(\\s*)(#{1,6}(?:\\s|$)|=+\\s*$|-+\\s*$|(?:[-*_]\\s*){3,}$)/, '$1\\\\$2'))
  .join('\\n');
// The ways a file can weaken a check, in the words Assess the review uses (D-077).
// text.js: weakenedWays as ways
// A finding is the reviewer's text, and goes in as one such line, without the characters that clean takes out of a writer's
// note: every control character but the line break and the tab, which become spaces here, the line and paragraph separators,
// and every character that hides or turns text.
// text.js: plainInert as plain
// A path comes from git. It is shown as code, on one line, and cannot close its own quotes.
// text.js: shown
// The sketch and the merge danger that the author's summary ends with, in the form of the pr skill of the repository:
//
//   ### Sketch
//   one fenced block, marked text or diff, of at most 40 lines
//   ### Merge danger
//   Door: one-way or two-way, then at most one line on why
//   Blast radius: one word, then at most one line on what could break
//
// Each part is taken only when it holds to the form, and a part that does not is left in the author's notes, where it
// is quoted as it came. A sketch goes in as code, so nothing in it is read as Markdown, and its fence is longer than any
// run of backticks in it, so no line can close it. A character that hides or turns text, or the key of another issue of
// the team, keeps the sketch out.
// text.js: clean
// text.js: keysInert
// text.js: diffFiles
const authorLines = (assess.summary || '').split(/\\r\\n|[\\r\\n\\v\\f]/);
const heading = (l) => /^#{1,6}(?:\\s|$)/.test(l.trim());
const partAt = (title) => {
  let at = -1;
  authorLines.forEach((l, i) => { if (title.test(l.trim())) at = i; });
  if (at < 0) return null;
  // A part ends at the next heading, and a line in a fenced block is never one.
  let stop = at + 1;
  let fenced = false;
  while (stop < authorLines.length && (fenced || !heading(authorLines[stop]))) {
    if (authorLines[stop].trim().startsWith(tick.repeat(3))) fenced = !fenced;
    stop += 1;
  }
  return { from: at, to: stop, body: authorLines.slice(at + 1, stop) };
};
const readSketch = (part) => {
  if (!part) return null;
  const body = part.body.slice();
  while (body.length > 0 && body[0].trim() === '') body.shift();
  while (body.length > 0 && body[body.length - 1].trim() === '') body.pop();
  const opening = new RegExp('^(' + tick + '{3,})(text|diff)$').exec((body[0] || '').trimEnd());
  if (!opening || body.length < 3 || body[body.length - 1].trim() !== opening[1]) return null;
  const inner = body.slice(1, -1);
  if (inner.length > 40 || inner.every((l) => l.trim() === '')) return null;
  if (inner.some((l) => l.length > 200 || clean(l) !== l || keysInert(l) !== l || l.trim() === opening[1])) return null;
  let longest = 0;
  for (const l of inner) { let n = 0; for (const c of l) { n = c === tick ? n + 1 : 0; if (n > longest) longest = n; } }
  const fence = tick.repeat(Math.max(3, longest + 1));
  return { kind: opening[2], lines: [fence + opening[2], ...inner, fence] };
};
const readDanger = (part) => {
  if (!part) return null;
  const body = part.body.filter((l) => l.trim() !== '').map((l) => l.trim());
  const door = /^door:\\s*(one-way|two-way)$/i;
  const radius = /^blast radius:\\s*([a-z][a-z-]{0,29})$/i;
  const why = (l) => typeof l === 'string' && !door.test(l) && !radius.test(l) && l.length <= 300 && clean(l) === l;
  let i = 0;
  const d = door.exec(body[i] || '');
  if (!d) return null;
  i += 1;
  const doorWhy = why(body[i]) && !radius.test(body[i]) ? body[i++] : '';
  const r = radius.exec(body[i] || '');
  if (!r) return null;
  i += 1;
  const radiusWhy = why(body[i]) ? body[i++] : '';
  if (i !== body.length) return null;
  return { door: d[1].toLowerCase(), doorWhy, radius: r[1].toLowerCase(), radiusWhy };
};
const sketchPart = partAt(/^###\\s+sketch$/i);
const dangerPart = partAt(/^###\\s+merge danger$/i);
const sketch = readSketch(sketchPart);
const danger = readDanger(dangerPart);
const basis = (r) => {
  if (!r) return '';
  if (r.kind === 'acceptance_criterion') return ' Rests on criterion ' + plain(r.criterion) + '.';
  if (r.kind === 'test') return ' Rests on the test "' + plain(r.name) + '" in ' + shown(r.file) + '.';
  if (r.kind === 'behavioural_defect') return ' Expected: ' + plain(r.expected) + ' Observed: ' + plain(r.observed);
  if (r.kind === 'policy_rule') return ' Rests on the rule ' + plain(r.rule) + '.';
  if (r.kind === 'weakened_check' && Object.prototype.hasOwnProperty.call(ways, r.does)) return ' Rests on a weakened check: ' + shown(r.file) + ' ' + ways[r.does] + '.';
  return '';
};
const findingLines = review.findings.map((f) => '- **' + (f.severity === 'blocking' ? 'Blocking' : 'Comment') + '**' + (f.path ? ' in ' + tick + cut(plain(f.path).split(tick).join("'"), 200) + (f.line ? ':' + f.line : '') + tick : '') + ': ' + plain(f.message) + basis(f.rests_on));
// A pass that overruled the reviewer's own fail is left for a person, like a fail.
const reviewPassed = review.made && review.outcome === 'pass' && review.overruled !== true;
const count = (k, one, many) => k + ' ' + (k === 1 ? one : many);
// What the change touches, counted from the diff the review was given. Each file starts at its header, a path git quoted is
// read back to the text the runner lists it under, and a file whose path cannot be read is counted for no file (D-137).
const got = ran('Get the change for review') ? $('Get the change for review').first().json : null;
const diff = got && got.statusCode === 200 && got.body && typeof got.body.diff === 'string' ? got.body.diff : '';
const listed = got && got.body && Array.isArray(got.body.files) ? got.body.files.map((f) => f && f.path) : null;
const touched = diffFiles(diff, listed).filter((f) => f.path !== null).map((f) => ({ path: f.path, added: f.added.length, deleted: f.deleted }));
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
// The body follows the pr skill of the repository: Summary, Evidence and Merge Danger. The author's sketch and merge danger
// are its own judgement and are marked so. Everything else in the three sections comes from a count or a fixed fact.
const summaryLines = [
  '## Summary',
  '',
  // The first paragraph is for a reader who does not know the code: what the change is for, how large it is, what was run and how it ended.
  'This change is for [' + pick.issue.key + '](' + pick.issue.url + '), ' + plain(pick.issue.title).replace(/[.]+$/, '') + '. It touches ' + sizeText + (folderText ? ': ' + folderText : '') + '. '
    + tick + 'npm run check' + tick + ' passed on a clean copy of the branch, and CI ' + (ci.conclusion === 'success' ? 'passed' : 'ended as ' + ci.conclusion) + '. '
    + (reviewed.note || 'No review was made.'),
  '',
  ...(sketch ? ['The author\\'s sketch of the change, which has not been checked:', '', ...sketch.lines]
    : [sketchPart ? 'The author\\'s sketch did not keep to the form of one fenced block of at most 40 lines, so it is left in the author\\'s notes.' : 'The author gave no sketch of the change.']),
  '',
  '### Where to look first',
  '',
  ...(firstLines.length > 0 ? firstLines : ['The list of files could not be read here. The diff is the place to start.']),
  ...(touched.length > first.length ? ['', count(touched.length - first.length, 'more file is', 'more files are') + ' in the diff.'] : []),
];
const evidenceLines = [
  '',
  '## Evidence',
  '',
  '| Check | Result |',
  '|---|---|',
  '| ' + tick + 'npm run check' + tick + ' on a clean copy of this branch at ' + tick + push.sha.slice(0, 7) + tick + ', without network | exit ' + checks.verify_exit + ' in ' + Math.round((checks.verify_ms || 0) / 1000) + ' s |',
  ...(pick.tests_tag ? ['| Acceptance tests agreed before the change was written, at tag ' + tick + pick.tests_tag + tick + ', which the author could not change | '
    + (checks.verify_exit === 0 ? 'passed, as part of ' + tick + 'npm run check' + tick : 'not all passed, see ' + tick + 'npm run check' + tick) + ' |'] : []),
  '| CI check "' + pick.required_check + '" | ' + ci.conclusion + (ci.url ? ' ([details](' + ci.url + '))' : '') + ' |',
  '| Protected paths, dependency changes and size limits | no findings |',
  '| Size | ' + m.files_changed + ' files, ' + m.lines_added + ' lines added, ' + m.lines_deleted + ' deleted |',
  '',
  '### Review',
  '',
  reviewed.note || 'No review was made.',
];
const dangerLines = [
  '',
  '## Merge Danger',
  '',
  ...(danger ? [
    'As the author judged it, which has not been checked:',
    '',
    '**Door:** ' + danger.door,
    ...(danger.doorWhy ? ['', plain(danger.doorWhy)] : []),
    '',
    '**Blast Radius:** ' + danger.radius,
    ...(danger.radiusWhy ? ['', plain(danger.radiusWhy)] : []),
  ] : [dangerPart ? 'The author\\'s merge danger did not keep to its form of a door and a blast radius, so it is left in the author\\'s notes.' : 'The author did not say how dangerous the change is to merge.']),
  '',
  '### What is not settled',
  '',
  ...open.map((l) => '- ' + l),
];
// GitHub refuses a body of more than 65,536 characters, and the review with the most to say is the one a person most needs to see.
// So the findings get the room first, up to a limit, and the author's notes what is left. Whether GitHub counts characters or bytes
// is not established here, so the limits are counted in UTF-8 bytes, which holds either way.
const bytes = (t) => { let n = 0; for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); n += c < 128 ? 1 : (c < 2048 || (c >= 55296 && c <= 57343) ? 2 : 3); } return n; };
const size = (list) => list.reduce((n, l) => n + bytes(l) + 1, 0);
const fixed = size(summaryLines) + size(evidenceLines) + size(dangerLines);
const fitted = [];
for (const l of findingLines) {
  if (fixed + size(fitted) + bytes(l) > 40000) break;
  fitted.push(l);
}
const lines = [...summaryLines, ...evidenceLines];
if (fitted.length > 0) lines.push('', ...fitted);
if (fitted.length < findingLines.length) lines.push('', (findingLines.length - fitted.length) + ' more of the ' + findingLines.length + ' findings do not fit here.');
lines.push(...dangerLines);
// Last, so that the sections above are always read as they were written here. A part taken into them is not quoted again.
const taken = new Set();
for (const [part, used] of [[sketchPart, sketch], [dangerPart, danger]]) if (part && used) for (let i = part.from; i < part.to; i += 1) taken.add(i);
const notes = authorLines.filter((l, i) => !taken.has(i)).join('\\n').trim();
lines.push('', '## Notes from the author', '');
if (notes) {
  const all = quoted(notes).split('\\n');
  const kept = [];
  for (const l of all) {
    if (size(lines) + size(kept) + bytes(l) > 58000) break;
    kept.push(l);
  }
  lines.push('The quoted text is the author\\'s own account of the change. Nothing in it has been checked.' + (kept.length < all.length ? ' Only its beginning is shown.' : ''), '', ...kept);
} else lines.push(assess.summary ? 'The author left nothing beyond the parts above.' : 'The author left no summary.');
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
    name: 'Open pull request',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('Open pull request'),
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

// GitHub's answer names the head the pull request was opened at. A review made in a later execution than the push leaves a
// gap in which a push to the branch could come in, so the head must be the commit that was reviewed (D-092). A pull request
// at another head, not opened as a draft, is made one, and the record says why.
const checkThePullRequestHead = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the pull request head', position: at('Check the pull request head'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// text.js: handed
const res = $input.first().json || {};
const body = res.statusCode === 201 && res.body && typeof res.body === 'object' ? res.body : null;
const composed = ran('Compose the review') ? $('Compose the review').first().json : null;
const reviewedSha = composed && composed.start_body ? composed.start_body.review.head_sha : (handed('Check push') || {}).sha;
const head = body && body.head && typeof body.head.sha === 'string' ? body.head.sha : '';
const moved = body !== null && typeof reviewedSha === 'string' && reviewedSha !== '' && head !== reviewedSha;
return [{ json: { moved, draft: body !== null && body.draft === true, head, reviewed: reviewedSha || '', node_id: body && typeof body.node_id === 'string' ? body.node_id : '' } }];`
    }
  }
});

const headMoved = ifElse({
  version: 2.2,
  config: {
    name: 'Head moved?', position: at('Head moved?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ $json.moved === true && $json.draft === false && $json.node_id !== "" }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const makeThePullRequestADraft = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Make the pull request a draft',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('Make the pull request a draft'),
    onError: 'continueRegularOutput',
    parameters: {
      method: 'POST',
      url: 'https://api.github.com/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ query: "mutation Draft($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } } }", variables: { id: $json.node_id } }) }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});

// A pull request at a head that was not reviewed must not stay open as ready. When it could not be made a draft, it is told
// why and closed.
const madeADraft = ifElse({
  version: 2.2,
  config: {
    name: 'Made a draft?', position: at('Made a draft?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ !!($json.data && $json.data.convertPullRequestToDraft && $json.data.convertPullRequestToDraft.pullRequest && $json.data.convertPullRequestToDraft.pullRequest.isDraft === true) }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const sayWhyItCloses = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Say why it closes',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('Say why it closes'),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: expr('https://api.github.com/repos/{{ $("Pick one issue").first().json.repository }}/issues/{{ $("Open pull request").first().json.body.number }}/comments'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendHeaders: true,
      specifyHeaders: 'keypair',
      headerParameters: { parameters: [{ name: 'Accept', value: 'application/vnd.github+json' }, { name: 'X-GitHub-Api-Version', value: '2022-11-28' }] },
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ body: "This pull request was opened at " + $("Check the pull request head").first().json.head + ", which is not the commit the review read, " + $("Check the pull request head").first().json.reviewed + ". A push to its branch came in after the review. It could not be made a draft, so it is closed for a person to look at." }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const closeThePullRequest = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Close the pull request',
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at('Close the pull request'),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'PATCH',
      url: expr('https://api.github.com/repos/{{ $("Pick one issue").first().json.repository }}/pulls/{{ $("Open pull request").first().json.body.number }}'),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendHeaders: true,
      specifyHeaders: 'keypair',
      headerParameters: { parameters: [{ name: 'Accept', value: 'application/vnd.github+json' }, { name: 'X-GitHub-Api-Version', value: '2022-11-28' }] },
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: '{ "state": "closed" }',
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
      jsCode: `// text.js: cut
// text.js: ran
// text.js: clean
// The stamp of this workflow, which the build writes from the hash of its source. A handover row keeps it (D-092).
const WORKFLOW_SHA = '__WORKFLOW_SHA__';
// An execution that took a review over reads what the one that handed it over did, for each node it did not run (D-092).
// text.js: handed
const first = handed;
const last = handed;
const base = $('Parse configuration').first().json;
const config = base.config;
const pick = $('Pick one issue').first().json;
// The run slot of this execution (D-152). A takeover takes its own, so it is never read from the handover.
const slot = ran('Assess the slot') ? $('Assess the slot').last().json : null;
const budget = first('Assess the budget');
const gated = first('Assess the gate');
const marking = first('Check the mark');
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
// The address is built from the configured repository and the number. GitHub's html_url is a field of its answer and is not taken.
const prNumber = prRes && prRes.statusCode === 201 && prRes.body && Number.isSafeInteger(prRes.body.number) && prRes.body.number > 0 ? prRes.body.number : null;
const pr = prNumber !== null ? { number: prNumber, url: 'https://github.com/' + config.target.repository + '/pull/' + prNumber } : null;
// No answer, or an answer that says it was opened without saying which: a pull request may exist all the same.
const prUnclear = prRes !== null && pr === null && (prRes.statusCode === undefined || prRes.statusCode === 201);
// A pull request opened at another head than the one reviewed, and whether it is a draft now.
const headCheck = first('Check the pull request head');
const drafting = first('Make the pull request a draft');
const madeDraft = !!(drafting && drafting.data && drafting.data.convertPullRequestToDraft && drafting.data.convertPullRequestToDraft.pullRequest && drafting.data.convertPullRequestToDraft.pullRequest.isDraft === true);
const headMoved = pr !== null && headCheck !== null && headCheck.moved === true;
const closing = first('Close the pull request');
const prClosed = !!(closing && closing.statusCode === 200 && closing.body && closing.body.state === 'closed');
// An update: the branch of an open pull request brought up to date with the default branch.
const update = pick.stage === 'update';
const pull = pick.pull_request || null;
const settleBudget = first('Assess the settling budget');
const settling = first('Check the settling');
const updateChecks = first('Assess the update');
const updatePush = first('Check the update push');
// The check of the agreed tests, before a tag or before a writer's start (D-099).
const testsCheck = first('Assess the tests');
const merge = prep && prep.merge ? prep.merge : null;
// This execution ends by handing the review of its change over to one of its own, which takes the attempt up from the row.
const handing = ran('Hand over the review') ? $('Hand over the review').first().json.handover : null;
// What the router answered in shadow mode (D-145): Weigh the route's columns, or in an execution that took a review over, the
// columns of the row it took up, which its own execution asked for. They go into the row and nowhere else. No cause, outcome
// or report reads them.
const ROUTE_COLUMNS = ['route_mode', 'route_rule', 'route_model', 'route_effort', 'route_cost_cap_usd', 'route_difficulty', 'route_ask', 'route_passed_over', 'route_table', 'route_detail'];
const routedHere = ran('Weigh the route') ? $('Weigh the route').first().json : null;
const routedThere = pick.takeover && ran('Read the planned tests') ? $('Read the planned tests').all().map((i) => i.json || {}).find((r) => Number(r.id) === pick.takeover.row_id) : null;
const routed = routedHere || routedThere || {};
const route = Object.fromEntries(ROUTE_COLUMNS.map((k) => [k, k === 'route_cost_cap_usd' ? (typeof routed[k] === 'number' && Number.isFinite(routed[k]) ? routed[k] : null)
  : (typeof routed[k] === 'string' ? routed[k] : '')]));

let cause = '';
let detail = '';
for (const step of [slot, budget, gated, marking, prep, testsCheck, settleBudget, assess, settling, planCheck, tagCheck, checks, updateChecks, push, reviewed, updatePush]) {
  if (step && !step.ok && !cause) { cause = step.cause; detail = step.detail || ''; }
}
// Tests tagged without the row of the planning that agreed them were not used, and nothing was held or asked.
if (!cause && pick.attempts_used === true) {
  cause = 'attempts_used';
  detail = (pick.attempt - 1) + ' attempts against ' + pick.tests_tag + (pick.attempts_not_counted > 0 ? ', ' + pick.attempts_not_counted + ' not counted' : '')
    + (pick.attempts_no_answer > 0 ? ', ' + pick.attempts_no_answer + ' without an answer not counted' : '') + ', and attempts.max is ' + pick.attempts_max;
}
if (!cause && pick.tests_not_agreed === true) { cause = 'tests_not_agreed'; detail = 'the tag ' + pick.tests_tag + (pick.tests_sha ? ' at ' + pick.tests_sha.slice(0, 12) : ', which names no commit,') + ' has no row of the planning that made it'; }
// A settled merge goes out only on a review that passed as the reviewer gave it.
if (!cause && update && reviewed) {
  const r = reviewed.review || {};
  if (!r.made) { cause = 'review_error'; detail = 'no review was made'; }
  else if (r.outcome !== 'pass' || r.overruled === true) { cause = 'review_overruled'; detail = 'the reviewer did not pass it, and no blocking finding rested on something that could be checked'; }
}
if (!cause && prRes && !pr) {
  cause = 'pull_request_refused';
  // A request that timed out has no status. The pull request may exist all the same, so a person has to look.
  detail = prRes.statusCode === undefined ? 'no answer, and the pull request may have been opened'
    : (prUnclear ? 'status 201 without the number of a pull request, so one may have been opened' : 'status ' + prRes.statusCode + ' ' + cut((prRes.body && prRes.body.message) || '', 300));
}
if (!cause && headMoved) {
  cause = 'head_moved_after_review';
  detail = 'the pull request was opened at ' + String(headCheck.head).slice(0, 12) + ', not at the reviewed ' + String(headCheck.reviewed).slice(0, 12)
    + (headCheck.draft ? ', as a draft' : (madeDraft ? ', and it was made a draft' : (prClosed ? ', and it could not be made a draft, so it was closed' : ', and it could neither be made a draft nor closed')));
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
if (!cause && !gateOnly && !planned && !update && !replay && !prRes && !handing) { cause = 'stopped_early'; }
// An update ends when its branch is pushed, or when it found the branch up to date already.
if (!cause && update && !(merge && merge.outcome === 'up_to_date') && !(updatePush && updatePush.ok) && !handing) { cause = 'stopped_early'; }
// Planning ends when the tests are tagged. A replay ends when the change has passed the checks on a clean copy and the review, and nothing is pushed.
// A write of a live run that ended with a failed check, or with a review that failed its change, goes round again while
// its attempts are under the cap: the issue keeps its label and goes back to Todo, and a later execution takes it like any
// other. Nothing else that ends an attempt is something a further attempt could mend.
const returning = ['check_failed', 'check_timed_out', 'review_blocking'];
// Two attempts in a row whose checks fail the same agreed tests the same way end the attempts at those tests, whatever the
// cap leaves, since a third would most likely fail the same way and the agreed tests may be at fault (D-138). The outputs are
// compared without the times of day and the durations a run prints, white space at the ends of lines and blank lines. A row
// keeps the last 4,000 characters from the start of a line, so two outputs cut at that bound may start some lines apart: the
// shorter, of at least 10 lines, is then the end of the longer. The row keeps its cause, which the router and the records
// read as the writer's, and its detail names the row that failed the same way.
const failureLines = (t) => String(t).split('\\n').map((l) => l.replace(/\\b\\d{1,2}:\\d{2}:\\d{2}(?:\\.\\d+)?\\b/g, '#')
  .replace(/\\b\\d+(?:\\.\\d+)?\\s?(?:ms|s)\\b/g, '#').replace(/\\s+/g, ' ').trim()).filter((l) => l !== '');
const failedAlike = (before, now) => {
  const a = failureLines(before);
  const b = failureLines(now);
  if (a.length === 0 || b.length === 0) return false;
  if (a.join('\\n') === b.join('\\n')) return true;
  const cutBoth = String(before).length >= 3500 && String(now).length >= 3500;
  const [short, longer] = a.length <= b.length ? [a, b] : [b, a];
  return cutBoth && short.length >= 10 && longer.slice(longer.length - short.length).join('\\n') === short.join('\\n');
};
const earlierFailure = typeof pick.earlier_failure === 'string' ? pick.earlier_failure : '';
const alike = !replay && pick.stage === 'write' && cause === 'check_failed' && earlierFailure !== '' && checks !== null
  && typeof checks.verify_output === 'string' && failedAlike(earlierFailure, checks.verify_output);
if (alike) detail = (detail ? detail + ', ' : '') + 'the same failure as row ' + pick.earlier_failure_row + ', so the attempts at these tests end';
const returned = pick.may_return === true && !replay && returning.includes(cause) && !prRes && !alike;
const outcome = gated && !gateAway && (gateOnly || gateStopped) ? 'gate_' + gated.gate.outcome
  : (cause ? 'failed' : handing ? 'review_due' : (planned ? 'planned' : (update ? (merge.outcome === 'up_to_date' ? 'up_to_date' : 'updated') : (replay ? 'verified' : 'pull_request'))));
// The planner's hold (D-052, D-151): on a planned row in shadow mode, the kind and the planner's reason from the plan the
// control service took, the reason without the characters that hide or turn text, or none when the plan has no hold, so that
// the row says the planner was told of the hold. The tests were agreed and tagged as for any plan, and the outcome, the cause
// and the report are those of any plan, so the hold moves nothing. It goes into the row and nowhere else. Moving a held issue
// to Backlog, the comment that says why and the label Go ahead come with mode on (D-145).
const HOLD_KINDS = ['needs_answer', 'too_complex'];
const hold = (() => {
  if (outcome !== 'planned' || route.route_mode !== 'shadow' || !planCheck || !planCheck.ok) return null;
  let p = null;
  try { p = JSON.parse(planCheck.plan); } catch (e) { p = null; }
  if (!p || typeof p !== 'object') return null;
  if (!('hold' in p)) return { kind: 'none', reason: '' };
  const h = p.hold;
  if (!h || typeof h !== 'object' || !HOLD_KINDS.includes(h.kind) || typeof h.reason !== 'string') return null;
  return { kind: h.kind, reason: cut(clean(h.reason).trim(), 300) };
})();

const tick = String.fromCharCode(96);
const reasons = {
  workspace_failed: 'the repository could not be prepared',
  run_not_started: 'the work could not be started',
  run_not_reserved: 'no budget was held for the work',
  run_lost: 'the work could not be followed to its end',
  run_failed: 'the work stopped before it was finished',
  run_no_answer: 'the model that did the work gave no answer, so the work stopped before it was finished',
  identity_leak: 'the change or its summary names the tools that wrote it, which AGENTS.md rules out',
  letters_not_allowed: 'the change, its summary or the title holds a letter from outside the alphabets of English, Norwegian and Sami and the rest of Latin-1',
  change_not_allowed: 'the change was refused before it was published, because it broke a rule on what a published change may hold, such as a protected path, a binary file, a file name that is not UTF-8, a credential, or a limit on size or dependencies',
  no_change: 'nothing was committed',
  plan_check_error: 'the plan could not be checked',
  plan_invalid: 'the plan could not be taken. A plan is asked for as one JSON object and nothing else, in the form set for a plan and within its limits,'
    + ' with no field twice. It is for this issue, names every acceptance criterion of the issue once and no other, and gives each a test file in the'
    + ' acceptance directory of the issue, ending in ' + tick + '.test.mts' + tick + ' or ' + tick + '.feature' + tick + ', with no test named twice. Every file it names is'
    + ' a plain relative path with no hidden file or folder, and no file to change is under the acceptance tests',
  plan_tests_missing: 'the plan names a test that is not in the committed files',
  tag_refused: 'the tag for the acceptance tests could not be pushed',
  verify_error: 'the change could not be checked',
  check_timed_out: tick + 'npm run check' + tick + ' did not finish in time on a clean copy',
  check_failed: tick + 'npm run check' + tick + ' failed on a clean copy',
  head_moved: 'the change moved while it was being checked',
  pushed_other_commit: 'the pushed commit was not the one that was checked',
  scan_error: 'the texts for the pull request could not be checked',
  push_refused: 'the branch could not be pushed',
  push_not_known: 'the push of its branch got no answer the loop could read, so the branch may be on GitHub all the same',
  tag_not_known: 'the push of the tag for the acceptance tests got no answer the loop could read, so the tag may be on GitHub all the same',
  pull_request_refused: 'the pull request could not be opened',
  no_criteria: 'the issue has no numbered acceptance criteria, and tests are agreed from those',
  tests_not_agreed: 'acceptance tests are tagged on GitHub without a record of agreeing them',
  attempts_used: 'the loop has made as many attempts at it as it makes',
  head_moved_after_review: 'a push to its branch came in after the change was reviewed, so the pull request is not at the commit the review read',
  workspace_not_at_tests: 'the workspace was not made at the commit of the agreed tests',
  tests_unfit: 'the agreed tests did not fail only for want of the change when they were run before being tagged, so they were not tagged',
  tests_broken_by_default: 'the agreed tests no longer fail only for want of the change since the default branch moved, so no work was started and this does not count as an attempt',
  tests_check_error: 'the agreed tests could not be run to check how they fail',
  mark_not_taken: 'Linear did not confirm that the issue was marked In Progress',
  stopped_early: 'the attempt stopped early',
  merge_not_fast_forward: 'the branch is on GitHub already with commits the change does not have, and it is not pushed over',
  merge_unsettled: 'the conflict was not settled',
  review_blocking: 'a review of the change against the issue did not pass',
  review_weakened_check: 'a review of the change against the issue found that a file of the change weakens a check',
};
// Why the runner did not merge, in words. A code that is not here is named as it is, and still ends the attempt.
const mergeWhy = {
  merge_no_default_branch: "the repository's default branch could not be found",
  merge_no_base: 'the two have no commit in common',
  merge_several_bases: 'the two have more than one latest commit in common, so there is no single one to merge from',
  merge_submodule: 'a submodule was changed',
  merge_binary: 'a file in conflict is not text',
  merge_not_content: 'a conflict is about more than the lines of one file, such as a file deleted, renamed or turned into a folder on one side',
  merge_closed_path: 'a file in conflict is one that no writer may change',
  // More files than are settled here: the runner's own limit, or the most files a settling run may change.
  merge_too_many_conflicts: 'too many files are in conflict',
  merge_file_too_large: 'a file the merge would have to read is larger than the merge reads, which is 512 KiB at most',
  merge_mark_like_content: 'a file in conflict holds a line that would pass for a conflict mark',
  // One merge or check of a settling runs at a time on the runner, and the limit counts the wait for the one before.
  merge_time_limit: 'the merge, with the wait for another merge on the runner to finish, took longer than it may',
  merge_output_too_large: "git's account of the merge, a list of the paths it concerns, or the list of changed paths was too long",
  merge_git_failed: 'git failed on the content of the repository',
  merge_path_not_utf8: 'a path that one side changed is not valid UTF-8, or holds the replacement character U+FFFD',
  merge_dependency_file: 'the package manifest, a lockfile or a package manager setting is in conflict, which only a person settles',
  merge_path_refused: 'a file in conflict is at a path that no published change may hold, so no settling of it could be published',
  merge_check_failed: 'the check the merge makes of its own result did not hold',
  // These name no paths.
  merge_too_many_shared_paths: 'both sides changed more of the same paths, each in its own way, than are merged here',
  merge_rename_limit: 'a side that both added and deleted paths added and deleted more of them than the search for renamed files takes',
  merge_too_much_to_read: 'the files the merge would have to read add up to more than it reads',
  merge_too_many_lines: 'the merge concerns more lines than it takes',
  merge_too_many_changed_paths: 'the merge concerns more changed paths than it takes',
};
const refusedMerge = (c) => typeof c === 'string' && c.startsWith('merge_') && !(c in reasons) && c !== 'merge_conflict';
const mergeReason = (c) => mergeWhy[c] || 'the runner refused it with the code ' + tick + c + tick;
// The files a failed merge concerns, from git, shown as code on one line each, ten at most.
const concerned = merge && merge.conflicts.length > 0 ? merge.conflicts : (prep && Array.isArray(prep.merge_paths) ? prep.merge_paths : []);
const shownPath = (p) => tick + cut(String(p).replace(/[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u{2028}\\u{2029}\\p{Default_Ignorable_Code_Point}\\p{Cf}\\u{00ad}\\u{034f}\\u{0600}-\\u{0605}\\u{061c}\\u{06dd}\\u{070f}\\u{0890}\\u{0891}\\u{08e2}\\u{115f}\\u{1160}\\u{17b4}\\u{17b5}\\u{180b}-\\u{180f}\\u{200b}-\\u{200f}\\u{202a}-\\u{202e}\\u{2060}-\\u{206f}\\u{3164}\\u{fe00}-\\u{fe0f}\\u{feff}\\u{ffa0}\\u{fff0}-\\u{fffb}\\u{110bd}\\u{110cd}\\u{13430}-\\u{1343f}\\u{1bca0}-\\u{1bca3}\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e0fff}]/gu, '').replace(/[\\u0000-\\u001f\\u007f]/g, ' ').split(tick).join("'"), 200) + tick;
const files = (list) => list.slice(0, 10).map(shownPath).join(', ') + (list.length > 10 ? ' and ' + (list.length - 10) + ' more' : '');
const main = tick + config.target.default_branch + tick;
const why = (c) => {
  if (c === 'merge_conflict') return 'the default branch ' + main + ' could not be merged into the agreed acceptance tests without a conflict';
  if (refusedMerge(c)) return 'the default branch ' + main + ' could not be merged into the agreed acceptance tests: ' + mergeReason(c);
  return reasons[c];
};
// What an update that failed says. The reviewer's own words are not repeated, as on any issue.
const updateWhy = (c) => {
  if (refusedMerge(c)) return mergeReason(c);
  if (c === 'budget_stop' || c === 'budget_month' || c === 'budget_unavailable') return 'no budget could be held for settling the conflict';
  if (c === 'change_not_allowed') return 'the files as settled were refused before they could be published, because a conflict mark was left, a file that was not in conflict was changed, or another rule was broken';
  if (c === 'merge_not_fast_forward') return 'the branch moved on GitHub while it was being brought up to date';
  if (c === 'review_blocking' || c === 'review_overruled') return 'a review of the settled merge against the issue did not pass';
  if (c === 'review_weakened_check') return 'a review of the settled merge found that a file of it weakens a check';
  if (typeof c === 'string' && c.startsWith('review_')) return 'no review of the settled merge could be made';
  return reasons[c] || 'it did not finish';
};
const blocking = reviewed && reviewed.review && Number.isInteger(reviewed.review.blocking) ? reviewed.review.blocking : null;
const failedWhy = (c) => (c === 'review_blocking' && blocking !== null && blocking > 0
  ? 'a review of the change against the issue found ' + blocking + (blocking === 1 ? ' blocking finding' : ' blocking findings') : why(c));
// How many attempts there have been, said when a writer's issue leaves the queue after more than one, or at the cap.
const attempts = Number.isInteger(pick.attempt) && pick.attempt > 0 ? pick.attempt : 1;
// An attempt that ended before its run does not count among them.
const made = attempts - (note && note.started ? 0 : 1);
// Earlier attempts that a fault in the test set-up stopped are made and are not counted against the cap (D-085).
const setUpNotCounted = Number.isInteger(pick.attempts_not_counted) && pick.attempts_not_counted > 0 ? pick.attempts_not_counted : 0;
// And so are the earliest two that ended because the model gave no answer (D-146).
const noAnswerNotCounted = Number.isInteger(pick.attempts_no_answer) && pick.attempts_no_answer > 0 ? pick.attempts_no_answer : 0;
const notCounted = setUpNotCounted + noAnswerNotCounted;
const notCountedSaid = (setUpNotCounted === 0 ? ''
  : ' ' + (setUpNotCounted === 1 ? 'An earlier attempt, which' : setUpNotCounted + ' earlier attempts, which') + ' a fault in the repository' + String.fromCharCode(39) + 's test set-up stopped, '
    + (setUpNotCounted === 1 ? 'does' : 'do') + ' not count.')
  + (noAnswerNotCounted === 0 ? ''
    : ' ' + (noAnswerNotCounted === 1 ? 'An earlier attempt, which' : noAnswerNotCounted + ' earlier attempts, which') + ' ended because the model gave no answer, '
      + (noAnswerNotCounted === 1 ? 'does' : 'do') + ' not count.');
// What the comment says when two failed checks in a row ended the attempts (D-138). Under the cap the ready label alone gives
// another attempt. At the cap an issue that is ready again ends as attempts_used, so the cap is raised or new tests agreed first.
const alikeSaid = !alike ? '' : ' It failed the same tests in the same way as the attempt before it, so the loop makes no further attempt at this issue against'
  + ' these tests on its own. The agreed tests may be at fault, and a person can see whether they or the change are.'
  + (pick.may_return === true ? ' For another attempt, a person puts the ready label back or has new tests agreed.'
    : ' For another attempt, a person raises ' + tick + 'attempts.max' + tick + ' in the configuration of the loop, or has new tests agreed, and then puts the ready label back.');
const countSaid = !replay && pick.stage === 'write' && Number.isInteger(pick.attempts_max) && made >= 1 && (made > 1 || returning.includes(cause))
  ? ' ' + made + (made === 1 ? ' attempt has' : ' attempts have') + ' been made at this issue against these tests, and the loop makes at most ' + pick.attempts_max + '.' + notCountedSaid : '';
// The branches that reviews of earlier attempts against these tests failed are named in every comment with which a writer's
// issue leaves the queue, as they stay on GitHub. An update's comment does not name them, and nor does a planning's.
const leftList = !replay && Array.isArray(pick.left_branches) ? pick.left_branches.filter((b) => typeof b === 'string' && b !== '') : [];
const keptSaid = leftList.length === 0 ? ''
  : (leftList.length === 1 ? ' The branch ' + tick + leftList[0] + tick + ' of an earlier attempt, which did not pass its review, is still on GitHub without a pull request.'
    : ' The branches ' + leftList.map((b) => tick + b + tick).join(', ') + ' of earlier attempts, which did not pass their reviews, are still on GitHub without a pull request.');
// A change that weakens a check goes to a person whatever its attempt (D-077). Below the cap, another attempt is a person's to ask for.
const heldSaid = cause !== 'review_weakened_check' ? ''
  : ' The loop makes no further attempt at this issue on its own, so that a person can see whether the agreed tests or the change are at fault.'
    + (pick.may_return === true ? ' For another attempt, which is told what the review found, a person closes the pull request and puts the ready label back.' : '');
let report = null;
// The label that says what became of the issue (D-142): held for a person, failed, or none for an issue that is in the loop's
// hands or waits for review. Undefined leaves the labels as they are.
let outcomeLabel;
// A review handed over says nothing yet. The issue stays In Progress with its label until the execution that takes it up ends.
if (handing) {
  report = null;
} else if (returned) {
  // The label stays, so the next execution finds the issue again.
  outcomeLabel = '';
  report = {
    query: 'mutation Report($id: String!, $state: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: {
      id: pick.issue.id,
      state: config.linear.states['Todo'],
      body: 'An attempt at this issue did not pass: ' + failedWhy(cause) + '. It was attempt ' + (attempts - notCounted) + ' of at most ' + pick.attempts_max + ' against these tests.' + notCountedSaid
        + (cause === 'review_blocking' ? ' Its branch ' + tick + pick.branch + tick + ' stays on GitHub without a pull request.' : '')
        + ' The issue keeps its ready label and is back in Todo, so the loop makes another attempt, which starts again from the agreed tests and is told '
        + (cause === 'review_blocking' ? 'what the review found.' : (checks && checks.verify_output ? 'what the check printed.' : 'how the check ended.')),
    },
  };
} else if (outcome === 'pull_request') {
  outcomeLabel = '';
  const ciText = (ci.conclusion === 'success' ? 'CI passed.' : 'CI ended as ' + ci.conclusion + ', so it is opened as a draft.') + (reviewed && reviewed.note ? ' ' + reviewed.note : '');
  report = {
    // The label goes when an attempt ends, whichever way, so that the next issue can start.
    query: 'mutation Report($id: String!, $state: String!, $label: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueRemoveLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: { id: pick.issue.id, state: config.linear.states['In Review'], label: config.linear.label_ready, body: 'Pull request: ' + pr.url + '\\n\\n' + ciText + keptSaid },
  };
} else if (outcome === 'planned') {
  // The label stays, so the next execution finds the issue again and starts a writer from the tag.
  outcomeLabel = '';
  report = {
    query: 'mutation Report($id: String!, $state: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: { id: pick.issue.id, state: config.linear.states['Todo'], body: 'Acceptance tests for this issue are agreed as tag ' + tick + tagCheck.tag + tick + '.' },
  };
} else if (gateGaveUp) {
  outcomeLabel = 'failed';
  report = {
    query: 'mutation Report($id: String!, $state: String!, $label: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueRemoveLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: {
      id: pick.issue.id,
      state: config.linear.states['Backlog'],
      label: config.linear.label_ready,
      body: (pick.tests_tag || update ? 'This issue was not taken further. ' : 'This issue was not started. ') + 'The check that every issue passes first got no answer in ' + (tries.earlier === 0 ? '1 try' : (tries.earlier + 1) + ' tries') + '.' + keptSaid + ' It is back in the backlog and is no longer marked as ready.',
    },
  };
} else if (cause === 'mark_not_taken' && ran('Assess the gate') && gated && gated.gate && gated.gate.overruled && gated.gate.overruled.of === 'gate') {
  // A released ask whose mark Linear did not confirm says nothing and leaves the issue as it is (D-079). The likeliest cause
  // is a second execution started together with one that took the same release and the issue first, and moving the issue
  // back to Todo would take it from under that one. A mark that landed with nothing at work on it is moved back by hand.
} else if (cause === 'mark_not_taken' || (budgetAway && pick.takeover)) {
  // Linear did not confirm the mark, and nothing was started. The issue is asked back into Todo with its label as it was,
  // so that a mark that landed after all does not leave it In Progress, out of the queue, with no execution at work on it.
  // A takeover is In Progress from the start, and one whose review could not be held goes back the same way, since an
  // issue In Progress whose latest row hands nothing over is taken up by no execution and holds the loop (D-104). A
  // released ask of the execution that handed over was used by that execution's mark, and this one weighed none.
  report = {
    query: 'mutation Back($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: { id: pick.issue.id, state: config.linear.states['Todo'] },
  };
} else if (cause === 'run_no_answer' && !replay && pick.no_answer_back === true) {
  // The model's provider gave no answer, which says nothing of the issue (D-146). The issue goes back to Todo with its label,
  // and nothing is said, so the next execution takes it again once the provider answers. Its row is written first, since it
  // is what the pause of the provider and the count of attempts read.
  report = {
    query: 'mutation Back($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: { id: pick.issue.id, state: config.linear.states['Todo'] },
  };
} else if (gateAway || budgetAway) {
  // Nothing is said in Linear. The issue keeps its label and its state, and the next execution asks again.
} else if (!replay && gateStopped) {
  // The gate's reasons are the policy's own descriptions. The issue leaves the queue until a person has looked. The comment
  // says whether a person may release the hold, and how (D-079). Only a hold the classifier asked for while the rules
  // allowed the issue is released, once, on the issue as it read at this hold.
  const releaseName = typeof config.gate.release_label === 'string' && config.gate.release_label !== '' ? config.gate.release_label : '';
  const stop = gated.gate;
  // Every hold of the classifier gets the same words, whatever its concerns, so that the comment says nothing the
  // classifier answered (D-041). Which of them a release applies to is for Compose the gate to decide.
  const classifierHold = stop.outcome === 'person' && stop.cause === 'classifier' && stop.classifier === 'person';
  outcomeLabel = 'held';
  const named = tick + releaseName + tick;
  const releaseSaid = releaseName === '' ? ''
    : (classifierHold
      ? ' A person who has read the issue and finds it sound can ask for this hold to be released: put the label ' + named + ' on it with the ready label, and move it to Todo.'
        + ' Only a label put on after this comment counts, so if it is on already, take it off and put it on again.'
        + ' Where the release applies, the loop goes on the next time it takes the issue without asking the classifier, once, as long as the title, the description, the other labels, the policy and the settings of the check are as they were at this hold and the written rules still allow it.'
        + ' A release does not apply to every hold. Where it does not, the classifier is asked again and may hold the issue again.'
      : ' The label ' + named + ' does not release this. It releases only a hold that the classifier asked for while the written rules allowed the issue. With the ready label back on it, the check is made again on the issue as it then reads.');
  report = {
    query: 'mutation Report($id: String!, $state: String!, $label: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueRemoveLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: {
      id: pick.issue.id,
      state: config.linear.states['Backlog'],
      label: config.linear.label_ready,
      body: (pick.tests_tag || update ? 'This issue was not taken further. ' : 'This issue was not started. ') + gated.note + keptSaid + ' It is back in the backlog and is no longer marked as ready.' + releaseSaid,
    },
  };
} else if (update) {
  // One comment, whichever way it went. The label goes, and the issue goes back to the state the loop gives an issue whose
  // pull request waits: In Review, or the backlog for a draft, which a person has to look at anyway. An update whose CI did
  // not pass is pushed already, and it goes to the backlog for a person as well.
  const lead = 'The pull request ' + pull.url;
  const check = tick + 'npm run check' + tick;
  const ciPassed = ci !== null && ci.conclusion === 'success';
  const ciText = outcome !== 'updated' ? '' : (ciPassed ? ' CI passed.' : ' CI ended as ' + (ci ? ci.conclusion : 'not_started') + ', so the issue is back in the backlog for a person to look at.');
  let body;
  if (outcome === 'up_to_date') body = lead + ' is up to date with the default branch ' + main + ' already, so nothing was changed.';
  else if (outcome === 'updated' && merge.outcome === 'merged') body = lead + ' was brought up to date with the default branch ' + main + ', which merged without a conflict'
    + (merge.appended.length > 0 ? '. Both sides had added lines at the same place in ' + files(merge.appended) + ', and all of them were kept' : '') + '. ' + check + ' passed on the result.' + ciText;
  else if (outcome === 'updated') body = lead + ' was brought up to date with the default branch ' + main + ' after a conflict in ' + files(merge.conflicts) + '. The conflict was settled, ' + check + ' passed on the result, and a review of it against the issue passed.' + ciText;
  // A push that got no answer may have landed, so nothing is said to have failed.
  else if (cause === 'push_not_known') body = lead + ' was being brought up to date with the default branch ' + main + ', and the push got no answer the loop could read, so it is not known whether the branch on GitHub has the update. A person has to look at the branch.';
  else body = lead + ' could not be brought up to date with the default branch ' + main + ': ' + updateWhy(cause) + '.'
    // A review that found a weakened check names the files it found, and not the files that were in conflict.
    + (cause === 'review_weakened_check' ? (reviewed && typeof reviewed.weakened_text === 'string' ? reviewed.weakened_text : '')
      : (concerned.length > 0 ? ' The files concerned: ' + files(concerned) + '.' : ''))
    + ' A person has to bring it up to date. The loop takes it up again only once the head of its branch has changed, or once the issue is back in Todo with the ready label.';
  // A pull request that goes to the backlog waits for a person.
  outcomeLabel = pull.draft || (outcome === 'updated' && !ciPassed) ? 'held' : '';
  report = {
    query: 'mutation Report($id: String!, $state: String!, $label: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueRemoveLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: { id: pick.issue.id, state: config.linear.states[pull.draft || (outcome === 'updated' && !ciPassed) ? 'Backlog' : 'In Review'], label: config.linear.label_ready, body },
  };
} else if (!replay && pr) {
  // The change is up as a draft for a person to look at, and the issue leaves the queue.
  outcomeLabel = 'held';
  report = {
    query: 'mutation Report($id: String!, $state: String!, $label: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueRemoveLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: {
      id: pick.issue.id,
      state: config.linear.states['Backlog'],
      label: config.linear.label_ready,
      body: (cause === 'head_moved_after_review' && !(headCheck.draft || madeDraft) ? (prClosed ? 'Pull request, closed: ' : 'Pull request: ') : 'Pull request, opened as a draft: ') + pr.url + '\\n\\n'
        + (cause === 'head_moved_after_review' ? 'A push to its branch came in after the change was reviewed, so the pull request is not at the commit the review read. '
          + (headCheck.draft || madeDraft ? 'It is a draft for a person to look at. ' : (prClosed ? 'It could not be made a draft, so it was closed with a comment that says why. '
            : 'It could neither be made a draft nor closed, so a person has to look at it before it is merged. ')) : '')
        + (reviewed && reviewed.note ? reviewed.note : 'The attempt did not finish.') + countSaid + keptSaid + heldSaid + ' The issue is back in the backlog and is no longer marked as ready.',
    },
  };
} else if (!replay) {
  // Attempts that are used up and tests the loop did not agree wait for a person. Every other end without a pull request failed.
  outcomeLabel = cause === 'attempts_used' || cause === 'tests_not_agreed' ? 'held' : 'failed';
  report = {
    query: 'mutation Report($id: String!, $state: String!, $label: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } issueRemoveLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: {
      id: pick.issue.id,
      state: config.linear.states['Backlog'],
      label: config.linear.label_ready,
      body: cause === 'attempts_used'
        ? 'This issue was not started again. ' + (pick.attempt - 1) + ' attempts have been made at it against the agreed tests in ' + tick + pick.tests_tag + tick + ', and the loop makes at most '
          + pick.attempts_max + '.' + notCountedSaid + keptSaid + ' For more attempts, a person raises ' + tick + 'attempts.max' + tick + ' in the configuration of the loop, or has new tests agreed, and then puts the ready label back.'
          + ' The issue is back in the backlog and is no longer marked as ready.'
        : cause === 'tests_not_agreed'
        ? 'This issue was not started. Acceptance tests are tagged as ' + tick + pick.tests_tag + tick + ' on GitHub, and the loop has no record of agreeing them, so they were not used. A person has to look at the tag.' + keptSaid + ' The issue is back in the backlog and is no longer marked as ready.'
        : (cause === 'pull_request_refused' && prUnclear
        ? 'An attempt at this issue ended with no record of a pull request: the request to open one got no answer the loop could read, so one may exist all the same'
        : (cause === 'push_not_known' ? 'An attempt at this issue ended with no pull request: ' + reasons[cause]
          : 'An attempt at this issue ended without a pull request: ' + (failedWhy(cause) || 'it did not finish'))) + '.'
        + ((cause === 'merge_conflict' || refusedMerge(cause)) && concerned.length > 0 ? ' The files concerned: ' + files(concerned) + '.' : '')
        + countSaid + alikeSaid + keptSaid + ' The issue is back in the backlog and is no longer marked as ready.',
    },
  };
  // A tag that is not agreed is said once. A later attempt only takes the label off and moves the issue, so that a Linear
  // that makes the comment and not the move is not asked for the comment at every execution.
  if ((cause === 'tests_not_agreed' && pick.tests_not_agreed_said === true) || (cause === 'attempts_used' && pick.attempts_used_said === true)) {
    report = {
      query: 'mutation Report($id: String!, $state: String!, $label: String!) { issueRemoveLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
      variables: { id: pick.issue.id, state: config.linear.states['Backlog'], label: config.linear.label_ready },
    };
  }
}
// The outcome label goes with the report, in the same request: the one that applies is put on when it is not on already, and
// every other outcome label on the issue is taken off. Each has a field of its own, so Linear confirms each, and a report
// is confirmed only when all of them are. A label that does not exist in Linear is neither put on nor named.
if (report !== null && outcomeLabel !== undefined && !replay) {
  const o = (ran('Choose the issue') ? $('Choose the issue').first().json.outcome : null) || { ids: {}, on: [] };
  const want = outcomeLabel !== '' && o.ids && typeof o.ids[outcomeLabel] === 'string' ? o.ids[outcomeLabel] : '';
  const off = (Array.isArray(o.on) ? o.on : []).filter((id) => typeof id === 'string' && id !== '' && id !== want);
  const add = want !== '' && !(Array.isArray(o.on) && o.on.includes(want)) ? want : '';
  const head = new RegExp('^mutation ([A-Za-z]+)[(]([^)]*)[)] [{] ([^]*) [}]$').exec(report.query);
  if (head && (off.length > 0 || add !== '')) {
    const decl = [head[2]];
    const fields = [head[3]];
    const variables = { ...report.variables };
    off.forEach((id, i) => { decl.push('$outcomeOff' + i + ': String!'); fields.push('outcomeOff' + i + ': issueRemoveLabel(id: $id, labelId: $outcomeOff' + i + ') { success }'); variables['outcomeOff' + i] = id; });
    if (add !== '') { decl.push('$outcomeOn: String!'); fields.push('outcomeOn: issueAddLabel(id: $id, labelId: $outcomeOn) { success }'); variables.outcomeOn = add; }
    report = { query: 'mutation ' + head[1] + '(' + decl.join(', ') + ') { ' + fields.join(' ') + ' }', variables };
  }
}
// Which provider left this execution without an answer, and which answered (D-146). Only what this execution asked counts:
// a takeover reads the gate and the run of the execution that handed over, and they are not asked again here.
const providerOf = (id) => (config.models[id] && typeof config.models[id].provider === 'string' ? config.models[id].provider : '');
const noAnswerStatus = (st) => st === null || st === undefined || st === 408 || st === 429 || (typeof st === 'number' && st >= 500 && st <= 599);
const gateHere = ran('Assess the gate') ? $('Assess the gate').last().json : null;
const gateAsked = gateHere && gateHere.gate && gateHere.gate.asked === true ? gateHere.gate : null;
const runHere = ran('Assess run') ? $('Assess run').last().json : null;
const reviewHere = ran('Assess the review') ? ($('Assess the review').last().json.review || {}) : null;
const reviewerProvider = providerOf(reviewHere && reviewHere.model ? reviewHere.model : config.reviewer.model);
let providerAway = '';
if (gateAsked && gateHere.retry === true && noAnswerStatus(gateAsked.asked_status)) providerAway = providerOf(gateAsked.model);
else if (runHere && runHere.no_answer === true) providerAway = String(pick.provider || '');
else if (reviewHere && reviewHere.no_answer === true) providerAway = reviewerProvider;
const providersAnswered = [...new Set([
  gateAsked && gateAsked.asked_status === 200 ? providerOf(gateAsked.model) : '',
  runHere && runHere.answered === true ? String(pick.provider || '') : '',
  reviewHere && reviewHere.answered === true ? reviewerProvider : '',
].filter((p) => p !== ''))].sort().join(',');
const m = (assess && assess.metrics) || {};
const n = (v) => (v === undefined ? null : v);
const rv = reviewed ? reviewed.review : { kind: '', run_id: '', outcome: '', model: '', effort: '', next_attempt: '', findings: [] };
const gt = gated ? gated.gate : {};
// A release of the gate's hold names the row it released, which the next ask reads to know the hold was used.
const ov = gt.overruled && typeof gt.overruled === 'object' ? gt.overruled : null;
const overrule = ov && ov.of === 'gate' && Number.isInteger(ov.row) && ov.row > 0
  ? { of: 'gate', row: ov.row, by: cut(String(ov.by || ''), 100), at: String(ov.at || ''), reason: cut(String(ov.reason || ''), 300) } : null;
// The findings as they stood after the rule, in one cell of at most 30,000 characters (D-077). Each string of a finding takes
// at most 1,000 characters of the cell, and a longer one is cut between two characters and ends in a mark. The blocking
// findings go first, in the order of the review, and every one of them is kept: when they would not fit at that length, each
// of their strings is cut to 100, which holds the 50 a verdict may have. The comments follow, and one that does not fit in
// what is left is passed over for those after it. A character that clean takes out of a writer's note is written as its
// escape, so that the cell shows it and reads back as it was.
const cellMost = 30000;
const cutMark = ' (cut)';
const cellText = (v) => JSON.stringify(v).replace(/[\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f\\u{2028}\\u{2029}\\p{Default_Ignorable_Code_Point}\\p{Cf}\\u{00ad}\\u{034f}\\u{0600}-\\u{0605}\\u{061c}\\u{06dd}\\u{070f}\\u{0890}\\u{0891}\\u{08e2}\\u{115f}\\u{1160}\\u{17b4}\\u{17b5}\\u{180b}-\\u{180f}\\u{200b}-\\u{200f}\\u{202a}-\\u{202e}\\u{2060}-\\u{206f}\\u{3164}\\u{fe00}-\\u{fe0f}\\u{feff}\\u{ffa0}\\u{fff0}-\\u{fffb}\\u{110bd}\\u{110cd}\\u{13430}-\\u{1343f}\\u{1bca0}-\\u{1bca3}\\u{1d173}-\\u{1d17a}\\u{e0000}-\\u{e0fff}]/gu, (c) => c.split('').map((u) => '\\\\u' + u.charCodeAt(0).toString(16).padStart(4, '0')).join(''));
const bounded = (t, most) => {
  const text = String(t);
  if (cellText(text).length - 2 <= most) return text;
  let out = '';
  let used = 0;
  for (const c of text) {
    const w = cellText(c).length - 2;
    if (used + w > most - cutMark.length) break;
    out += c;
    used += w;
  }
  return out + cutMark;
};
// The fields of each basis, as the schema of a verdict has them. Nothing else of a finding is kept.
const basisFields = { acceptance_criterion: ['criterion'], test: ['file', 'name'], policy_rule: ['rule'], behavioural_defect: ['expected', 'observed'], weakened_check: ['file', 'does'] };
const storedOf = (f, most) => {
  const out = { severity: f.severity === 'blocking' ? 'blocking' : 'comment', message: bounded(f.message === undefined ? '' : f.message, most) };
  if (f.path !== undefined) out.path = bounded(f.path, most);
  if (Number.isInteger(f.line)) out.line = f.line;
  if (f.rests_on && typeof f.rests_on === 'object') {
    const r = f.rests_on;
    out.rests_on = { kind: bounded(r.kind, most) };
    for (const k of Object.prototype.hasOwnProperty.call(basisFields, r.kind) ? basisFields[r.kind] : []) if (r[k] !== undefined) out.rests_on[k] = bounded(r[k], most);
  }
  return out;
};
const foundBlocking = rv.findings.filter((f) => f && typeof f === 'object' && f.severity === 'blocking');
const foundComments = rv.findings.filter((f) => f && typeof f === 'object' && f.severity !== 'blocking');
let kept = foundBlocking.map((f) => storedOf(f, 1000));
if (cellText(kept).length > cellMost) kept = foundBlocking.map((f) => storedOf(f, 100));
for (const f of foundComments) {
  const item = storedOf(f, 1000);
  if (cellText(kept.concat([item])).length <= cellMost) kept.push(item);
}
const findingsText = rv.findings.length > 0 ? cellText(kept) : '';
// The points the writer found outside its issue (D-147), from the section under this heading of its summary, the last one
// as with the sketch. Kept only for a live write that opened a pull request, since Report found work files a note with the
// pull request it came with, and only in the row: nothing in this workflow reads found_notes again, so a note reaches no
// review, no handover and no prompt. Each top-level bullet is one note, with its lines as written, without the characters
// that hide or turn text, cut at the end of a line to found_note_chars with a mark that says so, and dropped when it says that
// nothing was found.
// A heading is one as CommonMark reads it: at most three spaces before it and no tab, so that a line in indented code, or
// in a fence inside a list item, is never taken for one.
const FOUND_HEADING = /^ {0,3}###[ \\t]+found outside the issue(?:[ \\t]+#+)?[ \\t]*$/i;
const ANY_HEADING = /^ {0,3}#{1,6}(?:[ \\t]|$)/;
const foundNotes = (() => {
  const f = config.findings;
  if (!f || replay || pick.stage !== 'write' || pr === null || !assess || typeof assess.summary !== 'string') return [];
  const lines = assess.summary.split('\\n');
  // A fenced block opens with three or more backticks or tildes and closes, as in CommonMark, only on a line of the same
  // character at least as long, with nothing after it. A longer wrapper round a shorter block stays open over that block.
  const FENCE = new RegExp('^ {0,3}(' + tick + '{3,}|~{3,})(.*)$');
  const outside = [];
  let open = null;
  for (const l of lines) {
    const m = l.match(FENCE);
    if (open === null) {
      if (m && !(m[1][0] === tick && m[2].includes(tick))) { open = { ch: m[1][0], len: m[1].length }; outside.push(false); continue; }
      outside.push(true);
    } else {
      outside.push(false);
      if (m && m[1][0] === open.ch && m[1].length >= open.len && m[2].trim() === '') open = null;
    }
  }
  let start = -1;
  lines.forEach((l, i) => { if (outside[i] && FOUND_HEADING.test(l)) start = i; });
  if (start < 0) return [];
  const points = [];
  let point = null;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (outside[i] && ANY_HEADING.test(l)) break;
    if (!outside[i] || l.trim() === '') { point = null; continue; }
    const bullet = l.match(/^ ?[-*+]\\s+(.*)$/);
    if (bullet) { point = [bullet[1]]; points.push(point); } else if (point) point.push(l);
  }
  const most = f.found_note_chars;
  const out = [];
  for (const p of points) {
    const note = clean(p.join('\\n')).trim();
    if (note === '' || /^(none|nothing|n\\/a|nothing found|none found)\\.?$/i.test(note)) continue;
    let kept = note;
    if (note.length > most) {
      const parts = note.split('\\n');
      kept = parts[0];
      for (const part of parts.slice(1)) { if ((kept + '\\n' + part).length > most) break; kept += '\\n' + part; }
      kept = (kept.length > most ? cut(kept, most) : kept.trimEnd()) + '\\n(cut at ' + most + ' characters)';
    }
    out.push(kept);
    if (out.length >= f.found_per_row) break;
  }
  return out;
})();
const row = {
  started_at: base.started_at,
  finished_at: new Date().toISOString(),
  source: replay ? 'replay' : 'loop',
  issue_key: pick.issue.key,
  // When Linear says the issue last changed, as read at the start. The count of tries without an answer goes by it.
  issue_updated_at: pick.issue.updated_at || '',
  stage: pick.stage,
  // A writer's attempt at the issue against its tests, counted from the Run log. Every other stage is attempt 1.
  attempt: Number.isInteger(pick.attempt) && pick.attempt > 0 ? pick.attempt : 1,
  model: pick.model_id,
  pseudonym: pick.pseudonym,
  effort: pick.effort,
  outcome,
  cause,
  detail,
  workspace_id: prep ? prep.workspace_id : '',
  run_id: note && note.started ? note.run_id : '',
  branch: pick.branch,
  // The ref's head. For an update, base_sha and merge_default_sha are the two heads it was for: the ref's head and the
  // default branch's head the runner says it merged, or both as the look saw them when the runner gave no merge.
  // A write that ended at the cap made no workspace, and keeps the commit of the tests it was for, as the tag gave it.
  base_sha: update ? (merge && prep.base_sha ? prep.base_sha : (pull ? pull.head_sha : '')) : (prep && prep.base_sha ? prep.base_sha : (cause === 'attempts_used' ? pick.tests_sha : '')),
  head_sha: update ? (updatePush && updatePush.ok ? updatePush.sha : (updateChecks ? updateChecks.head_sha : (assess ? assess.head_sha : ''))) : (assess ? assess.head_sha : ''),
  pr_number: pr ? pr.number : (update && pull ? pull.number : null),
  pr_url: pr ? pr.url : (update && pull ? pull.url : ''),
  // The merge of the default branch, when one was asked for. With base_sha these are the two heads the update was for,
  // and the look at open pull requests hands nothing back again for the same two.
  merge_outcome: merge ? merge.outcome : '',
  merge_default_sha: update ? (merge && prep.base_sha ? merge.default_sha : (pull ? String(pull.default_sha || '') : '')) : (merge ? merge.default_sha : ''),
  merge_conflicts: merge && merge.conflicts.length > 0 ? JSON.stringify(merge.conflicts) : '',
  merge_appended: merge && merge.appended.length > 0 ? JSON.stringify(merge.appended) : '',
  ci_conclusion: ci ? ci.conclusion : '',
  verify_exit: checks ? checks.verify_exit : (updateChecks ? updateChecks.verify_exit : null),
  verify_ms: checks ? checks.verify_ms : (updateChecks ? updateChecks.verify_ms : null),
  // The end of what a writer's check printed when it did not pass, made plain and without the lines the scan flagged.
  verify_output: checks && typeof checks.verify_output === 'string' ? checks.verify_output : '',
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
  // The run's harness record, with what the check of the agreed tests found when it ran (D-099).
  harness: (() => {
    if (!testsCheck) return assess ? assess.harness : '';
    let h = {};
    try { h = assess && assess.harness ? JSON.parse(assess.harness) || {} : {}; } catch (e) { h = {}; }
    return JSON.stringify({ ...h, tests_before: testsCheck.tests_before });
  })(),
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
  // What the gate was asked, with the policy's hash, and the row whose allow was reused when nothing was asked.
  gate_hash: typeof gt.hash === 'string' ? gt.hash : '',
  gate_reused_from: Number.isInteger(gt.reused_from) && gt.reused_from > 0 ? gt.reused_from : null,
  // A person's overrule (D-079): what was overruled, the row that held, who put the label on as Linear names them, when, and
  // what the held row gave as its reason. Only a release of the gate's hold is built so far.
  overruled: overrule ? overrule.of : '',
  overruled_row: overrule ? overrule.row : null,
  overruled_by: overrule ? overrule.by : '',
  overruled_at: overrule ? overrule.at : '',
  overruled_reason: overrule ? overrule.reason : '',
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
  // An agent run since D-092, and one request before it. The review's run in the runner, and its turns.
  review_kind: reviewed && rv.kind ? rv.kind : '',
  review_run_id: rv.run_id || '',
  review_turns: n(rv.turns),
  // The row of the execution that handed this review over, in an execution that took it up (D-092).
  review_of: pick.takeover ? pick.takeover.row_id : null,
  // What an execution that hands its review over keeps for the one that takes it up.
  handover: handing ? JSON.stringify(handing) : '',
  // The points the writer found outside its issue, as a list of texts, for Report found work to file (D-147).
  found_notes: foundNotes.length > 0 ? JSON.stringify(foundNotes) : '',
  // The provider whose stage ended this execution for want of an answer, and the providers that answered at least once in
  // it, by what this execution asked itself (D-146). The pause reads them, and nothing else does.
  provider_away: providerAway,
  providers_answered: providersAnswered,
  ...route,
  // The planner's hold on a planned row in shadow mode, its kind and reason, or none and no reason, and otherwise empty (D-151).
  route_hold: hold ? hold.kind : '',
  route_hold_reason: hold ? hold.reason : '',
  // The run slot this execution held, with how many were held and the limit, as taken 1/2, or refused 2/2, or none (D-152).
  run_slot: slot && typeof slot.run_slot === 'string' ? slot.run_slot : '',
  config_sha: base.config_sha,
  workflow_sha: WORKFLOW_SHA,
  execution_id: String($execution.id),
};
// ended_alike tells Fault in the loop? that this attempt ended its issue's attempts against the tests with two failures alike.
return [{ json: { outcome, cause, report, returned, row, ended_alike: alike } }];`
    }
  }
});

const reportOnIssue = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Report on the issue',
    credentials: { linearApi: newCredential('Linear account') }, position: at('Report on the issue'),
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

// An update's row is what keeps the look from handing its pull request back again, and the row of an attempt that sends
// its issue round, or whose review found a weakened check, is what counts that attempt and what the next attempt is told
// from, so each is written before anything is said in Linear. Until then the issue
// is In Progress with its label, out of the queue, and keeps the loop from taking another. The other stages are guarded
// by the state of their issue in Linear, and their rows keep Linear's answer to the report, so they report first.
const rowFirst = ifElse({
  version: 2.2,
  config: {
    name: 'Row first?', position: at('Row first?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ (!!$("Pick one issue").first().json.takeover && $("Build the record").first().json.report !== null) || $("Pick one issue").first().json.stage === "update" || $("Build the record").first().json.returned === true || $("Build the record").first().json.cause === "review_weakened_check" || $("Build the record").first().json.cause === "run_no_answer" }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const reportAfterTheRow = ifElse({
  version: 2.2,
  config: {
    name: 'Report after the row?', position: at('Report after the row?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ ((!!$("Pick one issue").first().json.takeover && $("Build the record").first().json.report !== null) || $("Pick one issue").first().json.stage === "update" || $("Build the record").first().json.returned === true || $("Build the record").first().json.cause === "review_weakened_check" || $("Build the record").first().json.cause === "run_no_answer") && $("Pick one issue").first().json.replay === false && $("Build the record").first().json.report !== null }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const reportAfterRow = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Report after the row',
    credentials: { linearApi: newCredential('Linear account') }, position: at('Report after the row'),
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

// The table answers an insert with the row it took, under the id it gave it. An update, an attempt that would send its
// issue round or whose review found a weakened check, or a takeover with a report, whose row is not there says nothing in
// Linear: the execution stops, and the issue is left In Progress.
const checkTheRow = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the row', position: at('Check the row'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// text.js: ran
const pick = $('Pick one issue').first().json;
const written = $input.all().map((i) => i.json || {});
const id = written.length === 1 ? written[0].id : undefined;
if (typeof id !== 'number' || !Number.isFinite(id)) {
  const row = $('Build the record').first().json.row;
  // Linear was told before the row only when the report went and Linear confirmed every part of it.
  const res = ran('Report on the issue') ? ($('Report on the issue').first().json || {}) : null;
  const data = res && res.data && typeof res.data === 'object' ? res.data : null;
  const took = res !== null && !res.errors && data !== null && Object.keys(data).length > 0 && Object.values(data).every((v) => v && v.success === true);
  const record = $('Build the record').first().json;
  // A takeover's row is written before its report, whatever its stage (D-104). The report was not sent, and the handover
  // row it names is still at reviewing. Where the report would have put the issue is read from the report itself.
  const states = pick.takeover || record.cause === 'run_no_answer' ? $('Parse configuration').first().json.config.linear.states : {};
  const report = record.report && typeof record.report === 'object' ? record.report : null;
  const vars = report && report.variables && typeof report.variables === 'object' ? report.variables : {};
  const stateName = Object.keys(states).find((k) => states[k] === vars.state) || 'the state it had';
  const query = report && typeof report.query === 'string' ? report.query : '';
  const where = stateName + (query.includes('labelId: $label)') ? ' without the ready label' : ' with the ready label')
    + (query.includes('commentCreate') ? ', with a comment' : '');
  const would = report === null ? ' There was no report to send, so the issue stays as it is.'
    : ' The report would have moved it to ' + where + ', so put it there by hand.';
  const linear = pick.takeover ? ' This attempt took up the review handed over in the row ' + pick.takeover.row_id + ', which is still at reviewing: leave it so.'
      + ' The report to Linear was not sent, and the issue is still In Progress with the ready label.' + would
      + ' Enter the row below with its review_of, and remove the workspace.'
    // An execution whose model gave no answer was marked In Progress, and its report went after the row, so nothing was sent.
    // What a person is to do comes first, so that it is within the 300 characters the notice of a failed execution keeps.
    : record.cause === 'run_no_answer' && pick.replay !== true ? (pick.no_answer_back === true ? ' Move the issue back to Todo by hand.'
        : report === null ? ' There was no report to send, so leave the issue as it is.'
        : (pick.stage === 'update' ? ' Fail the update by hand and move the issue to ' : ' Move the issue by hand to ') + where + ', as the report would have.')
      + ' Nothing was said in Linear about this ' + (pick.stage === 'update' ? 'update' : 'attempt')
      + ', whose model gave no answer, and the issue is still In Progress with the ready label.'
    : pick.stage === 'update' ? ' Nothing of the update was said in Linear, and the issue was left as it was.'
    : (record.returned === true ? ' Nothing was said in Linear about this attempt, which would have sent the issue round, and the issue is still In Progress with the ready label.'
      : (record.cause === 'review_weakened_check' && pick.replay !== true ? ' Nothing was said in Linear about this attempt, whose review found that a file of the change weakens a check, and the issue is still In Progress with the ready label.'
      : (res === null ? ' Nothing was said in Linear about this attempt.' : (took ? ' Linear was told before the row.' : ' Linear was asked before the row and did not confirm all of the report.'))));
  // What a person needs to put things right, first, since the notice of a failed execution keeps 300 characters of it and
  // takes out any run of 32 letters and digits, a whole commit id among them.
  const what = (pick.stage === 'write' && Number.isInteger(row.attempt) ? ['attempt ' + row.attempt] : []).concat(['the outcome ' + (row.outcome || 'not known')]);
  if (row.pr_number) what.push('pull request ' + row.pr_number);
  if (pick.stage === 'update' && row.head_sha) what.push('head ' + String(row.head_sha).slice(0, 12));
  if (row.workspace_id) what.push('workspace ' + row.workspace_id);
  // A writer's row is what counts its attempt, names its branch and keeps its tests, so the fields those rest on are given
  // last, whole, for a person to enter as they are. The execution's own error has them, past what the notice keeps. A
  // takeover's row, of a write or an update, is given too, with the handover it took up in review_of: without it the
  // handover row and this one would count as two attempts (D-104).
  const keep = ['source', 'stage', 'issue_key', 'attempt', 'outcome', 'cause', 'branch', 'tests_tag', 'base_sha', 'head_sha', 'run_id', 'workspace_id', 'pr_number', 'pr_url', 'review_of', 'started_at', 'execution_id'];
  const enter = {};
  for (const k of keep) enter[k] = row[k] === undefined ? null : row[k];
  enter.detail = 'entered by hand: the Run log did not take this row';
  throw new Error('The Run log did not take the row of this ' + pick.stage + ' of ' + pick.issue.key + ', with '
    + (what.length > 1 ? what.slice(0, -1).join(', ') + ' and ' + what[what.length - 1] : what[0]) + '.'
    + linear
    + ' The answer: ' + cut(JSON.stringify(written), 200) + '.'
    + (pick.stage === 'write' || pick.takeover ? ' The row to enter: ' + JSON.stringify(enter) : ''));
}
return $input.all();`
    }
  }
});

// The report of an update, of an attempt that sends its issue round or whose review found a weakened check, and of a
// takeover comes after its row, and the workspace is removed either way. A report that Linear did not take leaves the issue In Progress with the
// ready label, and that keeps the loop from taking another. The execution then ends in an error, so that a notice says so.
const checkTheReport = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the report', position: at('Check the report'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// text.js: ran
if (ran('Report after the row')) {
  const res = $('Report after the row').first().json || {};
  const data = res.data && typeof res.data === 'object' ? res.data : null;
  const ok = !res.errors && data !== null && Object.keys(data).length > 0 && Object.values(data).every((v) => v && v.success === true);
  if (!ok) {
    const pick = $('Pick one issue').first().json;
    throw new Error('Linear did not take all of the report of the ' + (pick.stage === 'update' ? 'update of ' : 'attempt at ') + pick.issue.key
      + '. Its row is in the Run log. The issue may still be In Progress with the ready label, which keeps the loop from taking another. Linear: '
      + cut(res.errors ? JSON.stringify(res.errors) : 'no answer', 200));
  }
}
return $input.all();`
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
// text.js: ran
const first = (name) => (ran(name) ? $(name).first().json : null);
const budget = first('Assess the budget');
// An update that met a conflict held the settling run alone once the conflict was known.
const settling = first('Assess the settling budget');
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
// A run of the runner: the writer's, the planner's or the reviewer's (D-092), each under a reservation of its own.
const runSpent = (start, cost, requests, unmetered, held) => {
  if (!start) return 0;
  // A start that got no answer may have begun. One the runner turned away spent nothing.
  if (typeof start.statusCode !== 'number') return held;
  // The runner names its reason when it starts nothing: it did not accept the reservation, or could not ask the ledger about it.
  const code = start.body && typeof start.body === 'object' && typeof start.body.code === 'string' ? start.body.code : '';
  const notStarted = code.startsWith('reservation_') || code === 'ledger_unavailable';
  if (start.statusCode < 200 || start.statusCode > 299) return turnedAway(start.statusCode) || notStarted ? 0 : held;
  // The runner took the run on, and its cost is what the proxy metered, as long as the proxy says it metered every
  // request. A run that sent no request cost nothing.
  const metered = unmetered === 0;
  if (metered && paid(cost)) return cost;
  if (metered && cost === 0 && requests === 0) return 0;
  // Otherwise some of the cost may be missing, and all that was held counts, or the metered cost where that is more.
  return Math.max(held, paid(cost) ? cost : 0);
};
const reviewed = first('Assess the review');
const rv = reviewed && reviewed.review ? reviewed.review : {};
const spent = (part) => {
  if (part.what === 'gate') return request(first('Ask the classifier with the Anthropic key') || first('Ask the classifier with the Fireworks key'), row.gate_cost_usd, part.usd);
  if (part.what === 'review') return runSpent(first('Start the reviewer'), rv.cost_usd, rv.requests, rv.requests_unmetered, part.usd);
  if (part.what === 'run') return runSpent(first('Start writer with the Anthropic key') || first('Start writer with the Fireworks key'), row.cost_usd, row.requests, row.requests_unmetered, part.usd);
  return part.usd;
};
const list = (x, key) => (x && Array.isArray(x[key]) ? x[key] : []);
const held = list(budget, 'held').concat(list(settling, 'held'));
const lost = list(budget, 'lost').concat(list(settling, 'lost'));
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
      jsCode: `// text.js: cut
// One item whatever was settled, so that what follows runs once. The amount is the one the ledger says it holds.
// text.js: ran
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
  open: cut(open.join(', '), 500),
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
      jsCode: `// text.js: cut
// text.js: ran
const first = (name) => (ran(name) ? $(name).first().json : null);
const record = $('Build the record').first().json;
const res = first('Report on the issue');
const row = { ...record.row };
// Errors with no data at all are a report Linear ran none of.
if (res && res.errors) row.detail = (row.detail + ' linear: ' + (!('data' in res) ? 'not run ' : '') + cut(JSON.stringify(res.errors), 200)).trim();
// A report that got no answer leaves the issue as it was in Linear, and somebody has to put that right.
else if (res && (res.data === undefined || res.data === null)) row.detail = (row.detail + ' linear: no answer').trim();
// What the ledger held for this execution and what it counted at the end, the hold for settling a merge included.
const budget = first('Assess the budget');
const settling = first('Assess the settling budget');
const closed = first('Read the settles');
row.budget_reserved_usd = budget || settling ? Math.round(((budget ? budget.reserved_usd : 0) + (settling ? settling.reserved_usd : 0)) * 1e6) / 1e6 : null;
row.budget_settled_usd = closed && closed.any ? closed.settled_usd : null;
// The providers whose spend passed the notice line with this execution.
row.budget_notice = closed ? closed.notice : '';
// The reservations that could not be closed. They stay held in the ledger until they are settled by hand.
row.budget_open = closed ? closed.open : '';
return [{ json: row }];`
    }
  }
});

// An insert that returns no item would end the branch here, and the check after it would not run. With an item always
// passed on, the check sees the empty answer and stops the execution. An error of the insert stops it as well.
const writeRunLog = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write run log', position: at('Write run log'),
    alwaysOutputData: true,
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
    // A workspace whose review is handed over stays for the execution that takes the review up, which removes it.
    onError: 'continueRegularOutput',
    parameters: {
      method: 'DELETE',
      url: expr('{{ $("Pick one issue").first().json.runner }}/workspaces/{{ $("Build the record").first().json.outcome === "review_due" ? "none" : ($("Build the record").first().json.row.workspace_id || "none") }}'),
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
        conditions: [{ leftValue: expr('{{ $("Parse configuration").first().json.replay !== null && $("Parse configuration").first().json.replay.set === true && !String($("Build the record").first().json.cause).startsWith("budget_") && !["no_run_slot", "slot_unavailable"].includes($("Build the record").first().json.cause) }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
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

// A fault of the loop itself is written to Notices once the row is in the Run log (D-147), for scripts/file-findings.py to
// file in the loop's own repository. The question is the same rule Note the fault applies, so an item always goes on to
// the set of replays, and a notice that cannot be written does not stop the execution: the row says it all the same.
const faultInTheLoop = ifElse({
  version: 2.2,
  config: {
    name: 'Fault in the loop?', position: at('Fault in the loop?'),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ !!$("Parse configuration").first().json.config.findings && Array.isArray($("Parse configuration").first().json.config.findings.loop_causes) && ($("Parse configuration").first().json.config.findings.loop_causes.includes($("Build the record").first().json.cause) || $("Build the record").first().json.ended_alike === true || String($("Run log row").first().json.budget_open || "") !== "") }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});

const noteTheFault = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note the fault', position: at('Note the fault'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// What the notice says: the event, the cause, the stage, the issue, the row and the execution. Never the row's detail,
// which may hold what a service or a model answered, and never the open references of the ledger, which scripts/ledger.py
// open lists. The texts are those of scripts/fixtures/fault-notices.json, which file-findings.py reads them by.
const findings = $('Parse configuration').first().json.config.findings;
const record = $('Build the record').first().json;
const row = $('Run log row').first().json;
const written = $('Write run log').first().json;
const causes = findings && Array.isArray(findings.loop_causes) ? findings.loop_causes : [];
const of = (row.source === 'replay' ? 'a replay of the ' : 'the ') + row.stage + ' of ' + row.issue_key;
const at = ', in Run log row ' + written.id + '.';
const base = { at: new Date().toISOString(), workflow: 'Issue to pull request', execution_id: String($execution.id), sent: false, seen: false };
const out = [];
if (!findings) return out;
if (causes.includes(record.cause)) out.push({ ...base, event: 'loop_fault', text: 'Fault in the loop: ' + of + ' ended with the cause ' + record.cause + at });
if (String(row.budget_open || '') !== '') out.push({ ...base, event: 'loop_fault', text: 'Fault in the loop: ' + of + ' left a reservation open in the ledger' + at + ' scripts/ledger.py open lists what is held.' });
if (record.ended_alike === true) out.push({ ...base, event: 'tests_suspect', text: 'Two failed checks in a row with the same output ended the attempts at ' + row.issue_key + ' against ' + row.tests_tag + at.replace(/\\.$/, '') + '. The agreed tests may be at fault.' });
return out.map((json) => ({ json }));`
    }
  }
});

const writeTheFaultNotice = node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name: 'Write the fault notice', position: at('Write the fault notice'),
    alwaysOutputData: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'FtO2rbB6bUeqEulD', cachedResultName: 'Notices' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});

const toTheSet = fromAReplaySet.onTrue(replayResult.to(writeTheResult).to(scoreTheResult));
// The run slot is given back after the workspace is removed, whichever way the record went (D-152).
const afterRecord = removeWorkspace.to(giveBackTheSlot).to(checkTheReport).to(faultInTheLoop.onTrue(noteTheFault.to(writeTheFaultNotice).to(toTheSet)).onFalse(toTheSet));

// The budget is closed before anything is said in Linear, so that a report that fails cannot leave a reservation held.
const record = buildTheRecord.to(closeTheBudget);
const settle = closeTheBudget.to(
  anythingToSettle.onTrue(settleTheBudget.to(readTheSettles)).onFalse(readTheSettles)
);
// The row of an update, of an attempt that sends its issue round, and of a takeover that reports (D-104) comes before its
// report. A takeover's row is the one that counts its attempt and takes the handover up, so Linear is told nothing until
// the Run log has it. Every other stage reports first, and its row keeps Linear's answer.
const report = readTheSettles.to(
  rowFirst.onTrue(runLogRow).onFalse(reportToLinear.onTrue(reportOnIssue.to(runLogRow)).onFalse(runLogRow))
);
const afterRow = runLogRow.to(writeRunLog).to(checkTheRow).to(
  reportAfterTheRow.onTrue(reportAfterRow.to(removeWorkspace)).onFalse(removeWorkspace)
);

// A change that passed its checks is reviewed, live or in a replay. Only a live run opens a pull request afterwards.
const reviewLane = getTheChangeForReview.to(readThePlan).to(composeTheReview).to(
  startTheReview
    .onTrue(startTheReviewer.to(noteTheReviewRun).to(reviewStarted.onTrue(waitForTheReviewer).onFalse(assessTheReview)))
    .onFalse(assessTheReview)
);
const followTheReview = waitForTheReviewer.to(getTheReviewRun).to(
  reviewFinished.onTrue(validateTheVerdict.to(scanTheVerdict).to(assessTheReview)).onFalse(waitForTheReviewer)
);
// Where a review is handed over to an execution of its own (D-092), and where such an execution takes it up.
const handOver = reviewElsewhere.onTrue(handOverTheReview.to(buildTheRecord)).onFalse(reviewLane);
const endTheRefusal = checkTheSendBack.to(endTheHandover).to(readTheEndedHandover).to(checkTheEndedHandover).to(giveBackTheSlotQuietly);
const takeOver = takeOverAReview
  .onTrue(takeoverRefused
    .onTrue(readTheRefusedIssue.to(planTheSendBack).to(anythingToSendBack.onTrue(sendTheChangedIssueBack.to(checkTheSendBack)).onFalse(checkTheSendBack)))
    .onFalse(markTheReviewTaken.to(readTheTakenRow).to(checkTheTakeover).to(reviewTakenUp.onTrue(mayStart).onFalse(giveBackTheSlotQuietly))))
  .onFalse(mayStart);
// The run slot, taken after the pause of a provider and before the takeover or anything held (D-152). A live execution with
// no slot gives back what a take that got no answer may have taken, and ends without a row. A replay writes its row.
const slotLane = askForASlot.to(takeASlot.onTrue(takeARunSlot.to(assessTheSlot)).onFalse(assessTheSlot));
const afterSlot = assessTheSlot.to(slotHeld.onTrue(goOnWithTheIssue).onFalse(replayWithoutASlot.onTrue(buildTheRecord).onFalse(giveBackTheSlotQuietly)));
// An update that settled a conflict is pushed after its review, and only on a pass. Nothing of it opens a pull request.
const afterReview = assessTheReview.to(
  anUpdate
    .onTrue(reviewPassed.onTrue(pushTheUpdate).onFalse(buildTheRecord))
    .onFalse(openAPullRequest.onTrue(composePullRequest.to(openPullRequest).to(checkThePullRequestHead).to(headMoved.onTrue(makeThePullRequestADraft.to(madeADraft.onTrue(buildTheRecord).onFalse(sayWhyItCloses.to(closeThePullRequest).to(buildTheRecord)))).onFalse(buildTheRecord))).onFalse(buildTheRecord))
);

// A person's review of the loop's pull requests (D-051, D-156, GitHub issue 62). The look reads, for each pull request it
// looks at, the reviews on it and the files it changes, and once the code owners from the default branch. Only when the
// look chose no hand-back does Weigh the reviews decide, and it does one thing at most: an owner's request for changes
// sends the issue back for a fresh attempt, and approvals of the owners of every changed file at the head the loop's own
// check passed merge the pull request at that head. A person may merge at any time, and nothing here stops it.
const githubGet = (name, url, once) => node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name,
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at(name),
    onError: 'continueRegularOutput',
    ...(once ? { executeOnce: true } : {}),
    parameters: {
      method: 'GET',
      url: expr(url),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendHeaders: true,
      specifyHeaders: 'keypair',
      headerParameters: { parameters: [{ name: 'Accept', value: 'application/vnd.github+json' }, { name: 'X-GitHub-Api-Version', value: '2022-11-28' }] },
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});
const REPOSITORY = 'https://api.github.com/repos/{{ $("Parse configuration").first().json.config.target.repository }}';
// One request for each pull request the look looks at, by its number, since this node's items are the answers of Get each
// pull request. A page holds 100, and Weigh the reviews takes a full page as not known.
const getTheReviews = githubGet('Get the reviews', REPOSITORY + "/pulls/{{ $('Read the open pull requests').all()[$itemIndex].json.pr.number }}/reviews?per_page=100", false);
const getTheChangedFiles = githubGet('Get the changed files', REPOSITORY + "/pulls/{{ $('Read the open pull requests').all()[$itemIndex].json.pr.number }}/files?per_page=100", false);
// The code owners as they are on the default branch, at the head the look read. A writer's change cannot alter them for
// its own pull request, since only the default branch is read.
const getTheCodeOwners = githubGet('Get the code owners', REPOSITORY + '/contents/.github/CODEOWNERS?ref={{ $("Get the default branch head").first().json.body.object.sha }}', true);

const runLogRows = (name, conditions) => node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name, position: at(name),
    alwaysOutputData: true,
    executeOnce: true,
    onError: 'continueRegularOutput',
    parameters: {
      resource: 'row',
      operation: 'get',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      matchType: 'allConditions',
      filters: { conditions },
      returnAll: true
    }
  }
});
// The rows of the stage person_review: every merge and send-back tried, so that none is done twice.
const readTheReviewRows = runLogRows('Read the review rows', [{ keyName: 'stage', condition: 'eq', keyValue: 'person_review' }]);
// Every row of the issue as it is once the claim is held. A row of a write, an update or a review that the look did not read
// was written since, and the latest row says whether a review of a change is handed over or under way.
const readTheReviewRowsAgain = runLogRows('Read the review rows again', [
  { keyName: 'issue_key', condition: 'eq', keyValue: expr('{{ $("Weigh the reviews").first().json.claim.issue_key }}') }
]);

const ifNode = (name, condition) => ifElse({
  version: 2.2,
  config: {
    name, position: at(name),
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' },
        conditions: [{ leftValue: expr('{{ ' + condition + ' }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and'
      }
    }
  }
});
const runLogInsert = (name) => node({
  type: 'n8n-nodes-base.dataTable',
  version: 1.1,
  config: {
    name, position: at(name),
    alwaysOutputData: true,
    parameters: {
      resource: 'row',
      operation: 'insert',
      dataTableId: { __rl: true, mode: 'id', value: 'p135MvJsoH33dj3t', cachedResultName: 'Run log' },
      columns: { mappingMode: 'autoMapInputData', value: null }
    }
  }
});
const linearAsk = (name, body) => node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name,
    credentials: { linearApi: newCredential('Linear account') }, position: at(name),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: 'https://api.linear.app/graphql',
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'linearApi',
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify(' + body + ') }}'),
      options: { response: { response: { neverError: true } }, timeout: 30000 }
    }
  }
});
const githubSend = (name, method, url, body) => node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name,
    credentials: { githubAppApi: newCredential('GitHub App account') }, position: at(name),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method,
      url: expr(url),
      authentication: 'predefinedCredentialType',
      nodeCredentialType: 'githubAppApi',
      sendHeaders: true,
      specifyHeaders: 'keypair',
      headerParameters: { parameters: [{ name: 'Accept', value: 'application/vnd.github+json' }, { name: 'X-GitHub-Api-Version', value: '2022-11-28' }] },
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ ' + body + ' }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 30000 }
    }
  }
});

const weighTheReviews = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Weigh the reviews', position: at('Weigh the reviews'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// A person's review of the loop's open pull requests (D-051, D-156). One action at most in a look, for the oldest pull
// request that has one. An owner's request for changes sends the issue back for another attempt from the agreed tests.
// A pull request whose every changed file has an owner who approved its current head is merged at that head, when the
// loop's own check passed that head and GitHub says it merges. A person may merge at any time, and nothing here stops it.
// Nothing a model wrote is read: the reviews, the files and the owners come from GitHub, the heads from the Run log.
const base = $('Parse configuration').first().json;
const config = base.config;
const look = $('Choose a hand-back').first().json;
const read = $('Read the open pull requests').first().json;
const nothing = (detail) => [{ json: { person: null, claim: null, detail, not_known: [] } }];
const isSha = (v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v);
if (read.known !== true || read.none === true || !ran('Get each pull request') || !ran('Get the reviews') || !ran('Get the changed files')) return nothing('no pull request of the loop to look at');
const defaultSha = look.default_sha;
if (!isSha(defaultSha)) return nothing('the head of the default branch is not known');
const rowsOf = (name) => {
  if (!ran(name)) return null;
  const rows = $(name).all().map((i) => i.json || {});
  return rows.some((r) => r.error !== undefined) ? null : rows;
};
const written = rowsOf('Read the opened pull requests');
const updates = rowsOf('Read earlier updates');
const reviewRows = rowsOf('Read the review rows');
if (written === null || updates === null || reviewRows === null) return nothing('the Run log could not be read');
const linear = ran('Find their issues') ? $('Find their issues').first().json : {};
const issues = linear && linear.data && linear.data.issues && Array.isArray(linear.data.issues.nodes) ? linear.data.issues.nodes : null;
if (issues === null) return nothing('Linear did not answer the query of the issues');

// A pattern of CODEOWNERS as GitHub reads one: a leading slash, or a slash inside, anchors it at the top, and one without
// matches at any depth. * stays within a folder and ** crosses folders. A trailing slash owns everything in the folder,
// and a last part that is a single * owns the files in that folder and not those further down. Any other pattern owns
// what it names and everything inside it, as gitignore reads it.
const patternOf = (p) => {
  if (typeof p !== 'string' || p === '') return null;
  // GitHub's reading of a pattern that ends in **/ is not one this reading can be sure of, so the file owns nothing.
  if (p.endsWith('**/')) return null;
  const dirOnly = p.endsWith('/');
  const body = p.replace(/^\\/+/, '').replace(/\\/+$/, '');
  if (body === '') return null;
  const anchored = p.startsWith('/') || body.includes('/');
  const lastStar = /(^|\\/)\\*$/.test(body);
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '*' && body[i + 1] === '*') {
      const after = body[i + 2];
      if (!(i === 0 || body[i - 1] === '/') || (after !== undefined && after !== '/')) return null;
      if (after === '/') { out += '(?:.*/)?'; i += 2; } else { out += '.*'; i += 1; }
      continue;
    }
    if (c === '*') { out += '[^/]*'; continue; }
    if (c === '?') { out += '[^/]'; continue; }
    out += /[A-Za-z0-9_/-]/.test(c) ? c : '\\\\' + c;
  }
  try { return new RegExp((anchored ? '^' : '^(?:.*/)?') + out + (dirOnly ? '/.*$' : (lastStar ? '$' : '(?:/.*)?$'))); } catch (e) { return null; }
};
// The code owners, from .github/CODEOWNERS on the default branch at the head the look read. Only named users own a file
// here: a team would need the App to read the organisation's members, and an address names no account. A file with a
// line this reading does not take, a negation, a range of characters or an escape among them, owns nothing at all, and
// so does a file GitHub did not give.
const owners = (() => {
  const res = ran('Get the code owners') ? ($('Get the code owners').first().json || {}) : {};
  const b = res.statusCode === 200 && res.body && typeof res.body === 'object' ? res.body : null;
  if (!b || b.type !== 'file' || b.encoding !== 'base64' || typeof b.content !== 'string') return null;
  const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const s = b.content.replace(/\\s+/g, '');
  if (s.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return null;
  const bytes = [];
  for (let i = 0; i < s.length; i += 4) {
    const n = [0, 1, 2, 3].map((k) => (s[i + k] === '=' ? 0 : ABC.indexOf(s[i + k])));
    const v = (n[0] << 18) | (n[1] << 12) | (n[2] << 6) | n[3];
    bytes.push((v >> 16) & 255);
    if (s[i + 2] !== '=') bytes.push((v >> 8) & 255);
    if (s[i + 3] !== '=') bytes.push(v & 255);
  }
  let text = '';
  try { text = decodeURIComponent(bytes.map((x) => '%' + (x < 16 ? '0' : '') + x.toString(16)).join('')); } catch (e) { return null; }
  const rules = [];
  for (const raw of text.split('\\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if ([String.fromCharCode(92), '[', ']', '!'].some((c) => line.includes(c))) return null;
    const words = line.split(/\\s+/);
    const end = words.findIndex((x, k) => k > 0 && x.startsWith('#'));
    const kept = end < 0 ? words : words.filter((x, k) => k < end);
    const users = [];
    for (const o of kept.slice(1)) {
      if (/^@[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(o)) users.push(o.slice(1).toLowerCase());
      else if (!/^@[A-Za-z0-9][A-Za-z0-9-]*\\/[A-Za-z0-9._-]+$/.test(o) && !/^[^@\\s]+@[^@\\s]+$/.test(o)) return null;
    }
    const re = patternOf(kept[0]);
    if (re === null) return null;
    rules.push({ re, users });
  }
  return rules;
})();
// The last line that matches a path names its owners, and a line without owners leaves the path with none.
const ownersOf = (path) => {
  let found = [];
  for (const rule of owners || []) if (rule.re.test(path)) found = rule.users;
  return found;
};

const app = String(config.target.app_login).toLowerCase();
const states = config.linear.states;
const MOST_TRIES = 3;
const PARTS = ['move', 'close', 'comment'];
const tick = String.fromCharCode(96);
const jsonOf = (v) => { try { const x = JSON.parse(String(v || '')); return x && typeof x === 'object' ? x : {}; } catch (e) { return {}; } };
const list = (v) => (Array.isArray(v) ? v.filter((x) => PARTS.includes(x)) : []);
const byId = (a, b) => (Number(a.id) || 0) - (Number(b.id) || 0);
// GitHub counts a code owner only with write access to the repository. A review gives its author's association with the
// repository, and only the repository's owner, a member of its organisation or a collaborator may own a file here. That
// does not tell write from read on a repository of an organisation, so the permission GitHub gave in Get the reviewer
// permissions decides, for each login Name the reviewers named: admin, maintain or write. A login without such an answer,
// or with any other, owns nothing: its approval covers no file and its request for changes sends nothing back, though,
// like anyone's, it stops the merge. Answers that do not match the logins one for one count as none at all.
const ACCESS = ['OWNER', 'MEMBER', 'COLLABORATOR'];
const WRITE = ['admin', 'maintain', 'write'];
const mayPush = (() => {
  const out = new Set();
  const asked = ran('Name the reviewers') ? $('Name the reviewers').all().map((i) => (i.json || {}).login).filter((l) => typeof l === 'string') : [];
  if (asked.length === 0 || !ran('Get the reviewer permissions')) return out;
  const given = $('Get the reviewer permissions').all().map((i) => i.json);
  if (given.length !== asked.length) return out;
  asked.forEach((login, k) => {
    const a = given[k] && typeof given[k] === 'object' ? given[k] : {};
    const b = a.statusCode === 200 && a.body && typeof a.body === 'object' ? a.body : null;
    const u = b && b.user && typeof b.user === 'object' ? b.user : null;
    if (u && typeof u.login === 'string' && u.login.toLowerCase() === login && WRITE.includes(b.permission)) out.add(login);
  });
  return out;
})();
const mayOwn = (r) => ACCESS.includes(r.author_association) && mayPush.has(r.user.login.toLowerCase());
// The send-back: the ready label and the move to Todo in one request to Linear, the close of the pull request on GitHub once
// Linear has confirmed both, and a comment on the issue once the pull request is closed. The comment holds nothing of the
// review's text.
const sendBack = (p, head, issue, review, by, body, attemptNo, asked, done) => ({
  kind: 'send_back',
  key: p.key,
  number: p.number,
  url: p.url,
  branch: p.head_ref,
  head_sha: head,
  default_sha: defaultSha,
  attempt: attemptNo,
  review_id: review,
  by,
  review_body: typeof body === 'string' ? body : '',
  asked,
  done_before: done,
  move: !asked.includes('move') ? null : {
    query: 'mutation SendBack($id: String!, $label: String!, $state: String!) { issueAddLabel(id: $id, labelId: $label) { success } issueUpdate(id: $id, input: { stateId: $state }) { success } }',
    variables: { id: issue.id, label: config.linear.label_ready, state: states['Todo'] },
  },
  comment: !asked.includes('comment') ? null : {
    query: 'mutation SendBackComment($id: String!, $body: String!) { commentCreate(input: { issueId: $id, body: $body }) { success } }',
    variables: { id: issue.id, body: 'A review of the pull request ' + p.url + ' asked for changes. The pull request is closed, and its branch ' + tick + p.head_ref + tick
      + ' stays on GitHub. The issue is back in Todo and marked as ready for another attempt, unless the limit on attempts is reached. Another attempt starts again from the agreed tests and counts towards that limit.' },
  },
});

const looked = $('Read the open pull requests').all().map((i) => i.json.pr);
const details = $('Get each pull request').all().map((i) => i.json);
const reviewAnswers = $('Get the reviews').all().map((i) => i.json);
const fileAnswers = $('Get the changed files').all().map((i) => i.json);
const notKnown = [];
let person = null;
for (let i = 0; i < looked.length && person === null; i++) {
  const p = looked[i];
  const d = details[i] && typeof details[i] === 'object' ? details[i] : {};
  const b = d.statusCode === 200 && d.body && typeof d.body === 'object' ? d.body : null;
  if (!b || b.number !== p.number || b.state !== 'open' || b.draft === true || !b.head || !isSha(b.head.sha)) { notKnown.push(p.number); continue; }
  const head = b.head.sha;
  const ra = reviewAnswers[i] && typeof reviewAnswers[i] === 'object' ? reviewAnswers[i] : {};
  const fa = fileAnswers[i] && typeof fileAnswers[i] === 'object' ? fileAnswers[i] : {};
  // A page of 100 may have more behind it, and a list of files that GitHub's count does not match is not the whole change.
  const given = ra.statusCode === 200 && Array.isArray(ra.body) && ra.body.length < 100 ? ra.body.filter((r) => r && typeof r === 'object') : null;
  const changed = fa.statusCode === 200 && Array.isArray(fa.body) && fa.body.length < 100 && Number.isInteger(b.changed_files) && fa.body.length === b.changed_files ? fa.body : null;
  if (given === null || changed === null) { notKnown.push(p.number); continue; }
  // A renamed file changes its old path as well, and needs an owner of both.
  const paths = changed.flatMap((f) => [f && f.filename].concat(f && typeof f.previous_filename === 'string' ? [f.previous_filename] : []));
  if (paths.length === 0 || paths.some((x) => typeof x !== 'string' || x === '')) { notKnown.push(p.number); continue; }
  const issue = issues.find((x) => x && x.identifier === p.key && typeof x.id === 'string' && x.state && typeof x.state.id === 'string') || null;
  const lb = issue && issue.labels && typeof issue.labels === 'object' ? issue.labels : null;
  const labelsRead = lb !== null && Array.isArray(lb.nodes) && lb.nodes.every((l) => l && typeof l.id === 'string') && !!lb.pageInfo && lb.pageInfo.hasNextPage === false;
  const ready = labelsRead && lb.nodes.some((l) => l.id === config.linear.label_ready);
  const state = issue ? issue.state.id : '';
  // The issue waits on its pull request: In Review, or In Progress without the ready label, as for a hand-back. One marked
  // as ready in Todo or In Progress was moved back already, by an earlier try or by a person.
  const waits = state === states['In Review'] || (state === states['In Progress'] && labelsRead && !ready);
  const movedBack = labelsRead && ready && (state === states['Todo'] || state === states['In Progress']);
  // Each person's latest review that approves, asks for changes or was dismissed. A comment changes nothing, and a review by
  // the App or by any account that is not a person's is never read.
  const latest = new Map();
  for (const r of given.slice().sort(byId)) {
    if (!r.user || r.user.type !== 'User' || typeof r.user.login !== 'string') continue;
    const who = r.user.login.toLowerCase();
    if (who === app) continue;
    if (r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED' || r.state === 'DISMISSED') latest.set(who, r);
  }
  // An issue whose latest row of the loop hands the review of a change over, or is under that review, waits for the execution
  // that takes it up, and nothing is done to it here until that review has ended.
  const ownRows = written.concat(updates).filter((r) => r.source === 'loop' && r.issue_key === p.key).sort(byId);
  const lastOwn = ownRows.length > 0 ? ownRows[ownRows.length - 1] : null;
  if (lastOwn !== null && (lastOwn.outcome === 'review_due' || lastOwn.outcome === 'reviewing')) { notKnown.push(p.number); continue; }
  const rows = reviewRows.filter((r) => r.source === 'loop' && r.stage === 'person_review' && Number(r.pr_number) === p.number && r.issue_key === p.key);
  // A send-back under way: its pull request is still open, so a part is not done. It is tried again for the parts not
  // done, for the same review, three tries at most, and the pull request is never merged after it.
  const firsts = rows.filter((r) => r.outcome === 'sending_back').sort(byId);
  if (firsts.length > 0) {
    const seconds = rows.filter((r) => r.outcome !== 'sending_back' && jsonOf(r.person_review).kind === 'send_back');
    if (firsts.length >= MOST_TRIES || seconds.some((r) => r.outcome === 'sent_back' || r.cause === 'send_back_stopped')) continue;
    const doneRows = PARTS.filter((part) => seconds.some((r) => list(jsonOf(r.hand_back_parts).done).includes(part)));
    // A write of the issue after the first try means the issue went back and was taken up again, so it is not moved twice.
    const writtenSince = written.some((r) => r.source === 'loop' && r.issue_key === p.key && Number(r.id) > Number(firsts[0].id));
    const done = PARTS.filter((part) => doneRows.includes(part) || (part === 'move' && (movedBack || writtenSince)));
    const asked = PARTS.filter((part) => !done.includes(part));
    if (!issue || (asked.includes('move') && !waits)) { notKnown.push(p.number); continue; }
    const was = jsonOf(firsts[0].person_review);
    const r0 = given.find((x) => Number(x.id) === Number(was.review));
    person = sendBack(p, head, issue, Number(was.review), String(was.by || ''), r0 ? r0.body : '', firsts.length + 1, asked, done);
    continue;
  }
  if (owners === null) { notKnown.push(p.number); continue; }
  const owning = new Set(paths.flatMap(ownersOf));
  const requests = [...latest.values()].filter((r) => r.state === 'CHANGES_REQUESTED');
  // Each account's latest standing review but the App's own, bots and other accounts included. A request for changes from
  // any of them stops the merge, though only an owner's sends work back.
  const standing = new Map();
  for (const r of given.slice().sort(byId)) {
    if (!r.user || typeof r.user.login !== 'string' || r.user.login.toLowerCase() === app) continue;
    if (r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED' || r.state === 'DISMISSED') standing.set(r.user.login.toLowerCase(), r);
  }
  const blocking = [...standing.values()].filter((r) => r.state === 'CHANGES_REQUESTED');
  // An owner of a file the change touches asks for changes: the latest such request sends the issue back. A request from
  // anyone else sends nothing back, and any request stops the merge.
  const fromOwners = requests.filter((r) => mayOwn(r) && owning.has(r.user.login.toLowerCase()));
  if (fromOwners.length > 0) {
    if (!issue || !waits) { notKnown.push(p.number); continue; }
    const r = fromOwners.reduce((a, x) => (Number(x.id) > Number(a.id) ? x : a));
    person = sendBack(p, head, issue, Number(r.id), r.user.login.toLowerCase(), r.body, 1, PARTS.slice(), []);
    continue;
  }
  if (blocking.length > 0 || b.mergeable !== true) continue;
  if (rows.some((r) => r.outcome === 'merged')) continue;
  const tries = rows.filter((r) => r.outcome === 'merging' && r.base_sha === head).length;
  if (tries >= MOST_TRIES) continue;
  // An issue marked as ready is an attempt or a hand-back under way, and one whose labels could not be read is not known.
  if (!issue || issue.state.type === 'canceled' || issue.state.type === 'completed' || !labelsRead || ready) continue;
  // The head is one the loop's own check passed: the head of the attempt that opened the pull request, as reviewed, or
  // the head an update of the loop pushed after its check.
  const checked = written.some((r) => r.source === 'loop' && r.stage === 'write' && r.outcome === 'pull_request' && Number(r.pr_number) === p.number && r.issue_key === p.key && r.head_sha === head)
    || updates.some((r) => r.source === 'loop' && r.stage === 'update' && r.outcome === 'updated' && Number(r.pr_number) === p.number && r.issue_key === p.key && r.head_sha === head);
  if (!checked) continue;
  // An approval counts for the head it was given on, and only while it is its author's latest review.
  const approvals = [...latest.values()].filter((r) => r.state === 'APPROVED' && r.commit_id === head && mayOwn(r));
  const approvers = new Set(approvals.map((r) => r.user.login.toLowerCase()));
  if (!paths.every((path) => ownersOf(path).some((o) => approvers.has(o)))) continue;
  person = {
    kind: 'merge',
    key: p.key,
    number: p.number,
    url: p.url,
    branch: p.head_ref,
    head_sha: head,
    default_sha: defaultSha,
    attempt: tries + 1,
    approved_by: [...approvers].sort(),
    reviews: approvals.map((r) => Number(r.id)).sort((x, y) => x - y),
    files: changed.length,
    // GitHub merges only while the head is this one, so a push after the look is never merged unread.
    merge: { sha: head, merge_method: 'merge' },
  };
}
// The claim of the issue in the control service, taken before anything is written or changed, under the holder this
// execution takes its slot under, as for a hand-back (D-154).
const claim = person === null ? null : {
  holder: 'e' + $execution.id + '-' + String(base.started_at).replace(/[^0-9T]/g, '').slice(0, 15),
  issue_key: person.key,
  stage: 'hand_back',
  source: 'loop',
};
return [{ json: { person, claim, detail: person === null ? 'nothing to act on' : '', not_known: notKnown } }];`
    }
  }
});
// The logins whose review could count as an owner's, for which GitHub is asked the permission on the repository before the
// reviews are weighed (D-156). The association GitHub gives with a review is the first filter, and only a person's latest
// review that asks for changes, or that approves the head GitHub gives, names its author. A login is named once in a look,
// in the order of the pull requests and of the reviews, oldest first, and 20 at most, and a login not named owns nothing.
// The node always gives an item, one without a login when it names none, so that the reviews are weighed on either path.
const nameTheReviewers = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Name the reviewers', position: at('Name the reviewers'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
const base = $('Parse configuration').first().json;
const app = String(base.config.target.app_login).toLowerCase();
const none = [{ json: { login: null } }];
const first = ran('Read the open pull requests') ? $('Read the open pull requests').first() : null;
const read = first && first.json ? first.json : {};
if (read.known !== true || read.none === true || !ran('Get each pull request') || !ran('Get the reviews')) return none;
const ACCESS = ['OWNER', 'MEMBER', 'COLLABORATOR'];
// A login as GitHub gives one, which goes into the address of the request unescaped.
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const MOST = 20;
const isSha = (v) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v);
const byId = (a, b) => (Number(a.id) || 0) - (Number(b.id) || 0);
const looked = $('Read the open pull requests').all().map((i) => (i.json || {}).pr || {});
const details = $('Get each pull request').all().map((i) => i.json);
const reviewAnswers = $('Get the reviews').all().map((i) => i.json);
const named = new Set();
for (let i = 0; i < looked.length; i++) {
  const d = details[i] && typeof details[i] === 'object' ? details[i] : {};
  const b = d.statusCode === 200 && d.body && typeof d.body === 'object' ? d.body : null;
  if (!b || b.number !== looked[i].number || !b.head || !isSha(b.head.sha)) continue;
  const ra = reviewAnswers[i] && typeof reviewAnswers[i] === 'object' ? reviewAnswers[i] : {};
  if (ra.statusCode !== 200 || !Array.isArray(ra.body)) continue;
  // Each person's latest review that approves, asks for changes or was dismissed, as Weigh the reviews reads it.
  const latest = new Map();
  for (const r of ra.body.filter((x) => x && typeof x === 'object').sort(byId)) {
    if (!r.user || r.user.type !== 'User' || typeof r.user.login !== 'string') continue;
    const who = r.user.login.toLowerCase();
    if (who === app) continue;
    if (r.state === 'APPROVED' || r.state === 'CHANGES_REQUESTED' || r.state === 'DISMISSED') latest.set(who, r);
  }
  for (const [who, r] of latest) {
    if (!ACCESS.includes(r.author_association) || !LOGIN.test(r.user.login)) continue;
    if (r.state === 'CHANGES_REQUESTED' || (r.state === 'APPROVED' && r.commit_id === b.head.sha)) named.add(who);
  }
}
const logins = [...named].slice(0, MOST);
return logins.length > 0 ? logins.map((login) => ({ json: { login } })) : none;`
    }
  }
});
const askForPermissions = ifNode('Ask for permissions?', '$json.login !== null');
// One request for each login named, with the GitHub App credential. An answer that is not 200 with admin, maintain or
// write, an error included, leaves the login owning nothing.
const getTheReviewerPermissions = githubGet('Get the reviewer permissions', REPOSITORY + '/collaborators/{{ $json.login }}/permission', false);
const actOnAReview = ifNode('Act on a review?', '$json.person !== null');

// The claim of the issue, as a hand-back claims it (D-154): one step in the control service that holds no run slot.
const claimTheReview = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Claim the review', position: at('Claim the review'),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: expr('{{ $("Parse configuration").first().json.config.control.url }}/slots/take'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($("Weigh the reviews").first().json.claim) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});
const checkTheReviewClaim = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the review claim', position: at('Check the review claim'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// The merge or the send-back goes on only when the control service took this claim, for this holder and issue, the issue has
// no row of a write, an update or a review of a person that the look did not read, and its latest row of the loop neither
// hands the review of a change over nor is under that review. Any other answer, none included, changes nothing: another
// execution holds the issue, or acted on it since the look, and the next look decides again.
const w = $('Weigh the reviews').first().json;
const c = w.claim;
const a = ran('Claim the review') ? ($('Claim the review').first().json || {}) : {};
const b = a.body && typeof a.body === 'object' ? a.body : {};
const taken = a.statusCode === 200 && b.taken === true && b.holder === c.holder && b.issue_key === c.issue_key && b.stage === c.stage && b.source === c.source;
const LOOKED = ['Read the opened pull requests', 'Read earlier updates', 'Read the review rows'];
const STAGES = ['write', 'update', 'person_review'];
const before = LOOKED.map((name) => (ran(name) ? $(name).all().map((i) => i.json || {}) : null));
const now = $input.all().map((i) => i.json || {});
const read = before.every((rows) => rows !== null && !rows.some((r) => r.error !== undefined)) && !now.some((r) => r.error !== undefined);
const seen = new Set(before.flatMap((rows) => rows || []).map((r) => String(r.id)));
const own = read ? now.filter((r) => r.id !== undefined && r.id !== null && r.source === 'loop' && r.issue_key === c.issue_key) : [];
const since = own.filter((r) => STAGES.includes(r.stage) && !seen.has(String(r.id)));
const latest = own.slice().sort((x, y) => (Number(x.id) || 0) - (Number(y.id) || 0)).pop();
const handedOver = !!latest && (latest.outcome === 'review_due' || latest.outcome === 'reviewing');
const detail = !taken ? 'not claimed: ' + (typeof a.statusCode === 'number' ? 'status ' + a.statusCode + (typeof b.code === 'string' ? ' ' + b.code : '') : 'no answer')
  : (!read ? 'the Run log could not be read again' : (since.length > 0 ? 'the Run log has ' + since.length + ' row(s) of the issue written since the look'
    : (handedOver ? 'the latest row of the issue hands the review of a change over' : '')));
return [{ json: { person: w.person, claim_held: detail === '', claim_detail: detail } }];`
    }
  }
});
const reviewClaimed = ifNode('Review claimed?', '$json.claim_held === true');
const mergeIt = ifNode('Merge it?', '$json.person !== null && $json.person.kind === "merge"');
// The claim is given back by its holder before an issue is chosen, as the claim of a hand-back is.
const reviewClaimReleaseOf = (name) => node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name, position: at(name),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: expr('{{ $("Parse configuration").first().json.config.control.url }}/slots/release'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify({ holder: $("Weigh the reviews").first().json.claim.holder }) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 15000 }
    }
  }
});
const giveBackTheReviewClaimQuietly = reviewClaimReleaseOf('Give back the review claim quietly');
const giveBackTheReviewClaim = reviewClaimReleaseOf('Give back the review claim');

// The merge. Its row is written and checked first, and GitHub merges only while the head is the one weighed.
const noteTheMerge = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note the merge', position: at('Note the merge'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// The row of the merge, written before GitHub is asked, so that a merge that gets no answer is still in the Run log.
const base = $('Parse configuration').first().json;
const m = $('Weigh the reviews').first().json.person;
return [{ json: {
  started_at: base.started_at,
  finished_at: new Date().toISOString(),
  source: 'loop',
  issue_key: m.key,
  stage: 'person_review',
  attempt: m.attempt,
  outcome: 'merging',
  cause: '',
  detail: 'approvals of owners cover every changed file',
  person_review: JSON.stringify({ kind: m.kind, approved_by: m.approved_by, reviews: m.reviews, files: m.files }),
  branch: m.branch,
  base_sha: m.head_sha,
  pr_number: m.number,
  pr_url: m.url,
  merge_default_sha: m.default_sha,
  config_sha: base.config_sha,
  execution_id: String($execution.id),
} }];`
    }
  }
});
const writeTheMergeRow = runLogInsert('Write the merge row');
const checkTheMergeRow = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the merge row', position: at('Check the merge row'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// The table answers an insert with the row it took, under the id it gave it. Without that the row is not taken as written.
const written = $input.all().map((i) => i.json || {});
const id = written.length === 1 ? written[0].id : undefined;
if (typeof id !== 'number' || !Number.isFinite(id)) {
  throw new Error('The Run log did not take the row of the merge, so nothing was changed on GitHub or in Linear and no issue was taken in this execution. The answer: ' + cut(JSON.stringify(written), 200));
}
return [{ json: { row_id: id } }];`
    }
  }
});
const mergeThePullRequest = githubSend('Merge the pull request', 'PUT', REPOSITORY + '/pulls/{{ $("Weigh the reviews").first().json.person.number }}/merge',
  'JSON.stringify($("Weigh the reviews").first().json.person.merge)');
const noteWhatTheMergeDid = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note what the merge did', position: at('Note what the merge did'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// What GitHub did, in a second row. GitHub's own words are not kept.
const base = $('Parse configuration').first().json;
const m = $('Weigh the reviews').first().json.person;
const res = ran('Merge the pull request') ? ($('Merge the pull request').first().json || {}) : {};
const made = res.statusCode === 200 && res.body && res.body.merged === true && typeof res.body.sha === 'string' && /^[0-9a-f]{40}$/.test(res.body.sha) ? res.body.sha : '';
return [{ json: {
  started_at: base.started_at,
  finished_at: new Date().toISOString(),
  source: 'loop',
  issue_key: m.key,
  stage: 'person_review',
  attempt: m.attempt,
  outcome: made !== '' ? 'merged' : 'failed',
  cause: made !== '' ? '' : 'merge_refused',
  detail: made !== '' ? 'merged as ' + made : 'GitHub answered ' + (typeof res.statusCode === 'number' ? 'status ' + res.statusCode : 'nothing'),
  person_review: JSON.stringify({ kind: m.kind, approved_by: m.approved_by, reviews: m.reviews, files: m.files }),
  branch: m.branch,
  base_sha: m.head_sha,
  head_sha: made,
  pr_number: m.number,
  pr_url: m.url,
  merge_default_sha: m.default_sha,
  config_sha: base.config_sha,
  execution_id: String($execution.id),
} }];`
    }
  }
});
const writeWhatTheMergeDid = runLogInsert('Write what the merge did');

// The send-back. What the review asked for is read, made plain and scanned before its row keeps any of it.
const getTheReviewComments = githubGet('Get the review comments',
  REPOSITORY + '/pulls/{{ $("Weigh the reviews").first().json.person.number }}/reviews/{{ $("Weigh the reviews").first().json.person.review_id }}/comments?per_page=100', true);
const composeTheReviewRequest = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Compose the review request', position: at('Compose the review request'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// text.js: clean
// text.js: ran
// What the review asked for, for the next writer: the review's own text and the comments on the lines of the diff that
// belong to it, each with its file and line. A person's words reach a writer only made plain and scanned for names, as a
// failed check's output does (D-069, D-156). Every character that hides or turns text is taken out here, and the text is
// put to the runner's scan before anything keeps it. At most the first 4,000 characters, to the end of a line.
const config = $('Parse configuration').first().json.config;
const p = $('Weigh the reviews').first().json.person;
const tick = String.fromCharCode(96);
const plain = (t) => clean(typeof t === 'string' ? t : '').split('\\n').map((l) => l.replace(/\\s+$/, '')).join('\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
const res = ran('Get the review comments') ? ($('Get the review comments').first().json || {}) : {};
const comments = res.statusCode === 200 && Array.isArray(res.body)
  ? res.body.filter((c) => c && typeof c.body === 'string' && Number(c.pull_request_review_id) === Number(p.review_id)) : [];
const parts = [];
const body = plain(p.review_body);
if (body !== '') parts.push(body);
for (const c of comments.slice().sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0))) {
  const t = plain(c.body);
  if (t === '') continue;
  const path = typeof c.path === 'string' ? cut(plain(c.path).replace(/\\s+/g, ' ').split(tick).join("'"), 200) : '';
  parts.push((path !== '' ? 'On ' + tick + path + tick + (Number.isInteger(c.line) ? ' at line ' + c.line : '') : 'On the change') + ':\\n' + t);
}
let text = parts.join('\\n\\n');
const MOST = 4000;
if (text.length > MOST) {
  const lines = cut(text, MOST).split('\\n');
  // The last line is left out whole, since the cut may have ended it in the middle.
  if (lines.length > 1) lines.pop();
  text = lines.join('\\n').replace(/\\s+$/, '') + '\\n(cut at 4,000 characters)';
}
// A person's words reach the flow, so they are held to the words kept out of all it reads as well as to the names.
const KEPT_OUT = ['agentic-lab', 'experiment', 'experiments', 'experimental', 'evaluation', 'evaluations', 'evaluated', 'being tested', 'benchmark', 'benchmarks', 'benchmarking', 'planted'];
return [{ json: { text, comments_read: res.statusCode === 200, scan_body: { terms: config.identity_terms.concat(KEPT_OUT), texts: { review_request: text } } } }];`
    }
  }
});
const scanTheReviewRequest = node({
  type: 'n8n-nodes-base.httpRequest',
  version: 4.5,
  config: {
    name: 'Scan the review request', position: at('Scan the review request'),
    onError: 'continueRegularOutput',
    executeOnce: true,
    parameters: {
      method: 'POST',
      url: expr('{{ $("Parse configuration").first().json.config.runner.url }}/identity-scan'),
      sendBody: true,
      contentType: 'json',
      specifyBody: 'json',
      jsonBody: expr('{{ JSON.stringify($json.scan_body) }}'),
      options: { response: { response: { fullResponse: true, neverError: true } }, timeout: 60000 }
    }
  }
});
const noteTheSendBack = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note the send-back', position: at('Note the send-back'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// The first row of a send-back, written before anything is changed in Linear or on GitHub. It keeps what the review asked
// for without the lines the scan flagged, a name of a model or a vendor or a letter from outside the alphabets, and
// nothing of it when the scan gave no answer. The next writer of the issue is told it from this row and nowhere else.
const base = $('Parse configuration').first().json;
const p = $('Weigh the reviews').first().json.person;
const composed = $('Compose the review request').first().json;
const scan = $input.first().json || {};
const s = scan.body && typeof scan.body === 'object' ? scan.body : {};
let kept = '';
if (typeof composed.text === 'string' && composed.text !== '' && scan.statusCode === 200 && Array.isArray(s.findings) && Array.isArray(s.mixed_script)) {
  const flagged = new Set(s.findings.concat(s.mixed_script).filter((f) => f && f.name === 'review_request').map((f) => f.line));
  kept = composed.text.split('\\n').map((l, i) => (flagged.has(i + 1) ? '[line left out]' : l)).join('\\n');
}
return [{ json: {
  started_at: base.started_at,
  finished_at: new Date().toISOString(),
  source: 'loop',
  issue_key: p.key,
  stage: 'person_review',
  attempt: p.attempt,
  outcome: 'sending_back',
  cause: '',
  detail: 'a review asked for changes',
  hand_back_parts: JSON.stringify({ asked: p.asked }),
  person_review: JSON.stringify({ kind: p.kind, review: p.review_id, by: p.by, text: kept }),
  branch: p.branch,
  base_sha: p.head_sha,
  pr_number: p.number,
  pr_url: p.url,
  merge_default_sha: p.default_sha,
  config_sha: base.config_sha,
  execution_id: String($execution.id),
} }];`
    }
  }
});
const writeTheSendBack = runLogInsert('Write the send-back');
const checkTheSendBackRow = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Check the send-back row', position: at('Check the send-back row'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// The table answers an insert with the row it took, under the id it gave it. Without that the row is not taken as written.
const written = $input.all().map((i) => i.json || {});
const id = written.length === 1 ? written[0].id : undefined;
if (typeof id !== 'number' || !Number.isFinite(id)) {
  throw new Error('The Run log did not take the row of the send-back, so nothing was changed on GitHub or in Linear and no issue was taken in this execution. The answer: ' + cut(JSON.stringify(written), 200));
}
return [{ json: { row_id: id } }];`
    }
  }
});
const moveItBack = ifNode('Move it back?', '$("Weigh the reviews").first().json.person.move !== null');
const sendTheIssueBack = linearAsk('Send the issue back', '$("Weigh the reviews").first().json.person.move');
const readTheSendBackMove = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Read the send-back move', position: at('Read the send-back move'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// The pull request is closed only once Linear has confirmed the ready label and the move to Todo, in this try or an
// earlier one, so that the report of closed pull requests finds the issue marked as ready and leaves it alone.
const p = $('Weigh the reviews').first().json.person;
const res = ran('Send the issue back') ? ($('Send the issue back').first().json || {}) : null;
const data = res !== null && res.data && typeof res.data === 'object' ? res.data : null;
const yes = (f) => data !== null && !!data[f] && data[f].success === true;
const moved = p.done_before.includes('move') || (yes('issueAddLabel') && yes('issueUpdate'));
return [{ json: { moved, close_now: moved && p.asked.includes('close') } }];`
    }
  }
});
const closeItNow = ifNode('Close it now?', '$json.close_now === true');
const closeTheSentBackPullRequest = githubSend('Close the sent-back pull request', 'PATCH', REPOSITORY + '/pulls/{{ $("Weigh the reviews").first().json.person.number }}',
  'JSON.stringify({ state: "closed" })');
const readTheClose = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Read the close', position: at('Read the close'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: ran
// The comment says the pull request is closed, so it waits until GitHub has said so.
const p = $('Weigh the reviews').first().json.person;
const mv = $('Read the send-back move').first().json;
const res = ran('Close the sent-back pull request') ? ($('Close the sent-back pull request').first().json || {}) : null;
const closed = p.done_before.includes('close') || (res !== null && res.statusCode === 200 && !!res.body && res.body.state === 'closed');
return [{ json: { moved: mv.moved === true, closed, comment_now: mv.moved === true && closed && p.comment !== null } }];`
    }
  }
});
const commentOnTheSendBackNow = ifNode('Comment on the send-back now?', '$json.comment_now === true');
const commentOnTheSendBack = linearAsk('Comment on the send-back', '$("Weigh the reviews").first().json.person.comment');
const noteWhatTheSendBackDid = node({
  type: 'n8n-nodes-base.code',
  version: 2,
  config: {
    name: 'Note what the send-back did', position: at('Note what the send-back did'),
    parameters: {
      mode: 'runOnceForAllItems',
      language: 'javaScript',
      jsCode: `// text.js: cut
// text.js: ran
// What Linear and GitHub did, in a second row. The first is never written again. A send-back that is not done is tried
// again by the next look for the parts not done, while its pull request is open, three tries at most.
const base = $('Parse configuration').first().json;
const p = $('Weigh the reviews').first().json.person;
const PARTS = ['move', 'close', 'comment'];
const MOST_TRIES = 3;
const answerOf = (name) => (ran(name) ? ($(name).first().json || {}) : null);
const move = answerOf('Send the issue back');
const close = answerOf('Close the sent-back pull request');
const said = answerOf('Comment on the send-back');
const yes = (res, f) => res !== null && !!res.data && typeof res.data === 'object' && !!res.data[f] && res.data[f].success === true;
const now = [];
if (yes(move, 'issueAddLabel') && yes(move, 'issueUpdate')) now.push('move');
if (close !== null && close.statusCode === 200 && !!close.body && close.body.state === 'closed') now.push('close');
if (yes(said, 'commentCreate')) now.push('comment');
const done = PARTS.filter((part) => p.done_before.includes(part) || now.includes(part));
const sent = PARTS.filter((part) => (part === 'move' ? move !== null : (part === 'close' ? close !== null : said !== null)));
// The comment is asked for in the try that closes the pull request and in no later one, since a closed pull request is not
// looked at again. One that was sent counts as made unless Linear confirmed nothing of it.
const commentSettled = done.includes('comment') || sent.includes('comment');
const complete = done.includes('move') && done.includes('close') && commentSettled;
const missing = PARTS.filter((part) => !done.includes(part));
const why = [move !== null && !done.includes('move') ? 'linear: ' + (Array.isArray(move.errors) ? JSON.stringify(move.errors) : 'the move was not confirmed') : '',
  close !== null && !done.includes('close') ? 'github: ' + (typeof close.statusCode === 'number' ? 'status ' + close.statusCode : 'no answer') : '',
  p.asked.includes('close') && close === null && !done.includes('close') ? 'the pull request was not closed, since Linear did not confirm the move' : ''].filter((x) => x !== '').join(', ');
return [{ json: {
  started_at: base.started_at,
  finished_at: new Date().toISOString(),
  source: 'loop',
  issue_key: p.key,
  stage: 'person_review',
  attempt: p.attempt,
  outcome: complete ? 'sent_back' : 'failed',
  cause: complete ? '' : (p.attempt >= MOST_TRIES ? 'send_back_stopped' : 'send_back_failed'),
  detail: complete ? 'a review asked for changes' + (done.includes('comment') ? '' : '. Linear did not confirm the comment, which is not asked for again')
    : cut('not done: ' + missing.join(', ') + (why !== '' ? '. ' + why : ''), 300),
  hand_back_parts: JSON.stringify({ asked: p.asked, sent, done }),
  person_review: JSON.stringify({ kind: p.kind, review: p.review_id, by: p.by }),
  branch: p.branch,
  base_sha: p.head_sha,
  pr_number: p.number,
  pr_url: p.url,
  merge_default_sha: p.default_sha,
  config_sha: base.config_sha,
  execution_id: String($execution.id),
} }];`
    }
  }
});
const writeWhatTheSendBackDid = runLogInsert('Write what the send-back did');

// The look at the loop's open pull requests, in a live run, before an issue is taken.
const lookLane = lookAtOpenPullRequests
  .onTrue(listOpenPullRequests.to(readTheOpenedPullRequests).to(readTheOpenPullRequests).to(
    anyToLookAt
      .onTrue(getEachPullRequest.to(getTheReviews).to(getTheChangedFiles).to(getTheDefaultBranchHead).to(getTheCodeOwners).to(findTheirIssues).to(readEarlierUpdates)
        .to(readTheReviewRows).to(readTheStopNotices).to(chooseAHandBack))
      .onFalse(chooseAHandBack)
  ))
  .onFalse(findReadyIssues);
// The first row of a hand-back is written and checked before Linear is asked, and Linear's answer goes into a second. The
// label and the move to Todo are asked for first, and the comment only once Linear has confirmed both. A hand-back that
// stops after its last try writes a notice before its second row. A stop whose try ended before either is noticed by the
// next look, through the same nodes.
// Nothing of a hand-back or of a stop is written before its issue is claimed and its rows are read again (D-154). A look
// without the claim gives back what it may hold and goes on to choose an issue, and so does one with nothing to claim.
const afterLook = chooseAHandBack.to(
  claimAHandBack
    .onTrue(claimTheHandBack.to(readTheHandBackRows).to(readTheStopNoticesAgain).to(checkTheClaim).to(claimed
      .onTrue(handBack.onTrue(noteTheHandBack.to(writeTheHandBack).to(checkTheHandBackRow).to(moveAsked.onTrue(handBackTheIssue.to(readTheMove)).onFalse(readTheMove)))
        .onFalse(stoppedUnnoticed.onTrue(noteTheStoppedHandBack).onFalse(giveBackTheClaim)))
      .onFalse(giveBackTheClaimQuietly.to(findReadyIssues))))
    .onFalse(nameTheReviewers)
);
// The permission of each login whose review could count is read before the reviews are weighed, when any is named.
const reviewerLook = nameTheReviewers.to(askForPermissions.onTrue(getTheReviewerPermissions.to(weighTheReviews)).onFalse(weighTheReviews));
// A person's review, weighed only when the look chose no hand-back. Nothing of a merge or a send-back is written before the
// issue is claimed and its rows of the stage are read again, and the claim is given back before an issue is chosen.
const reviewLook = weighTheReviews.to(actOnAReview
  .onTrue(claimTheReview.to(readTheReviewRowsAgain).to(checkTheReviewClaim).to(reviewClaimed
    .onTrue(mergeIt
      .onTrue(noteTheMerge.to(writeTheMergeRow).to(checkTheMergeRow).to(mergeThePullRequest).to(noteWhatTheMergeDid).to(writeWhatTheMergeDid).to(giveBackTheReviewClaim))
      .onFalse(getTheReviewComments.to(composeTheReviewRequest).to(scanTheReviewRequest).to(noteTheSendBack).to(writeTheSendBack).to(checkTheSendBackRow)
        .to(moveItBack.onTrue(sendTheIssueBack.to(readTheSendBackMove)).onFalse(readTheSendBackMove))))
    .onFalse(giveBackTheReviewClaimQuietly.to(findReadyIssues))))
  .onFalse(findReadyIssues));
const afterSendBackMove = readTheSendBackMove.to(closeItNow.onTrue(closeTheSentBackPullRequest.to(readTheClose)).onFalse(readTheClose));
const afterSendBackClose = readTheClose.to(commentOnTheSendBackNow.onTrue(commentOnTheSendBack.to(noteWhatTheSendBackDid)).onFalse(noteWhatTheSendBackDid));
const afterSendBack = noteWhatTheSendBackDid.to(writeWhatTheSendBackDid).to(giveBackTheReviewClaim).to(findReadyIssues);
const afterMove = readTheMove.to(commentNow.onTrue(commentOnTheHandBack.to(noteWhatLinearDid)).onFalse(noteWhatLinearDid));
const afterHandBack = noteWhatLinearDid.to(
  handBackStopped.onTrue(noteTheStoppedHandBack.to(writeTheHandBackNotice).to(checkTheNotice).to(writeWhatLinearDid)).onFalse(writeWhatLinearDid)
);
const afterSecondRow = writeWhatLinearDid.to(checkWhatWasWritten).to(giveBackTheClaim).to(findReadyIssues);

// An update. A merge without a conflict goes to its checks. A conflict is held for and settled by a writer first, and the
// writer's run is followed by the same nodes as any other run. An update that found its branch up to date ends here.
const updateLane = mergedCleanly
  .onTrue(verifyTheUpdate)
  .onFalse(inConflict
    .onTrue(planTheSettlingSpend.to(reserveTheSettlingBudget).to(assessTheSettlingBudget).to(
      settlingBudgetHeld.onTrue(anthropicModel).onFalse(monthSpent)
    ))
    .onFalse(buildTheRecord));
const updateChecks = verifyTheUpdate.to(assessTheUpdate).to(
  updateVerified
    .onTrue(reviewTheUpdate.onTrue(reviewElsewhere).onFalse(pushTheUpdate))
    .onFalse(buildTheRecord)
);
const updatePush = pushTheUpdate.to(checkTheUpdatePush).to(updatePushed.onTrue(waitForCi).onFalse(buildTheRecord));

// The gate comes before anything is started or marked. Only an allowed issue of a live run goes on.
const gateLane = composeTheGate.to(
  reusePossible
    .onTrue(checkTheRules.to(weighTheEarlierAnswer).to(reuseTheAnswer
      .onTrue(assessTheGate)
      .onFalse(releasePossible
        .onTrue(readTheRelease.to(weighTheRelease).to(takeTheRelease.onTrue(assessTheGate).onFalse(anthropicClassifier)))
        .onFalse(anthropicClassifier))))
    .onFalse(anthropicClassifier)
);
const classifierLane = anthropicClassifier.onTrue(askClassifierAnthropic.to(combineTheGate)).onFalse(askClassifierFireworks.to(combineTheGate));
const afterGate = combineTheGate.to(assessTheGate).to(
  gateAwayInALiveRun
    .onTrue(readEarlierTries.to(countTheTries).to(buildTheRecord))
    .onFalse(goOn.onTrue(liveRun).onFalse(buildTheRecord))
);

// A written change is reviewed once its CI has finished. An update ends there, with what CI said in its record.
const afterPush = waitForCi.to(getCheckRuns).to(readCi).to(
  ciFinished.onTrue(ciOfAnUpdate.onTrue(buildTheRecord).onFalse(reviewElsewhere)).onFalse(waitForCi)
);

const planLane = validateThePlan.to(getTheTests).to(checkThePlan).to(
  planValid.onTrue(checkTheTests).onFalse(buildTheRecord)
);
// One check of the tests serves a plan before its tag and a writer before its start.
const testsLane = checkTheTests.to(assessTheTests).to(
  testsFit
    .onTrue(testsForAPlan.onTrue(tagTheTests.to(checkTheTag).to(buildTheRecord)).onFalse(anthropicModel))
    .onFalse(buildTheRecord)
);

const afterRun = runUsable
  .onTrue(planning.onTrue(planLane).onFalse(settlingAMerge
    .onTrue(readTheSettledWorkspace.to(checkTheSettling).to(settled.onTrue(verifyTheUpdate).onFalse(buildTheRecord)))
    .onFalse(verifyChange.to(readTheCheckOutput).to(scanTexts).to(assessChecks).to(
      checksPassed
        .onTrue(publishTheChange
          .onTrue(pushBranch.to(checkPush).to(pushed.onTrue(afterPush).onFalse(buildTheRecord)))
          .onFalse(reviewLane))
        .onFalse(buildTheRecord)
    ))))
  .onFalse(buildTheRecord);

const follow = noteTheRun.to(waitForWriter).to(getRun).to(
  runFinished.onTrue(assessRun.to(afterRun)).onFalse(waitForWriter)
);

// A writer's run, or the run that settles a merge, starts with the key of its provider.
const startTheRun = anthropicModel
  .onTrue(startWriterAnthropic.to(follow))
  .onFalse(startWriterFireworks.to(follow));

// A prepared change is applied in place of a writer's run, and followed as one (D-157).
const applyOrStart = preparedChange
  .onTrue(applyThePreparedChange.to(noteTheRun))
  .onFalse(anthropicModel);

const flow = workflow('issue-to-pull-request', 'Issue to pull request', { executionOrder: 'v1', executionTimeout: 3600, timezone: 'Europe/Oslo' })
  .add(everyFiveMinutes)
  .to(readConfiguration)
  .to(parseConfiguration)
  .to(fromTheStopForm
    .onTrue(stopAsked
      .onTrue(setTheStopSwitch.to(noteTheSwitch.to(writeTheNotice)))
      .onFalse(clearTheStopSwitch.to(noteTheSwitch)))
    .onFalse(readTheStopSwitch))
  .add(readTheStopSwitch)
  .to(loopStopped.onFalse(lookAtOpenPullRequests))
  .add(lookLane)
  .add(afterLook)
  .add(afterMove)
  .add(afterHandBack)
  .add(afterSecondRow)
  .add(reviewerLook)
  .add(reviewLook)
  .add(afterSendBackMove)
  .add(afterSendBackClose)
  .add(afterSendBack)
  .add(findReadyIssues)
  .to(readTheRunSlots)
  .to(chooseTheIssue)
  .to(readThePlannedTests)
  .to(findTheTestsTag)
  .to(pickOneIssue)
  .to(readTheRecentRows)
  .to(readTheProviderNotices)
  .to(weighTheProviders)
  .to(providerNotice.onTrue(noteTheProviderNotices.to(writeTheProviderNotice).to(providerPaused)).onFalse(providerPaused))
  .add(providerPaused.onFalse(askForASlot))
  .add(slotLane)
  .add(afterSlot)
  .add(goOnWithTheIssue)
  .to(takeOver)
  .add(mayStart.onTrue(askTheRouterQ).onFalse(buildTheRecord))
  .add(askTheRouterQ.onTrue(composeTheRouteAsk.to(askTheRouter).to(weighTheRoute).to(planTheSpend)).onFalse(planTheSpend))
  .add(planTheSpend)
  .to(reserveTheBudget)
  .to(assessTheBudget)
  .to(budgetHeld.onTrue(askTheGate).onFalse(monthSpent
    .onTrue(readTheMonthNotices.to(describeTheMonth).to(newThisMonth.onTrue(writeTheMonthNotice.to(buildTheRecord))
      .onFalse(toldAlready.onTrue(giveBackTheSlotOfTheFreedHolds.to(freeTheHolds).to(settleTheFreedHolds).to(checkTheFreedHolds).to(writeTheFreedHoldsNotice)).onFalse(buildTheRecord))))
    .onFalse(buildTheRecord)))
  .add(askTheGate.onTrue(gateLane).onFalse(liveRun))
  .add(classifierLane)
  .add(afterGate)
  .add(liveRun.onTrue(markInProgress.to(checkTheMark).to(marked.onTrue(reviewHandedOver.onTrue(getTheChangeForReview).onFalse(scanTheEarlierNotes)).onFalse(buildTheRecord))).onFalse(scanTheEarlierNotes))
  .add(scanTheEarlierNotes).to(createWorkspace)
  .add(createWorkspace)
  .to(prepareRun)
  .to(workspaceReady
    .onTrue(bringUpToDate.onTrue(updateLane).onFalse(recheckTheTests.onTrue(checkTheTests).onFalse(preparedChange)))
    .onFalse(buildTheRecord))
  .add(startTheRun)
  .add(applyOrStart)
  .add(testsLane)
  .add(updateChecks)
  .add(updatePush)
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
  .add(handOver)
  .add(followTheReview)
  .add(endTheRefusal)
  .add(record)
  .add(settle)
  .add(report)
  .add(afterRow);

for (const name of PLACES.keys()) {
  if (!placed.has(name)) throw new Error('a place on the canvas for a node that is not there: ' + name);
}
export default notes.reduce((all, note) => all.add(note), flow);
