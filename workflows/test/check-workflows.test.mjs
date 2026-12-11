// The export check, scripts/check-workflows.mjs, and the builder it compares with, workflows/build/graph.mjs. Each refusal
// of the check is shown here on an export or a source that breaks it, so that a refusal that is taken out fails a case.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildSource, inlineSource, stampSource, workflowStamp, WORKFLOW_SHA_MARK } from '../build/graph.mjs';
import { check, compare, exportProblems, codeProblems, changedOnTheWay, lostEscapes, IGNORED, MADE_ONLY_TO_RECORD } from '../../scripts/check-workflows.mjs';
import { cases as counter } from './lib.mjs';

const { ok, end } = counter();
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const clone = (v) => JSON.parse(JSON.stringify(v));
const takes = (f) => { try { f(); return true; } catch (e) { return e.message; } };

// ---------------------------------------------------------------- the exports as they stand

const today = check();
ok('every export agrees with its source today, and all ten sources with an export are compared', today.problems.length === 0 && today.compared === 10, today.problems.slice(0, 5).join(' | '));

// A source made only to record (D-140) may be without its export until the first recording, and no other may.
// Record a stream left the list with its first export, so the cases below name it on a list of their own.
ok('no source is made only to record any longer, now that Record a stream is exported', JSON.stringify(MADE_ONLY_TO_RECORD) === '[]');
ok('and no source is without an export today', today.unexported.length === 0);
const ONLY_TO_RECORD = ['record-a-stream.js'];
const mentions = (problems, part) => problems.some((p) => p.includes(part));
const scratch = mkdtempSync(path.join(tmpdir(), 'check-workflows-'));
const inScratch = (sources, exports = {}) => {
  const root = mkdtempSync(path.join(scratch, 'root-'));
  mkdirSync(path.join(root, 'workflows', 'src'), { recursive: true });
  for (const [name, from] of Object.entries(sources)) copyFileSync(new URL(`../src/${from}`, import.meta.url), path.join(root, 'workflows', 'src', name));
  for (const [name, json] of Object.entries(exports)) writeFileSync(path.join(root, 'workflows', name), JSON.stringify(json, null, 2));
  return check(root, ONLY_TO_RECORD);
};
const recordOnly = inScratch({ 'record-a-stream.js': 'record-a-stream.js' });
ok('a source made only to record passes without its export, and is built and named as without one', recordOnly.problems.length === 0 && recordOnly.compared === 0
  && JSON.stringify(recordOnly.unexported) === '["record-a-stream.js"]', recordOnly.problems.join(' | '));
const otherName = inScratch({ 'record-a-stream.js': 'record-a-stream.js', 'record-another.js': 'record-a-stream.js' });
ok('the same source under another name still needs its export', mentions(otherName.problems, 'record-another.js: no export named record-another.json') && otherName.problems.length === 1
  && JSON.stringify(otherName.unexported) === '["record-a-stream.js"]', otherName.problems.join(' | '));
const probeMissing = inScratch({ 'probe-a-writer.js': 'probe-a-writer.js' });
ok('a deployed source without its export still fails', mentions(probeMissing.problems, 'probe-a-writer.js: no export named probe-a-writer.json') && probeMissing.unexported.length === 0);
const recordGraph = buildSource(read('../src/record-a-stream.js'), 'record-a-stream.js');
// n8n's layout gives each node a place when the source gives none, and an export holds those places.
const recordExport = { name: recordGraph.name, nodes: clone(recordGraph.nodes).map((n, i) => (n.position === undefined ? { ...n, position: [i * 200, 0] } : n)), connections: clone(recordGraph.connections), settings: clone(recordGraph.settings) };
const recordExported = inScratch({ 'record-a-stream.js': 'record-a-stream.js' }, { 'record-a-stream.json': recordExport });
ok('once its export is there, it is compared in full like any other', recordExported.problems.length === 0 && recordExported.compared === 1 && recordExported.unexported.length === 0, recordExported.problems.join(' | '));
const recordStale = clone(recordExport);
recordStale.nodes[0].parameters = { ...recordStale.nodes[0].parameters, changed: true };
const recordDiffers = inScratch({ 'record-a-stream.js': 'record-a-stream.js' }, { 'record-a-stream.json': recordStale });
ok('and an export of it that differs from the source fails', mentions(recordDiffers.problems, `record-a-stream.js against record-a-stream.json: node '${recordStale.nodes[0].name}'.parameters.changed`), recordDiffers.problems.join(' | '));
// A review finding: the exemption covers only the missing export. The code of an exempt source is still checked, so the
// case fails if the exemption is ever moved above the check of the code. The backslashes are those of this file: the
// source reads \\u2028, and the code of the node \u2028.
const plain = read('../src/record-a-stream.js');
const escaped = plain.replace('const row = $input.first().json;', () => 'const sep = /[\\\\u2028]/; const row = $input.first().json;');
const escapedRoot = mkdtempSync(path.join(scratch, 'root-'));
mkdirSync(path.join(escapedRoot, 'workflows', 'src'), { recursive: true });
writeFileSync(path.join(escapedRoot, 'workflows', 'src', 'record-a-stream.js'), escaped);
const escapedExempt = check(escapedRoot, ONLY_TO_RECORD);
ok('an exempt source without its export whose Code node holds a four-digit escape still gives a code problem', escaped !== plain
  && mentions(escapedExempt.problems, "record-a-stream.js: the code of node 'Prepare the recording' holds \\u2028") && escapedExempt.compared === 0
  && JSON.stringify(escapedExempt.unexported) === '["record-a-stream.js"]', escapedExempt.problems.join(' | '));
