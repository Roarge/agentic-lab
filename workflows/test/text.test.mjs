// The helpers that the Code nodes share, in workflows/src/lib/text.js, and how a node gets them. Each helper is tested on
// its behaviour, as the text a node gets, and every Code node that names a helper is shown to hold that text and no other
// copy of it.
import { readFileSync, readdirSync } from 'node:fs';
import { buildSource, helpersOf, inlineHelpers, inlineSource, HELPERS_FILE } from '../build/graph.mjs';
import { changedOnTheWay } from '../../scripts/check-workflows.mjs';
import { cases as counter, graphOf } from './lib.mjs';

const { ok, end } = counter();
const takes = (f) => { try { f(); return true; } catch (e) { return e.message; } };
const helpers = helpersOf();
const MODULE = readFileSync(HELPERS_FILE, 'utf8');
const emoji = String.fromCodePoint(0x1f600);
const tick = String.fromCharCode(96);

ok('the module holds the twelve helpers, in this order', JSON.stringify([...helpers.keys()]) === JSON.stringify(['cut', 'ran', 'handed', 'inert', 'plainInert', 'shown', 'clean', 'keysInert', 'plainName', 'weakenedWays', 'diffFiles', 'unanswered']));
ok('the module loads as a module, with each helper exported', await import('../src/lib/text.js').then((m) => [...helpers.keys()].every((k) => k in m)));
ok('no helper holds a four-digit escape that n8n would turn into the character', [...helpers.values()].every((h) => changedOnTheWay(h.comment + h.body).length === 0));

// A helper as a node gets it, with the names the node has to define given here.
const evaluate = (lines, scope = {}, result = 'null') => {
  const code = inlineHelpers(lines.map((l) => '// text.js: ' + l).join('\n') + '\nreturn ' + result + ';', helpers);
  return new Function(...Object.keys(scope), code)(...Object.values(scope));
};

// ---------------------------------------------------------------- cut

const cut = evaluate(['cut'], {}, 'cut');
ok('cut keeps a text no longer than the length whole', cut('abc', 3) === 'abc' && cut('abc', 5) === 'abc' && cut('ab' + emoji, 4) === 'ab' + emoji && cut(12, 5) === '12');
ok('cut steps back before a pair it would split', cut('ab' + emoji + 'c', 3) === 'ab' && cut('ab' + emoji + 'c', 4) === 'ab' + emoji && cut(emoji + emoji, 3) === emoji);
ok('cut never leaves half a character', Array.from({ length: 12 }, (x, n) => cut(('a' + emoji).repeat(5), n + 1)).every((t) => t.isWellFormed()));

// ---------------------------------------------------------------- ran

const ranWith = ($) => evaluate(['ran'], { $ }, 'ran');
ok('ran is true for a node n8n says has run', ranWith(() => ({ isExecuted: true }))('A') === true);
ok('and false for one that has not, or that n8n does not know', ranWith(() => ({ isExecuted: false }))('A') === false
  && ranWith(() => { throw new Error('no node'); })('A') === false && ranWith(() => ({ isExecuted: 'yes' }))('A') === false);

// ---------------------------------------------------------------- handed

const nodesOf = (ranNodes, pickJson) => (name) => ({
  isExecuted: ranNodes.has(name),
  first: () => ({ json: name === 'Pick one issue' ? pickJson : { from: name, run: 'first' } }),
  last: () => ({ json: { from: name, run: 'last' } }),
});
const handedWith = (ranNodes, pickJson) => evaluate(['ran', 'handed'], { $: nodesOf(ranNodes, pickJson) }, 'handed');
const takeover = { takeover: { handover: { 'Assess run': { ok: true, kept: 1 } } } };
ok('handed gives the last output of a node that ran here', JSON.stringify(handedWith(new Set(['Assess run', 'Pick one issue']), takeover)('Assess run')) === '{"from":"Assess run","run":"last"}');
ok('and a node that did not run here gives what the execution that handed the review over kept of it', JSON.stringify(handedWith(new Set(['Pick one issue']), takeover)('Assess run')) === '{"ok":true,"kept":1}');
ok('and null for a node neither execution ran, or in an execution that took nothing over', handedWith(new Set(['Pick one issue']), takeover)('Read CI') === null
  && handedWith(new Set(['Pick one issue']), { stage: 'write' })('Assess run') === null && handedWith(new Set(), takeover)('Assess run') === null
  && handedWith(new Set(['Pick one issue']), { takeover: { handover: Object.create({ 'Assess run': 1 }) } })('Assess run') === null);

