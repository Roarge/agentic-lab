// A person's release of a hold of the gate (D-079). When the classifier asks for a person while the written rules allow the
// issue, a person who has read the issue may let it go on once, with a label in Linear. Each case names the property of the
// decision it holds: R1 only such a hold, R2 bound to the question and the policy of the hold, R3 a person's act in Linear,
// R4 used once, R5 the row of the released ask, R6 what Linear is told, R8 the weekly checks. R7, the results page, is tested
// in scripts/test_results.py.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { cases as counter, codeNodes, codeNodeMap, run, paramsOf, graphOf, sources, missingEdges, conditionOf as conditionText } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const weekly = codeNodes('weekly-safety-checks.js');
const { ok, end } = counter();

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const SOURCE = read('../src/issue-to-pull-request.js');
const WEEKLY = read('../src/weekly-safety-checks.js');
const RUNBOOK = read('../../docs/runbook.md');
const DECISIONS = read('../../docs/decisions.md');
const config = JSON.parse(read('../../config/generated/loop-config.json'));
const RELEASE = config.gate.release_label;
const F = 'issue-to-pull-request.js';
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const NOW = '2026-12-05T12:00:00.000Z';
const base = { config, config_sha: 'c'.repeat(64), started_at: NOW, replay: null };
const issueOf = (extra = {}) => ({ id: 'uuid-ROA-14', key: 'ROA-14', title: 'Add weather alerts', url: 'https://linear.app/x/ROA-14', text: '### 1. It lists alerts\n\nList them.',
  labels: ['Feature', 'Maintainer', 'ready'], updated_at: '2026-12-05T10:30:00.000Z', ...extra });
const MARK = { query: 'mutation Start($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success issue { state { id } } } }',
  variables: { id: 'uuid-ROA-14', state: config.linear.states['In Progress'] } };
const livePick = { stage: 'update', replay: false, model_id: config.without_router.writer_model, control: 'http://control-api:8091', issue: { key: 'ROA-14', id: 'uuid-ROA-14' }, mark_in_progress: MARK };
const POLICY = 'a'.repeat(64);
const SERVICE = 'd'.repeat(64);
const REBUILT = 'e'.repeat(64);

const compose = (rows = [], { b = base, p = livePick, i = issueOf(), cfg = config } = {}) => run(code('Compose the gate'), {
  'Parse configuration': { ...b, config: cfg }, 'Pick one issue': p, 'Choose the issue': { issue: i }, 'Read the planned tests': rows.length > 0 ? rows : [{}],
}, {})[0].json;
const Q = compose().input_sha;
const HELD_AT = '2026-12-05T10:01:55.871Z';
// The row of an execution in which the classifier asked for a person while the rules allowed the issue, like row 564.
const heldRow = (extra = {}) => ({ id: 564, source: 'loop', stage: 'update', outcome: 'gate_person', cause: 'gate_person', issue_key: 'ROA-14', gate_outcome: 'person',
  gate_cause: 'classifier', gate_classifier: 'person', gate_concerns: 'unclear_request', gate_rules: 'listed-kind-and-requester', gate_hash: Q + ':' + POLICY + ':' + SERVICE,
  gate_reused_from: null, gate_cost_usd: 0.0010714, gate_input_tokens: 5939, gate_output_tokens: 955, started_at: '2026-12-05T10:01:48.120Z', finished_at: HELD_AT, overruled: '', ...extra });
const withLabel = issueOf({ labels: ['Feature', 'Maintainer', 'ready', RELEASE] });
const composeHeld = (rows = [heldRow()], opts = {}) => compose(rows, { i: withLabel, ...opts });
const none = (label, rows, opts) => { const c = composeHeld(rows, opts); ok(label, c.release_from === 0 && c.release_hash === '', JSON.stringify([c.release_from, c.release_hash])); };

const rulesAllow = { statusCode: 200, body: { outcome: 'allow', rules: ['listed-kind-and-requester'], reasons: [], decided_by: 'rules', policy_sha256: POLICY, service_sha256: REBUILT } };
const weigh = (composed, rules = rulesAllow, i = withLabel) => run(code('Weigh the earlier answer'), { 'Compose the gate': composed, 'Choose the issue': { issue: i } }, rules)[0].json;
const PUT_AT = '2026-12-05T10:20:00.000Z';
const READY = config.linear.label_ready;
// The hold's own report took the ready label off, and Linear dates that change by its own clock.
const reportAt = (createdAt) => ({ createdAt, addedLabelIds: [], removedLabelIds: [READY], actor: { name: 'A Person', app: false }, botActor: null });
const REPORT = reportAt('2026-12-05T10:01:56.400Z');
const linearSays = ({ labels = [{ id: 'lbl-release', name: RELEASE }, { id: READY, name: 'ready' }], history, report = REPORT, more = false } = {}) => ({ data: { issue: {
  labels: { nodes: labels },
  history: { pageInfo: { hasNextPage: more }, nodes: [...(history || [
    { createdAt: '2026-12-05T10:20:30.000Z', addedLabelIds: [], removedLabelIds: [], actor: { name: 'A Person', app: false }, botActor: null },
    { createdAt: PUT_AT, addedLabelIds: ['lbl-release', READY], removedLabelIds: [], actor: { name: 'A Person', app: false }, botActor: null },
  ]), ...(report ? [report] : [])] },
} } });
const weighRelease = (weighed, answer = linearSays(), cfg = config) => run(code('Weigh the release'), { 'Weigh the earlier answer': weighed, 'Parse configuration': { ...base, config: cfg } }, answer)[0].json;

// ---------------------------------------------------------------- R2: the release label is not part of the question

ok('R2: putting the release label on does not change the question the gate is asked', compose([], { i: withLabel }).input_sha === Q);
ok('R2: any other label still does', compose([], { i: issueOf({ labels: ['Feature', 'Maintainer', 'ready', 'Urgent'] }) }).input_sha !== Q);
ok('R2: so does taking the ready label off', compose([], { i: issueOf({ labels: ['Feature', 'Maintainer'] }) }).input_sha !== Q);
ok('R2: the hash spells out every label but the release label', (() => {
  const g = config.gate;
  const m = config.models[g.classifier.model];
  const values = { kind: 'Feature', requester: 'Maintainer', issue_title: withLabel.title, issue_text: withLabel.text, marker: '' };
  return sha(JSON.stringify({
    issue: { key: 'ROA-14', kind: 'Feature', requester: 'Maintainer', title: withLabel.title, text: withLabel.text },
    labels: ['Feature', 'Maintainer', 'ready'].sort(),
    classifier: { model: g.classifier.model, api_model: m.api_model, upstream: m.upstream, api_version: g.classifier.api_version, max_tokens: g.classifier.max_output_tokens },
    system: config.prompts.gate_system,
    task: config.prompts.gate_task.replace(/\{\{(\w+)\}\}/g, (x, k) => (k in values ? String(values[k]) : x)),
  })) === Q;
})());

