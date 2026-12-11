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
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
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
outputs('CI of an update?', ['Build the record'], ['Review in an execution of its own?']);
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

// The agreed tests are tagged only for a plan that passed its check, and only once the tests have been run and found to
// fail for want of the change alone (D-099).
decides('Plan valid?', '$json.ok', 'true');
outputs('Plan valid?', ['Check the tests'], ['Build the record']);
reachedFrom('Plan valid?', ['Check the plan', 0]);
outputs('Check the tests', ['Assess the tests']);
reachedFrom('Check the tests', ['Plan valid?', 0], ['Recheck the tests?', 0]);
reachedFrom('Assess the tests', ['Check the tests', 0]);
decides('Tests fit?', '$json.ok', 'true');
outputs('Tests fit?', ['Tests for a plan?'], ['Build the record']);
decides('Tests for a plan?', '$("Pick one issue").first().json.stage', 'equals', 'plan');
outputs('Tests for a plan?', ['Tag the tests'], ['Anthropic model?']);
reachedFrom('Tag the tests', ['Tests for a plan?', 0]);

// A writer whose workspace merged a default branch that moved since the tests were planned starts only once they have
// been run again and still fail for want of the change alone. Any other writer starts as before.
decides('Recheck the tests?', '$("Pick one issue").first().json.stage === "write" && ($("Prepare run").first().json.merge || {}).outcome === "merged"', 'true');
outputs('Recheck the tests?', ['Check the tests'], ['Prepared change?']);
reachedFrom('Recheck the tests?', ['Bring up to date?', 1]);
// A replay of the review stage applies a prepared change in place of a writer's run, and every other run starts a writer (D-157).
decides('Prepared change?', '$("Pick one issue").first().json.stage === "review"', 'true');
outputs('Prepared change?', ['Apply the prepared change'], ['Anthropic model?']);
reachedFrom('Prepared change?', ['Recheck the tests?', 1]);
reachedFrom('Apply the prepared change', ['Prepared change?', 0]);
reachedFrom('Anthropic model?', ['Prepared change?', 1], ['Tests for a plan?', 1], ['Settling budget held?', 0]);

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

// ------------------------------------------------------------------ every guard of every workflow, by rule

// Each IF and Switch node of every workflow source is a guard. Its condition and the nodes each output leads to are
// pinned in fixtures/guards.json, and so are the outputs of every node that leads into a guard, and the sources of every
// node a guard's output leads to. A guard without a pin fails, as does a pin without its guard, so the list cannot fall
// behind the sources. A change to a guard is made in the source, in n8n and in the pins together, and the pins are what
// a review of the change reads. GUARD_PINS=write writes the file from the sources as they are.
const GUARD_TYPES = ['n8n-nodes-base.if', 'n8n-nodes-base.switch'];
const SOURCES = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.js')).sort();
const pinsOf = (file) => {
  const g = graphOf(file);
  const guards = g.nodes.filter((n) => GUARD_TYPES.includes(n.type)).map((n) => n.name);
  const outs = (name) => (g.connections[name] ? g.connections[name].main.map((list) => (list || []).map((t) => [t.node, t.index])) : []);
  const into = (name) => {
    const found = [];
    for (const [from, c] of Object.entries(g.connections)) c.main.forEach((list, output) => { if ((list || []).some((t) => t.node === name)) found.push([from, output]); });
    return found.sort((x, y) => (x[0] + x[1] < y[0] + y[1] ? -1 : 1));
  };
  const pins = { guards: {}, before: {}, after: {} };
  for (const name of guards) {
    const n = g.node(name);
    pins.guards[name] = { decides: n.type === 'n8n-nodes-base.if' ? n.parameters.conditions : n.parameters.rules, outputs: outs(name) };
    for (const [from] of into(name)) if (!guards.includes(from)) pins.before[from] = outs(from);
    for (const list of outs(name)) for (const [to] of list) pins.after[to] = into(to);
  }
  for (const part of Object.values(pins)) for (const k of Object.keys(part).sort()) { const v = part[k]; delete part[k]; part[k] = v; }
  return pins;
};
const GUARDS_FILE = new URL('./fixtures/guards.json', import.meta.url);
// Each pin is written on one line, under the name of its node, so that a diff of a pin shows the name beside it.
const pinLines = (all) => {
  const one = (v) => (Array.isArray(v) ? '[' + v.map(one).join(', ') + ']'
    : v !== null && typeof v === 'object' ? '{' + Object.entries(v).map(([k, w]) => JSON.stringify(k) + ': ' + one(w)).join(', ') + '}' : JSON.stringify(v));
  const part = (pins) => Object.entries(pins).map(([name, v]) => `   ${JSON.stringify(name)}: ` + (Array.isArray(v) ? one(v)
    : '{\n' + Object.entries(v).map(([k, w]) => `    ${JSON.stringify(k)}: ${one(w)}`).join(',\n') + '\n   }')).join(',\n');
  return '{\n' + Object.entries(all).map(([file, pins]) => ` ${JSON.stringify(file)}: {\n` + Object.entries(pins).map(([k, v]) => `  ${JSON.stringify(k)}: {` + (Object.keys(v).length === 0 ? '}' : '\n' + part(v) + '\n  }')).join(',\n') + '\n }').join(',\n') + '\n}\n';
};
if (process.env.GUARD_PINS === 'write') writeFileSync(GUARDS_FILE, pinLines(Object.fromEntries(SOURCES.map((f) => [f, pinsOf(f)]))));
const PINNED = JSON.parse(readFileSync(GUARDS_FILE, 'utf8'));
ok('every workflow source has its pins, and no pins are left for a source that is gone', same(Object.keys(PINNED).sort(), SOURCES), shown(Object.keys(PINNED)));
for (const file of SOURCES) {
  const now = pinsOf(file);
  const held = PINNED[file] || { guards: {}, before: {}, after: {} };
  for (const [part, what] of [['guards', 'guard'], ['before', 'node before a guard'], ['after', 'node after a guard']]) {
    const names = [...new Set([...Object.keys(now[part]), ...Object.keys(held[part] || {})])].sort();
    for (const name of names) {
      if (!(name in (held[part] || {}))) { ok(`${file}: the ${what} ${name} is pinned`, false, 'no pin'); continue; }
      if (!(name in now[part])) { ok(`${file}: the pin of the ${what} ${name} has its node`, false, 'no such node in the source'); continue; }
      ok(`${file}: the ${what} ${name} is as pinned`, same(now[part][name], held[part][name]), shown(now[part][name]).slice(0, 300));
    }
  }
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