// The command line calls check() with no list, so its default is the list a deployed source meets. With that default,
// a source on no list of its own still needs its export, which fails a default that exempts anything.
const defaultRoot = mkdtempSync(path.join(scratch, 'root-'));
mkdirSync(path.join(defaultRoot, 'workflows', 'src'), { recursive: true });
copyFileSync(new URL('../src/record-a-stream.js', import.meta.url), path.join(defaultRoot, 'workflows', 'src', 'record-a-stream.js'));
const byDefault = check(defaultRoot);
ok('with no list given, as the command line calls it, a source without its export fails', mentions(byDefault.problems, 'record-a-stream.js: no export named record-a-stream.json')
  && byDefault.unexported.length === 0, byDefault.problems.join(' | '));
rmSync(scratch, { recursive: true, force: true });

// ---------------------------------------------------------------- the rules of an export (scripts/export-workflow.py)

const LOOP = read('../issue-to-pull-request.json');
const loop = JSON.parse(LOOP);
const text = (v) => JSON.stringify(v, null, 2);
const says = (problems, part) => problems.some((p) => p.includes(part));
ok('the loop\'s export passes the rules for an export', exportProblems('x.json', LOOP).length === 0);
ok('an export without a source is held to the same rules', exportProblems('export-a-workflow.json', read('../export-a-workflow.json')).length === 0
  && says(exportProblems('export-a-workflow.json', read('../export-a-workflow.json').replace('"nodes"', '"pinData": {}, "nodes"')), 'fields outside the allow list'));