// ---------------------------------------------------------------- inert, and the plain helper that quotes a model's text

const pick = { issue: { key: 'ROA-11' } };
const quoting = evaluate(['cut', 'inert', 'plainInert as plain', 'shown'], { team: 'ROA', pick, tick }, '{ inert, plain, shown }');
ok('inert breaks a mention, a link, an image, a tag, an entity and a GitHub reference', quoting.inert('@user https://x.example <b>&amp; #12 GH-3 www.x.example ![a](b)')
  === '@ user https: //x.example  b & amp; # 12 GH- 3 www. x.example ! [a] (b)', quoting.inert('@user https://x.example <b>&amp; #12 GH-3 www.x.example ![a](b)'));
ok('inert breaks the key of another issue of the team, in any case, and keeps the issue\'s own and other teams\'', quoting.inert('ROA-12 roa-13 ROA-11 ABC-4') === 'ROA- 12 roa- 13 ROA-11 ABC-4');
ok('plainInert takes out every character that hides or turns text', quoting.plain('a' + String.fromCharCode(0x200b) + 'b' + String.fromCharCode(0x202e) + 'c' + String.fromCharCode(0xad) + 'd') === 'abcd');
ok('plainInert puts the text on one line, made inert', quoting.plain('  one\n\ttwo\r\n @x ') === 'one two @ x');
ok('plainInert cuts at 1000 characters between two characters', quoting.plain('x'.repeat(999) + emoji).length === 999 && quoting.plain('y'.repeat(2000)).length === 1000);
ok('shown quotes a path as code on one line, with a backtick in it made a quote, cut at 200', quoting.shown('a' + tick + 'b\nc') === tick + "a'b c" + tick
  && quoting.shown('p'.repeat(300)).length === 202);

// ---------------------------------------------------------------- clean and keysInert, for text that keeps its lines

const keeping = evaluate(['clean', 'keysInert', 'plainInert as plain', 'cut', 'inert'], { team: 'ROA', pick, tick }, '{ clean, keysInert, plain }');
const classOf = (name) => { const b = helpers.get(name).body; return b.slice(b.indexOf('/['), b.indexOf(']/gu') + 4); };
ok('clean takes out the very characters plainInert takes out, by the same list', classOf('clean').length > 200 && classOf('clean') === classOf('plainInert'));
ok('clean keeps the line breaks, the tabs and the spacing', keeping.clean('a\n\tb  c' + String.fromCharCode(0x200b) + String.fromCharCode(0x202e) + '\r') === 'a\n\tb  c');
ok('keysInert breaks the key of another issue of the team, in any case, and keeps the rest as it is', keeping.keysInert('ROA-12 roa-13 ROA-11 ABC-4 @x <b> a > b') === 'ROA- 12 roa- 13 ROA-11 ABC-4 @x <b> a > b');
ok('and breaks a key as inert does', ['ROA-12', 'xROA-12', 'ROA-1x', '(roa-99)', 'ROA-11'].every((t) => keeping.keysInert(t) === quoting.inert(t)));

// ---------------------------------------------------------------- the plain helper for a person's name

const plainName = evaluate(['cut', 'plainName'], {}, 'plainName');
ok('plainName turns control and format characters into spaces, one space for a run', plainName('Ann' + String.fromCharCode(0) + 'e' + String.fromCharCode(0x202e) + '\n\n B') === 'Ann e B');
ok('plainName cuts at 100 characters between two characters', plainName('x'.repeat(99) + emoji).length === 99 && plainName('n'.repeat(300)).length === 100);
ok('the two plain helpers differ: a name is not made inert, and a hidden character becomes a space in it but goes in a quote',
  plainName('@ann ROA-12') === '@ann ROA-12' && quoting.plain('@ann ROA-12') === '@ ann ROA- 12'
  && plainName('a' + String.fromCharCode(0x200b) + 'b') === 'a b' && quoting.plain('a' + String.fromCharCode(0x200b) + 'b') === 'ab');

// ---------------------------------------------------------------- the words for a weakened check

const ways = evaluate(['weakenedWays as ways'], {}, 'ways');
const load = async (relative) => {
  try {
    return await import(new URL(relative, import.meta.url));
  } catch (e) {
    console.log('FAIL the services are not compiled, so their code cannot be loaded: run npm test first (' + e.message + ')');
    process.exit(1);
  }
};
const { WEAKENED_CHECKS } = await load('../../services/control/dist/src/decisions.js');
ok('the words name the four ways of the control service, in its order', JSON.stringify(Object.keys(ways)) === JSON.stringify([...WEAKENED_CHECKS]), JSON.stringify(Object.keys(ways)));
ok('each way is said in plain words with no dash or semicolon', Object.values(ways).every((w) => typeof w === 'string' && w.length > 20 && !w.includes(';') && !w.includes(String.fromCharCode(0x2014))));

