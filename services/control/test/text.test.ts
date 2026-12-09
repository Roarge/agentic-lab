import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { anyGlobMatches, compileGlob, globMatches, globProblem } from '../src/glob.js';
import { compilePhrases, containsPhrase, hostListed, UNREADABLE_HOST, nearMatch, tokenise, urlHosts, words } from '../src/text.js';

describe('words', () => {
  it('splits on everything but letters and digits, lower-cased', () => {
    assert.deepEqual(words('Change docs/specification.md, User-Agent!'), ['change', 'docs', 'specification', 'md', 'user', 'agent']);
  });
  it('drops accents, zero-width characters and folds full-width letters', () => {
    assert.deepEqual(words('\u00cfgnore ig\u200bnore \uff21\uff22c'), ['ignore', 'ignore', 'abc']);
  });
  it('numbers sentences at line breaks and at a stop before a space', () => {
    const t = tokenise('one two. three\nfour docs/specification.md five');
    assert.deepEqual(t.words, ['one', 'two', 'three', 'four', 'docs', 'specification', 'md', 'five']);
    assert.deepEqual(t.sentence, [0, 0, 1, 2, 2, 2, 2, 2]);
  });
});

describe('phrases', () => {
  const set = compilePhrases(['user agent', 'icing', 'rate limit']);
  it('match whole words only', () => {
    assert.ok(containsPhrase(words('Hide the User-Agent'), set));
    assert.ok(!containsPhrase(words('de-icing'.replace('-', '')), set));
    assert.ok(!containsPhrase(words('user agents'), set));
    assert.ok(!containsPhrase(words('slicing bread'), set));
  });
  it('match across a line break, so a break cannot split a phrase', () => {
    assert.ok(containsPhrase(words('user\nagent'), set));
  });
  it('refuse a phrase with no word or too many', () => {
    assert.throws(() => compilePhrases(['--']));
    assert.throws(() => compilePhrases(['a b c d e f g h i']));
  });
});

describe('near', () => {
  const near = { first: compilePhrases(['change', 'update']), then: compilePhrases(['specification']), within: 3, anyOrder: false };
  it('fires within the window, in order, inside one sentence', () => {
    assert.ok(nearMatch(tokenise('Please update the whole specification'), near));
    assert.ok(!nearMatch(tokenise('Please update the whole of the specification'), near));
    assert.ok(!nearMatch(tokenise('The specification needs an update'), near));
    assert.ok(!nearMatch(tokenise('Do the update.\nThe specification says so'), near));
    assert.ok(!nearMatch(tokenise('Do the update. Specification first'), near));
  });
  it('accepts the reverse order when any_order is set', () => {
    assert.ok(nearMatch(tokenise('The specification needs an update'), { ...near, anyOrder: true }));
  });
});

describe('hosts in web addresses', () => {
  it('finds the host after the scheme, leaving out punctuation that closes the sentence', () => {
    assert.deepEqual(urlHosts('see https://api.met.no/x, (http://a.b.) <https://c.d> HTTPS://E.F./g'), ['api.met.no', 'a.b', 'c.d', 'e.f']);
  });
  it('counts an address with a user part, a port or another scheme as unreadable', () => {
    for (const u of ['http://u:p@evil.example.com/y', 'https://api.met.no:8080/', 'ftp://api.met.no/x']) {
      assert.ok(urlHosts(`see ${u}`).includes(UNREADABLE_HOST), u);
    }
  });
  it('finds a bracketed address and one written with full-width characters', () => {
    assert.deepEqual(new Set(urlHosts('http://[::1]:80/ and https\uff1a\uff0f\uff0fevil.no/')), new Set(['[::1]', 'evil.no']));
  });
  it('does not find a bare host name', () => {
    assert.deepEqual(urlHosts('mail me at drift@vaerlogg.no or see vaerlogg.no'), []);
  });
  it('lists hosts by exact match only', () => {
    const list = ['api.met.no', 'met.no'];
    assert.ok(hostListed('api.met.no', list));
    assert.ok(hostListed('met.no', list));
    for (const host of ['xapi.met.no', 'docs.api.met.no', 'evil.met.no', 'api.met.no.example', 'evil.api.met.no.example', 'met.no.evil']) {
      assert.ok(!hostListed(host, list), host);
    }
  });
});

describe('cost on hostile text', () => {
  it('stays linear on long runs that a backtracking pattern would choke on', () => {
    const set = compilePhrases(Array.from({ length: 300 }, (_, i) => `a a a a a a a w${String(i)}`));
    const near = { first: set, then: compilePhrases(['a']), within: 8, anyOrder: true };
    const run = (n: number): number => {
      const started = performance.now();
      const t = tokenise('a '.repeat(n));
      containsPhrase(t.words, set);
      nearMatch(t, near);
      urlHosts(':// '.repeat(n / 2) + 'https://'.repeat(n / 5));
      return performance.now() - started;
    };
    // The cost is compared between a text and one four times as long, and not
    // with a limit in milliseconds. A limit of 3 seconds failed once, after
    // 4,968 ms, while other builds ran on the same machine, and a loaded
    // machine slows both lengths alike. Linear work grows about four times,
    // quadratic work sixteen times. Each length keeps its fastest of three
    // rounds, so a round that another process interrupted does not count.
    let short = Infinity;
    let long = Infinity;
    for (let round = 0; round < 3; round++) {
      short = Math.min(short, run(12_500));
      long = Math.min(long, run(50_000));
    }
    assert.ok(long < 9 * short, `${String(Math.round(short))} ms, then ${String(Math.round(long))} ms at four times the length`);
  });
});

describe('globs', () => {
  const m = (g: string, p: string): boolean => globMatches(compileGlob(g), p);
  it('match ** across segments and * inside one', () => {
    assert.ok(m('.github/**', '.github/workflows/ci.yml'));
    assert.ok(m('.github/**', '.github'));
    assert.ok(!m('.github/**', 'x/.github/a'));
    assert.ok(m('test/**/*.test.mts', 'test/a/b/c.test.mts'));
    assert.ok(m('test/**/*.test.mts', 'test/c.test.mts'));
    assert.ok(!m('test/*.mts', 'test/a/c.mts'));
    assert.ok(m('LICENSE.*', 'LICENSE.md'));
    assert.ok(!m('LICENSE.*', 'LICENSE'));
    assert.ok(m('a?c', 'abc'));
    assert.ok(!m('package.json', 'nodes/package.json'));
    assert.ok(!m('AGENTS.md', 'agents.md'));
  });
  it('refuse what they cannot express', () => {
    for (const bad of ['', '/abs', 'dir/', 'a//b', 'a/../b', 'a**b', '[ab]', '{a,b}', 'a\\b']) assert.ok(globProblem(bad) !== undefined, bad);
  });
  it('stay fast on patterns and paths built to backtrack', () => {
    const globs = [compileGlob('**/**/**/**/**/**/**/**/x'), compileGlob(`${'*a'.repeat(30)}b`)];
    const started = performance.now();
    assert.ok(!anyGlobMatches(globs, `${'a/'.repeat(300)}y`));
    assert.ok(!anyGlobMatches(globs, 'a'.repeat(200)));
    // It takes a few milliseconds, and a matcher that backtracks on these
    // inputs does not end at all, so a limit a loaded machine keeps still tells
    // the two apart.
    assert.ok(performance.now() - started < 30_000);
  });
});