let x = clone(loop); x.id = 'abc'; x.staticData = {};
ok('a field outside the allow list is refused', says(exportProblems('x.json', text(x)), 'fields outside the allow list: ["id","staticData"]'));
x = clone(loop); x.nodes.find((n) => n.credentials).credentials = { githubAppApi: { id: '12', name: 'GitHub App account' } };
ok('a credential with more than its name is refused', says(exportProblems('x.json', text(x)), 'carries more than a credential\'s name'));
x = clone(loop); x.nodes.find((n) => n.credentials).credentials = { githubAppApi: { id: '12' } };
ok('and so is one with an id in place of its name', says(exportProblems('x.json', text(x)), 'carries more than a credential\'s name'));
x = clone(loop); x.nodes.find((n) => n.type === 'n8n-nodes-base.webhook').parameters.path = 'abc';
ok('a webhook with a path of its own is refused', says(exportProblems('x.json', text(x)), 'still has its webhook path'));
x = clone(loop); delete x.nodes.find((n) => n.type === 'n8n-nodes-base.webhook').parameters.path;
ok('and so is one with no path at all', says(exportProblems('x.json', text(x)), 'still has its webhook path'));
for (const [what, planted] of [
  ['an email address', 'someone@example.org'],
  ['something shaped like a key', 'sk-ant-abcdefgh12'],
  ['something shaped like a key', 'github_pat_0123456789'],
  ['a private key', '-----BEGIN RSA PRIVATE KEY-----'],
  ['a bearer token', 'Bearer abcdefghijklmnopqrstuvwxyz'],
  ['a webhook path', '/webhook-test/0123456789abcdef0123'],
]) {
  x = clone(loop); x.nodes.find((n) => n.type === 'n8n-nodes-base.stickyNote').parameters.content += ' ' + planted;
  ok('an export that holds ' + what + ' is refused (' + planted.slice(0, 12) + ')', says(exportProblems('x.json', text(x)), 'holds ' + what));
}
// Malformed exports, on the loop's export and on each export that has no source.
for (const file of ['issue-to-pull-request.json', 'export-a-workflow.json', 'file-backlog-issues-in-linear.json', 'store-loop-configuration.json']) {
  const e = JSON.parse(read('../' + file));
  const anyNode = e.nodes.find((n) => n.type !== 'n8n-nodes-base.stickyNote');
  const hook = e.nodes.find((n) => n.type === 'n8n-nodes-base.webhook');
  let y = clone(e); y.nodes = Object.fromEntries(y.nodes.map((n) => [n.name, n]));
  if (hook) y.nodes[hook.name].parameters.path = 'a-real-path';
  ok(file + ': nodes that are not a list are refused', says(exportProblems(file, text(y)), 'nodes is not a list'));
  y = clone(e); y.nodes.find((n) => n.name === anyNode.name).credentials = [{ name: 'GitHub App account' }];
  ok(file + ': credentials written as a list are refused', says(exportProblems(file, text(y)), 'credentials that are not an object'));
  y = clone(e); y.nodes.find((n) => n.name === anyNode.name).credentials = { githubAppApi: { name: 12 } };
  ok(file + ': a credential whose name is not a text is refused', says(exportProblems(file, text(y)), 'whose name is not a text'));
  y = clone(e); y.nodes.find((n) => n.name === anyNode.name).credentials = { githubAppApi: 'GitHub App account' };
  ok(file + ': a credential that is not an object is refused', says(exportProblems(file, text(y)), "carries more than a credential's name"));
  y = clone(e); y.nodes.push('a node');
  ok(file + ': a node that is not an object is refused', says(exportProblems(file, text(y)), 'a node that is not an object'));
  y = clone(e); y.nodes.push(null);
  ok(file + ': a null among the nodes is refused, not a crash', takes(() => exportProblems(file, text(y))) === true && says(exportProblems(file, text(y)), 'a node that is not an object'));
  ok(file + ': the export as it stands passes', exportProblems(file, read('../' + file)).length === 0);
}
for (const [how, planted] of [['written with a JSON escape', 'me\\u0040example.org'], ['written with a fullwidth @', 'me\uFF20example.org']]) {
  x = clone(loop); const sticky = x.nodes.find((n) => n.type === 'n8n-nodes-base.stickyNote');
  const written = text(x).replace(JSON.stringify(sticky.parameters.content).slice(0, -1), JSON.stringify(sticky.parameters.content).slice(0, -1) + ' ' + planted);
  ok('an email address ' + how + ' is refused', written !== text(x) && says(exportProblems('x.json', written), 'holds an email address'));
}
x = clone(loop); const [a, b] = x.nodes.filter((n) => n.type !== 'n8n-nodes-base.stickyNote'); b.position = [...a.position];
ok('two nodes on one place of the canvas are refused', says(exportProblems('x.json', text(x)), '2 nodes stand on one place'));
x = clone(loop); const notes = x.nodes.filter((n) => n.type === 'n8n-nodes-base.stickyNote'); notes[1].position = [...notes[0].position];
ok('two sticky notes may share a place, since a lane is drawn round its nodes', exportProblems('x.json', text(x)).length === 0);

// ---------------------------------------------------------------- one sticky for each lane, and the full comparison

const graph = buildSource(read('../src/issue-to-pull-request.js'), 'issue-to-pull-request.js');
const against = (e) => compare('issue-to-pull-request.js', graph, 'issue-to-pull-request.json', e);
ok('the loop\'s export is its built graph', against(loop).length === 0);
ok('an export whose nodes are not a list is compared without a crash, and fails', says(against({ ...clone(loop), nodes: {} }), 'is not in the export'));
ok('the source draws one sticky note for each lane', graph.nodes.filter((n) => n.type === 'n8n-nodes-base.stickyNote').length === 15
  && graph.nodes.filter((n) => n.type === 'n8n-nodes-base.stickyNote').every((n) => n.name.startsWith('Note: ')));