// ---------------------------------------------------------------- whether a run's provider stopped answering (D-146)

// A run whose model's provider stopped answering: the harness did not complete, the proxy forwarded at least one request,
// and the last request the proxy logged got no answer. No response and a timeout count, and so do 408, 429, every 5xx and
// 529. A refused key, a request refused for what it held and a request that was answered do not.
const unanswered = evaluate(['unanswered'], {}, 'unanswered');
const entry = (id, status, extra = {}) => ({ id, status, outcome: status === null ? 'upstream_failed' : 'completed', flags: [], ...extra });
const usageOf = (log, extra = {}) => ({ requests: { forwarded: log.length, in_flight: 0, upstream_failures: 0 }, log, log_entries_dropped: 0, ...extra });
const failedRun = { outcome: 'error' };
for (const [label, status] of [['no response', null], ['an overloaded provider, 529', 529], ['a fault on the far side, 503', 503], ['a limit on requests, 429', 429], ['a timeout, 408', 408], ['a fault, 500', 500]]) {
  ok('unanswered: the last request got ' + label, unanswered(usageOf([entry(1, 200), entry(2, status)]), failedRun) === true);
}
ok('unanswered: a request whose answer stopped coming in time counts as one without an answer', unanswered(usageOf([entry(1, 200, { outcome: 'incomplete', flags: ['upstream_timeout'] })]), failedRun) === true);
ok('unanswered: the last request by its id, whatever the order of the log', unanswered(usageOf([entry(3, 529), entry(2, 200)]), failedRun) === true
  && unanswered(usageOf([entry(3, 200), entry(2, 529)]), failedRun) === false);
ok('unanswered: not when the last request was answered', unanswered(usageOf([entry(1, 529), entry(2, 200)]), failedRun) === false);
ok('unanswered: not when the harness completed, whatever the log says', unanswered(usageOf([entry(1, 529)]), { outcome: 'completed' }) === false);
ok('unanswered: a run that ran out of turns is not completed', unanswered(usageOf([entry(1, 529)]), { outcome: 'max_turns' }) === true);
ok('unanswered: no result from the harness is not completed', unanswered(usageOf([entry(1, null)]), null) === true && unanswered(usageOf([entry(1, null)]), undefined) === true);
ok('unanswered: not when the proxy forwarded nothing', unanswered(usageOf([]), failedRun) === false
  && unanswered({ requests: { forwarded: 0 }, log: [entry(1, 529)] }, failedRun) === false && unanswered({ log: [entry(1, 529)] }, failedRun) === false);
ok('unanswered: not for a refused key or a request refused for what it held', [400, 401, 403, 404, 413, 422].every((s) => unanswered(usageOf([entry(1, s)]), failedRun) === false));
ok('unanswered: not without a usage or a log', unanswered(null, failedRun) === false && unanswered({}, failedRun) === false && unanswered({ requests: { forwarded: 2 }, log: 'x' }, failedRun) === false);
ok('unanswered: a log whose oldest entries were dropped still gives its last', unanswered(usageOf([entry(10001, 200), entry(10002, 529)], { log_entries_dropped: 3 }), failedRun) === true
  && unanswered(usageOf([entry(10001, 529), entry(10002, 200)], { log_entries_dropped: 3 }), failedRun) === false);
ok('unanswered: an entry without a status says nothing either way, and only null is no response', unanswered(usageOf([{ id: 1, outcome: 'completed', flags: [] }]), failedRun) === false
  && unanswered(usageOf([{ id: 1, status: undefined, flags: [] }]), failedRun) === false && unanswered(usageOf([{ id: 1, flags: ['upstream_timeout'] }]), failedRun) === true);
ok('unanswered: an entry that is not an object is passed over', unanswered(usageOf([entry(1, 529), null, 'x']), failedRun) === true);

// ---------------------------------------------------------------- every node holds the module's text, and only that copy

