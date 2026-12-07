// What the nodes after the check of the agreed tests read from the item before them (D-099). "Check the tests" and
// "Assess the tests" stand between the plan's check and the tag, and between "Prepare run" and the start of a writer
// whose default branch moved. A node there that reads $json gets what "Assess the tests" gave, and no longer what the
// node before the check gave. Execution 2859 of 7 December 2026 tagged nothing because "Tag the tests" read the body of
// the tag from $json, which the check had replaced.
import { readFileSync } from 'node:fs';
import { cases as counter, codeNodes, graphOf, paramsOf, run, sources } from './lib.mjs';

const FILE = 'issue-to-pull-request.js';
const code = codeNodes(FILE);
const { ok, end } = counter();
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const TAG = 'tests/ROA-11/v1';

// An n8n expression with the outputs of the nodes that ran, by name, and the item before the node as $json. An
// expression that is one {{ }} gives its value as it is, and one with text around it gives a string.
const evaluate = (text, ran, json) => {
  const $ = (name) => {
    if (!(name in ran)) throw new Error('not run: ' + name);
    return { first: () => ({ json: ran[name] }), last: () => ({ json: ran[name] }) };
  };
  const one = (body) => new Function('$', '$json', 'return (' + body + ');')($, json);
  const whole = /^=\{\{([\s\S]*)\}\}$/.exec(text);
  if (whole && !whole[1].includes('}}')) return one(whole[1]);
  return text.replace(/^=/, '').replace(/\{\{([\s\S]*?)\}\}/g, (m, body) => String(one(body)));
};
const tryEvaluate = (text, ran, json) => {
  try { return evaluate(text, ran, json); } catch (e) { return 'threw: ' + e.message; }
};

const fit = { base_sha: A, head_sha: B, duration_ms: 1000, fit: true, reasons: [], tests: 3, kinds: { passed: 0, assertion: 3 }, outside_broken: 0, refused: [], unclassified: [] };

// ---------------------------------------------------------------- the plan: the tag after the check

const planPick = { stage: 'plan', issue: { key: 'ROA-11' }, runner: 'http://runner-api:8090', tag_next: TAG };
const planPrep = { ok: true, workspace_id: 'w-plan', provider: 'anthropic', start_body: { prompt: 'plan' } };
const assessRun = { ok: true, head_sha: B, final_message: '{}' };
// The plan's check made with its real code, on a plan that names no test, so that nothing is missing.
const planChecked = run(code('Check the plan'), { 'Pick one issue': planPick, 'Assess run': assessRun,
  'Validate the plan': { statusCode: 200, body: { valid: true, value: { criteria: [] } } } }, { statusCode: 200, body: { diff: '', head: B } })[0].json;
ok('the plan\'s check holds and makes the body of the tag', planChecked.ok === true && planChecked.tag_body.tag === TAG && planChecked.tag_body.expect_sha === B, JSON.stringify(planChecked));
const planTests = run(code('Assess the tests'), { 'Pick one issue': planPick, 'Prepare run': planPrep }, { statusCode: 200, body: fit })[0].json;
ok('the check of a plan\'s tests lets the tag go on', planTests.ok === true && planTests.plan === true, JSON.stringify(planTests));

ok('the tag is reached only from a plan whose tests are fit', JSON.stringify(sources(FILE, 'Tag the tests')) === '[["Tests for a plan?",0]]', JSON.stringify(sources(FILE, 'Tag the tests')));
const tagParams = paramsOf(FILE, 'Tag the tests');
const planRan = { 'Pick one issue': planPick, 'Prepare run': planPrep, 'Assess run': assessRun, 'Check the plan': planChecked, 'Assess the tests': planTests };
const tagBody = tryEvaluate(tagParams.jsonBody, planRan, planTests);
ok('the body of the tag, with the check of the tests as the item before, is the one the plan\'s check made',
  typeof tagBody === 'string' && tagBody === JSON.stringify({ tag: TAG, expect_sha: B }), String(tagBody));
ok('and the address of the tag is the plan\'s workspace', tryEvaluate(tagParams.url, planRan, planTests) === 'http://runner-api:8090/workspaces/w-plan/tag');

