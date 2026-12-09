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
    // Each function is timed on its own between a text and one four times as
    // long, and not against a limit in milliseconds. A limit of 3 seconds on
    // all of them together failed once, after 4,968 ms, while other builds ran
    // on the same machine. Linear work grows about four times and quadratic
    // work sixteen times. A total let a quadratic fault in one function hide
    // behind the others: a slice of the words at every fourth position in
    // containsPhrase made it 11.6 times slower in a review, and the total
    // passed 2 of 3 runs.
    //
    // The time is the processor time of this process, from process.cpuUsage,
    // and not the time on the clock (D-148). On the clock a loaded machine does
    // not slow both lengths alike: a run waits for a processor for as long as
    // other processes hold one, and that wait changes from one moment to the
    // next. At twice oversubscription one run took 98 ms on the shorter text
    // and 884 ms on the longer, when tokenise grows four times. Waiting adds
    // nothing to processor time, while a quadratic fault adds to it as much as
    // to the clock. Each length keeps its fastest of five rounds, and the
    // rounds alternate which length goes first, so a round slowed by something
    // else, a collection of garbage or a sibling thread on the same core, does
    // not count, and neither length always runs on a warmer or a colder
    // machine. tokenise, the quickest, is run eight times a round so that its
    // time is long enough to compare.
    const timed: [string, (n: number) => () => void][] = [
      ['tokenise', (n) => {
        const text = 'a '.repeat(n);
        return () => {
          for (let k = 0; k < 8; k++) tokenise(text);
        };
      }],
      ['containsPhrase', (n) => {
        const w = tokenise('a '.repeat(n)).words;
        return () => containsPhrase(w, set);
      }],
      ['nearMatch', (n) => {
        const t = tokenise('a '.repeat(n));
        return () => nearMatch(t, near);
      }],
    ];
    /** The processor time f takes, user and system, in milliseconds. */
    const took = (f: () => void): number => {
      const started = process.cpuUsage();
      f();
      const used = process.cpuUsage(started);
      return (used.user + used.system) / 1000;
    };
    for (const [name, make] of timed) {
      const shortRun = make(12_500);
      const longRun = make(50_000);
      let short = Infinity;
      let long = Infinity;
      for (let round = 0; round < 5; round++) {
        if (round % 2 === 0) {
          short = Math.min(short, took(shortRun));
          long = Math.min(long, took(longRun));
        } else {
          long = Math.min(long, took(longRun));
          short = Math.min(short, took(shortRun));
        }
      }
      assert.ok(long < 8 * short, `${name}: ${String(Math.round(short))} ms, then ${String(Math.round(long))} ms at four times the length`);
    }
    // urlHosts caps the characters it reads at MAX_SCANNED, so its cost is
    // flat at both lengths and says nothing in a ratio. It is held to a limit
    // a loaded machine keeps, which a backtracking pattern would fail, since
    // such a pattern does not end on this text.
    assert.ok(took(() => urlHosts(':// '.repeat(25_000) + 'https://'.repeat(10_000))) < 30_000);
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