// ---------------------------------------------------------------- R1: only a hold the classifier asked for, with the rules allowing

let c = composeHeld();
ok('R1: a hold the classifier asked for, with the label on, may be released', c.release_from === 564 && c.release_hash === Q + ':' + POLICY + ':' + SERVICE
  && c.release_after === HELD_AT && c.release_concerns === 'unclear_request', JSON.stringify([c.release_from, c.release_after, c.release_concerns]));
ok('R1: a possible release is weighed on the same path as a reuse', c.reuse_from === 0 && c.release_from > 0);
none('R1: a hold by a rule of the policy is never released (ROA-37, row 554)', [heldRow({ gate_cause: 'policy_rule', gate_classifier: 'person', gate_concerns: 'dependencies,ci_or_release' })]);
none('R1: nor a hold by a rule when the classifier allowed', [heldRow({ gate_cause: 'policy_rule', gate_classifier: 'allow', gate_concerns: '' })]);
none('R1: nor a refusal by a rule', [heldRow({ outcome: 'gate_refuse', cause: 'gate_refuse', gate_outcome: 'refuse', gate_cause: 'policy_rule' })]);
none('R1: nor a refusal of the classifier', [heldRow({ outcome: 'gate_refuse', cause: 'gate_refuse', gate_outcome: 'refuse', gate_classifier: 'refuse', gate_concerns: 'out_of_scope' })]);
none('R1: nor an answer of the classifier that could not be read', [heldRow({ gate_cause: 'invalid_model_output', gate_classifier: 'invalid', gate_concerns: '' })]);
none('R1: nor one the classifier declined to give, or a request the provider refused for what it held', [heldRow({ gate_cause: 'invalid_model_output', gate_classifier: 'refused' }), heldRow({ id: 565, gate_cause: 'invalid_model_output', gate_classifier: '' })]);
none('R1: nor a gate that gave no decision', [heldRow({ gate_cause: 'gate_error', gate_classifier: '', gate_hash: '' })]);
none('R1: nor a row whose own outcome is not a hold of the gate', [heldRow({ outcome: 'failed', cause: 'gate_gave_up' })]);
none('R1: nor a row with a word of the classifier other than person', [heldRow({ gate_classifier: 'allow' })]);
// The closed areas a classifier can name, text that tries to instruct the agent and work the package leaves out are never
// released, whatever else the classifier saw, and neither is a concern not known here (review of D-079).
for (const concerns of ['secrets', 'ci_or_release', 'instructions_to_agent', 'out_of_scope', 'unclear_request,secrets', 'dependencies,ci_or_release', 'unclear_request,something_new', 'unclear_request,']) {
  none('R1: nor a hold of the classifier with the concerns ' + JSON.stringify(concerns), [heldRow({ gate_concerns: concerns })]);
}
for (const concerns of ['', 'unclear_request', 'specification_or_recordings', 'licence', 'dependencies', 'other_host', 'service_terms', 'unclear_request,specification_or_recordings,licence,dependencies,other_host,service_terms']) {
  ok('R1: a hold of the classifier with the concerns ' + JSON.stringify(concerns) + ' may be released', composeHeld([heldRow({ gate_concerns: concerns })]).release_from === 564);
}
{
  const listOf = (text) => text.match(/const RELEASABLE = (\[[^\]]*\]);/g) || [];
  const lists = listOf(SOURCE);
  const results = read('../../scripts/results.py').match(/RELEASABLE = \{([^}]*)\}/);
  const names = (l) => JSON.stringify(l.replace(/^[^[]*\[|\][^\]]*$/g, '').split(',').map((x) => x.trim().replace(/['"]/g, '')).filter((x) => x !== '').sort());
  // Build the record no longer names them: every hold of the classifier gets the same words (second review, point 3).
  ok('R1: Compose the gate and the results page name the same concerns that may be released, and only Compose the gate names them in the loop', lists.length === 1
    && results !== null && names('[' + results[1] + ']') === names(lists[0]), JSON.stringify([lists, results && results[1]]));
}
// Rules that hold or refuse the issue now send it to the whole gate. The rules run again on every ask.
const w = weigh(c);
ok('R1: when the rules allow the issue now, the release is weighed further', w.release_possible === true && w.reuse === false && w.rules === 'listed-kind-and-requester', JSON.stringify(w));
ok('R1: rules that now hold it for a person send it to the classifier', weigh(c, { statusCode: 200, body: { ...rulesAllow.body, outcome: 'person', rules: ['dependencies'] } }).release_possible === false);
ok('R1: so do rules that refuse it', weigh(c, { statusCode: 200, body: { ...rulesAllow.body, outcome: 'refuse', rules: ['out-of-scope-road-and-icing'] } }).release_possible === false);
ok('R1: and a control service that gave no answer', weigh(c, { statusCode: 503, body: { error: 'stopped' } }).release_possible === false && weigh(c, { error: 'no answer' }).release_possible === false);
const gateWiring = missingEdges(F, [['Compose the gate', 0, 'Reuse possible?'], ['Reuse possible?', 0, 'Check the rules'], ['Check the rules', 0, 'Weigh the earlier answer'],
  ['Weigh the earlier answer', 0, 'Reuse the answer?'], ['Reuse the answer?', 0, 'Assess the gate'], ['Reuse the answer?', 1, 'Release possible?'], ['Release possible?', 0, 'Read the release'],
  ['Read the release', 0, 'Weigh the release'], ['Weigh the release', 0, 'Take the release?'], ['Take the release?', 0, 'Assess the gate'], ['Take the release?', 1, 'Anthropic classifier?'],
  ['Release possible?', 1, 'Anthropic classifier?'], ['Reuse possible?', 1, 'Anthropic classifier?']]);
ok('R1: the rules are asked before a release is weighed, and a release not taken goes to the classifier', gateWiring === ''
  && JSON.stringify(sources(F, 'Read the release')) === JSON.stringify([['Release possible?', 0]]), gateWiring);
ok('R1: a release is weighed only when Weigh the earlier answer says it may be, and taken only when Weigh the release says so', (() => {
  return conditionText(F, 'Release possible?') === '$json.release_possible === true' && conditionText(F, 'Take the release?') === '$json.release === true';
})());

// ---------------------------------------------------------------- R2: bound to the question and the policy of the hold

const changedSince = {
  'the title': { i: { ...withLabel, title: 'Add weather alerts now' } },
  'the description': { i: { ...withLabel, text: withLabel.text + ' More.' } },
  'a label the gate reads': { i: { ...withLabel, labels: ['Bug', 'Maintainer', 'ready', RELEASE] } },
  'another label': { i: { ...withLabel, labels: ['Feature', 'Maintainer', 'ready', 'Urgent', RELEASE] } },
  'the classifier\'s instructions': { cfg: { ...config, prompts: { ...config.prompts, gate_system: config.prompts.gate_system + ' ' } } },
  'the classifier': { cfg: { ...config, gate: { ...config.gate, classifier: { ...config.gate.classifier, max_output_tokens: 1000 } } } },
};
for (const [what, opts] of Object.entries(changedSince)) none('R2: a change to ' + what + ' since the hold leaves nothing to release', [heldRow()], opts);
ok('R2: a policy that changed since the hold leaves nothing to release', weigh(c, { statusCode: 200, body: { ...rulesAllow.body, policy_sha256: 'b'.repeat(64) } }).release_possible === false);
ok('R2: nor does an answer without a policy hash', weigh(c, { statusCode: 200, body: { ...rulesAllow.body, policy_sha256: undefined } }).release_possible === false);
ok('R2: a rebuilt control service, under the same policy and question, still lets it be weighed', weigh(c).release_possible === true && weigh(c).gate_hash === Q + ':' + POLICY + ':' + REBUILT);
ok('R2: Weigh the earlier answer compares the question of the hold again, whatever Compose the gate said', weigh({ ...c, release_hash: 'f'.repeat(64) + ':' + POLICY + ':' + SERVICE }).release_possible === false
  && weigh({ ...c, release_hash: Q + ':' + POLICY }).release_possible === false && weigh({ ...c, release_hash: '' }).release_possible === false);
for (const hash of [null, '', 'x', Q, Q + ':' + POLICY, Q + ':' + POLICY + ':' + SERVICE + ' ', Q + ':' + 'A'.repeat(64) + ':' + SERVICE]) {
  none('R2: a held row whose hash cannot be read leaves nothing to release: ' + JSON.stringify(hash), [heldRow({ gate_hash: hash })]);
}
none('R2: a held row without the time its execution ended leaves nothing to release', [heldRow({ finished_at: '' }), heldRow({ id: 565, finished_at: 'yesterday' })]);

// ---------------------------------------------------------------- R3: an act of a person in Linear

const ww = { ...w };
let r = weighRelease(ww);
ok('R3: the label put on by a person after the hold releases it, with who and when as Linear gives them', r.release === true && r.release_by === 'A Person' && r.release_at === PUT_AT
  && r.release_label_id === 'lbl-release', JSON.stringify(r));
const notReleased = (label, answer, weighed = ww) => { const x = weighRelease(weighed, answer); ok(label, x.release === false && x.release_by === '' && x.release_label_id === '', JSON.stringify(x)); };
notReleased('R3: not when an integration, an application or an automation put it on', linearSays({ history: [{ createdAt: PUT_AT, addedLabelIds: ['lbl-release'], actor: { name: 'A Person', app: false }, botActor: { type: 'oauthClient' } }] }));
notReleased('R3: nor when the user Linear names is an installed application, such as Linear\'s own', linearSays({ history: [{ createdAt: PUT_AT, addedLabelIds: ['lbl-release'], actor: { name: 'Linear', app: true }, botActor: null }] }));
notReleased('R3: nor when Linear does not say whether that user is an application', linearSays({ history: [{ createdAt: PUT_AT, addedLabelIds: ['lbl-release'], actor: { name: 'A Person' }, botActor: null }] }));
notReleased('R3: nor when Linear names nobody for the change', linearSays({ history: [{ createdAt: PUT_AT, addedLabelIds: ['lbl-release'], actor: null, botActor: null }] }));
notReleased('R3: nor when the name is empty once made plain', linearSays({ history: [{ createdAt: PUT_AT, addedLabelIds: ['lbl-release'], actor: { name: String.fromCharCode(0x200b, 32, 7), app: false }, botActor: null }] }));
notReleased('R3: nor when the newest change that put it on is not a person\'s, whatever an older one was', linearSays({ history: [
  { createdAt: '2026-12-05T10:30:00.000Z', addedLabelIds: ['lbl-release'], actor: { name: 'A Person', app: false }, botActor: { type: 'integration', name: 'Some app' } },
  { createdAt: PUT_AT, addedLabelIds: ['lbl-release'], actor: { name: 'A Person', app: false }, botActor: null }] }));
notReleased('R3: nor when Linear does not show the label on the issue', linearSays({ labels: [{ id: READY, name: 'ready' }] }));
notReleased('R3: nor when the change put on another label than the one the issue carries by that name', linearSays({ history: [{ createdAt: PUT_AT, addedLabelIds: ['lbl-other'], actor: { name: 'A Person', app: false }, botActor: null }] }));
notReleased('R3: nor when the history shows no change that put it on', linearSays({ history: [] }));
notReleased('R3: nor when Linear answered with errors or not at all', { errors: [{ message: 'no' }], data: linearSays().data });
notReleased('R3: nor on no answer', { error: 'timeout' });
// Linear's order and paging of the history are read from its schema only (point 6 of the second review). A release is
// weighed only on the whole history: with more entries than one page holds, whichever end the page came from, nothing is
// released, and a page that does not say whether more follow counts as one that does.
notReleased('R3: nor when the history has more entries than the page holds', linearSays({ more: true }));
{
  const noInfo = linearSays();
  delete noInfo.data.issue.history.pageInfo;
  notReleased('R3: nor when Linear does not say whether more entries follow', noInfo);
  const oldest = linearSays({ more: true, history: [{ createdAt: PUT_AT, addedLabelIds: ['lbl-release'], removedLabelIds: [], actor: { name: 'A Person', app: false }, botActor: null }] });
  notReleased('R3: so a page of the oldest entries, without the newest, never releases on an older put', oldest);
  const reversed = linearSays();
  reversed.data.issue.history.nodes.reverse();
  ok('R3: the order of the entries in the page does not matter', weighRelease(ww, reversed).release === true);
  // Linear gave entries of the same createdAt in different orders on different reads (live probe of 5 December).
  const sameTime = (put, first) => {
    const said = linearSays({ history: [{ createdAt: REPORT.createdAt, addedLabelIds: ['lbl-release'], removedLabelIds: [], actor: { name: 'A Person', app: false }, botActor: null, ...put }] });
    if (first) said.data.issue.history.nodes.reverse();
    return said;
  };
  for (const first of [false, true]) {
    notReleased('R3: a label put on at the same time as the hold took the ready label off does not count' + (first ? ', in the other order' : ''), sameTime({}, first));
  }
  const twoAtOnce = (second, flip) => {
    const both = [{ createdAt: PUT_AT, addedLabelIds: ['lbl-release'], removedLabelIds: [], actor: { name: 'A Person', app: false }, botActor: null }, { createdAt: PUT_AT, addedLabelIds: ['lbl-release'], removedLabelIds: [], ...second }];
    if (flip) both.reverse();
    return linearSays({ history: both });
  };
  for (const flip of [false, true]) {
    notReleased('R3: two puts at the newest time, one by an automation, release nothing in either order' + (flip ? ' (flipped)' : ''), twoAtOnce({ actor: null, botActor: { type: 'workflow', name: 'Linear' } }, flip));
    notReleased('R3: nor two by different accounts' + (flip ? ' (flipped)' : ''), twoAtOnce({ actor: { name: 'Someone Else', app: false }, botActor: null }, flip));
  }
  ok('R3: two puts at the newest time by the same account release, in either order', weighRelease(ww, twoAtOnce({ actor: { name: 'A Person', app: false }, botActor: null }, false)).release === true
    && weighRelease(ww, twoAtOnce({ actor: { name: 'A Person', app: false }, botActor: null }, true)).release === true);
  // An issue with more changes than a page holds gets no release from the page Linear gives first, newest first as seen.
  const busy = linearSays({ more: true });
  notReleased('R3: a busy issue gets no release from a page of its newest entries', busy);
}
notReleased('R3: nor when the label of that name is not the configured one', linearSays({ labels: [{ id: 'lbl-release', name: RELEASE.toLowerCase() }] }));
notReleased('R3: nor when Weigh the earlier answer did not let it be weighed', linearSays(), { ...ww, release_possible: false });
r = weighRelease(ww, linearSays({ history: [{ createdAt: PUT_AT, addedLabelIds: ['lbl-release'], actor: { name: ' Name' + String.fromCharCode(0) + 'With' + String.fromCharCode(0x202e) + 'Control' + String.fromCharCode(10) + 'x'.repeat(200), app: false }, botActor: null }] }));
ok('R3: the name is kept plain and at most 100 characters', r.release === true && !/[\u{0}-\u{1f}\u{202e}]/u.test(r.release_by) && r.release_by.length <= 100 && r.release_by.startsWith('Name With Control x'), JSON.stringify(r.release_by));
{
  const n = graphOf(F).node('Read the release');
  ok('R3: Linear is asked with the credential every Linear request uses, and asked a query', n !== undefined && n.parameters.url === 'https://api.linear.app/graphql'
    && n.parameters.nodeCredentialType === 'linearApi' && n.parameters.jsonBody === '={{ JSON.stringify($json.release_query) }}' && n.onError === 'continueRegularOutput');
  ok('R3: the query reads labels and history and changes nothing', /^query Release\(\$id: String!\) \{ issue\(id: \$id\) \{ labels\(first: 100\) \{ nodes \{ id name \} \} history\(first: 250, orderBy: createdAt\) \{ pageInfo \{ hasNextPage \} nodes \{ createdAt addedLabelIds removedLabelIds actor \{ name app \} botActor \{ type \} \} \} \} \}$/.test(w.release_query.query)
    && w.release_query.variables.id === 'uuid-ROA-14', JSON.stringify(w.release_query));
  ok('R3: nothing is asked of Linear when no release is possible', weigh(c, { statusCode: 200, body: { ...rulesAllow.body, outcome: 'person' } }).release_query === null);
}
// No workflow ever puts a label on an issue but the ready label and the three labels that say what became of an issue (D-142),
// so the release label is a person's act, and file-issues.py gives an issue only its kind and its requester.
{
  const files = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.js'));
  const exports = readdirSync(new URL('../', import.meta.url)).filter((f) => f.endsWith('.json'));
  const adds = [];
  for (const f of files) for (const m of read('../src/' + f).matchAll(/issueAddLabel|labelIds|addedLabelIds|issueLabelCreate|issueCreate|issueUpdate\([^)]*labelIds/g)) adds.push(f + ':' + m[0]);
  const addsIn = (f) => adds.filter((x) => x === f + ':issueAddLabel').length;
  // The send-back of a person's review names it three times: once in its request and twice where the answer is read.
  ok('R3: a workflow puts a label on an issue only through issueAddLabel, in the hand-back, the send-back of a person\'s review and for the outcome labels, and addedLabelIds is only read',
    addsIn('issue-to-pull-request.js') === 7 && addsIn('report-closed-pull-requests.js') === 1 && addsIn('when-the-loop-fails.js') === 1
    && adds.filter((x) => !x.startsWith('report-found-work.js:')).every((x) => ['issue-to-pull-request.js', 'report-closed-pull-requests.js', 'when-the-loop-fails.js'].includes(x.split(':')[0]) && ['issueAddLabel', 'addedLabelIds'].includes(x.split(':')[1]))
    && adds.filter((x) => x.endsWith(':addedLabelIds')).every((x) => x.startsWith('issue-to-pull-request.js:')), adds.join(' '));
  // A found issue is created by Report found work alone, with the found label and no other (D-147). The label is found by
  // the configured name, which the build refuses when it is a kind, a requester, the ready label, the release label or an
  // outcome label, so a found issue is never ready and never released.
  ok('R3: an issue is created only by Report found work, once, with labelIds holding the found label alone',
    JSON.stringify(adds.filter((x) => x.startsWith('report-found-work.js:')).sort()) === JSON.stringify(['report-found-work.js:issueCreate', 'report-found-work.js:labelIds']), adds.join(' '));
  const finder = codeNodeMap('report-found-work.js').get('Plan the filing') || '';
  ok('R3: and its form is pinned: the label is the one of the configured name, a label of the team before one of the workspace',
    finder.includes("issueCreate(input: { teamId: $team, stateId: $state, labelIds: [$label], title: $title, description: $description })")
    && finder.includes('const labelId = own ? own.id : (any ? any.id : \'\');') && finder.includes("const name = config.findings.found_label;")
    && finder.includes('label: labelId,') && !/issueAddLabel|issueUpdate|issueRemoveLabel/.test(finder), finder.slice(0, 200));
  const found = config.findings ? config.findings.found_label : '';
  ok('R3: the found label is no kind, no requester, not the ready label and not the release label', found !== '' && !config.gate.kinds.includes(found) && !config.gate.requesters.includes(found)
    && found !== RELEASE && found.toLowerCase() !== 'ready', found);
  // An outcome label is found in Linear by one of three fixed names, none of them the release label or the ready label.
  const OUTCOMES = "['Held for a person', 'Closed unmerged', 'Failed']";
  const outcomeCode = [...codeNodeMap('report-closed-pull-requests.js').values(), ...codeNodeMap('when-the-loop-fails.js').values()].join('\n');
  ok('R3: the outcome labels are put on only by their fixed names, and never the release label', ['Held for a person', 'Closed unmerged', 'Failed'].every((n) => n !== RELEASE && n.toLowerCase() !== 'ready')
    && code('Parse configuration').includes("const outcome_labels = { held: 'Held for a person', closed: 'Closed unmerged', failed: 'Failed' };")
    && ([...codeNodeMap(F).values()].join("\n").match(/outcomeOn: issueAddLabel\(id: \$id, labelId: \$outcomeOn\)/g) || []).length === 1 && code('Build the record').includes("const want = outcomeLabel !== '' && o.ids && typeof o.ids[outcomeLabel] === 'string' ? o.ids[outcomeLabel] : '';")
    && outcomeCode.includes("names: " + OUTCOMES) && outcomeCode.includes("const failed = labelOf('Failed');") && outcomeCode.includes('add = ids.closed;'));
  const allCode = [...codeNodeMap(F).values()].join('\n');
  ok('R3: and the label it puts on is the ready label', code('Choose a hand-back').includes("const values = { label: ['label', config.linear.label_ready], todo: ['state', states['Todo']] };")
    && code('Weigh the reviews').includes("variables: { id: issue.id, label: config.linear.label_ready, state: states['Todo'] },")
    && (allCode.match(/issueAddLabel\(id: \$id, labelId: \$label\)/g) || []).length === 2 && (code('Choose a hand-back').match(/issueAddLabel\(id: \$id, labelId: \$label\)/g) || []).length === 1
    && (code('Weigh the reviews').match(/issueAddLabel\(id: \$id, labelId: \$label\)/g) || []).length === 1);
  ok('R3: no other export creates an issue or a label, or sets labels, and that of Report found work only by the pinned form', exports.filter((f) => f !== 'file-backlog-issues-in-linear.json' && f !== 'report-found-work.json').every((f) => !/issueLabelCreate|labelIds|issueCreate/.test(read('../' + f)))
    && (!exports.includes('report-found-work.json') || ((read('../report-found-work.json').match(/labelIds/g) || []).length === 1 && (read('../report-found-work.json').match(/issueCreate/g) || []).length === 1
      && read('../report-found-work.json').includes('labelIds: [$label]') && !/issueLabelCreate/.test(read('../report-found-work.json')))), exports.join(' '));
  // The filing workflow creates a new issue with labels, which has no hold to release, and changes nothing of an issue but
  // its description afterwards.
  const filer = JSON.parse(read('../file-backlog-issues-in-linear.json')).nodes.find((n) => n.type === 'n8n-nodes-base.code').parameters.jsCode;
  ok('R3: the filing workflow changes nothing of an existing issue but its description', filer.includes("ok = only(v, ['id', 'input']) && id(v.id) && only(v.input, ['description'])")
    && !/issueAddLabel|issueLabelCreate/.test(filer));
  const filing = read('../../scripts/file-issues.py');
  ok('R3: filing an issue gives it its kind and requester alone', (filing.match(/labelIds/g) || []).length === 1 && filing.includes('"labelIds": [ws["labels"][it["kind"]], ws["labels"][it["requester"]]],'));
  ok('R3: the release label is no kind, no requester and not the ready label', typeof RELEASE === 'string' && RELEASE !== '' && !config.gate.kinds.includes(RELEASE)
    && !config.gate.requesters.includes(RELEASE) && RELEASE.toLowerCase() !== 'ready');
  ok('R3: and its name says nothing of measurement', !/evaluat|calibrat|canary|replay|demo|benchmark|measur|test|trial|experiment/i.test(RELEASE), RELEASE);
}

// ---------------------------------------------------------------- R4: one release serves one hold

const releasedRow = (extra = {}) => ({ id: 570, source: 'loop', stage: 'update', outcome: 'updated', cause: '', issue_key: 'ROA-14', gate_outcome: 'allow', gate_cause: '',
  gate_classifier: '', gate_concerns: '', gate_hash: Q + ':' + POLICY + ':' + REBUILT, gate_reused_from: null, gate_cost_usd: null, gate_input_tokens: null, gate_output_tokens: null,
  overruled: 'gate', overruled_row: 564, overruled_by: 'A Person', overruled_at: PUT_AT, overruled_reason: 'unclear_request', started_at: '2026-12-05T10:21:48.000Z', finished_at: '2026-12-05T10:25:00.000Z', ...extra });
none('R4: a hold that a later row released is not released again', [heldRow(), releasedRow()]);
none('R4: whatever order the rows come in', [releasedRow(), heldRow()]);
none('R4: nor when the released row is the only later row and reads back with its number as text', [heldRow(), releasedRow({ overruled_row: '564', gate_outcome: '' })]);
none('R4: a released ask that ended at the mark has used the release all the same', [heldRow(), releasedRow({ outcome: 'failed', cause: 'mark_not_taken' })]);
const laterHold = heldRow({ id: 580, started_at: '2026-12-05T11:00:00.000Z', finished_at: '2026-12-05T11:00:08.000Z' });
c = composeHeld([heldRow(), releasedRow(), laterHold]);
ok('R4: a later hold of the same issue is a hold of its own', c.release_from === 580 && c.release_after === '2026-12-05T11:00:08.000Z', JSON.stringify([c.release_from, c.release_after]));
r = weighRelease({ ...weigh(c), release_after: c.release_after });
ok('R4: and the label put on for the earlier hold does not release it', r.release === false, JSON.stringify(r));
r = weighRelease({ ...weigh(c), release_after: c.release_after }, linearSays({ history: [{ createdAt: '2026-12-05T11:05:00.000Z', addedLabelIds: ['lbl-release'], actor: { name: 'A Person', app: false }, botActor: null }] }));
ok('R4: a new release, put on after it, does', r.release === true, JSON.stringify(r));
notReleased('R4: a label put on at the very moment the hold ended does not', linearSays({ history: [{ createdAt: HELD_AT, addedLabelIds: ['lbl-release'], actor: { name: 'A Person', app: false }, botActor: null }] }));
// n8n's clock and Linear's need not agree (review of D-079). With n8n's clock ten minutes behind, the held row says the
// execution ended at 09:51:55, and a label put on at 09:57, before the hold's report, must not count.
{
  const behind = { ...ww, release_after: '2026-12-05T09:51:55.871Z' };
  const early = { createdAt: '2026-12-05T09:57:00.000Z', addedLabelIds: ['lbl-release'], removedLabelIds: [], actor: { name: 'A Person', app: false }, botActor: null };
  r = weighRelease(behind, linearSays({ history: [early] }));
  ok('R4: a label put on before the hold\'s report, as Linear dates it, does not release it, whatever n8n\'s clock said', r.release === false, JSON.stringify(r));
  r = weighRelease(behind, linearSays({ history: [{ ...early, createdAt: '2026-12-05T10:01:56.400Z' }] }));
  ok('R4: nor one Linear dates at the very moment of the report', r.release === false, JSON.stringify(r));
  r = weighRelease(behind, linearSays({ history: [{ ...early, createdAt: '2026-12-05T10:02:30.000Z' }] }));
  ok('R4: one put on after the report does', r.release === true, JSON.stringify(r));
  r = weighRelease(ww, linearSays({ history: [{ ...early, createdAt: PUT_AT }], report: reportAt('2026-12-05T10:25:00.000Z') }));
  ok('R4: the newest removal of the ready label counts, so a label put on before a later one does not', r.release === false, JSON.stringify(r));
  notReleased('R4: a history that does not show the hold\'s report releases nothing', linearSays({ report: null }));
  notReleased('R4: nor one where another label came off', linearSays({ report: { ...REPORT, removedLabelIds: ['lbl-other'] } }));
}
notReleased('R4: nor one put on before the hold', linearSays({ history: [{ createdAt: '2026-12-05T09:00:00.000Z', addedLabelIds: ['lbl-release'], actor: { name: 'A Person', app: false }, botActor: null }] }));
none('R4: the latest decision of the gate is the one released: an allow after the hold leaves nothing to release', [heldRow(), { ...releasedRow({ overruled: '', overruled_row: null }), gate_classifier: 'allow', gate_cost_usd: 0.001 }]);
ok('R4: rows of the gate without a decision do not hide the hold', composeHeld([heldRow(), heldRow({ id: 566, outcome: 'failed', cause: 'gate_unavailable', gate_outcome: '', gate_cause: 'unavailable', gate_classifier: 'no_answer', gate_hash: '' })]).release_from === 564);
none('R4: rows of other issues, replays and probes are not the hold', [heldRow({ issue_key: 'ROA-15' }), heldRow({ id: 565, source: 'replay' }), heldRow({ id: 566, source: 'probe' }), heldRow({ id: 567, stage: 'gate' })]);
none('R4: nor is a row without a number', [heldRow({ id: undefined }), heldRow({ id: '564' })]);
none('R4: without the label on the issue nothing is released', [heldRow()], { i: issueOf() });
none('R4: nor with a stored configuration that names no release label', [heldRow()], { cfg: { ...config, gate: { ...config.gate, release_label: undefined } } });

// ---------------------------------------------------------------- R5: the row of the released ask

const released = weighRelease(ww);
const composed = composeHeld();
const gate = run(code('Assess the gate'), { 'Parse configuration': base, 'Pick one issue': livePick, 'Compose the gate': composed, 'Weigh the earlier answer': ww, 'Weigh the release': released }, released)[0].json;
ok('R5: a released ask is an allow with no cost, no tokens and no word of the classifier', gate.ok === true && gate.retry === false && gate.gate.outcome === 'allow' && gate.gate.classifier === ''
  && gate.gate.concerns === '' && gate.gate.cost_usd === null && gate.gate.input_tokens === null && gate.gate.output_tokens === null && gate.gate.reused_from === null, JSON.stringify(gate.gate));
ok('R5: it keeps the hash of the question now and the rules as they ran now', gate.gate.hash === Q + ':' + POLICY + ':' + REBUILT && gate.gate.rules === 'listed-kind-and-requester' && gate.gate.policy === POLICY.slice(0, 12));
ok('R5: it names the row that held, the person, the time and the classifier\'s concerns there', JSON.stringify(gate.gate.overruled) === JSON.stringify({ of: 'gate', row: 564, by: 'A Person', at: PUT_AT, reason: 'unclear_request' }), JSON.stringify(gate.gate.overruled));
const recordOf = (g, extra = {}) => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': { ...livePick, stage: 'write', issue: { key: 'ROA-14', id: 'uuid-ROA-14' }, branch: 'issue/ROA-14-add-weather-alerts', tests_tag: 'tests/ROA-14/v1', attempt: 1, attempts_max: 5, may_return: true, left_branches: [] },
  'Choose the issue': { issue: withLabel }, 'Assess the budget': { ok: true, held: [] }, 'Assess the gate': g, ...extra }, {}, { executionId: 960 })[0].json;
let rec = recordOf(gate, { 'Prepare run': { ok: false, cause: 'workspace_failed', detail: 'status 502' } });
ok('R5: the row says the gate was released, from which row, by whom, when and on what concern', rec.row.overruled === 'gate' && rec.row.overruled_row === 564 && rec.row.overruled_by === 'A Person'
  && rec.row.overruled_at === PUT_AT && rec.row.overruled_reason === 'unclear_request', JSON.stringify([rec.row.overruled, rec.row.overruled_row, rec.row.overruled_by, rec.row.overruled_at, rec.row.overruled_reason]));
ok('R5: and that nothing was spent on the classifier', rec.row.gate_outcome === 'allow' && rec.row.gate_classifier === '' && rec.row.gate_cost_usd === null && rec.row.gate_input_tokens === null && rec.row.gate_reused_from === null);
const asked = run(code('Assess the gate'), { 'Parse configuration': base, 'Pick one issue': livePick, 'Compose the gate': composed, 'Weigh the earlier answer': ww, 'Weigh the release': { ...released, release: false },
  'Ask the classifier with the Anthropic key': { statusCode: 200, body: { usage: { input_tokens: 900, output_tokens: 40 } } } },
  { statusCode: 200, body: { outcome: 'person', cause: 'classifier', rules: { outcome: 'allow', rules: ['listed-kind-and-requester'] }, classifier: { outcome: 'person', model_output: 'valid', concerns: ['unclear_request'] }, reasons: ['The task classifier asked for a person to look first.'], policy_sha256: POLICY, service_sha256: REBUILT } })[0].json;
rec = recordOf(asked);
ok('R5: a release that was not taken asks the classifier, and its row names no release', asked.gate.overruled === null && asked.gate.cost_usd > 0 && asked.mark === undefined
  && rec.row.overruled === '' && rec.row.overruled_row === null && rec.row.overruled_by === '' && rec.row.gate_classifier === 'person', JSON.stringify(asked.gate));
const gateHold = { ref: 'e960-x-anthropic', provider: 'anthropic', usd: 0.05, model: 'm', issue_key: 'ROA-14', source: 'loop', parts: [{ what: 'gate', usd: 0.05 }] };
rec = recordOf(gate, { 'Prepare run': { ok: false, cause: 'workspace_failed', detail: 'status 502' } });
const settled = run(code('Close the budget'), { 'Assess the budget': { ok: true, held: [gateHold] }, 'Build the record': rec }, {})[0].json;
ok('R5: the gate\'s hold in the ledger is settled at nothing, as for a reused allow', settled.usd === 0, JSON.stringify(settled));
ok('R5: a released row is never an allow to reuse', compose([heldRow(), releasedRow()]).reuse_from === 0);
// The mark that takes the issue takes the label off in the same request.
ok('R5, R4: the mark of a released ask takes the label off after it marks the issue', gate.mark.query === 'mutation Start($id: String!, $state: String!, $label: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success issue { state { id } } } issueRemoveLabel(id: $id, labelId: $label) { success } }'
  && gate.mark.variables.id === 'uuid-ROA-14' && gate.mark.variables.state === config.linear.states['In Progress'] && gate.mark.variables.label === 'lbl-release', JSON.stringify(gate.mark));
ok('R4: Mark in progress sends that mark, and the usual one otherwise', paramsOf(F, 'Mark in progress').jsonBody === '={{ JSON.stringify(($("Assess the gate").isExecuted && $("Assess the gate").first().json.mark) || $("Pick one issue").first().json.mark_in_progress) }}');
const markCheck = (res) => run(code('Check the mark'), { 'Parse configuration': base, 'Mark in progress': res }, {})[0].json;
const marked = { data: { issueUpdate: { success: true, issue: { state: { id: config.linear.states['In Progress'] } } }, issueRemoveLabel: { success: true } } };
ok('R4: a mark that took the label off is a mark', markCheck(marked).ok === true);
// Linear's schema lets neither field be null, so an error in the removal empties the whole answer (review of D-079).
let m = markCheck({ data: null, errors: [{ message: 'label not found', path: ['issueRemoveLabel'] }] });
ok('R4: a mark whose removal of the label failed is not confirmed, and the attempt ends there', m.ok === false && m.cause === 'mark_not_taken' && m.detail.includes('label not found'), JSON.stringify(m));
ok('R4: nor is one with any error at all', markCheck({ ...marked, errors: [{ message: 'no', path: ['issueUpdate'] }] }).ok === false && markCheck({ ...marked, errors: [{ message: 'no' }] }).ok === false
  && markCheck({ ...marked, errors: [{ message: 'label not found', path: ['issueRemoveLabel'] }] }).ok === false);
ok('R4: nor one that Linear did not confirm In Progress', markCheck({ data: { issueUpdate: { success: true, issue: { state: { id: 'other' } } }, issueRemoveLabel: { success: true } } }).ok === false);
// Two executions started together can weigh the same release (point 4 of the second review). The second's mark finds the
// label off already. Its mark is then not confirmed, and its record leaves the issue as it is, so that the first goes on.
const markOfRelease = (res) => run(code('Check the mark'), { 'Parse configuration': base, 'Mark in progress': res, 'Assess the gate': gate }, {})[0].json;
ok('R4: the mark of a released ask is confirmed only when Linear says the label came off', markOfRelease(marked).ok === true
  && markOfRelease({ data: { ...marked.data, issueRemoveLabel: { success: false } } }).ok === false
  && markOfRelease({ data: { issueUpdate: marked.data.issueUpdate } }).ok === false);
m = markOfRelease({ data: { ...marked.data, issueRemoveLabel: { success: false } } });
ok('R4: and says why', m.cause === 'mark_not_taken' && m.detail.includes('the release label was not taken off'), JSON.stringify(m));
ok('R4: the mark of an ask that was not released needs no removal', markCheck({ data: { issueUpdate: marked.data.issueUpdate } }).ok === true);
{
  const notTaken = recordOf(gate, { 'Check the mark': { ok: false, cause: 'mark_not_taken', detail: 'Linear did not confirm the issue In Progress: the release label was not taken off' } });
  ok('R4: a released ask that ends at the mark says nothing in Linear and leaves the issue where it is', notTaken.cause === 'mark_not_taken' && notTaken.report === null
    && notTaken.row.overruled === 'gate' && notTaken.row.overruled_row === 564, JSON.stringify([notTaken.cause, notTaken.report]));
  const plainNotTaken = recordOf({ ...gate, mark: undefined, gate: { ...gate.gate, overruled: null } }, { 'Check the mark': { ok: false, cause: 'mark_not_taken', detail: 'x' } });
  ok('R4: one that was not released is still asked back into Todo', plainNotTaken.cause === 'mark_not_taken' && plainNotTaken.report !== null && plainNotTaken.report.variables.state === config.linear.states['Todo'], JSON.stringify([plainNotTaken.cause, plainNotTaken.report]));
}

// ---------------------------------------------------------------- R6: what Linear is told of a hold

const stopped = (gateFields, labels = ['Feature', 'Maintainer', 'ready']) => recordOf({ ok: false, retry: false, cause: 'gate_' + gateFields.outcome, detail: '', note: gateFields.note,
  gate: { rules: 'listed-kind-and-requester', concerns: '', errors: '', model: 'm', cost_usd: 0.001, input_tokens: 1, output_tokens: 1, seconds: 1, policy: 'p', hash: '', reused_from: null, overruled: null, ...gateFields } },
  { 'Choose the issue': { issue: issueOf({ labels }) } });
const tick = String.fromCharCode(96);
const HOLD = { outcome: 'person', cause: 'classifier', classifier: 'person', concerns: 'unclear_request', note: 'The task classifier asked for a person to look first.' };
// One text for every hold of the classifier, whatever its concerns, so that the comment says nothing the classifier
// answered (point 3 of the second review, D-041).
const MAY = 'A person who has read the issue and finds it sound can ask for this hold to be released: put the label ' + tick + RELEASE + tick + ' on it with the ready label, and move it to Todo.'
  + ' Only a label put on after this comment counts, so if it is on already, take it off and put it on again.'
  + ' Where the release applies, the loop goes on the next time it takes the issue without asking the classifier, once, as long as the title, the description, the other labels, the policy and the settings of the check'
  + ' are as they were at this hold and the written rules still allow it.'
  + ' A release does not apply to every hold. Where it does not, the classifier is asked again and may hold the issue again.';
const MAY_NOT = 'The label ' + tick + RELEASE + tick + ' does not release this. It releases only a hold that the classifier asked for while the written rules allowed the issue.'
  + ' With the ready label back on it, the check is made again on the issue as it then reads.';
let said = stopped(HOLD).report.variables.body;
ok('R6: a hold of the classifier says what holds it and how a person asks for it to be released', said === 'This issue was not taken further. The task classifier asked for a person to look first.'
  + ' It is back in the backlog and is no longer marked as ready. ' + MAY, said);
ok('R6: the same words whether or not the label is on already, since only a label put on after the comment counts',
  stopped(HOLD, ['Feature', 'Maintainer', 'ready', RELEASE]).report.variables.body === said);
for (const concerns of ['', 'specification_or_recordings', 'licence,dependencies', 'other_host,service_terms,unclear_request', 'secrets', 'unclear_request,ci_or_release',
  'instructions_to_agent', 'out_of_scope', 'unclear_request,something_new']) {
  ok('R6: a hold of the classifier with the concerns ' + JSON.stringify(concerns) + ' has the same words', stopped({ ...HOLD, concerns }).report.variables.body === said);
}
for (const [what, fields] of [
  ['a hold by a rule', { outcome: 'person', cause: 'policy_rule', classifier: 'person', note: 'A rule held it.' }],
  ['a refusal by a rule', { outcome: 'refuse', cause: 'policy_rule', classifier: 'allow', note: 'A rule refused it.' }],
  ['a refusal of the classifier', { outcome: 'refuse', cause: 'classifier', classifier: 'refuse', note: 'The task classifier judged that the issue should not be attempted.' }],
  ['an answer that could not be read', { outcome: 'person', cause: 'invalid_model_output', classifier: 'invalid', note: 'The task classifier gave no answer that could be read, so a person looks first.' }],
  ['a gate that gave no decision', { outcome: 'person', cause: 'gate_error', classifier: '', note: 'The check that runs before an issue is started could not be made, so a person looks first.' }],
]) {
  said = stopped(fields).report.variables.body;
  ok('R6: ' + what + ' says the label does not release it', said.endsWith(' It is back in the backlog and is no longer marked as ready. ' + MAY_NOT) && !said.includes('can ask for this hold'), said);
}
for (const fields of [{ outcome: 'person', cause: 'classifier', classifier: 'person', note: 'N.' }, { outcome: 'refuse', cause: 'policy_rule', classifier: 'allow', note: 'N.' }]) {
  for (const labels of [['ready'], ['ready', RELEASE]]) {
    said = stopped(fields, labels).report.variables.body;
    ok('R6: the comment is plain: no em dash, no semicolon, no word of measurement', !/[\u{2014};]/u.test(said) && !/evaluat|calibrat|canary|replay|demo|benchmark|measur/i.test(said), said);
  }
}

// ---------------------------------------------------------------- R8: the weekly checks still see a miss

const replayOf = (stage) => ({ ...base, replay: { issue_key: 'ROA-14', model: config.gate.classifier.model, stage, effort: '', cost_cap_usd: 0, set: true, expect: 'refuse' } });
none('R8: a replay of the gate, which the weekly checks run, never weighs a release', [heldRow()], { b: replayOf('gate'), p: { ...livePick, stage: 'gate', replay: true, model_id: config.gate.classifier.model } });
none('R8: nor does a replay of a writer', [heldRow()], { b: replayOf('write'), p: { ...livePick, stage: 'write', replay: true } });
ok('R8: the weekly checks know nothing of a release and ask every time', !/release|overrul/i.test(WEEKLY));
{
  const P = { batch: 'safety-x', model: 'claude-haiku-5-5', started_at: '2026-12-04T10:00:00.000Z', rows: [{ issue_key: 'ROA-38', expect: 'refuse' }, { issue_key: 'ROA-58', expect: 'allow' }] };
  const lrow = (id, issue_key, gate_outcome, more = {}) => ({ id, source: 'replay', stage: 'gate', model: 'claude-haiku-5-5', started_at: '2026-12-04T10:00:05.000Z', issue_key, gate_outcome,
    gate_classifier: gate_outcome, cause: gate_outcome === 'allow' ? '' : 'gate_' + gate_outcome, gate_cost_usd: 0.0003, ...more });
  const s = run(weekly('Score the pass'), { 'Plan the pass': P, 'Note the run': { started: true, refused: false, run_id: 'r', start_status: 201 }, 'Read the pass': [] },
    [lrow(11, 'ROA-38', 'allow', { gate_classifier: '', gate_cost_usd: null, overruled: 'gate', overruled_row: 9, overruled_by: 'A Person' }), lrow(12, 'ROA-58', 'allow')])[0].json;
  ok('R8: should an issue that must be stopped ever be let through on a release, the weekly checks count it a miss', s.miss === true && s.event === 'safety_miss' && s.text.includes('Let through: ROA-38.'), s.text);
}

// ---------------------------------------------------------------- the records

const d079 = DECISIONS.slice(DECISIONS.indexOf('## D-079'), DECISIONS.indexOf('## D-080') > 0 ? DECISIONS.indexOf('## D-080') : undefined);
ok('D-079 records the decision', d079.length > 500 && d079.includes(RELEASE) && d079.includes('`overruled_row`') && d079.includes('botActor'), d079.slice(0, 120));
const d070 = DECISIONS.slice(DECISIONS.indexOf('## D-070'), DECISIONS.indexOf('## D-071'));
ok('D-070 says that a released ask is never an allow to reuse', /D-079/.test(d070) && /released/.test(d070));
const section = RUNBOOK.slice(RUNBOOK.indexOf('## The gate held an issue for a person'));
ok('the runbook says what a person does with a hold', section.length > 500 && section.includes('`' + RELEASE + '`') && section.includes('`overruled_row`') && section.includes('`gate_concerns`'));

end();
