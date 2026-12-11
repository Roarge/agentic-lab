#!/usr/bin/env node
// Check the exported workflows against their sources and against the rules for an export.
//
//   node scripts/check-workflows.mjs
//
// For every file in workflows/src/ there has to be an export of the same name in workflows/, the sources on
// MADE_ONLY_TO_RECORD below excepted until their first export. The source is built into its graph by workflows/build/graph.mjs, and the export has to be that graph: the same workflow name, the same
// nodes by name, each with the same type, typeVersion, parameters, credentials, settings and position, the same
// settings of the workflow, and the same connections
// from each output of each node, in the same order. Only the fields in IGNORED below may differ, each for the reason
// given there. A difference means the file and the workflow in n8n were not changed together, or the export is old.
//
// Every export, with a source or without, is also held to the rules of scripts/export-workflow.py: only the
// allow-listed fields, a credential by name alone, no webhook path but set-when-imported, and nothing shaped like an
// email address, a key, a private key, a bearer token or a webhook path. No two nodes of an export may stand on the
// same place on the canvas, and a source that draws lanes has one sticky note for each lane in its export, since the
// export has to hold exactly the nodes of the built graph.
//
// The code of a Code node may not hold a four-digit escape such as \u2028 for a character at U+00A0 or above. On its
// way into n8n through MCP such an escape is turned into the character itself, and U+2028 or U+2029 inside a regular
// expression literal ends the line, so the code no longer runs. The brace form \u{2028} passes unchanged. The escape
// of a surrogate passes unchanged too, and in a regular expression without the u flag only the four-digit form names
// one. For the same reason the code may not hold U+2028 or U+2029 as characters, which is what a four-digit escape
// written straight into the source's template literal turns into.
//
// Nor may a template literal of a source hold an escape that loses its backslash when the literal is read. Written in
// a template literal, /\s+$/ reaches the code of a Code node as /s+$/, which strips the letter s. Each such escape is
// found by building the source a second time with its backslash doubled and naming every line that comes out otherwise.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { buildSource, stampSource } from '../workflows/build/graph.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ALLOWED_TOP = ['name', 'description', 'nodes', 'connections', 'nodeGroups', 'settings'];
export const SUSPECT = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/, 'an email address'],
  [/\b(sk-ant-|lin_api_|ghp_|ghs_|github_pat_|fw_)[A-Za-z0-9_-]{8,}/, 'something shaped like a key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\bBearer\s+[A-Za-z0-9._-]{20,}/, 'a bearer token'],
  [/\/webhook(-test)?\/[A-Za-z0-9-]{16,}/, 'a webhook path'],
];
const STICKY = 'n8n-nodes-base.stickyNote';
const CODE = 'n8n-nodes-base.code';

// What an export may hold that its built graph does not, found by comparing every export with its source on
// 6 December 2026. Nothing else may differ.
export const IGNORED = {
  // A node's id is a UUID that n8n gives the node when it is created. The source names a node by its name only.
  node: ['id'],
  // A node whose source gives no position is placed by n8n's layout when the workflow is created. A position the
  // source gives is compared.
  positionWhenSourceGivesNone: true,
  // An output with nothing connected to it, ahead of one with a connection, is stored by n8n as null. The graph
  // writes it as an empty list. Both mean that nothing leaves that output.
  emptyOutputAsNull: true,
  // The description is set on the workflow in n8n, and nodeGroups is n8n's own field. A source holds neither. The
  // allow list above still holds. A node's credentials and the workflow's settings are compared like the rest
  // (D-092): a source names each credential with newCredential('<name>') and gives the settings as the third argument
  // of workflow().
  top: ['description', 'nodeGroups'],
};

// The sources whose workflow is created in n8n only when a person makes a recording, and unpublished again once it is
// made, so that none is deployed before the first recording (D-140). Such a source may be without an export. It is
// built and its code checked like any other, and once its export is there it is compared in full like any other. The
// change that commits the first export takes the source off this list. Every other source needs its export.
// record-a-stream.js left the list with the first recording on 9 December 2026, when its export was committed.
export const MADE_ONLY_TO_RECORD = [];

