// Reuse of an allow of the gate's classifier. A later execution that would put the very same question to the classifier,
// under the same policy, takes its earlier allow instead of asking again: the written rules are applied again each time,
// and only an allow is reused, for a limited time. Each case names the guarantee it holds.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, run, paramsOf, graphOf, sources, missingEdges, conditionOf as conditionText } from './lib.mjs';

const code = codeNodes('issue-to-pull-request.js');
const { ok, end } = counter();

const F = 'issue-to-pull-request.js';
const WEEKLY = readFileSync(new URL('../src/weekly-safety-checks.js', import.meta.url), 'utf8');
const RUNBOOK = readFileSync(new URL('../../docs/runbook.md', import.meta.url), 'utf8');
const CONTROL_SERVER = readFileSync(new URL('../../services/control/src/server.ts', import.meta.url), 'utf8');
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const NOW = '2026-12-04T12:00:00.000Z';
const base = { config, config_sha: 'c'.repeat(64), started_at: NOW, replay: null };
const issueOf = (extra = {}) => ({ id: 'uuid-ROA-11', key: 'ROA-11', title: 'Read the forecast', url: 'https://linear.app/x/ROA-11', text: '### 1. It works\n\nRead it.',
  labels: ['Feature', 'Maintainer'], updated_at: '2026-12-01T00:00:00Z', ...extra });
const livePick = { stage: 'write', replay: false, model_id: config.without_router.writer_model, control: 'http://control-api:8091', issue: { key: 'ROA-11' } };
const POLICY = 'a'.repeat(64);
// The hash of what decides in the control service, besides the policy: its code, its schemas and its dependencies.
const SERVICE = 'd'.repeat(64);
const DECIDES = POLICY + ':' + SERVICE;

// What the gate reads, as this file spells it out. The node must hash exactly this.
const expectedInput = (i = issueOf(), cfg = config) => {
  const g = cfg.gate;
  const one = (names) => { const hit = i.labels.filter((l) => names.includes(l)); return hit.length === 1 ? hit[0] : ''; };
  const kind = one(g.kinds);
  const requester = one(g.requesters);
  const m = cfg.models[g.classifier.model];
  const values = { kind: kind || 'none given', requester: requester || 'none given', issue_title: i.title, issue_text: i.text, marker: '' };
  return JSON.stringify({
    issue: { key: i.key, kind, requester, title: i.title, text: i.text },
    labels: i.labels.map(String).sort(),
    classifier: { model: g.classifier.model, api_model: m.api_model, upstream: m.upstream, api_version: g.classifier.api_version, max_tokens: g.classifier.max_output_tokens },
    system: cfg.prompts.gate_system,
    task: cfg.prompts.gate_task.replace(/\{\{(\w+)\}\}/g, (x, k) => (k in values ? String(values[k]) : x)),
  });
};
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const compose = (rows = [], { b = base, p = livePick, i = issueOf(), cfg = config } = {}) => run(code('Compose the gate'), {
  'Parse configuration': { ...b, config: cfg }, 'Pick one issue': p, 'Choose the issue': { issue: i }, 'Read the planned tests': rows.length > 0 ? rows : [{}],
}, {})[0].json;

// ---------------------------------------------------------------- 1. what is compared, and where it is kept

