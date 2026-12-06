// The wiring at the points where a run is let on or stopped, held by the tests and not only by the comparison of the
// export with its source (D-096). A review of the built graphs planted changes in the source of "Issue to pull request"
// and found that six of them failed only that comparison: a way round "Scan texts", and the outputs of "CI of an update?",
// "Go on?", "Pushed?" and "Plan valid?" and of the two IF nodes that choose a provider's key, each swapped. A change
// made in the source and in n8n together passes the comparison, so each of these is held here: every output of each
// node leads to exactly the nodes named, each guarded node is reached from nowhere else, and the condition that
// decides is the one named.
//
// The second part holds what the builder does with the three shapes no export of this repository has, fan-out from
// one output, a merge input other than the first and an error output, against the form n8n stored them in on
// 6 December 2026 (fixtures/connection-shapes.json, read through n8n's MCP server from a workflow made for it).
import { readFileSync } from 'node:fs';
import { cases as counter, graphOf, paramsOf, targets, sources, conditionOf } from './lib.mjs';
import { buildSource } from '../build/graph.mjs';
import { compare } from '../../scripts/check-workflows.mjs';

const { ok, end } = counter();
const F = 'issue-to-pull-request.js';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shown = (v) => JSON.stringify(v);

// Each output of a node leads to exactly these nodes, in this order. An IF node's true output is 0, its false 1.
const outputs = (name, ...expected) => {
  const c = graphOf(F).connections[name];
  const got = c ? c.main.map((list) => list.map((t) => t.node)) : [];
  ok(`${name}: its outputs lead to ${shown(expected)}`, same(got, expected), shown(got));
};
// The node is reached from these outputs only.
const reachedFrom = (name, ...expected) => {
  const got = sources(F, name);
  const key = (list) => list.map((x) => JSON.stringify(x)).sort();
  ok(`${name}: reached only from ${shown(expected)}`, same(key(got), key(expected)), shown(got));
};
const decides = (name, expression, operation, right) => {
  const c = paramsOf(F, name).conditions;
  const one = c && c.conditions && c.conditions.length === 1 ? c.conditions[0] : null;
  ok(`${name}: decides on ${expression}`, conditionOf(F, name) === expression && one && one.operator.operation === operation
    && (right === undefined || one.rightValue === right) && c.combinator === 'and', shown(c));
};

// ------------------------------------------------------------------ the scan of a written change (M5)

// A written change is verified, its output read, its texts scanned for names and addresses, and only then assessed.
// The scan cannot be gone round: "Assess checks" is reached from "Scan texts" alone, and nothing else leaves the
// output that leads to the scan.
outputs('Verify change', ['Read the check output']);
outputs('Read the check output', ['Scan texts']);
outputs('Scan texts', ['Assess checks']);
reachedFrom('Read the check output', ['Verify change', 0]);
reachedFrom('Scan texts', ['Read the check output', 0]);
reachedFrom('Assess checks', ['Scan texts', 0]);
outputs('Assess checks', ['Checks passed?']);

// ------------------------------------------------------------------ CI of an update (M6)

// Once CI has finished, an update ends with what CI said in its record, and a written change goes to its review.
decides('CI of an update?', '$("Pick one issue").first().json.stage', 'equals', 'update');
outputs('CI of an update?', ['Build the record'], ['Get the change for review']);
reachedFrom('CI of an update?', ['CI finished?', 0]);

// ------------------------------------------------------------------ the gate's answer (M7)

// Only an allowed issue goes on, and never in a run that asks the gate alone or with no criteria.
decides('Go on?', '$json.ok === true && $("Pick one issue").first().json.stage !== "gate" && $("Pick one issue").first().json.no_criteria !== true', 'true');
outputs('Go on?', ['Live run?'], ['Build the record']);
reachedFrom('Go on?', ['Gate away in a live run?', 1]);

// ------------------------------------------------------------------ the push of a written change (M8)

// CI is waited for only when the push went through. A push that failed ends the run.
decides('Pushed?', '$json.ok', 'true');
outputs('Pushed?', ['Wait for CI'], ['Build the record']);
reachedFrom('Pushed?', ['Check push', 0]);
reachedFrom('Wait for CI', ['Pushed?', 0], ['CI finished?', 1], ['Update pushed?', 0]);

// ------------------------------------------------------------------ the planner's plan (M9)

// The agreed tests are tagged only for a plan that passed its check.
decides('Plan valid?', '$json.ok', 'true');
outputs('Plan valid?', ['Tag the tests'], ['Build the record']);
reachedFrom('Plan valid?', ['Check the plan', 0]);
reachedFrom('Tag the tests', ['Plan valid?', 0]);

// ------------------------------------------------------------------ the provider's key (M10)