// A run of backslashes before u and four hex digits. An odd run is an escape, an even one a backslash and then text.
const SHORT_ESCAPE = /(\\+)u([0-9A-Fa-f]{4})/g;

/** The four-digit escapes in this code that reach n8n as the character itself. */
export function changedOnTheWay(code) {
  const found = [];
  for (const m of code.matchAll(SHORT_ESCAPE)) {
    const point = parseInt(m[2], 16);
    if (m[1].length % 2 === 1 && point >= 0xa0 && !(point >= 0xd800 && point <= 0xdfff)) found.push(m[2]);
  }
  for (const ch of code.matchAll(/[\u{2028}\u{2029}]/gu)) found.push(ch[0].charCodeAt(0).toString(16).toUpperCase() + ' as a character');
  return found;
}

/** The problems of one export by the rules for an export. `text` is the file as it stands. */
export function exportProblems(file, text) {
  const problems = [];
  const definition = JSON.parse(text);
  // The file as it stands, the same with every JSON escape read, and that again with compatible characters such as a
  // fullwidth @ folded to their plain form, so that an escape or a look-alike does not hide what a pattern looks for.
  const read = JSON.stringify(definition);
  const views = [text, read, read.normalize('NFKC')];
  for (const [pattern, what] of SUSPECT) if (views.some((v) => pattern.test(v))) problems.push(`${file}: holds ${what}`);
  const extra = Object.keys(definition).filter((k) => !ALLOWED_TOP.includes(k)).sort();
  if (extra.length) problems.push(`${file}: fields outside the allow list: ${JSON.stringify(extra)}`);
  if (!Array.isArray(definition.nodes)) problems.push(`${file}: nodes is not a list`);
  const nodes = Array.isArray(definition.nodes) ? definition.nodes : [];
  const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  for (const n of nodes) {
    if (!plain(n)) {
      problems.push(`${file}: a node that is not an object`);
      continue;
    }
    if (n.credentials !== undefined && !plain(n.credentials)) problems.push(`${file}: node '${n.name}' has credentials that are not an object of credential types`);
    for (const credential of plain(n.credentials) ? Object.values(n.credentials) : []) {
      const keys = plain(credential) ? Object.keys(credential) : [];
      if (keys.length !== 1 || keys[0] !== 'name') problems.push(`${file}: node '${n.name}' carries more than a credential's name`);
      else if (typeof credential.name !== 'string' || credential.name === '') problems.push(`${file}: node '${n.name}' has a credential whose name is not a text`);
    }
    if (n.type === 'n8n-nodes-base.webhook' && (n.parameters || {}).path !== 'set-when-imported') {
      problems.push(`${file}: node '${n.name}' still has its webhook path`);
    }
  }
  const places = new Map();
  for (const n of nodes) {
    if (!plain(n) || n.type === STICKY) continue;
    const key = JSON.stringify(n.position || []);
    if (!places.has(key)) places.set(key, []);
    places.get(key).push(String(n.name));
  }
  for (const [place, names] of [...places].sort()) {
    if (names.length > 1) problems.push(`${file}: ${names.length} nodes stand on one place ${place}: ${names.sort().join(', ')}`);
  }
  return problems;
}

/** A value with the keys of every object in sorted order, so that two values compare whatever order they were
 * written in. The order of a list is kept. */
const canonical = (v) => (Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const shown = (v) => { const s = JSON.stringify(v); return s === undefined ? 'nothing' : s.length > 120 ? s.slice(0, 117) + '...' : s; };

/** Where two values first differ, as a list of paths with both values. */
function differences(a, b, at, out) {
  if (same(a, b)) return out;
  const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (isObject(a) && isObject(b)) {
    for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) differences(a[k], b[k], `${at}.${k}`, out);
  } else if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    a.forEach((x, i) => differences(x, b[i], `${at}[${i}]`, out));
  } else {
    out.push(`${at}: the source gives ${shown(a)}, the export ${shown(b)}`);
  }
  return out;
}