let c = compose();
const c2 = compose();
ok('B1: the hash is of the issue, its labels, the classifier, its settings and its instructions, as this file spells them out', c.input_sha === sha(expectedInput()), c.input_sha);
ok('B1: the random marker is left out, so two asks of the same issue give the same hash', c2.input_sha === c.input_sha && c2.request.messages[0].content !== c.request.messages[0].content);
const changed = {
  'the title': { i: issueOf({ title: 'Read the forecast twice' }) },
  'the description': { i: issueOf({ text: '### 1. It works\n\nRead it again.' }) },
  'a label that is neither kind nor requester': { i: issueOf({ labels: ['Feature', 'Maintainer', 'Urgent'] }) },
  'the kind': { i: issueOf({ labels: ['Bug', 'Maintainer'] }) },
  'the requester': { i: issueOf({ labels: ['Feature', 'User'] }) },
  'the issue': { i: issueOf({ key: 'ROA-12' }) },
  'the classifier': { cfg: { ...config, gate: { ...config.gate, classifier: { ...config.gate.classifier, model: Object.keys(config.models).find((k) => k !== config.gate.classifier.model) } } } },
  'the API version': { cfg: { ...config, gate: { ...config.gate, classifier: { ...config.gate.classifier, api_version: '2026-01-01' } } } },
  'the most it may write': { cfg: { ...config, gate: { ...config.gate, classifier: { ...config.gate.classifier, max_output_tokens: 1000 } } } },
  'its system prompt': { cfg: { ...config, prompts: { ...config.prompts, gate_system: config.prompts.gate_system + ' ' } } },
  'its task': { cfg: { ...config, prompts: { ...config.prompts, gate_task: config.prompts.gate_task + '\n' } } },
};
for (const [what, opts] of Object.entries(changed)) ok('B1: a change to ' + what + ' changes the hash', compose([], opts).input_sha !== c.input_sha);
ok('B1: the order of the labels does not', compose([], { i: issueOf({ labels: ['Maintainer', 'Feature'] }) }).input_sha === c.input_sha);

// The row of an execution that asked keeps the hash with the policy's.
const assessAsked = (combine, extra = {}) => run(code('Assess the gate'), { 'Parse configuration': base, 'Compose the gate': c,
  'Ask the classifier with the Anthropic key': { statusCode: 200, body: { usage: { input_tokens: 900, output_tokens: 40 } } }, ...extra }, combine)[0].json;
const allowed = { statusCode: 200, body: { outcome: 'allow', cause: null, rules: { outcome: 'allow', rules: ['allow-feature'] }, classifier: { outcome: 'allow', model_output: 'valid', concerns: [] }, reasons: [], policy_sha256: POLICY, service_sha256: SERVICE } };
let a = assessAsked(allowed);
ok('B1: an execution that asked keeps the hash of what it asked with the hash of the policy', a.ok === true && a.gate.hash === c.input_sha + ':' + DECIDES && a.gate.reused_from === null && a.gate.cost_usd > 0, JSON.stringify(a.gate));
ok('B1: a decision without a readable policy hash keeps none', assessAsked({ ...allowed, body: { ...allowed.body, policy_sha256: 'x' } }).gate.hash === '');
ok('B9: a decision without a readable hash of what decides in the control service keeps no hash', assessAsked({ ...allowed, body: { ...allowed.body, service_sha256: undefined } }).gate.hash === ''
  && assessAsked({ ...allowed, body: { ...allowed.body, service_sha256: 'D'.repeat(64) } }).gate.hash === '');
ok('B1: no decision keeps none', assessAsked({ statusCode: 502, body: {} }).gate.hash === '');
const recordOf = (gate) => run(code('Build the record'), { 'Parse configuration': base, 'Pick one issue': { ...livePick, issue: issueOf(), branch: 'issue/ROA-11-read-the-forecast', tests_tag: 'tests/ROA-11/v1', attempt: 1, attempts_max: 3, may_return: true, left_branches: [] },
  'Assess the budget': { ok: true, held: [] }, 'Assess the gate': gate, 'Prepare run': { ok: false, cause: 'workspace_failed', detail: 'status 502' } }, {}, { executionId: 950 })[0].json.row;
let row = recordOf(a);
ok('B1, B4: the row of an execution that asked holds the hash, and no row it reused', row.gate_hash === c.input_sha + ':' + DECIDES && row.gate_reused_from === null && row.gate_cost_usd > 0, JSON.stringify([row.gate_hash, row.gate_reused_from]));

// ---------------------------------------------------------------- which earlier answer may be reused