// A copy of a helper is found by its body with all white space taken out, so a copy written compactly, indented or
// under another name counts too. In a source the body is also looked for as the text of a template literal.
const squeeze = (s) => s.replace(/\s+/g, '');
const asTemplate = (s) => s.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
const copiesIn = (code, helper, inSource = false) => {
  const body = helpers.get(helper).body;
  const forms = [...new Set([squeeze(body), ...(inSource ? [squeeze(asTemplate(body))] : [])])];
  return forms.reduce((n, f) => n + squeeze(code).split(f).length - 1, 0);
};
ok('a compact copy of cut is found', copiesIn('const cut=(t,n)=>{const s=String(t);const c=s.charCodeAt(n-1);return s.slice(0,s.length>n&&c>=55296&&c<=56319?n-1:n);};', 'cut') === 1);
ok('a copy under another name is found, for every helper', [...helpers].every(([name, h]) => copiesIn('const other' + name + ' =\n    ' + h.body.split('\n').join('\n      '), name) === 1));
ok('a copy written as the text of a template literal is found in a source', [...helpers].every(([name, h]) => copiesIn('jsCode: `const x = ' + asTemplate(h.body) + '`', name, true) === 1));

const sources = readdirSync(new URL('../src/', import.meta.url)).filter((f) => f.endsWith('.js'));
let named = 0;
for (const file of sources) {
  const graph = graphOf(file);
  for (const node of graph.nodes.filter((n) => typeof n.parameters.jsCode === 'string')) {
    const code = node.parameters.jsCode;
    const used = graph.helpers(node.name);
    named += used.length;
    for (const { helper, local, indent } of used) {
      const h = helpers.get(helper);
      const text = (h.comment + 'const ' + local + ' = ' + h.body).split('\n').map((l) => (l === '' ? l : indent + l)).join('\n');
      ok(`${file}, ${node.name}: holds the module's text of ${helper}`, code.includes(text));
    }
    for (const [helper] of helpers) {
      const copies = copiesIn(code, helper);
      const asNamed = used.filter((u) => u.helper === helper).length;
      ok(`${file}, ${node.name}: no copy of ${helper} but the one it names`, copies === asNamed, `${copies} copies, ${asNamed} named`);
    }
  }
}
ok('the ten sources name the helpers 126 times between them: cut 51, ran 50, handed 5, clean 4, inert and the words for a weakened check 3 each, plainInert, shown, diffFiles and unanswered 2 each, plainName and keysInert once', named === 126, String(named));
for (const file of sources) {
  const text = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
  ok(file + ': holds no hand copy of a helper', [...helpers.keys()].every((name) => copiesIn(text, name, true) === 0));
}

// ---------------------------------------------------------------- the form that goes to n8n

for (const file of sources) {
  const text = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
  const whole = inlineSource(text);
  const a = buildSource(text, file);
  const b = buildSource(whole, file);
  ok(file + ': the source with its helpers written out names none and builds the same graph', !/\/\/ text\.js: /.test(whole)
    && JSON.stringify([a.name, a.nodes, a.connections]) === JSON.stringify([b.name, b.nodes, b.connections]));
}

// ---------------------------------------------------------------- what the builder refuses

const sdk = "import { workflow, node, trigger } from '@n8n/workflow-sdk';\nconst s = trigger({ type: 'x', version: 1, config: { name: 'S' } });\n";
const withCode = (code) => takes(() => buildSource(sdk + 'const c = node({ type: "n8n-nodes-base.code", version: 2, config: { name: "C", parameters: { jsCode: `' + code + '` } } });\nexport default workflow("w", "W").add(s).to(c);', 'b.js'));
ok('a node that names a helper builds', withCode('// text.js: cut\\nreturn [];') === true);
ok('a helper the module does not have is refused', /does not have/.test(withCode('// text.js: cutter\\nreturn [];')));
ok('a helper named twice under one name is refused', /twice/.test(withCode('// text.js: cut\\n// text.js: cut\\nreturn [];')));
ok('a helper line that names no helper is refused', /names no helper/.test(withCode('// text.js: cut and ran\\nreturn [];')));
ok('a block of the module that holds two helpers is refused', /nor one helper/.test(takes(() => helpersOf(MODULE + '\nexport const a = 1;\nexport const b = 2;\n'))));
ok('two helpers of one name are refused', /two helpers named cut/.test(takes(() => helpersOf(MODULE + '\nexport const cut = 1;\n'))));
const ranCut = MODULE.replace('export const ran = (name) => { try {', 'export const ran = (name) => { try {\n\n');
ok('an empty line inside a helper is refused, and does not cut the helper short', ranCut !== MODULE && /ran does not parse on its own/.test(takes(() => helpersOf(ranCut))), takes(() => helpersOf(ranCut)));
ok('a block that is neither a comment nor a helper is refused', /neither a comment nor one helper/.test(takes(() => helpersOf(MODULE + '\nconst loose = 1;\n'))));
ok('a helper that NEEDS does not list is refused', /NEEDS does not say what extra needs/.test(takes(() => helpersOf(MODULE.replace('\n// What each helper needs', '\nexport const extra = 1;\n\n// What each helper needs')))));
ok('NEEDS naming what is not a helper is refused', /NEEDS names gone/.test(takes(() => helpersOf(MODULE.replace('  cut: {},', '  cut: {},\n  gone: {},')))));
ok('a module without NEEDS is refused', /no NEEDS/.test(takes(() => helpersOf(MODULE.slice(0, MODULE.indexOf('\n// What each helper needs'))))));

