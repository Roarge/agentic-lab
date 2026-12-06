// The built graph of a workflow source. A source under workflows/src/ is written for n8n's workflow SDK, and n8n
// evaluates it when the workflow is created or changed through its MCP server. This file evaluates the same source
// with small stand-ins for the parts of the SDK the sources use (workflow, node, trigger, ifElse, expr, sticky) and
// gives the graph that results: every node with its type, typeVersion, parameters, credentials by name, settings and
// position, every connection from a node's given output to a node, and the workflow's own settings. Nothing here comes from the SDK package, and
// nothing here reaches n8n. A part of the SDK the sources do not use is refused rather than guessed at.
//
// MIT licence, as the rest of the repository.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
export const HELPERS_FILE = path.join(SRC, 'lib', 'text.js');

const read = new Map();
/**
 * The helpers of workflows/src/lib/text.js, as a map from name to the text a node gets, from "const" on, and to what
 * the helper needs from its node, from the module's NEEDS. Every block of the module is a comment or one helper, and a
 * helper has to parse on its own, so an empty line inside a helper is refused and cannot cut it short.
 */
export function helpersOf(text = readFileSync(HELPERS_FILE, 'utf8')) {
  if (read.has(text)) return read.get(text);
  const helpers = new Map();
  let needs = null;
  for (const block of text.split(/\n\s*\n/).map((b) => b.trim()).filter(Boolean)) {
    if (block.split('\n').every((l) => l.startsWith('//'))) continue;
    const m = /^((?:\/\/[^\n]*\n)*)export const ([A-Za-z]\w*) = ([\s\S]*)$/.exec(block);
    if (!m || /^export\b/m.test(m[3])) throw new Error('text.js: a block that is neither a comment nor one helper: ' + block.slice(0, 80));
    try {
      new vm.Script(m[1] + 'const ' + m[2] + ' = ' + m[3]);
    } catch (e) {
      throw new Error(`text.js: the block of ${m[2]} does not parse on its own (${e.message})`);
    }
    if (m[2] === 'NEEDS') {
      needs = vm.runInNewContext('(' + m[3].replace(/;\s*$/, '') + ')');
      continue;
    }
    if (helpers.has(m[2])) throw new Error('text.js: two helpers named ' + m[2]);
    helpers.set(m[2], { comment: m[1], body: m[3] });
  }
  if (!needs) throw new Error('text.js: no NEEDS, which says what each helper needs from its node');
  const listed = Object.keys(needs);
  for (const name of helpers.keys()) if (!listed.includes(name)) throw new Error(`text.js: NEEDS does not say what ${name} needs`);
  for (const name of listed) if (!helpers.has(name)) throw new Error(`text.js: NEEDS names ${name}, which is not a helper`);
  for (const [name, h] of helpers) {
    const n = needs[name];
    const known = Object.keys(n).every((k) => k === 'node' || k === 'helpers');
    const node = n.node || [];
    const wants = n.helpers || {};
    if (!known || !Array.isArray(node) || !node.every((x) => /^[A-Za-z_$][\w$]*$/.test(x)) || !Object.values(wants).every((x) => helpers.has(x))) {
      throw new Error(`text.js: what NEEDS says of ${name} cannot be read`);
    }
    h.needs = { node, helpers: wants };
  }
  read.set(text, helpers);
  return helpers;
}

// A line of a Code node that names a helper: "// text.js: cut", or "// text.js: plainInert as plain".
const HELPER_LINE = /^([ \t]*)\/\/ text\.js: (.*)$/gm;

// Whether code declares a name, as a const, let, var or function, alone or in a destructuring.
const declares = (code, name) => {
  const n = name.replace(/\$/g, '\\$');
  return new RegExp(`(?:\\b(?:const|let|var|function)\\s+${n}(?![\\w$])|\\b(?:const|let|var)\\s*[{[][^}\\]]*(?<![\\w$.])${n}(?![\\w$:])[^}\\]]*[}\\]]\\s*=)`).test(code);
};