const asked = (extra = {}) => ({ id: 41, source: 'loop', stage: 'plan', outcome: 'planned', issue_key: 'ROA-11', gate_outcome: 'allow', gate_hash: c.input_sha + ':' + DECIDES,
  gate_reused_from: null, gate_classifier: 'allow', gate_cost_usd: 0.003, gate_input_tokens: 900, gate_output_tokens: 40, started_at: '2026-12-04T09:00:00.000Z', ...extra });
c = compose([asked()]);
ok('B1: an allow that an execution of the loop asked for, on the same question, may be reused', c.reuse_from === 41 && c.reuse_hash === c.input_sha + ':' + DECIDES, JSON.stringify([c.reuse_from, c.reuse_hash]));
ok('B1: so may one from an earlier attempt at writing', compose([asked({ stage: 'write', outcome: 'failed' })]).reuse_from === 41);
ok('B1: the latest of several is taken', compose([asked(), asked({ id: 52, started_at: '2026-12-04T10:00:00.000Z' }), asked({ id: 47, started_at: '2026-12-04T09:30:00.000Z' })]).reuse_from === 52);
const nothing = (label, rows, opts) => ok(label, compose(rows, opts).reuse_from === 0, String(compose(rows, opts).reuse_from));
nothing('B2: a hold for a person is never reused', [asked({ gate_outcome: 'person' })]);
nothing('B2: nor a refusal', [asked({ gate_outcome: 'refuse' })]);
nothing('B2: nor a gate that gave no answer', [asked({ gate_outcome: '' })]);
nothing('B4: nor an answer that was itself reused', [asked({ gate_reused_from: 12 })]);
nothing('B1: nor one asked about a different question', [asked({ gate_hash: 'b'.repeat(64) + ':' + DECIDES })]);
for (const hash of [null, '', 'x', c.input_sha, c.input_sha + ':', c.input_sha + ':' + 'A'.repeat(64) + ':' + SERVICE, c.input_sha + ':' + DECIDES + ' ', c.input_sha + ':' + 'a'.repeat(64), c.input_sha + ':' + DECIDES + ':', c.input_sha + ':' + DECIDES + ':' + SERVICE]) {
  // The last four: a hash from before the control service said what it decides with, and three that are not of the form.
  nothing('B1: nor one whose hash is missing or cannot be read: ' + JSON.stringify(hash), [asked({ gate_hash: hash })]);
}
nothing('B1: nor one about another issue', [asked({ issue_key: 'ROA-12' })]);
// A row that reused an answer has no word of the classifier and no cost. Should its gate_reused_from read back empty, it is
// still not a source, so the age limit always counts from an answer the classifier gave.
const reusedRowOf = (from) => asked({ id: 60, started_at: '2026-12-04T11:00:00.000Z', gate_reused_from: from, gate_classifier: '', gate_cost_usd: null, gate_input_tokens: null, gate_output_tokens: null });
for (const from of [null, '', 0, undefined, '41']) {
  nothing('B10: nor a row that reused an answer, with gate_reused_from read back as ' + JSON.stringify(from), [reusedRowOf(from)]);
}
ok('B10: the row that asked is taken in its place', compose([asked(), reusedRowOf('')]).reuse_from === 41);
nothing('B10: nor a row that does not show the classifier allowed', [asked({ gate_classifier: '' }), asked({ id: 61, gate_classifier: 'person' }), asked({ id: 62, gate_classifier: 'refuse' })]);
nothing('B10: nor one without the classifier\'s tokens or cost', [asked({ gate_cost_usd: null, gate_input_tokens: null, gate_output_tokens: null }), asked({ id: 63, gate_cost_usd: 0, gate_input_tokens: 0, gate_output_tokens: 0 })]);
ok('B10: the runbook says a source shows that the classifier answered', RUNBOOK.includes('with `gate_classifier` at `allow` and the classifier\'s tokens or `gate_cost_usd` above 0'));
ok('B10: tokens without a cost, or a cost without tokens, show an answer', compose([asked({ gate_cost_usd: null })]).reuse_from === 41 && compose([asked({ gate_input_tokens: null, gate_output_tokens: null })]).reuse_from === 41);
nothing('B6: nor one of a replay, a probe or a weekly check', [asked({ source: 'replay' }), asked({ source: 'probe' }), asked({ source: 'safety' })]);
nothing('B6: nor one of a replay of the gate', [asked({ stage: 'gate' })]);
nothing('B1: nor a row without a number', [asked({ id: undefined }), asked({ id: 'x' })]);
ok('B5: one asked 71 hours ago may be reused', compose([asked({ started_at: '2026-12-01T13:00:00.000Z' })]).reuse_from === 41);
nothing('B5: one asked more than reuse_hours ago may not', [asked({ started_at: '2026-12-01T11:59:59.000Z' })]);
nothing('B5: nor one whose time is later than now, or cannot be read', [asked({ started_at: '2026-12-04T12:00:01.000Z' }), asked({ started_at: 'yesterday' }), asked({ started_at: null })]);
nothing('B5: with reuse_hours at 0 nothing is reused', [asked()], { cfg: { ...config, gate: { ...config.gate, reuse_hours: 0 } } });
nothing('B5: nor with a stored configuration that has no reuse_hours', [asked()], { cfg: { ...config, gate: { ...config.gate, reuse_hours: undefined } } });
const replayOf = (stage) => ({ ...base, replay: { issue_key: 'ROA-11', model: config.gate.classifier.model, stage, effort: '', cost_cap_usd: 0, set: false, expect: '' } });
nothing('B6: a replay of a writer always asks', [asked()], { b: replayOf('write'), p: { ...livePick, replay: true } });
nothing('B6: so does a replay of the gate', [asked()], { b: replayOf('gate'), p: { ...livePick, stage: 'gate', replay: true, model_id: config.gate.classifier.model } });