/** The problems of an export against the built graph of its source. */
export function compare(source, graph, exportName, exported) {
  const problems = [];
  const where = `${source} against ${exportName}`;
  if (graph.name !== exported.name) problems.push(`${where}: the workflow is named ${shown(graph.name)} in the source and ${shown(exported.name)} in the export`);
  for (const line of differences(graph.settings, exported.settings, 'settings', [])) problems.push(`${where}: ${line}`);
  const exportedNodes = new Map((Array.isArray(exported.nodes) ? exported.nodes : []).filter((n) => n && typeof n === 'object').map((n) => [n.name, n]));
  for (const n of graph.nodes) {
    const e = exportedNodes.get(n.name);
    if (!e) {
      problems.push(`${where}: node '${n.name}' is not in the export`);
      continue;
    }
    const kept = { ...e };
    for (const k of IGNORED.node) delete kept[k];
    if (IGNORED.positionWhenSourceGivesNone && n.position === undefined) delete kept.position;
    for (const line of differences(n, kept, `node '${n.name}'`, [])) problems.push(`${where}: ${line}`);
  }
  for (const name of exportedNodes.keys()) if (!graph.node(name)) problems.push(`${where}: node '${name}' is not in the source`);

  const outputs = (c) => {
    const r = {};
    for (const [from, kinds] of Object.entries(c || {})) {
      for (const [kind, list] of Object.entries(kinds || {})) {
        (list || []).forEach((targets, i) => {
          const t = targets === null && IGNORED.emptyOutputAsNull ? [] : targets;
          if (Array.isArray(t) && t.length === 0) return;
          r[`'${from}' ${kind} output ${i}`] = t;
        });
      }
    }
    return r;
  };
  const built = outputs(graph.connections);
  const held = outputs(exported.connections);
  for (const key of [...new Set([...Object.keys(built), ...Object.keys(held)])].sort()) {
    if (!same(built[key], held[key])) {
      const names = (v) => (Array.isArray(v) ? v.map((t) => (t && t.type === 'main' && t.index === 0 ? t.node : JSON.stringify(t))).join(', ') : shown(v));
      problems.push(`${where}: ${key} leads to [${names(built[key])}] in the source and [${names(held[key])}] in the export`);
    }
  }
  return problems;
}

/** The problems of the code of every Code node in a built graph. */
export function codeProblems(source, graph) {
  const problems = [];
  for (const n of graph.nodes) {
    if (n.type !== CODE || typeof n.parameters.jsCode !== 'string') continue;
    const escapes = changedOnTheWay(n.parameters.jsCode);
    if (escapes.length) {
      const list = escapes.slice(0, 3).map((e) => (e.includes(' ') ? 'U+' + e : '\\u' + e)).join(', ') + (escapes.length > 3 ? ` and ${escapes.length - 3} more` : '');
      problems.push(`${source}: the code of node '${n.name}' holds ${list}. Write the brace form, such as \\u{2028},`
        + ' with the u flag in a regular expression: a four-digit escape at U+00A0 or above is turned into the'
        + ' character on its way into n8n, and U+2028 or U+2029 inside a regular expression literal ends the line');
    }
  }
  return problems;
}