// What a helper needs from its node, which the build checks.
ok('NEEDS lists every helper a body calls and every name of the node it reads', [...helpers].every(([name, h]) => {
  const calls = ['cut', 'inert', 'plain'].filter((x) => new RegExp('\\b' + x + '\\(').test(h.body));
  const reads = ['team', 'pick', 'tick'].filter((x) => new RegExp('\\b' + x + '\\b').test(h.body));
  return calls.every((x) => x in h.needs.helpers) && reads.every((x) => h.needs.node.includes(x));
}));
ok('a node that names plainInert without inert is refused', /names plainInert, which needs the helper inert named as inert/.test(withCode('// text.js: cut\\n// text.js: plainInert as plain\\nreturn [];')));
ok('a node that names inert without declaring team and pick is refused', /names inert, which needs team declared in the node/.test(withCode('const pick = 1;\\n// text.js: inert\\nreturn [];'))
  && /needs pick declared/.test(withCode('const team = 1;\\n// text.js: inert\\nreturn [];')));
ok('a node that names shown with plainName as its plain is refused', /names shown, which needs the helper plainInert named as plain, and plain is plainName/.test(withCode('const tick = 1;\\n// text.js: cut\\n// text.js: plainName as plain\\n// text.js: shown\\nreturn [];')));
ok('a node that names shown without tick is refused', /needs tick declared/.test(withCode('const team = 1; const pick = 1;\\n// text.js: cut\\n// text.js: inert\\n// text.js: plainInert as plain\\n// text.js: shown\\nreturn [];')));
ok('a node with all that its helpers need builds', withCode('const { team } = x; const pick = 1; const tick = 2;\\n// text.js: cut\\n// text.js: inert\\n// text.js: plainInert as plain\\n// text.js: shown\\nreturn [];') === true);
ok('a name only assigned or read is not declared', /needs team declared/.test(withCode('const pick = 1; o.team = 2; const teams = 3;\\n// text.js: inert\\nreturn [];')));

// The source with its helpers written out changes the code of Code nodes only, as the build does.
const wrap = (code, extra = '') => sdk + extra + 'const c = node({ type: "n8n-nodes-base.code", version: 2, config: { name: "C", parameters: { jsCode: ' + code + ' } } });\nexport default workflow("w", "W").add(s).to(c);';
const same = (text) => {
  const a = buildSource(text, 'a.js');
  const b = buildSource(inlineSource(text), 'b.js');
  return JSON.stringify([a.nodes, a.connections]) === JSON.stringify([b.nodes, b.connections]);
};
const noted = wrap('`// text.js: cut\nreturn [];`', "// text.js: cut\nconst n = sticky('// text.js: cut', [], { name: 'N' });\n")
  .replace('trigger } from', 'trigger, sticky } from').replace('.add(s).to(c);', '.add(s).to(c).add(n);');
ok('a helper line in a top-level comment or a sticky note is left as it is in both forms', inlineSource(noted).includes("\n// text.js: cut\nconst n = sticky('// text.js: cut'") && same(noted));
const rawCode = wrap('String.raw`const team = 1; const pick = 2;\n// text.js: cut\n// text.js: inert\n// text.js: plainInert as plain\nreturn [];`');
ok('a String.raw jsCode gets its helpers written out as they are and builds the same', !/\/\/ text\.js: /.test(inlineSource(rawCode)) && same(rawCode));
ok('a cooked jsCode with escapes gets its helpers written out and builds the same', same(wrap('`const team = 1; const pick = 2; const tick = String.fromCharCode(96);\n// text.js: cut\n// text.js: inert\n// text.js: plainInert as plain\n// text.js: shown\nreturn [\\`x\\`];`')));

end();