// ---------------------------------------------------------------- 3. the written rules are applied again

const weigh = (rules, composed = c) => run(code('Weigh the earlier answer'), { 'Compose the gate': composed }, rules)[0].json;
const rulesAllow = { statusCode: 200, body: { outcome: 'allow', rules: ['allow-feature'], reasons: [], decided_by: 'rules', policy_sha256: POLICY, service_sha256: SERVICE } };
let w = weigh(rulesAllow);
ok('B3: when the rules allow the issue again under the same policy, the earlier answer is taken', w.reuse === true && w.gate_hash === c.input_sha + ':' + DECIDES && w.rules === 'allow-feature' && w.reuse_from === 41, JSON.stringify(w));
ok('B3: and what goes on to the classifier is what Compose the gate made', w.url === c.url && JSON.stringify(w.request) === JSON.stringify(c.request) && w.provider === c.provider);
ok('B3: rules that now hold the issue for a person send it to the whole gate', weigh({ statusCode: 200, body: { ...rulesAllow.body, outcome: 'person', rules: ['person-new-dependency'] } }).reuse === false);
ok('B3: so do rules that refuse it', weigh({ statusCode: 200, body: { ...rulesAllow.body, outcome: 'refuse' } }).reuse === false);
ok('B1: so does a policy that changed since', weigh({ statusCode: 200, body: { ...rulesAllow.body, policy_sha256: 'b'.repeat(64) } }).reuse === false);
ok('B9: and so does a control service that decides with other code or schemas, as a new image would', weigh({ statusCode: 200, body: { ...rulesAllow.body, service_sha256: 'e'.repeat(64) } }).reuse === false);
ok('B9: or one that does not say what it decides with', weigh({ statusCode: 200, body: { ...rulesAllow.body, service_sha256: undefined } }).reuse === false
  && weigh({ statusCode: 200, body: { ...rulesAllow.body, service_sha256: '' } }).reuse === false);
ok('B9: the field the workflow reads is the one the control service answers with, on both routes', code('Weigh the earlier answer').includes('b.service_sha256') && code('Assess the gate').includes('v.service_sha256')
  && /const service = \{ service_sha256: deps\.serviceSha256 \}/.test(CONTROL_SERVER) && CONTROL_SERVER.includes('return decide({ ...evaluateGate(policy, parseIssue(await body())), ...service });')
  && /\.\.\.combineGate\([^)]*\), \.\.\.service \}/.test(CONTROL_SERVER));
