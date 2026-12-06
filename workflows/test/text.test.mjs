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

ok('the module holds the seven helpers, in this order', JSON.stringify([...helpers.keys()]) === JSON.stringify(['cut', 'ran', 'inert', 'plainInert', 'shown', 'plainName', 'weakenedWays']));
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

// ---------------------------------------------------------------- every node holds the module's text, and only that copy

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
    // Counted with the indentation of every line taken off, so that an indented copy counts too.
    const flat = (s) => s.split('\n').map((l) => l.trimStart()).join('\n');
    for (const [helper, h] of helpers) {
      const copies = flat(code).split(flat(h.body)).length - 1;
      const asNamed = used.filter((u) => u.helper === helper).length;
      ok(`${file}, ${node.name}: no copy of ${helper} but the one it names`, copies === asNamed, `${copies} copies, ${asNamed} named`);
    }
  }
}
ok('the five sources name the helpers 72 times between them: cut 35, ran 27, the words for a weakened check 3, inert, plainInert and shown 2 each, plainName once', named === 72, String(named));
for (const file of sources) {
  const text = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
  ok(file + ': holds no hand copy of a helper', !/const (cut|ran|inert) = \(|const plain = \(t\) => cut\(|const ways = \{\n\s*overrides_agreed_step/.test(text));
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
ok('a block of the module that is not one helper is refused', /not one helper/.test(takes(() => helpersOf(MODULE + '\nexport const a = 1;\nexport const b = 2;\n'))));
ok('two helpers of one name are refused', /two helpers named cut/.test(takes(() => helpersOf(MODULE + '\nexport const cut = 1;\n'))));

end();