x = clone(loop); x.nodes = x.nodes.filter((n) => n.name !== 'Note: Budget');
ok('an export without the sticky note of a lane fails', says(against(x), "node 'Note: Budget' is not in the export"));
x = clone(loop); x.nodes.push({ ...clone(x.nodes.find((n) => n.name === 'Note: Budget')), name: 'Note: Budget again', id: 'n' });
ok('and so does one with a second sticky note for a lane', says(against(x), "node 'Note: Budget again' is not in the source"));
x = clone(loop); x.nodes.find((n) => n.name === 'Note: Budget').parameters.content += '.';
ok('and one whose lane says something else', says(against(x), "node 'Note: Budget'.parameters.content"));
const node = (e, name) => e.nodes.find((n) => n.name === name);
const changes = [
  ['the type of a node', (e) => { node(e, 'Read the stop switch').type = 'n8n-nodes-base.httpRequestTool'; }, '.type'],
  ['its typeVersion', (e) => { node(e, 'Read the stop switch').typeVersion = 4.2; }, '.typeVersion'],
  ['a parameter', (e) => { node(e, 'Read the stop switch').parameters.options.timeout = 15001; }, '.parameters.options.timeout'],
  ['a parameter that is added', (e) => { node(e, 'Read the stop switch').parameters.sendQuery = true; }, '.parameters.sendQuery'],
  ['a parameter that is taken away', (e) => { delete node(e, 'Read the stop switch').parameters.method; }, '.parameters.method'],
  ['an expression', (e) => { node(e, 'Loop stopped?').parameters.conditions.conditions[0].leftValue += ' '; }, '.parameters.conditions.conditions[0].leftValue'],
  ['a node setting', (e) => { delete node(e, 'Read the stop switch').onError; }, '.onError'],
  ['a setting that is added', (e) => { node(e, 'Read the stop switch').executeOnce = true; }, '.executeOnce'],
  ['a field the builder does not know', (e) => { node(e, 'Read the stop switch').webhookId = 'abc'; }, '.webhookId'],
  ['a position the source gives', (e) => { node(e, 'Read the stop switch').position = [0, 0]; }, '.position'],
  ['the code of a Code node', (e) => { node(e, 'Parse configuration').parameters.jsCode += '\n'; }, '.parameters.jsCode'],
];
for (const [what, change, part] of changes) {
  x = clone(loop); change(x);
  ok('a change to ' + what + ' fails', says(against(x), part), against(x).join(' | '));
}
x = clone(loop); x.name = 'Issue to a pull request';
ok('a change to the name of the workflow fails', says(against(x), 'the workflow is named'));
x = clone(loop); x.nodes = x.nodes.filter((n) => n.name !== 'Run now');
ok('an export without a node of the source fails', says(against(x), "node 'Run now' is not in the export"));
x = clone(loop); x.nodes.push({ ...clone(node(x, 'Run now')), name: 'Run later', position: [9999, 9999] });
ok('an export with a node the source does not have fails', says(against(x), "node 'Run later' is not in the source"));

// Connections: every output of every node, the order of its targets, and nothing besides.
const conn = (e) => e.connections;
const connectionChanges = [
  ['an IF node\'s outputs swapped', (e) => { conn(e)['Loop stopped?'].main = [conn(e)['Loop stopped?'].main[1], []]; }, "'Loop stopped?' main output"],
  ['an edge taken away', (e) => { conn(e)['Read the stop switch'].main[0] = []; }, "'Read the stop switch' main output 0"],
  ['an edge added', (e) => { conn(e)['Read the stop switch'].main[0].push({ node: 'Build the record', type: 'main', index: 0 }); }, "'Read the stop switch' main output 0"],
  ['an edge to another node', (e) => { conn(e)['Read the stop switch'].main[0][0].node = 'Build the record'; }, "'Read the stop switch' main output 0"],
  ['an edge to another input', (e) => { conn(e)['Read the stop switch'].main[0][0].index = 1; }, "'Read the stop switch' main output 0"],
  ['an edge from an output the source does not use', (e) => { conn(e)['Loop stopped?'].main[0] = [{ node: 'Build the record', type: 'main', index: 0 }]; }, "'Loop stopped?' main output 0"],
  ['a connection of another kind', (e) => { conn(e)['Run now'].ai_tool = [[{ node: 'Read configuration', type: 'ai_tool', index: 0 }]]; }, "'Run now' ai_tool output 0"],
  ['an edge from a node with none in the source', (e) => { conn(e)['Write the notice'] = { main: [[{ node: 'Run now', type: 'main', index: 0 }]] }; }, "'Write the notice' main output 0"],
];
for (const [what, change, part] of connectionChanges) {
  x = clone(loop); change(x);
  const found = against(x);
  ok('a connection change fails: ' + what, says(found, part), found.join(' | '));
}