/**
 * The code with every line that names a helper replaced by the helper, indented as the line was. With check set, a node
 * that names a helper without what NEEDS says it needs is refused.
 */
export function inlineHelpers(code, helpers, { where = 'a Code node', record = null, check = false } = {}) {
  const named = new Map();
  const out = code.replace(HELPER_LINE, (line, indent, spec) => {
    const m = /^([A-Za-z]\w*)(?: as ([A-Za-z]\w*))?$/.exec(spec.trim());
    if (!m) throw new Error(`${where}: a helper line that names no helper: ${line.trim()}`);
    const helper = helpers.get(m[1]);
    if (!helper) throw new Error(`${where}: names the helper ${m[1]}, which text.js does not have`);
    const local = m[2] || m[1];
    if (named.has(local)) throw new Error(`${where}: names the helper ${local} twice`);
    named.set(local, m[1]);
    if (record) record.push({ helper: m[1], local, indent });
    const text = helper.comment + 'const ' + local + ' = ' + helper.body;
    return text.split('\n').map((l) => (l === '' ? l : indent + l)).join('\n');
  });
  if (check) {
    const own = code.replace(HELPER_LINE, '');
    for (const [local, name] of named) {
      const { node, helpers: wants } = helpers.get(name).needs;
      for (const x of node) if (!declares(own, x)) throw new Error(`${where}: names ${name}, which needs ${x} declared in the node`);
      for (const [as, want] of Object.entries(wants)) {
        if (named.get(as) !== want) throw new Error(`${where}: names ${name}, which needs the helper ${want} named as ${as}` + (named.has(as) ? `, and ${as} is ${named.get(as)}` : ''));
      }
    }
  }
  return out;
}

// The place in a source for the stamp of its workflow, written as a string literal (D-092).
export const WORKFLOW_SHA_MARK = "'__WORKFLOW_SHA__'";

/**
 * The stamp of a workflow: the first 16 hexadecimal digits of the SHA-256 of its source and of the helper module, which
 * every Code node of it may take text from. Any change to either gives another stamp.
 */
export function workflowStamp(text, helpersText = readFileSync(HELPERS_FILE, 'utf8')) {
  return createHash('sha256').update(text).update('\0').update(helpersText).digest('hex').slice(0, 16);
}

/** The source with each place for the stamp of its workflow given the stamp, which a node then holds as a constant. */
export function stampSource(text, helpersText = readFileSync(HELPERS_FILE, 'utf8')) {
  if (!text.includes(WORKFLOW_SHA_MARK)) return text;
  return text.split(WORKFLOW_SHA_MARK).join("'" + workflowStamp(text, helpersText) + "'");
}

/**
 * The source with every line that names a helper in the code of a Code node replaced by the helper, written as the
 * text of that code's template literal, so that the source needs nothing from outside. This is the form of a source
 * that goes to n8n's MCP server. Only the template literal after "jsCode:" is changed, as the build changes only
 * jsCode, and a String.raw literal gets the helper's text as it is.
 */
