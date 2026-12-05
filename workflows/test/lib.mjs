// Tests of the code inside the workflows. A workflow source under workflows/src/ is evaluated with stand-ins for
// the n8n SDK, the JavaScript of a Code node is taken out of it, and that code is run with made-up inputs in place
// of what n8n would hand it. Nothing here reaches n8n or any service.
//
//   node --test "workflows/test/*.test.mjs"
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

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
  const source = readFileSync(path.join(SRC, file), 'utf8').replace(/^import .*$/m, '');
  const nodes = new Map();
  const chain = new Proxy(function () {}, { get: (target, key) => (key === 'then' ? undefined : chain), apply: () => chain });
  const keep = (definition) => {
    const config = definition.config || {};
    if (config.parameters && typeof config.parameters.jsCode === 'string') nodes.set(config.name, config.parameters.jsCode);
    return chain;
  };
  new Function('workflow', 'node', 'trigger', 'ifElse', 'expr', 'sticky', source.replace(/^export default /m, 'void ').replace(/^export /gm, ''))(
    () => chain, keep, keep, keep, (text) => '=' + text, () => chain,
  );
  return nodes;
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