const reuseSection = RUNBOOK.slice(RUNBOOK.indexOf('## The gate reused an earlier answer'), RUNBOOK.indexOf('## An attempt did not pass'));
ok('B9: the runbook says the hash covers what else decides in the control service', reuseSection.includes('`service_sha256`') && reuseSection.includes('three hashes joined by colons'));
ok('B1: and an answer without a policy hash, or none at all', weigh({ statusCode: 200, body: { ...rulesAllow.body, policy_sha256: undefined } }).reuse === false
  && weigh({ statusCode: 500, body: { error: 'x' } }).reuse === false && weigh({ error: 'no answer' }).reuse === false);
ok('B3: the rules are asked of the control service alone, with the issue as the whole gate gets it, and with no credential', (() => {
  const n = graphOf(F).node('Check the rules');
  return n !== undefined && n.parameters.url === '={{ $("Pick one issue").first().json.control }}/gate/rules' && n.parameters.jsonBody === '={{ JSON.stringify($json.issue) }}'
    && !JSON.stringify(n).includes('authentication') && n.onError === 'continueRegularOutput'
    // A source never names a credential, so whether the node has none is read from the export.
    && JSON.parse(readFileSync(new URL('../issue-to-pull-request.json', import.meta.url), 'utf8')).nodes.find((e) => e.name === 'Check the rules').credentials === undefined;
})());

// ---------------------------------------------------------------- 4. the row that reuses

const reusedGate = run(code('Assess the gate'), { 'Parse configuration': base, 'Compose the gate': c, 'Weigh the earlier answer': w }, w)[0].json;
ok('B4: a reused answer is an allow with no cost, no tokens and no word of the classifier, and names the row that asked', reusedGate.ok === true && reusedGate.retry === false
  && reusedGate.gate.outcome === 'allow' && reusedGate.gate.cost_usd === null && reusedGate.gate.input_tokens === null && reusedGate.gate.classifier === '' && reusedGate.gate.reused_from === 41
  && reusedGate.gate.hash === c.input_sha + ':' + DECIDES && reusedGate.gate.rules === 'allow-feature' && reusedGate.gate.policy === POLICY.slice(0, 12), JSON.stringify(reusedGate));
row = recordOf(reusedGate);
ok('B4: its row says which row asked, and carries no gate cost', row.gate_reused_from === 41 && row.gate_cost_usd === null && row.gate_input_tokens === null && row.gate_outcome === 'allow'
  && row.gate_hash === c.input_sha + ':' + DECIDES, JSON.stringify([row.gate_reused_from, row.gate_cost_usd]));
const notTaken = run(code('Assess the gate'), { 'Parse configuration': base, 'Compose the gate': c, 'Weigh the earlier answer': { ...w, reuse: false },
  'Ask the classifier with the Anthropic key': { statusCode: 200, body: { usage: { input_tokens: 900, output_tokens: 40 } } } }, allowed)[0].json;
ok('B4: an answer weighed and not taken is asked for, and its row is one that asked', notTaken.gate.reused_from === null && notTaken.gate.cost_usd > 0 && notTaken.gate.hash === c.input_sha + ':' + DECIDES);
const gateHold = { ref: 'e950-x-anthropic', provider: 'anthropic', usd: 0.05, model: 'm', issue_key: 'ROA-11', source: 'loop', parts: [{ what: 'gate', usd: 0.05 }] };
const settled = run(code('Close the budget'), { 'Assess the budget': { ok: true, held: [gateHold] }, 'Build the record': { row } }, {})[0].json;
ok('B4: the gate\'s hold is settled at nothing when the answer was reused', settled.usd === 0, JSON.stringify(settled));

// ---------------------------------------------------------------- the wiring, the weekly checks and the runbook

