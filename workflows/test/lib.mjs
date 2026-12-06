// Tests of the workflows. A workflow source under workflows/src/ is built into its graph by workflows/build/graph.mjs,
// the JavaScript of a Code node is taken from that graph, and that code is run with made-up inputs in place of what
// n8n would hand it. A test of the wiring asks the graph for an edge or a parameter. Nothing here reaches n8n or any
// service.
//
//   node --test "workflows/test/*.test.mjs"
import { buildFile } from '../build/graph.mjs';

const built = new Map();
/** The built graph of one workflow source, built once for each file. */
export function graphOf(file) {
  if (!built.has(file)) built.set(file, buildFile(file));
  return built.get(file);
}

/** The code of every Code node of one workflow source, by node name. */
export function codeNodes(file) {
  const nodes = codeNodeMap(file);
  return (name) => {
    if (!nodes.has(name)) throw new Error(`${file} has no Code node named ${name}`);
    return nodes.get(name);
  };
}

/** The code of every Code node of one workflow source, as a map from node name to code. */
export function codeNodeMap(file) {
  const nodes = new Map();
  for (const n of graphOf(file).nodes) if (n.parameters && typeof n.parameters.jsCode === 'string') nodes.set(n.name, n.parameters.jsCode);
  return nodes;
}

/** The parameters of the node of this name, which must be there. */
export function paramsOf(file, name) {
  const n = graphOf(file).node(name);
  if (!n) throw new Error(`${file} has no node named ${name}`);
  return n.parameters;
}

/** Whether the graph connects the given output of one node to another. An IF node's true output is 0, its false 1. */
export function edge(file, from, output, to) {
  const c = graphOf(file).connections[from];
  return !!(c && c.main[output] && c.main[output].some((t) => t.node === to));
}

/** Whether a path of edges runs through the given nodes in order, each from its first output (0), or from the output
 * given as [name, output]. */
export function runsThrough(file, ...steps) {
  for (let i = 0; i + 1 < steps.length; i += 1) {
    const [from, output] = Array.isArray(steps[i]) ? steps[i] : [steps[i], 0];
    const to = Array.isArray(steps[i + 1]) ? steps[i + 1][0] : steps[i + 1];
    if (!edge(file, from, output, to)) return false;
  }
  return true;
}

/** The nodes one node's given output leads to, by name. */
export function targets(file, from, output = 0) {
  const c = graphOf(file).connections[from];
  return c && c.main[output] ? c.main[output].map((t) => t.node) : [];
}

/** The expression of the one condition of an IF node, without its = and braces, or null. */
export function conditionOf(file, name) {
  const list = paramsOf(file, name).conditions?.conditions || [];
  if (list.length !== 1 || typeof list[0].leftValue !== 'string') return null;
  const m = /^=\{\{ ([\s\S]*) \}\}$/.exec(list[0].leftValue);
  return m ? m[1] : null;
}

const items = (value) => (Array.isArray(value) ? value : [value]).map((json) => ({ json }));

/**
 * Runs the code of one node. `ran` gives the output of each node that has run, by name, and a node that is not
 * listed counts as one that did not run. `input` is what reaches the node, one value or a list of them.
 */
export function run(code, ran, input, { runIndex = 0, executionId = 501 } = {}) {
  const $ = (name) => {
    if (!(name in ran)) throw new Error('not run: ' + name);
    const out = items(ran[name]);
    return { isExecuted: true, first: () => out[0], last: () => out[out.length - 1], all: () => out };
  };
  const given = items(input);
  return new Function('$', '$input', '$execution', '$runIndex', code)($, { first: () => given[0], all: () => given }, { id: executionId }, runIndex);
}

/** Counts the cases of one file and ends with a failure when any of them did not hold. */
export function cases() {
  let bad = 0;
  let count = 0;
  return {
    ok(label, held, shown = '') {
      count += 1;
      if (!held) bad += 1;
      if (!held) console.log('FAIL ' + label + (shown ? '  ' + shown : ''));
    },
    end() {
      console.log(bad === 0 ? `${count} cases held` : `${bad} of ${count} cases did not hold`);
      if (bad > 0) process.exit(1);
    },
  };
}

/** Every [node, output] that leads to the node of this name. */
export function sources(file, to) {
  const found = [];
  for (const [from, c] of Object.entries(graphOf(file).connections)) {
    c.main.forEach((list, output) => { if (list.some((t) => t.node === to)) found.push([from, output]); });
  }
  return found;
}

/** The edges of a list of [from, output, to] that the graph does not hold, as text. Empty when it holds them all. */
export function missingEdges(file, edges) {
  return edges.filter(([from, output, to]) => !edge(file, from, output, to)).map(([from, output, to]) => `${from} ${output} -> ${to}`).join('; ');
}