// ---------------------------------------------------------------- a writer: the start after a recheck

const writePick = { stage: 'write', issue: { key: 'ROA-11' }, runner: 'http://runner-api:8090' };
for (const provider of ['anthropic', 'fireworks']) {
  const prep = { ok: true, workspace_id: 'w-' + provider, provider, start_body: { prompt: 'write it', reservation_ref: 'res-1' }, merge: { outcome: 'merged' } };
  const ran = { 'Pick one issue': writePick, 'Prepare run': prep };
  const assessed = run(code('Assess the tests'), ran, { statusCode: 200, body: fit })[0].json;
  ran['Assess the tests'] = assessed;
  ok(provider + ': the recheck of a writer\'s tests lets the writer go on', assessed.ok === true && assessed.plan === false, JSON.stringify(assessed));
  ok(provider + ': the writer is reached from the recheck', JSON.stringify(sources(FILE, 'Anthropic model?')).includes('["Tests for a plan?",1]'));
  const cond = paramsOf(FILE, 'Anthropic model?').conditions.conditions[0];
  const wantsAnthropic = tryEvaluate(cond.leftValue, ran, assessed) === cond.rightValue;
  // The left value itself is the provider, so a read that finds nothing fails for Fireworks too, and not only for Anthropic.
  ok(provider + ': "Anthropic model?" reads the provider "Prepare run" chose', tryEvaluate(cond.leftValue, ran, assessed) === provider
    && wantsAnthropic === (provider === 'anthropic'), String(tryEvaluate(cond.leftValue, ran, assessed)));
  const start = paramsOf(FILE, provider === 'anthropic' ? 'Start writer with the Anthropic key' : 'Start writer with the Fireworks key');
  ok(provider + ': the writer starts on the workspace "Prepare run" made', tryEvaluate(start.url, ran, assessed) === 'http://runner-api:8090/workspaces/w-' + provider + '/agent-runs', String(tryEvaluate(start.url, ran, assessed)));
  ok(provider + ': with the body of the run "Prepare run" built', tryEvaluate(start.jsonBody, ran, assessed) === JSON.stringify(prep.start_body), String(tryEvaluate(start.jsonBody, ran, assessed)));
}

// ---------------------------------------------------------------- every $json read after the check

