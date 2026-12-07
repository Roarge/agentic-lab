// What the nodes after the check of the agreed tests read from the item before them (D-099). "Check the tests" and
// "Assess the tests" stand between the plan's check and the tag, and between "Prepare run" and the start of a writer
// whose default branch moved. A node there that reads $json gets what "Assess the tests" gave, and no longer what the
// node before the check gave. Execution 2859 of 7 December 2026 tagged nothing because "Tag the tests" read the body of
// the tag from $json, which the check had replaced.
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
  ok(provider + ': "Anthropic model?" reads the provider "Prepare run" chose', wantsAnthropic === (provider === 'anthropic'), String(tryEvaluate(cond.leftValue, ran, assessed)));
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
const reads = (node) => [...new Set([...JSON.stringify(node.parameters).matchAll(/\$json\.([A-Za-z_]\w*)/g)].map((m) => m[1]))];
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

end();