export function inlineSource(text, helpers = helpersOf()) {
  text = stampSource(text);
  const cooked = (s) => s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
  const raw = (s, name) => {
    if (/`|\$\{/.test(s)) throw new Error(`the source: ${name} holds a backtick or \${, which a String.raw literal cannot hold`);
    return s;
  };
  let out = '';
  let at = 0;
  const open = /\bjsCode\s*:\s*(String\.raw\s*)?`/g;
  for (let m; (m = open.exec(text)); ) {
    const start = m.index + m[0].length;
    let i = start;
    for (; i < text.length && text[i] !== '`'; i++) {
      if (text[i] === '\\') i++;
      else if (text[i] === '$' && text[i + 1] === '{') throw new Error('the source: a jsCode literal with ${ in it, which cannot be read as text');
    }
    if (i >= text.length) throw new Error('the source: a jsCode literal that does not end');
    const form = m[1] ? raw : cooked;
    const written = new Map([...helpers].map(([name, h]) => [name, { ...h, comment: form(h.comment, name), body: form(h.body, name) }]));
    out += text.slice(at, start) + inlineHelpers(text.slice(start, i), written, { where: 'the source' });
    at = i;
    open.lastIndex = i + 1;
  }
  return out + text.slice(at);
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

// A credential named in a source with newCredential('<name>'), as n8n's workflow SDK names one. A source names a stored
// credential by its name alone, as an export holds it, and never by an id.
class CredentialRef {
  constructor(name) {
    if (typeof name !== 'string' || name === '') throw new Error('newCredential without a name');
    this.name = name;
    Object.freeze(this);
  }
}

function definitionOf(kind, { type, version, config = {} }, used = new Map()) {
  if (typeof type !== 'string' || type === '') throw new Error(`a ${kind} without a type`);
  if (typeof version !== 'number') throw new Error(`${kind} ${config.name}: no version`);
  if (typeof config.name !== 'string' || config.name === '') throw new Error(`a ${kind} of type ${type} without a name`);
  for (const key of Object.keys(config)) if (!NODE_FIELDS.includes(key)) throw new Error(`${config.name}: the config field ${key} is not one this builder knows`);
  let parameters = config.parameters === undefined ? {} : config.parameters;
  let helpers = [];
  if (typeof parameters.jsCode === 'string' && /^[ \t]*\/\/ text\.js: /m.test(parameters.jsCode)) {
    parameters = { ...parameters, jsCode: inlineHelpers(parameters.jsCode, helpersOf(), { where: config.name, record: helpers, check: true }) };
  }
  used.set(config.name, helpers);
  const definition = { name: config.name, type, typeVersion: version, parameters };
  if (config.credentials !== undefined) {
    const c = config.credentials;
    if (!c || typeof c !== 'object' || Array.isArray(c) || Object.keys(c).length === 0) throw new Error(`${config.name}: credentials that are not an object of credential types`);
    const named = {};
    for (const [kind, ref] of Object.entries(c)) {
      if (!(ref instanceof CredentialRef)) throw new Error(`${config.name}: the credential ${kind} is not given by newCredential('<name>')`);
      named[kind] = { name: ref.name };
    }
    config = { ...config, credentials: named };
  }
  for (const key of NODE_FIELDS) if (key !== 'name' && key !== 'parameters' && config[key] !== undefined) definition[key] = config[key];
  return definition;
}

function workflowBuilder(id, name, settings, registry) {
  let tail = null;
  const builder = {
    isWorkflow: true,
    id,
    name,
    settings,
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
  text = stampSource(text);
  const registry = { roots: [], all: [], used: new Map() };
  const make = (kind) => (spec) => {
    const n = new GraphNode(definitionOf(kind, spec, registry.used));
    registry.all.push(n);
    return n;
  };
  const sdk = {
    // The third argument of the SDK's workflow() is the workflow's settings, which n8n stores with it. A source gives
    // them as a plain object of plain values, and the options form of the SDK, with settings or registry as keys, is
    // refused rather than read.
    workflow: (id, name, settings, ...rest) => {
      if (rest.length > 0) throw new Error(`workflow ${name}: more than three arguments`);
      const plainValue = (v) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
      if (settings !== undefined && (!settings || typeof settings !== 'object' || Array.isArray(settings)
        || 'settings' in settings || 'registry' in settings || !Object.values(settings).every(plainValue))) {
        throw new Error(`workflow ${name}: settings that are not an object of plain values`);
      }
      return workflowBuilder(id, name, settings === undefined ? undefined : { ...settings }, registry);
    },
    newCredential: (credentialName, ...rest) => {
      if (rest.length > 0) throw new Error(`newCredential('${String(credentialName)}'): an id is never given in a source`);
      return new CredentialRef(credentialName);
    },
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
  return { id: result.id, name: result.name, settings: result.settings, nodes, connections, node: (name) => byName.get(name), helpers };
}

/** The built graph of the source with this file name under workflows/src/. */
export function buildFile(file) {
  return buildSource(readFileSync(path.join(SRC, file), 'utf8'), file);
}