// The fields n8n fills in itself, and nothing more.
ok('the ignore list is the one named in the check', JSON.stringify(IGNORED) === JSON.stringify({ node: ['id'], positionWhenSourceGivesNone: true, emptyOutputAsNull: true, top: ['description', 'nodeGroups'] }));
x = clone(loop); x.nodes.forEach((n) => { n.id = 'other'; });
ok('a node id that n8n gave is not compared', against(x).length === 0);
// A node's credentials and the workflow's settings are compared (D-094).
x = clone(loop); node(x, 'Get check runs').credentials = { githubAppApi: { name: 'Another account' } };
ok('a credential with another name fails', says(against(x), "node 'Get check runs'.credentials.githubAppApi.name"));
x = clone(loop); node(x, 'Get check runs').credentials = { githubApi: { name: 'GitHub App account' } };
ok('a credential of another type fails', says(against(x), "node 'Get check runs'.credentials.githubApi"));
x = clone(loop); delete node(x, 'Get check runs').credentials;
ok('a credential missing from the export fails', says(against(x), "node 'Get check runs'.credentials"));
x = clone(loop); node(x, 'Build the record').credentials = { linearApi: { name: 'Linear account' } };
ok('a credential the source does not name fails', says(against(x), "node 'Build the record'.credentials"));
x = clone(loop); x.settings.timezone = 'UTC';
ok('a changed setting fails', says(against(x), 'settings.timezone'));
x = clone(loop); delete x.settings.executionTimeout;
ok('a setting missing from the export fails', says(against(x), 'settings.executionTimeout'));
x = clone(loop); x.settings.saveManualExecutions = false;
ok('a setting the source does not give fails', says(against(x), 'settings.saveManualExecutions'));
const refuses = (f, part) => { const m = takes(f); return typeof m === 'string' && m.includes(part); };
const built = (body) => () => buildSource("import { workflow, newCredential, node } from '@n8n/workflow-sdk';\n" + body, 'x.js');
const one = (cred, settings = '') => built(`export default workflow('x', 'X'${settings}).add(node({ type: 't', version: 1, config: { name: 'A', credentials: ${cred} } }));`);
ok('a source names a credential with newCredential', JSON.stringify(one("{ linearApi: newCredential('Linear account') }")().node('A').credentials) === '{"linearApi":{"name":"Linear account"}}');
ok('a credential by id in a source is refused', refuses(one("{ linearApi: newCredential('Linear account', '12') }"), 'an id is never given'));
ok('a credential written out by hand is refused', refuses(one("{ linearApi: { id: '12', name: 'Linear account' } }"), "not given by newCredential"));
ok('credentials that are not an object are refused', refuses(one("[newCredential('Linear account')]"), 'not an object of credential types'));
ok('the settings in a source are the third argument of workflow()', JSON.stringify(one("{ linearApi: newCredential('L') }", ", { timezone: 'Europe/Oslo' }")().settings) === '{"timezone":"Europe/Oslo"}');
ok('settings in the options form are refused', refuses(one("{ linearApi: newCredential('L') }", ", { settings: { timezone: 'UTC' } }"), 'not an object of plain values'));
ok('a setting that is not a plain value is refused', refuses(one("{ linearApi: newCredential('L') }", ", { errorWorkflow: { id: 1 } }"), 'not an object of plain values'));
x = clone(loop); conn(x)['Loop stopped?'].main[0] = [];
ok('an output with nothing on it is the same as null', JSON.stringify(conn(loop)['Loop stopped?'].main[0]) === 'null' && against(x).length === 0);
const probe = JSON.parse(read('../probe-a-writer.json'));
const probeGraph = buildSource(read('../src/probe-a-writer.js'), 'probe-a-writer.js');
x = clone(probe); node(x, 'Prepare probe').position = [1, 2];
ok('a position the source does not give is n8n\'s to choose', probeGraph.node('Prepare probe').position === undefined
  && compare('probe-a-writer.js', probeGraph, 'probe-a-writer.json', x).length === 0);

