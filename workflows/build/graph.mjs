// The built graph of a workflow source. A source under workflows/src/ is written for n8n's workflow SDK, and n8n
// evaluates it when the workflow is created or changed through its MCP server. This file evaluates the same source
// with small stand-ins for the parts of the SDK the sources use (workflow, node, trigger, ifElse, expr, sticky) and
// gives the graph that results: every node with its type, typeVersion, parameters, credentials by name, settings and
// position, and every connection from a node's given output to a node. Nothing here comes from the SDK package, and
// nothing here reaches n8n. A part of the SDK the sources do not use is refused rather than guessed at.
//
// MIT licence, as the rest of the repository.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
export const HELPERS_FILE = path.join(SRC, 'lib', 'text.js');

const read = new Map();
/** The helpers of workflows/src/lib/text.js, as a map from name to the text a node gets, from "const" on. */
export function helpersOf(text = readFileSync(HELPERS_FILE, 'utf8')) {
  if (read.has(text)) return read.get(text);
  const helpers = new Map();
  read.set(text, helpers);
  for (const block of text.split(/\n\s*\n/)) {
    const m = /^((?:\/\/[^\n]*\n)*)export const ([A-Za-z]\w*) = ([\s\S]*)$/.exec(block.trim());
    if (!m) {
      if (/\bexport\b/.test(block)) throw new Error('text.js: a block that is not one helper: ' + block.trim().slice(0, 80));
      continue;
    }
    if (/^export\b/m.test(m[3])) throw new Error('text.js: a block that is not one helper: ' + block.trim().slice(0, 80));
    if (helpers.has(m[2])) throw new Error('text.js: two helpers named ' + m[2]);
    helpers.set(m[2], { comment: m[1], body: m[3] });
  }
  return helpers;
}