// The classifier and the writer are each asked with the key of the provider the model belongs to: the Anthropic key on
// the true output, the Fireworks key on the false one, and each request node with its own credential.
for (const [choice, anthropic, fireworks, next] of [
  ['Anthropic classifier?', 'Ask the classifier with the Anthropic key', 'Ask the classifier with the Fireworks key', 'Combine the gate'],
  ['Anthropic model?', 'Start writer with the Anthropic key', 'Start writer with the Fireworks key', 'Note the run'],
]) {
  decides(choice, '$json.provider', 'equals', 'anthropic');
  outputs(choice, [anthropic], [fireworks]);
  reachedFrom(anthropic, [choice, 0]);
  reachedFrom(fireworks, [choice, 1]);
  const a = graphOf(F).node(anthropic);
  const f = graphOf(F).node(fireworks);
  ok(`${anthropic}: sends the Anthropic key`, same(a.credentials, { anthropicApi: { name: 'Anthropic account' } })
    && a.parameters.authentication === 'predefinedCredentialType' && a.parameters.nodeCredentialType === 'anthropicApi', shown(a.credentials));
  ok(`${fireworks}: sends the Fireworks key`, same(f.credentials, { httpBearerAuth: { name: 'Bearer Auth account' } })
    && f.parameters.authentication === 'genericCredentialType' && f.parameters.genericAuthType === 'httpBearerAuth', shown(f.credentials));
  ok(`${choice}: both keys lead on to ${next}`, same(targets(F, anthropic), [next]) && same(targets(F, fireworks), [next]));
}

// ------------------------------------------------------------------ fan-out, merge inputs and error outputs

const STORED = JSON.parse(readFileSync(new URL('./fixtures/connection-shapes.json', import.meta.url), 'utf8'));
const HEAD = "import { workflow, node, trigger } from '@n8n/workflow-sdk';\n"
  + "const s = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'S', position: [0, 0] } });\n"
  + "const a = node({ type: 'n8n-nodes-base.noOp', version: 1, config: { name: 'A', position: [224, 0] } });\n"
  + "const b = node({ type: 'n8n-nodes-base.noOp', version: 1, config: { name: 'B', position: [224, 192] } });\n"
  + "const m = node({ type: 'n8n-nodes-base.merge', version: 3.2, config: { name: 'M', position: [448, 96], parameters: { mode: 'append' } } });\n"
  + "const c = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'C', position: [672, 96], onError: 'continueErrorOutput', parameters: { jsCode: 'return $input.all();' } } });\n"
  + "const d = node({ type: 'n8n-nodes-base.noOp', version: 1, config: { name: 'D', position: [896, 0] } });\n"
  + "const e = node({ type: 'n8n-nodes-base.noOp', version: 1, config: { name: 'E', position: [896, 192] } });\n";
const build = (wiring) => buildSource(HEAD + wiring, 'shapes.js');
const takes = (f) => { try { f(); return ''; } catch (error) { return error.message; } };

// The same shapes as far as the builder can write them: S fans out to A and B, both reach the merge on its first input,
// and C goes on to D. E is reached from the merge as well, so that the builder takes it into the graph.
const near = build("export default workflow('shapes', 'Connection shapes').add(s).to(a).to(m).to(c).to(d).add(s).to(b).to(m).add(m).to(e);");
const problems = compare('shapes.js', near, 'connection-shapes.json', STORED);
const about = (part) => problems.filter((p) => p.includes(part));

// Fan-out: n8n stores one output that leads to two nodes as one list, in the order they were connected, which is the
// form the builder writes.
const edges = (c) => c.main.map((list) => list.map((t) => [t.node, t.type, t.index]));
ok('fan-out from one output is built as n8n stores it', same(edges(near.connections.S), edges(STORED.connections.S)) && about("'S' main").length === 0, shown(near.connections.S));
// Every node, with its onError setting, is built as n8n stores it. Only the wiring below differs.
ok('the nodes of the shapes are built as n8n stores them', problems.every((p) => / output \d+ leads to /.test(p)), problems.join(' | '));

// A merge input: n8n stores the edge into the second input with index 1. The builder writes every edge into input 0
// and cannot name another, so a source cannot claim the edge n8n holds, and the comparison fails on it.
ok('n8n stores the edge into the second input of a merge with index 1', STORED.connections.B.main[0][0].index === 1);
ok('a merge input other than the first fails the comparison', about("'B' main output 0").length === 1, problems.join(' | '));
ok('and .input() is refused by the builder', /input is not a function/.test(takes(() => build("export default workflow('w', 'W').add(s).to(b.to(m.input(1)));"))));
ok('and so is the SDK\'s merge()', /imports merge, which this builder does not provide/.test(takes(() => buildSource("import { workflow, merge } from '@n8n/workflow-sdk';\nexport default workflow('w', 'W');", 'm.js'))));

// An error output: n8n stores the edge from the error output of a node with continueErrorOutput as its second main
// output. The builder has no way to name it, so the comparison fails on an export that holds one.
ok('n8n stores an error output as the second main output', same(STORED.connections.C.main.map((l) => l.map((t) => t.node)), [['D'], ['E']]));
ok('an error output fails the comparison', about("'C' main output 1").length === 1, problems.join(' | '));
ok('and .onError() is refused by the builder', /onError is not a function/.test(takes(() => build("export default workflow('w', 'W').add(s).to(c.onError(e));"))));

end();