// ---------------------------------------------------------------- the four-digit escape

ok('a four-digit escape at U+00A0 or above is found', JSON.stringify(changedOnTheWay('/[\\u2028\\u00a0]/.test(s)')) === '["2028","00a0"]');
ok('the brace form, an escape below U+00A0, a surrogate and an escaped backslash pass', changedOnTheWay('/[\\u{2028}]/u; "\\u0041"; "\\ud83d"; "\\\\u2028"').length === 0);
ok('and an odd run of backslashes is still an escape', JSON.stringify(changedOnTheWay('"\\\\\\u2028"')) === '["2028"]');
ok('U+2028 or U+2029 as a character is found too', changedOnTheWay('/[' + String.fromCharCode(0x2028) + ']/').length === 1 && changedOnTheWay('x' + String.fromCharCode(0x2029)).length === 1);

// A small source for the cases that need one. The backslashes below are those of this file: the source reads \\u2028.
const sourceWith = (jsCode, before = '') => `import { workflow, node, trigger, ifElse, expr, sticky } from '@n8n/workflow-sdk';
${before}
const start = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'Start', position: [0, 0] } });
const work = node({ type: 'n8n-nodes-base.code', version: 2, config: { name: 'Work', position: [224, 0], parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: \`${jsCode}\` } } });
export default workflow('small', 'Small').add(start).to(work);
`;
const small = (jsCode, before) => buildSource(sourceWith(jsCode, before), 'small.js');
ok('the code of a Code node with a four-digit escape is refused, with the reason', says(codeProblems('small.js', small('return /[\\\\u2028]/.test("x");')), 'holds \\u2028. Write the brace form')
  && says(codeProblems('small.js', small('return /[\\\\u2028]/.test("x");')), 'ends the line'));
ok('the escape written once in the template, which gives the character itself, is refused too', says(codeProblems('small.js', small('return /[\\u2028]/.test("x");')), 'U+2028 as a character'));
ok('the brace form passes', codeProblems('small.js', small('return /[\\\\u{2028}]/u.test("x");')).length === 0);
ok('and the check runs it on every source in the repository', today.problems.every((p) => !p.includes('Write the brace form')));

// ---------------------------------------------------------------- a template now reads as JavaScript reads it

const exportOf = (g, code) => ({ name: 'Small', nodes: [{ ...g.nodes[0], id: '1' }, { ...g.nodes[1], id: '2', parameters: { ...g.nodes[1].parameters, jsCode: code } }], connections: { Start: { main: [[{ node: 'Work', type: 'main', index: 0 }]] } } });
const templated = small('const limit = ${LIMIT}; return [{ json: { label: \\`\\${limit} items\\` } }];', 'const LIMIT = 40;');
ok('a ${ in the template of a Code node is filled in as n8n fills it in', templated.node('Work').parameters.jsCode === 'const limit = 40; return [{ json: { label: `${limit} items` } }];', templated.node('Work').parameters.jsCode);
ok('an export with that code agrees with the source', compare('small.js', templated, 'small.json', exportOf(templated, 'const limit = 40; return [{ json: { label: `${limit} items` } }];')).length === 0);
ok('and an export with the template unfilled does not', says(compare('small.js', templated, 'small.json', exportOf(templated, 'const limit = ${LIMIT}; return [{ json: { label: `${limit} items` } }];')), '.parameters.jsCode'));
ok('an escaped backtick and backslash in the template read as one character each', small('const q = "\\`"; const s = "\\\\";').node('Work').parameters.jsCode === 'const q = "`"; const s = "\\";');

// The order of the targets of one output is compared, on a source whose output leads to two nodes.
const fan = buildSource(`import { workflow, node, trigger } from '@n8n/workflow-sdk';
const s = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'S', position: [0, 0] } });
const a = node({ type: 'n8n-nodes-base.noOp', version: 1, config: { name: 'A', position: [224, 0] } });
const b = node({ type: 'n8n-nodes-base.noOp', version: 1, config: { name: 'B', position: [224, 192] } });
export default workflow('fan', 'Fan').add(s).to(a).add(s).to(b);`, 'fan.js');
const fanExport = (order) => ({ name: 'Fan', nodes: fan.nodes.map((n, k) => ({ ...n, id: String(k) })), connections: { S: { main: [order.map((name) => ({ node: name, type: 'main', index: 0 }))] } } });
ok('one output that leads to two nodes keeps them in the order the source names them', JSON.stringify(fan.connections.S.main[0].map((e) => e.node)) === '["A","B"]'
  && compare('fan.js', fan, 'fan.json', fanExport(['A', 'B'])).length === 0);