// A line of a Code node that names a helper: "// text.js: cut", or "// text.js: plainInert as plain".
// In a source the first line of a node's code follows the backtick that opens it.
const HELPER_LINE = /(?:^|(?<=`))([ \t]*)\/\/ text\.js: (.*)$/gm;

/**
 * The source with every line that names a helper replaced by the helper, written as the text of a template literal, so
 * that the source needs nothing from outside. This is the form of a source that goes to n8n's MCP server.
 */
export function inlineSource(text, helpers = helpersOf()) {
  const asTemplate = (s) => s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  return inlineHelpers(text, new Map([...helpers].map(([name, h]) => [name, { comment: asTemplate(h.comment), body: asTemplate(h.body) }])), 'the source', false);
}

/** The code with every line that names a helper replaced by the helper, indented as the line was. */
export function inlineHelpers(code, helpers, where = 'a Code node', once = true, record = null) {
  const named = new Set();
  return code.replace(HELPER_LINE, (line, indent, spec) => {
    const m = /^([A-Za-z]\w*)(?: as ([A-Za-z]\w*))?$/.exec(spec.trim());
    if (!m) throw new Error(`${where}: a helper line that names no helper: ${line.trim()}`);
    const helper = helpers.get(m[1]);
    if (!helper) throw new Error(`${where}: names the helper ${m[1]}, which text.js does not have`);
    const local = m[2] || m[1];
    if (once && named.has(local)) throw new Error(`${where}: names the helper ${local} twice`);
    named.add(local);
    if (record) record.push({ helper: m[1], local, indent });
    const text = helper.comment + 'const ' + local + ' = ' + helper.body;
    return text.split('\n').map((l) => (l === '' ? l : indent + l)).join('\n');
  });
}

const IF_TYPE = 'n8n-nodes-base.if';
const STICKY_TYPE = 'n8n-nodes-base.stickyNote';
// The fields of a node's config that become fields of the node itself. Anything else in a config is refused.
const NODE_FIELDS = ['name', 'position', 'parameters', 'credentials', 'onError', 'executeOnce', 'alwaysOutputData', 'retryOnFail', 'maxTries', 'waitBetweenTries', 'disabled', 'notes', 'notesInFlow'];
const STICKY_FIELDS = ['name', 'position', 'width', 'height', 'color'];

class GraphNode {
  constructor(definition) {
    this.definition = definition;
    // Output index to the nodes it leads to, in the order the source names them.
    this.outputs = new Map();
  }
  get name() { return this.definition.name; }
  connect(output, target) {
    if (!this.outputs.has(output)) this.outputs.set(output, []);
    const list = this.outputs.get(output);
    if (!list.includes(target)) list.push(target);
  }
  to(next) { return chain(this).to(next); }
  onTrue(next) { return this.branch(0, next); }
  onFalse(next) { return this.branch(1, next); }
  branch(output, next) {
    if (this.definition.type !== IF_TYPE) throw new Error(`${this.name} is not an IF node and has no true or false output`);
    // Whether a second onTrue or onFalse would add to the output or replace it is not settled here, so it is refused.
    if (this.outputs.has(output)) throw new Error(`${this.name}: its ${output === 0 ? 'true' : 'false'} output is named twice`);
    const fragment = asFragment(next);
    this.connect(output, fragment.head);
    return this;
  }
}

// A fragment of a graph: the node a connection into it reaches, and the node a further connection leaves from.
function asFragment(value) {
  if (value instanceof GraphNode) return { head: value, tail: value };
  if (value && value.isChain) return { head: value.head, tail: value.tail };
  throw new Error('not a node or a chain of nodes: ' + String(value));
}

// A connection that goes on from a node leaves its first output. Going on from an IF node with .to() is refused,
// since a source names an IF node's outputs with onTrue and onFalse.
function leave(tail, next) {
  if (tail.definition.type === IF_TYPE) throw new Error(`.to() after the IF node ${tail.name}: name its output with onTrue or onFalse`);
  const fragment = asFragment(next);
  tail.connect(0, fragment.head);
  return fragment;
}

function chain(head, tail = head) {
  return {
    isChain: true,
    head,
    tail,
    to(next) { return chain(head, leave(tail, next).tail); },
  };
}

function definitionOf(kind, { type, version, config = {} }, used = new Map()) {
  if (typeof type !== 'string' || type === '') throw new Error(`a ${kind} without a type`);
  if (typeof version !== 'number') throw new Error(`${kind} ${config.name}: no version`);
  if (typeof config.name !== 'string' || config.name === '') throw new Error(`a ${kind} of type ${type} without a name`);
  for (const key of Object.keys(config)) if (!NODE_FIELDS.includes(key)) throw new Error(`${config.name}: the config field ${key} is not one this builder knows`);
  let parameters = config.parameters === undefined ? {} : config.parameters;
  let helpers = [];
  if (typeof parameters.jsCode === 'string' && /^[ \t]*\/\/ text\.js: /m.test(parameters.jsCode)) {
    parameters = { ...parameters, jsCode: inlineHelpers(parameters.jsCode, helpersOf(), config.name, true, helpers) };
  }
  used.set(config.name, helpers);
  const definition = { name: config.name, type, typeVersion: version, parameters };
  for (const key of NODE_FIELDS) if (key !== 'name' && key !== 'parameters' && config[key] !== undefined) definition[key] = config[key];
  return definition;
}

function workflowBuilder(id, name, registry) {
  let tail = null;
  const builder = {
    isWorkflow: true,
    id,
    name,
    add(value) {
      const fragment = value && value.isSticky ? null : asFragment(value);
      registry.roots.push(value && value.isSticky ? value.node : fragment.head);
      tail = fragment ? fragment.tail : null;
      return builder;
    },
    to(value) {
      if (tail === null) throw new Error('.to() on a workflow before anything was added');
      tail = leave(tail, value).tail;
      return builder;
    },
  };
  return builder;
}

/** Evaluates the source text of a workflow into its graph. `label` names it in errors. */
export function buildSource(text, label = 'source') {
  const registry = { roots: [], all: [], used: new Map() };
  const make = (kind) => (spec) => {
    const n = new GraphNode(definitionOf(kind, spec, registry.used));
    registry.all.push(n);
    return n;
  };
  const sdk = {
    workflow: (id, name) => workflowBuilder(id, name, registry),
    node: make('node'),
    trigger: make('trigger'),
    ifElse: (spec) => {
      if (spec.type !== undefined && spec.type !== IF_TYPE) throw new Error('ifElse with the type ' + spec.type);
      return make('IF node')({ ...spec, type: IF_TYPE });
    },
    expr: (body) => '=' + body,
    sticky: (content, nodes, config = {}) => {
      if (Array.isArray(nodes) && nodes.length > 0) throw new Error('a sticky note placed round nodes is not built here');
      for (const key of Object.keys(config)) if (!STICKY_FIELDS.includes(key)) throw new Error(`sticky ${config.name}: the field ${key} is not one this builder knows`);
      const parameters = { content };
      for (const key of ['width', 'height', 'color']) if (config[key] !== undefined) parameters[key] = config[key];
      const definition = { name: config.name, type: STICKY_TYPE, typeVersion: 1, parameters };
      if (config.position !== undefined) definition.position = config.position;
      const n = new GraphNode(definition);
      registry.all.push(n);
      return { isSticky: true, node: n };
    },
  };
  const imports = /^import \{([^}]*)\} from '@n8n\/workflow-sdk';$/m.exec(text);
  if (!imports) throw new Error(`${label}: no import from @n8n/workflow-sdk`);
  const names = imports[1].split(',').map((s) => s.trim()).filter(Boolean);
  for (const n of names) if (!(n in sdk)) throw new Error(`${label}: imports ${n}, which this builder does not provide`);
  if (/^import /m.test(text.replace(imports[0], ''))) throw new Error(`${label}: imports something besides the SDK`);
  const body = text.replace(imports[0], '');
  const exported = body.match(/^export default /gm) || [];
  if (exported.length !== 1) throw new Error(`${label}: needs exactly one export default`);
  const result = new Function(...names, '"use strict";\n' + body.replace(/^export default /m, 'return '))(...names.map((n) => sdk[n]));
  if (!result || !result.isWorkflow) throw new Error(`${label}: the default export is not a workflow`);

  // The nodes of the workflow are those it added and every node a connection reaches from them.
  const seen = new Set();
  const order = [];
  const visit = (n) => {
    if (seen.has(n)) return;
    seen.add(n);
    order.push(n);
    for (const list of n.outputs.values()) list.forEach(visit);
  };
  registry.roots.forEach(visit);
  // A node the source made and never added or connected is not part of the workflow, and a source is not meant to hold
  // one, so it is refused rather than left out without a word.
  const loose = registry.all.filter((n) => !seen.has(n)).map((n) => n.name);
  if (loose.length) throw new Error(`${label}: made and never added or connected: ${loose.join(', ')}`);
  const nodes = [];
  const byName = new Map();
  for (const n of registry.all) {
    if (!seen.has(n)) continue;
    if (byName.has(n.name)) throw new Error(`${label}: two nodes named ${n.name}`);
    byName.set(n.name, n.definition);
    nodes.push(n.definition);
  }
  const connections = {};
  for (const n of registry.all) {
    if (!seen.has(n) || n.outputs.size === 0) continue;
    const width = Math.max(...n.outputs.keys()) + 1;
    connections[n.name] = { main: Array.from({ length: width }, (_, i) => (n.outputs.get(i) || []).map((t) => ({ node: t.name, type: 'main', index: 0 }))) };
  }
  // The helpers each Code node names, by node name, which are not part of the graph n8n holds.
  const helpers = (name) => registry.used.get(name) || [];
  return { id: result.id, name: result.name, nodes, connections, node: (name) => byName.get(name), helpers };
}

/** The built graph of the source with this file name under workflows/src/. */
export function buildFile(file) {
  return buildSource(readFileSync(path.join(SRC, file), 'utf8'), file);
}