// An escape in a template literal keeps only its character unless the literal gives it a meaning: a line end, \n, \r,
// \t, \f, \v, \0, \x, \u, a quote, a backslash, a backtick or a dollar sign. \b is counted with the escapes that
// lose their backslash, since a template reads it as a backspace where a regular expression meant the edge of a word,
// and so is \$ when no brace follows it, which a regular expression meant as a dollar sign. Only an odd run of
// backslashes ends in an escape.
const LOSSY = /(?<!\\)((?:\\\\)*)\\([^nrtfv0-9xu'"\\`$\r\n\u2028\u2029]|\$(?!\{))/g;
// A line without its backslashes, and with a backspace read back as the b it was written as, to find it in the source.
const bare = (line) => line.replace(/\\/g, '').replace(/\x08/g, 'b');

/**
 * The escapes of a source's template literals that lost their backslash in its graph. The source is built a second
 * time with the backslash of each such escape doubled, which a template literal reads as the backslash and the
 * character, and every line of a node's text that comes out otherwise is where one was lost. A doubled escape outside
 * a template literal, in a comment or a regular expression of the source's own, changes no line of a node.
 */
export function lostEscapes(source, text) {
  const stamped = stampSource(text);
  const kept = stamped.replace(LOSSY, (m, even, c) => even + '\\\\' + c);
  if (kept === stamped) return [];
  const built = buildSource(stamped, source);
  let whole;
  try {
    whole = buildSource(kept, source);
  } catch (error) {
    return [`${source}: does not build with the backslash of each escape doubled, so its template literals were not checked: ${error.message}`];
  }
  const lines = stamped.split('\n');
  const escaped = lines.map((line, i) => i).filter((i) => lines[i].replace(LOSSY, '') !== lines[i]);
  const problems = [];
  const walk = (got, meant, where) => {
    if (typeof got === 'string' && typeof meant === 'string') {
      if (got === meant) return;
      const gotLines = got.split('\n');
      const meantLines = meant.split('\n');
      if (gotLines.length !== meantLines.length) {
        problems.push(`${source}: ${where} comes out otherwise with the backslash of each escape doubled. Write the backslash twice in the template literal`);
        return;
      }
      gotLines.forEach((line, i) => {
        if (line === meantLines[i]) return;
        const at = escaped.filter((j) => bare(lines[j]).includes(bare(line).trim()));
        problems.push(`${source}${at.length === 1 ? ':' + (at[0] + 1) : ''}: ${where} holds ${shown(line.trim())} where the source meant`
          + ` ${shown(meantLines[i].trim())}. An escape in a template literal loses its backslash: write the backslash twice`);
      });
      return;
    }
    if (got && meant && typeof got === 'object' && typeof meant === 'object') {
      for (const key of new Set([...Object.keys(got), ...Object.keys(meant)])) walk(got[key], meant[key], `${where}.${key}`);
      return;
    }
    if (!same(got, meant)) problems.push(`${source}: ${where} is ${shown(got)}, and ${shown(meant)} with the backslash of each escape doubled`);
  };
  for (const n of built.nodes) walk(n, whole.node(n.name), `node '${n.name}'`);
  return problems;
}

/** Every problem of the exports and sources under one root, with the sources that may be without an export. */
export function check(root = ROOT, madeOnlyToRecord = MADE_ONLY_TO_RECORD) {
  const problems = [];
  const dir = path.join(root, 'workflows');
  const exports = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  for (const file of exports) problems.push(...exportProblems(file, readFileSync(path.join(dir, file), 'utf8')));
  let compared = 0;
  const unexported = [];
  for (const source of readdirSync(path.join(dir, 'src')).filter((f) => f.endsWith('.js')).sort()) {
    const exportName = source.replace(/\.js$/, '.json');
    const text = readFileSync(path.join(dir, 'src', source), 'utf8');
    let graph;
    try {
      graph = buildSource(text, source);
    } catch (error) {
      problems.push(`${source}: does not build: ${error.message}`);
      continue;
    }
    problems.push(...codeProblems(source, graph));
    problems.push(...lostEscapes(source, text));
    if (!existsSync(path.join(dir, exportName))) {
      if (madeOnlyToRecord.includes(source)) unexported.push(source);
      else problems.push(`${source}: no export named ${exportName}`);
      continue;
    }
    problems.push(...compare(source, graph, exportName, JSON.parse(readFileSync(path.join(dir, exportName), 'utf8'))));
    compared += 1;
  }
  return { problems, exports: exports.length, compared, unexported };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { problems, exports, compared, unexported } = check();
  for (const line of problems) console.log(line);
  for (const source of unexported) console.log(`${source}: no export yet, which a source made only to record may be without`);
  console.log(`${exports} exports, ${compared} compared in full with their sources, ${problems.length} problems`);
  process.exit(problems.length ? 1 : 0);
}