ok('and an export with the targets in another order fails', says(compare('fan.js', fan, 'fan.json', fanExport(['B', 'A'])), "'S' main output 0"));

// ---------------------------------------------------------------- an escape that loses its backslash

// The backslashes below are those of this file: '\\s' is the source's \s, and '\\\\s' its \\s.
const lostIn = (jsCode, before) => lostEscapes('small.js', sourceWith(jsCode, before));
const lost = lostIn("return [{ json: { t: 'changes  '.replace(/\\s+$/, '') } }];");
ok('an escape that a template literal reads as its letter alone is found, with the line of the source and what the node holds',
  lost.length === 1 && says(lost, 'small.js:4: node \'Work\'.parameters.jsCode holds') && says(lost, "replace(/s+$/, '')") && says(lost, 'write the backslash twice'), lost.join(' | '));
ok('the same escape written twice passes, and the code then strips the white space and keeps the s',
  lostIn("return [{ json: { t: 'changes  '.replace(/\\\\s+$/, '') } }];").length === 0
  && small("return [{ json: { t: 'changes  \\\\n'.replace(/\\\\s+$/, '') } }];").node('Work').parameters.jsCode === "return [{ json: { t: 'changes  \\n'.replace(/\\s+$/, '') } }];");
const kinds = ['\\d', '\\w', '\\S', '\\D', '\\W', '\\B', '\\.', '\\/', '\\(', '\\[', '\\-', '\\b'];
const eachKind = kinds.map((k) => lostIn(`return [{ json: { ok: /a${k}z/.test('x') } }];`).length);
ok('so is each other escape that loses its backslash, and \\b, which a template reads as a backspace', eachKind.every((n) => n === 1), JSON.stringify(eachKind));
const dollar = lostIn("return [{ json: { ok: /a\\$/.test('a$') } }];");
ok('an escaped dollar sign not followed by a brace loses its backslash too, and is found', dollar.length === 1 && says(dollar, "/a$/.test"), dollar.join(' | '));
const backspace = lostIn("return [{ json: { ok: /\\bword/.test('a word') } }];");
ok('a lost \\b is named with its line in the source, though the node holds a backspace there', backspace.length === 1 && says(backspace, 'small.js:4: '), backspace.join(' | '));
ok('two such escapes on one line are one problem, and two lines two', lostIn("const a = /\\d\\w/;\nconst b = /\\s/;\nreturn [];").length === 2);
ok('an escape that a template gives a meaning, an escaped backslash and an odd run of three are told apart',
  lostIn('const q = "\\`"; const d = "\\${"; const s = /\\\\s/; return [];').length === 0 && lostIn('const s = /\\\\\\s/; return [];').length === 1);
ok('an escape outside every template literal, in a comment or a regular expression of the source, is not counted',
  lostIn('return [];', '// a regular expression such as /\\s+$/ outside a template\nconst outside = /\\s+$/.test(" ");').length === 0);
const loopSource = read('../src/issue-to-pull-request.js');
const undone = loopSource.split("asked = cut(clean(asked).replace(/\\\\s+$/, '')").join("asked = cut(clean(asked).replace(/\\s+$/, '')");
const undoneLost = lostEscapes('issue-to-pull-request.js', undone);
ok('in the loop, the escape of Pick one issue written once again is found, with its line', undoneLost.length === 1 && says(undoneLost, "issue-to-pull-request.js:") && says(undoneLost, "'Pick one issue'.parameters.jsCode holds \"asked = cut(clean(asked).replace(/s+$/, '')"), undoneLost.join(' | '));
const allSources = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.js'));
const everyLost = allSources.flatMap((f) => lostEscapes(f, read('../src/' + f)));
ok('no template literal of any source holds an escape that loses its backslash', allSources.length >= 10 && everyLost.length === 0, everyLost.join(' | '));
ok('and the check runs it on every source in the repository', today.problems.every((p) => !p.includes('write the backslash twice')));