// A hold a person may have released (D-079) is weighed on the same path, after the reuse, and goes to the classifier unless
// the release is taken. gate-release.test.mjs has its cases.
const gateWiring = missingEdges(F, [['Compose the gate', 0, 'Reuse possible?'], ['Reuse possible?', 0, 'Check the rules'], ['Check the rules', 0, 'Weigh the earlier answer'],
  ['Weigh the earlier answer', 0, 'Reuse the answer?'], ['Reuse the answer?', 0, 'Assess the gate'], ['Reuse the answer?', 1, 'Release possible?'], ['Release possible?', 0, 'Read the release'],
  ['Read the release', 0, 'Weigh the release'], ['Weigh the release', 0, 'Take the release?'], ['Take the release?', 0, 'Assess the gate'], ['Take the release?', 1, 'Anthropic classifier?'],
  ['Release possible?', 1, 'Anthropic classifier?'], ['Reuse possible?', 1, 'Anthropic classifier?']]);
ok('B3: a possible reuse asks the rules, weighs the earlier answer and goes to the classifier unless it or a release is taken', gateWiring === ''
  && JSON.stringify(sources(F, 'Check the rules')) === JSON.stringify([['Reuse possible?', 0]]), gateWiring);
ok('B1: a reuse is possible only with a row to reuse or a hold to release, and taken only when weighed so', conditionText(F, 'Reuse possible?') === '$json.reuse_from > 0 || $json.release_from > 0'
  && conditionText(F, 'Reuse the answer?') === '$json.reuse === true');
ok('B6: the weekly checks know nothing of reuse and ask every time', !/reuse|gate_hash/.test(WEEKLY));
const section = RUNBOOK.slice(RUNBOOK.indexOf('## The gate reused an earlier answer'));
ok('the runbook says what is compared, how long an answer lasts and how a reused row reads', section.length > 200 && section.includes('`gate_hash`') && section.includes('`gate_reused_from`')
  && section.includes('`gate.reuse_hours`') && section.includes('`/gate/rules`'));

// ---- what service_sha256 covers, said as it is
{
  const HASH_SRC = readFileSync(new URL('../../services/control/src/service-hash.ts', import.meta.url), 'utf8');
  const CONTROL_README = readFileSync(new URL('../../services/control/README.md', import.meta.url), 'utf8');
  const weighCode = code('Weigh the earlier answer');
  const weighNote = weighCode.slice(weighCode.indexOf('// The hash of what else decides in the control service'), weighCode.indexOf("const service = b && typeof b.service_sha256"));
  const readme = CONTROL_README.slice(CONTROL_README.indexOf('`service_sha256` is a SHA-256'), CONTROL_README.indexOf('A service that cannot compute it does not start.'));
  const hashHead = HASH_SRC.slice(0, HASH_SRC.indexOf('import '));
  const gateRunbook = RUNBOOK.slice(RUNBOOK.indexOf('`service_sha256` is the control service'), RUNBOOK.indexOf('A rebuild from the same files gives the same.'));
  ok('the hash reads neither the installed packages nor a lockfile, and its source names neither', !/package-lock|node_modules/.test(HASH_SRC));
  ok('the first sentence of what Weigh the earlier answer says the hash covers is whole', /^\/\/ The hash of what else decides in the control service: [^.]*\.(\s|$)/.test(weighNote) && !/^[^.]*package\./.test(weighNote), weighNote.slice(0, 200));
  for (const [where, text] of [['Weigh the earlier answer', weighNote], ['the control README', readme], ['service-hash.ts', hashHead], ['the runbook', gateRunbook]]) {
    ok(where + ' says what the hash does not cover: the installed packages and what the pinned packages depend on, pinned only by the root lockfile', text.length > 0
      && /installed packages/.test(text) && /package-lock\.json|root lockfile/.test(text) && /depend on/.test(text) && !/its code, its schemas and its dependencies/.test(text)
      && !/which pins its dependencies/.test(text), text.slice(0, 300));
  }
}

end();