// From "Assess the tests" the item passes unchanged through IF nodes. Each node it reaches that way, IF or not, may read
// of $json only what "Assess the tests" gives for the stage that leads there. "Tests for a plan?" sends a plan by its
// first output and a writer by its second.
const g = graphOf(FILE);
const given = {
  plan: planTests,
  write: run(code('Assess the tests'), { 'Pick one issue': writePick, 'Prepare run': { ok: true, workspace_id: 'w', provider: 'anthropic', start_body: {} } }, { statusCode: 200, body: fit })[0].json,
};
// What a node reads of the item before it: $json.x, $json["x"] and $json['x'] by the name, and the same through
// $input.first(), $input.last(), $input.item or $input.all()[n]. A read whose name cannot be known, such as $json[k], the
// whole of $json, or any other use of $input, is given as it is written, which no output holds, so it fails.
const strings = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : []);
const ITEM = /\$input\s*\.\s*(?:(?:first|last)\s*\(\s*\)|item|all\s*\(\s*\)\s*\[\s*\d+\s*\])\s*\.\s*json\b/g;
const readsOf = (text) => {
  const names = [];
  const t = text.replace(ITEM, '$json');
  for (const m of t.matchAll(/\$input\b(?:\s*\.\s*[A-Za-z_$][\w$]*)?/g)) names.push(m[0]);
  for (const m of t.matchAll(/\$json\b(\s*\.\s*([A-Za-z_$][\w$]*)|\s*\[\s*(?:"([^"\\]*)"|'([^'\\]*)')\s*\]|\s*\[[^\]]*\]|)/g)) {
    names.push(m[2] || m[3] || m[4] || (m[1] ? '$json' + m[1].replace(/\s+/g, '') : '$json'));
  }
  return names;
};
const reads = (node) => [...new Set(strings(node.parameters).flatMap(readsOf))];
// The walk's reading of reads, on texts that hold each form.
const seen = (text) => JSON.stringify(readsOf(text));
ok('a read by a dot, by a quoted name in brackets and through $input is found by its name',
  seen('={{ $json.a + $json["b"] + $json[\'c\'] + $input.first().json.d + $input.item.json["e"] + $input.all()[0].json.f }}') === JSON.stringify(['a', 'b', 'c', 'd', 'e', 'f']), seen('={{ $json.a + $json["b"] + $json[\'c\'] + $input.first().json.d + $input.item.json["e"] + $input.all()[0].json.f }}'));
ok('a read whose name cannot be known is kept as written, so that no output holds it',
  seen('={{ $json[k] }}') === JSON.stringify(['$json[k]']) && seen('={{ JSON.stringify($json) }}') === JSON.stringify(['$json'])
  && seen('const xs = $input.all().map((i) => i.json);') === JSON.stringify(['$input.all']), [seen('={{ $json[k] }}'), seen('={{ JSON.stringify($json) }}'), seen('const xs = $input.all().map((i) => i.json);')].join(' '));
const reached = [];
const walk = (from, stage, seen) => {
  const c = g.connections[from];
  if (!c) return;
  c.main.forEach((list, output) => {
    if (from === 'Tests for a plan?' && output !== (stage === 'plan' ? 0 : 1)) return;
    for (const t of list || []) {
      const key = t.node + ' ' + stage;
      if (seen.has(key)) continue;
      seen.add(key);
      const node = g.node(t.node);
      reached.push([t.node, stage]);
      // Only an IF node hands its item on as it came.
      if (node.type === 'n8n-nodes-base.if') walk(t.node, stage, seen);
    }
  });
};
for (const stage of ['plan', 'write']) walk('Assess the tests', stage, new Set());
const names = reached.map(([n, s]) => n + ' (' + s + ')');
ok('the walk reaches the tag, the writer\'s start and the record', ['Tag the tests (plan)', 'Start writer with the Anthropic key (write)', 'Start writer with the Fireworks key (write)', 'Build the record (plan)', 'Build the record (write)']
  .every((n) => names.includes(n)), names.join(', '));
for (const [name, stage] of reached) {
  const missing = reads(g.node(name)).filter((k) => !(k in given[stage]));
  ok(name + ' (' + stage + ') reads of $json only what "Assess the tests" gives', missing.length === 0, missing.join(', '));
}

// ---------------------------------------------------------------- a review handed over

// An execution that takes the review over did not run the check of the tests, and its row keeps what the check found in
// the execution that handed the review over (D-092, D-099).
const config = JSON.parse(readFileSync(new URL('../../config/generated/loop-config.json', import.meta.url), 'utf8'));
const base = { config, config_sha: 'c'.repeat(64), started_at: '2026-12-07T06:00:00.000Z', replay: null };
const kinds = { passed: 0, assertion: 3, missing_module: 0, undefined_step: 0, ambiguous_step: 0, load: 0, skipped: 0, unclassified: 1 };
const handPick = { stage: 'write', issue: { key: 'ROA-11' }, runner: 'http://runner-api:8090', run_body: { prompt: 'secret task', system_prompt: 's' } };
const handPrep = { ok: true, cause: '', detail: '', workspace_id: 'w-hand', provider: 'anthropic', start_body: { prompt: 'the writer task', reservation_ref: 'res-9' }, base_sha: A,
  merge: { outcome: 'merged', default_sha: 'd'.repeat(40), head_sha: 'e'.repeat(40), conflicts: [], appended: [] }, merge_paths: [], review_base: 'e'.repeat(40),
  verify_body: { command: ['npm', 'run', 'check'], timeout_s: 900 }, notes_left_out: ['note-1: the scan gave no answer'] };
const handTests = run(code('Assess the tests'), { 'Pick one issue': handPick, 'Prepare run': handPrep }, { statusCode: 200, body: { ...fit, kinds,
  unclassified: [{ file: 'test/x.test.mts', name: 'named test', kind: 'unclassified' }] } })[0].json;
const handover = run(code('Hand over the review'), { 'Pick one issue': handPick, 'Prepare run': handPrep, 'Assess the tests': handTests,
  'Choose the issue': { issue: { key: 'ROA-11', title: 't', text: 'x', labels: ['Feature'] } } }, {})[0].json.handover;
ok('the handover keeps the check of the tests', !!handover['Assess the tests'] && handover['Assess the tests'].ok === true
  && handover['Assess the tests'].tests_before.kinds.assertion === 3, JSON.stringify(handover['Assess the tests']));
ok('without the writer\'s task or the names of tests', !JSON.stringify(handover['Assess the tests'] || {}).includes('the writer task')
  && !JSON.stringify(handover['Assess the tests'] || {}).includes('named test'));
// The workspace is handed over with what the execution that takes the review over reads of it, and nothing of the writer's
// start: neither the body of the run, which holds the writer's task, nor the provider.
const keptPrep = handover['Prepare run'] || {};
ok('the handover keeps of the workspace what the takeover reads', JSON.stringify(Object.keys(keptPrep).sort()) === JSON.stringify(['base_sha', 'cause', 'detail', 'merge', 'merge_paths', 'ok', 'review_base', 'workspace_id'])
  && keptPrep.workspace_id === 'w-hand' && keptPrep.review_base === handPrep.review_base && keptPrep.base_sha === A && JSON.stringify(keptPrep.merge) === JSON.stringify(handPrep.merge), JSON.stringify(keptPrep));
ok('and holds neither start_body nor provider', !('start_body' in keptPrep) && !('provider' in keptPrep) && !JSON.stringify(handover).includes('the writer task')
  && !JSON.stringify(handover).includes('res-9'), JSON.stringify(keptPrep));
// What the takeover reads of the workspace it is handed: Pick one issue the workspace and the base of the review.
const takePick = run(code('Pick one issue'), { 'Parse configuration': base, 'Choose the issue': { issue: { key: 'ROA-11', title: 't', text: 'x', labels: ['Feature'] }, pull_request: null, resume: true },
  'Read the planned tests': [{ id: 5, source: 'loop', stage: 'write', issue_key: 'ROA-11', outcome: 'review_due', execution_id: '77', started_at: '2026-12-07T05:00:00.000Z',
    handover: JSON.stringify({ ...handover, 'Pick one issue': { ...handover['Pick one issue'], replay: false } }), workflow_sha: '', config_sha: '' }] },
  { statusCode: 200, body: [{ ref: 'refs/tags/' + TAG, object: { sha: B, type: 'commit' } }] })[0].json;
ok('the execution that takes the review over reads the workspace and the base of the review from the trimmed handover', takePick.takeover.workspace_id === 'w-hand'
  && takePick.takeover.review_base === handPrep.review_base, JSON.stringify(takePick.takeover && [takePick.takeover.workspace_id, takePick.takeover.review_base]));
const harness = '{"skills":null}';
const takenRecord = run(code('Build the record'), { 'Parse configuration': base, 'Assess the budget': { ok: true, held: [] }, 'Assess the gate': { ok: true, gate: { outcome: 'allow' } },
  'Pick one issue': { ...handPick, tests_tag: TAG, takeover: { execution_id: '77', row_id: 5, handover: { ...handover, 'Assess run': { ok: true, cause: '', head_sha: B, summary: '', final_message: '', metrics: {}, findings: '{}', harness } } } } },
  {}, { executionId: 951 })[0].json;
let takenHarness = {};
try { takenHarness = JSON.parse(takenRecord.row.harness); } catch (e) { takenHarness = {}; }
ok('and its row keeps the workspace and the start the trimmed handover gave', takenRecord.row.workspace_id === 'w-hand' && takenRecord.row.base_sha === A, JSON.stringify([takenRecord.row.workspace_id, takenRecord.row.base_sha]));
ok('the row of the execution that took the review over keeps tests_before', !!takenHarness.tests_before && takenHarness.tests_before.kinds.assertion === 3
  && takenHarness.tests_before.head_sha === B && takenHarness.skills === null, String(takenRecord.row && takenRecord.row.harness));

end();