// ---------------------------------------------------------------- what the builder refuses rather than guesses

const builds = (body) => takes(() => buildSource(`import { workflow, node, trigger, ifElse, expr, sticky } from '@n8n/workflow-sdk';\n${body}`, 'b.js'));
const t = "const s = trigger({ type: 'n8n-nodes-base.manualTrigger', version: 1, config: { name: 'S' } });\n";
const i = "const i = ifElse({ version: 2.2, config: { name: 'I' } });\nconst a = node({ type: 'x', version: 1, config: { name: 'A' } });\nconst b = node({ type: 'x', version: 1, config: { name: 'B' } });\n";
ok('a source that builds', builds(t + i + 'export default workflow("w", "W").add(s).to(i.onTrue(a).onFalse(b));') === true);
ok('an IF output named twice is refused', /named twice/.test(builds(t + i + 'export default workflow("w", "W").add(s).to(i.onTrue(a).onTrue(b));')));
ok('.to() after an IF node is refused', /after the IF node/.test(builds(t + i + 'export default workflow("w", "W").add(s).to(i).to(a);')));
ok('two nodes of one name are refused', /two nodes named/.test(builds(t + 'const a = node({ type: "x", version: 1, config: { name: "A" } });\nconst c = node({ type: "x", version: 1, config: { name: "A" } });\nexport default workflow("w", "W").add(s).to(a).to(c);')));
ok('a config field the builder does not know is refused', /not one this builder knows/.test(builds("const s = trigger({ type: 'x', version: 1, config: { name: 'S', webhookId: 'w' } });\nexport default workflow('w', 'W').add(s);")));
ok('a node without a version is refused', /no version/.test(builds("const s = trigger({ type: 'x', config: { name: 'S' } });\nexport default workflow('w', 'W').add(s);")));
ok('a sticky note placed round nodes is refused', /round nodes/.test(builds(t + "export default workflow('w', 'W').add(s).add(sticky('x', [s], { name: 'N' }));")));
ok('an import of anything but the SDK is refused', /besides the SDK/.test(takes(() => buildSource("import { workflow } from '@n8n/workflow-sdk';\nimport fs from 'node:fs';\nexport default workflow('w', 'W');", 'b.js'))));
ok('a source whose default export is not a workflow is refused', /not a workflow/.test(builds('export default 1;')));
ok('a node the source makes and never adds or connects is refused', /made and never added or connected: Orphan/.test(builds(t + "const lone = node({ type: 'x', version: 1, config: { name: 'Orphan' } });\nexport default workflow('w', 'W').add(s);")));
ok('and so is a sticky note that is never added', /never added or connected: N/.test(builds(t + "const n = sticky('x', [], { name: 'N' });\nexport default workflow('w', 'W').add(s);")));

// The stamp of a workflow (D-092): the build writes the hash of the source and the helper module where the source leaves
// a place for it, in the built graph and in the source that goes to n8n alike, so that a deploy of the workflow alone
// gives its rows another stamp.
const pullSource = read('../src/issue-to-pull-request.js');
const stamp = workflowStamp(pullSource);
const stampedCode = graph.nodes.filter((n) => typeof n.parameters.jsCode === 'string' && n.parameters.jsCode.includes('const WORKFLOW_SHA = '));
ok('the build writes the stamp of the source into each place it leaves for it, and leaves no place empty', /^[0-9a-f]{16}$/.test(stamp) && pullSource.includes(WORKFLOW_SHA_MARK)
  && stampedCode.length === 2 && stampedCode.every((n) => n.parameters.jsCode.includes("const WORKFLOW_SHA = '" + stamp + "';")) && !JSON.stringify(graph.nodes).includes('__WORKFLOW_SHA__'));
ok('the source that goes to n8n holds the same stamp', inlineSource(pullSource).includes("const WORKFLOW_SHA = '" + stamp + "';") && !inlineSource(pullSource).includes(WORKFLOW_SHA_MARK));
ok('a change to the source, a comment included, or to the helpers gives another stamp, and a source without a place is left as it is',
  workflowStamp(pullSource + '// x\n') !== stamp && workflowStamp(pullSource, 'other helpers') !== stamp && stampSource('const a = 1;\n') === 'const a = 1;\n');

end();
