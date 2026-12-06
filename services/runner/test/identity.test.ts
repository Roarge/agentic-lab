import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { compileTerms, DECODE_ROUNDS, decodeEscapes, decodedForms, decodeLine, hasLoneSurrogateEscape, hasOtherNamedReference, hasUnusualLetter, HIDDEN, IdentityTermError, MAX_DECODED_LINE, scanText, scanUnusualLetters, stripHidden, termProblem } from '../src/identity.js';

function hits(terms: string[], text: string): number[] {
  return compileTerms(terms).lineHits(text);
}

describe('identity term matcher', () => {
  it('matches a whole token, case-insensitively', () => {
    assert.deepEqual(hits(['opus'], 'Opus 5.5'), [0]);
    assert.deepEqual(hits(['opus'], 'written by opus.'), [0]);
    assert.deepEqual(hits(['opus'], 'claude-opus-5-5'), [0]);
    assert.deepEqual(hits(['opus'], 'OPUS'), [0]);
    assert.deepEqual(hits(['opus'], '(opus)'), [0]);
  });

  it('does not match inside a longer lower-case word', () => {
    assert.deepEqual(hits(['opus'], 'opusculum'), []);
    assert.deepEqual(hits(['opus'], 'magnum-opusx'), []);
    assert.deepEqual(hits(['opus'], 'xopus'), []);
    assert.deepEqual(hits(['opus'], 'Ωopus'), []);
  });

  it('splits tokens at camel-case and letter-to-digit boundaries', () => {
    assert.deepEqual(hits(['claude', 'opus'], 'class ClaudeOpusClient {}'), [0, 1]);
    assert.deepEqual(hits(['opus', 'gpt', 'gpt-5'], 'tuned for opus5 and gpt5'), [0, 1, 2]);
    assert.deepEqual(hits(['opus'], 'OPUSClient'), [0]);
    assert.deepEqual(hits(['opus'], '5opus'), [0]);
    assert.deepEqual(hits(['claude-opus'], 'claudeOpus'), [0]);
  });

  it('removes default-ignorable code points and combining marks before matching', () => {
    const cases = {
      zero_width_space: 'Written by Cla\u200bude',
      zero_width_joiner: 'Written by Cla\u200dude',
      soft_hyphen: 'Written by Clau\u00adde',
      word_joiner: 'Written by Clau\u2060de',
      combining_overlay: 'Written by Cl\u0335aude',
      accent: 'Written by Cl\u00e1ude',
      variation_selector: 'Written by Claude\ufe0f',
      bidi_isolate: 'Written by \u2066Claude\u2069',
      bidi_mark: 'Cla\u200eude',
    };
    for (const [name, text] of Object.entries(cases)) assert.deepEqual(hits(['claude'], text), [0], name);
  });

  it('treats any dash or space inside a term alike', () => {
    for (const text of ['claude\u2013opus', 'claude\u2011opus', 'claude\u00a0opus', 'claude\u2014opus']) assert.deepEqual(hits(['claude-opus'], text), [0], text);
  });

  it('flags every look-alike spelling a review found, and the plain name as a term', () => {
    const terms = compileTerms(['claude', 'anthropic', 'opus', 'claude-opus']);
    const lookAlikes: Record<string, string> = {
      latin_small_cap_c: 'Written by \u1d04laude',
      latin_alpha: 'Written by Cl\u0251ude',
      dotless_i: 'Anthrop\u0131c',
      armenian_mix: 'Cla\u057dde',
      all_nonlatin: '\u0421\u04cf\u0430\u057d\u0501\u0435',
      cherokee: '\u13df\u13de\u13aa',
      cyrillic_mix: 'Cl\u0430ude',
      opus_greek_upsilon: '\u043e\u0440\u03c5\u0455',
    };
    for (const [name, text] of Object.entries(lookAlikes)) assert.equal(hasUnusualLetter(text), true, name);
    assert.deepEqual(terms.lineHits('Written by Claude'), [0]);
    assert.deepEqual(scanUnusualLetters('fine\nby \u0441laude\n'), [2]);
  });

  it('accepts English, Norwegian and Sami letters', () => {
    for (const text of ['Troms\u00f8', 'K\u00e1r\u00e1\u0161johka', 'V\u00e6rnes', '\u00c5lesund', '\u010c\u0111\u014a\u0161\u0167\u017e \u00c1', 'plain ASCII 10 + 2', 'A\u030alesund', '\u00b0C \u00d7 \u00f7 \u2014 \u201cquoted\u201d \u2192 \u2713']) {
      assert.equal(hasUnusualLetter(text), false, text);
    }
    // Every letter of Latin-1 Supplement is allowed: the micro sign in µg/m³ and the ordinal indicators included.
    for (const text of ['PM2.5 in 10 \u00b5g/m\u00b3', '1\u00aa', 'n\u00ba 3']) assert.equal(hasUnusualLetter(text), false, text);
    // Other Latin letters, Greek letters and full-width letters are outside the list.
    for (const text of ['\u0142\u00f3d\u017a', '\u03c0 = 3.14', '\uff23laude', 'Gda\u0144sk', '\u03bcs']) assert.equal(hasUnusualLetter(text), true, text);
  });

  it('folds the Nordic and Sami letters for matching, so a look-alike made from allowed letters is a term', () => {
    const terms = compileTerms(['anthropic', 'opus', 'claude', 'sonnet', 'haiku']);
    const lookAlikes: Record<string, string> = {
      o_slash: 'Anthr\u00f8pic',
      o_slash_start: '\u00f8pus',
      capital_o_slash: '\u00d8PUS',
      d_stroke: 'Clau\u0111e',
      capital_eth: 'CLAU\u00d0E',
      eth: 'clau\u00f0e',
      t_stroke: 'An\u0167hropic',
      capital_t_stroke: 'AN\u0166HROPIC',
      eng: 'A\u014bthropic',
      capital_eng: 'A\u014aTHROPIC',
      a_ring: 'h\u00e5iku',
      micro_sign: 'Written by Cla\u00b5de',
      micro_sign_opus: 'model: Op\u00b5s',
      greek_mu: 'Cla\u03bcde',
    };
    for (const [name, text] of Object.entries(lookAlikes)) assert.notDeepEqual(terms.lineHits(text), [], name);
    // æ, þ and ß fold to two letters.
    assert.deepEqual(hits(['caesar', 'thor', 'strasse'], 'C\u00e6sar \u00feor stra\u00dfe'), [0, 1, 2]);
    assert.deepEqual(hits(['caesar', 'thor'], 'C\u00c6SAR \u00deOR'), [0, 1]);
    // A term spelt with such a letter matches its plain spelling too.
    assert.deepEqual(hits(['tr\u00f8ndelag'], 'trondelag'), [0]);
    // Only the copy that is matched is folded. Ordinary Norwegian words stay clear of the terms.
    assert.deepEqual(terms.lineHits('V\u00e6ret i Troms\u00f8, s\u00f8nnavind og \u00f8st p\u00e5 Bj\u00f8rn\u00f8ya'), []);
  });

  it('matches at the start and at the end of the text', () => {
    assert.deepEqual(hits(['haiku'], 'haiku wrote this'), [0]);
    assert.deepEqual(hits(['haiku'], 'this was haiku'), [0]);
    assert.deepEqual(hits(['haiku'], 'haiku'), [0]);
  });

  it('normalises with NFKD, so a full-width spelling matches', () => {
    assert.deepEqual(hits(['opus'], 'ｏｐｕｓ'), [0]);
    assert.deepEqual(hits(['opus'], 'ＯＰＵＳ 5'), [0]);
    assert.deepEqual(hits(['ｏｐｕｓ'], 'opus'), [0]);
  });

  it('treats a hyphen, underscore or space inside a term as any one of the three', () => {
    for (const text of ['claude-opus', 'claude opus', 'claude_opus', 'CLAUDE_OPUS-5']) assert.deepEqual(hits(['claude-opus'], text), [0], text);
    assert.deepEqual(hits(['claude opus'], 'claude-opus'), [0]);
    assert.deepEqual(hits(['claude-opus'], 'claudeopus'), []);
    assert.deepEqual(hits(['claude-opus'], 'claude--opus'), []);
    assert.deepEqual(hits(['claude-opus'], 'claude.opus'), []);
  });

  it('matches dots and slashes literally', () => {
    assert.deepEqual(hits(['accounts/fireworks'], 'model accounts/fireworks/models/x'), [0]);
    assert.deepEqual(hits(['opus 5.5'], 'Opus 5.5 is here'), [0]);
    assert.deepEqual(hits(['opus 5.5'], 'Opus 5x5'), []);
  });

  it('returns every term that matches, by index', () => {
    assert.deepEqual(hits(['anthropic', 'claude', 'opus'], 'Claude Opus by Anthropic'), [0, 1, 2]);
  });

  it('matches nothing with an empty list', () => {
    assert.deepEqual(hits([], 'claude opus'), []);
    assert.deepEqual(scanText(compileTerms([]), 'claude'), []);
  });

  it('reports one-based line numbers', () => {
    assert.deepEqual(scanText(compileTerms(['opus', 'haiku']), 'first\nby Opus\nthird haiku and opus'), [
      { line: 2, term_index: 0 },
      { line: 3, term_index: 0 },
      { line: 3, term_index: 1 },
    ]);
  });

  it('refuses terms that are too short, too long, or carry pattern syntax', () => {
    for (const bad of ['o', '', 'x'.repeat(81), 'op(us)', 'a*', 'a|b', 'a\nb', 7]) {
      assert.notEqual(termProblem(bad), undefined, String(bad));
    }
    assert.throws(() => compileTerms(['ok', 'b[']), IdentityTermError);
    assert.throws(() => compileTerms(Array.from({ length: 201 }, (_, i) => `t${String(i)}x`)), IdentityTermError);
    assert.equal(termProblem('claude-opus 5.5/x_y'), undefined);
  });
});

/** workflows/src/lib/text.js, found from this file upwards. */
function textHelpers(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, 'workflows', 'src', 'lib', 'text.js');
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8');
    dir = path.dirname(dir);
  }
  throw new Error('workflows/src/lib/text.js not found');
}

describe('characters that hide or split a name', () => {
  const hidden: string[] = [];
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue;
    const ch = String.fromCodePoint(cp);
    HIDDEN.lastIndex = 0;
    if (HIDDEN.test(ch)) hidden.push(ch);
  }

  it('are the characters clean() in the workflow takes out, written the same', () => {
    const m = /export const clean = \(t\) => String\(t\)\.replace\(\/(.*?)\/gu, ''\);/.exec(textHelpers());
    assert.ok(m, 'clean() not found in text.js');
    assert.equal(HIDDEN.source, m[1]);
    assert.equal(HIDDEN.flags, 'gu');
    assert.ok(!hidden.includes('\t') && !hidden.includes('\n'));
    assert.ok(hidden.length > 4000, String(hidden.length));
  });

  it('do not keep a word split by any one of them from being found', () => {
    const matcher = compileTerms(['secretmodel']);
    const missed = hidden.filter((ch) => matcher.lineHits(`made by secret${ch}model.`).length === 0);
    assert.deepEqual(missed.map((ch) => ch.codePointAt(0)?.toString(16)), []);
  });

  it('do not hide a name they stand next to', () => {
    const matcher = compileTerms(['secretmodel']);
    for (const ch of ['\u0001', '\u0085', '\u2028', '\u0600', '\ufff9']) {
      assert.deepEqual(matcher.lineHits(`x${ch}secretmodel`), [0], ch.codePointAt(0)?.toString(16));
    }
    assert.equal(stripHidden('a\u200bb\tc'), 'ab\tc');
  });
});

describe('names written with escapes', () => {
  const matcher = compileTerms(['secretmodel', 'big lab']);
  it('are found through HTML references, percent-escapes and \\x escapes', () => {
    for (const text of ['secr\\u0065tmodel', 'secr\\u{65}tmodel', 'secr&#101;tmodel', 'secr&#x65;tmodel', 'secr&#X65;tmodel', 'secr%65tmodel', 'secr%C3%A9tmodel', 'secr\\x65tmodel', 'big&nbsp;lab', 'big%20lab', 'big lab', 'big&#160;lab']) {
      assert.deepEqual(matcher.lineHits(`made by ${text}.`).length, 1, text);
    }
  });

  it('decode once, and leave what is not an escape as it is', () => {
    assert.equal(decodeEscapes('a&amp;b &lt;c&gt; &quot;d&quot; &apos;e&apos;'), 'a&b <c> "d" \'e\'');
    assert.equal(decodeEscapes('100% sure, %zz, &#xD800; &#99999999; &bogus; \\xZZ'), '100% sure, %zz, &#xD800; &#99999999; &bogus; \\xZZ');
    assert.equal(decodeEscapes('%E9t%C3%A9'), '\ufffdt\u00e9');
    assert.equal(decodeEscapes('%E9t%C3%A9', 'latin1'), '\u00e9t\u00c3\u00a9');
    assert.equal(decodeEscapes('&amp;#101;'), '&#101;');
  });

  it('keep a name found as the text stands', () => {
    assert.deepEqual(matcher.lineHits('secretmodel%20'), [0]);
    assert.deepEqual(matcher.lineHits('plain text, 50% done'), []);
  });
});

describe('letters written with escapes', () => {
  // U+043E, a Cyrillic o, in each form an escape can take.
  const forms = ['&#1086;', '&#x43e;', '&#X43E;', '%D0%BE', '\\xd0\\xbe', '\\u043e', '\\u{43e}'];
  it('are found as the letter they stand for', () => {
    for (const form of forms) {
      const line = `nodes/MetNo/br${form}ken.ts`;
      assert.equal(hasUnusualLetter(line), true, form);
      assert.deepEqual(scanUnusualLetters(`plain\n${line}\nplain`), [2], form);
    }
    assert.equal(hasUnusualLetter('brоken'), true);
  });

  it('and an escape of an allowed letter or of no letter is not', () => {
    for (const text of ['Troms&#248;', 'Troms%C3%B8', 'K&#xe1;r&#xe1;&#x161;johka', '100%25 done', 'a&amp;b', '\\x41BC']) {
      assert.equal(hasUnusualLetter(text), false, text);
    }
  });

  it('allow the symbols that render as no letter, by their exact names only', () => {
    const symbols = ['copy', 'reg', 'trade', 'deg', 'mdash', 'ndash', 'hellip', 'times', 'minus', 'plusmn', 'micro', 'middot', 'laquo', 'raquo', 'ldquo', 'rdquo', 'lsquo', 'rsquo', 'euro', 'pound'];
    for (const name of symbols) {
      for (const text of [`a&${name};b`, `a%26${name}%3Bb`, `a&amp;${name};b`]) {
        assert.equal(hasOtherNamedReference(`&${name};`), false, name);
        assert.equal(hasUnusualLetter(text), false, text);
      }
    }
    for (const text of ['caf&eacute;', 'caf&Eacute;', '&COPY;', '&Mdash;', '&TRADE;', '&constructor;', '&hasOwnProperty;', 'a%26eacute%3Bb', 'a&amp;eacute;b']) {
      assert.equal(hasUnusualLetter(text), true, text);
    }
  });

  it('decode the symbols, so that a term next to one is still seen', () => {
    assert.equal(decodeEscapes('a&mdash;b&hellip; &copy; &euro;5 &ldquo;x&rdquo;'), 'a\u2014b\u2026 \u00a9 \u20ac5 \u201cx\u201d');
    assert.equal(decodeEscapes('&Mdash;'), '&Mdash;');
    assert.deepEqual(hits(['opus'], '&ldquo;&#111;pus&rdquo;'), [0]);
    assert.deepEqual(hits(['opus'], 'Opus&trade;'), [0]);
    assert.deepEqual(hits(['opus'], '%26laquo%3B%4fpus%26raquo%3B'), [0]);
    assert.deepEqual(hits(['opus'], '&amp;rsquo;&amp;#79;pus&amp;rsquo;'), [0]);
  });
});

describe('surrogates and bytes that are not UTF-8', () => {
  // U+1D41C, a mathematical bold small o, outside the Basic Multilingual Plane.
  const astral = String.fromCodePoint(0x1d41c);
  it('join an escaped surrogate pair into the one character it stands for', () => {
    for (const form of ['\\ud835\\udc1c', '\\uD835\\uDC1C', '&#xd835;&#xdc1c;', '&#55349;&#56348;', '\\ud835&#xdc1c;']) {
      assert.equal(decodeEscapes(`br${form}ken`), `br${astral}ken`, form);
      assert.equal(hasUnusualLetter(`br${form}ken`), true, form);
    }
    assert.equal(decodeEscapes('\\u{1d41c}'), astral);
  });

  it('report an escape of a lone surrogate as an unusual letter, and leave it as it is', () => {
    for (const form of ['\\ud835', '\\udc1c', '&#xd835;', '&#56348;', '\\ud835x\\udc1c', '\\udc1c\\ud835']) {
      assert.equal(hasLoneSurrogateEscape(form), true, form);
      assert.equal(hasUnusualLetter(`a${form}b`), true, form);
    }
    assert.equal(decodeEscapes('\\ud835x'), '\\ud835x');
    assert.equal(hasLoneSurrogateEscape('\\ud835\\udc1c'), false);
  });

  it('keep the valid sequences of a run of bytes that is not all UTF-8', () => {
    assert.equal(decodeEscapes('\\xff\\xd0\\xbe\\xff'), '�о�');
    assert.equal(decodeEscapes('%ff%D0%BE'), '�о');
    assert.equal(hasUnusualLetter('br\\xff\\xd0\\xbeken'), true);
    assert.equal(hasUnusualLetter('br%ff%d0%beken'), true);
  });

  it('read the bytes as Latin-1 as well', () => {
    assert.deepEqual(decodedForms('secr\\xe9tmodel'), ['secr�tmodel', 'secrétmodel']);
    assert.deepEqual(compileTerms(['secretmodel']).lineHits('made by secr\\xe9tmodel.'), [0]);
    assert.deepEqual(compileTerms(['secretmodel']).lineHits('made by secr%E9tmodel.'), [0]);
  });
});

describe('escapes inside escapes, long lines and the bound on decoding', () => {
  const matcher = compileTerms(['secretmodel']);
  it('find a name or a letter behind an escape written inside another, in any order of the decoders', () => {
    for (const nested of ['%5Cu0065', '\\x5cu0065', '%5cx65', '&#x25;65', '%26%23101%3B', '\\x26#x65;', '&#92;u0065']) {
      assert.deepEqual(matcher.lineHits(`made by secr${nested}tmodel.`), [0], nested);
    }
    for (const nested of ['%5Cu043e', '\\x5cu043e', '%26%231086%3B', '&#92;u043e']) {
      assert.equal(hasUnusualLetter(`br${nested}ken`), true, nested);
    }
    assert.equal(hasUnusualLetter('Troms%5Cu00f8'), false);
  });

  it('decode a run of 100,000 bytes either way without failing', () => {
    const run = '%41'.repeat(100_000);
    const decoded = decodeLine(run);
    assert.equal(decoded.undecided, false);
    assert.ok(decoded.forms.includes('A'.repeat(100_000)));
    assert.equal(hasUnusualLetter('\\xd0\\xbe'.repeat(50_000)), true);
    assert.equal(hasUnusualLetter('\\xe9'.repeat(100_000)), false);
    assert.deepEqual(matcher.lineHits('%73%65%63%72%65%74%6d%6f%64%65%6c ' + '%41'.repeat(100_000)), [0]);
  });

  it('report a line too long to decode, never skip it', () => {
    const long = 'a'.repeat(MAX_DECODED_LINE + 1);
    assert.equal(decodeLine(long).undecided, true);
    assert.equal(hasUnusualLetter(long), true);
    assert.deepEqual(scanUnusualLetters(`short\n${long}`), [2]);
    assert.deepEqual(matcher.lineHits(`secretmodel ${long}`), [0]);
  });

  it('decode at most DECODE_ROUNDS times, and report a line that still changes after that', () => {
    // %41 with n more levels of %25: each pass of percent-decoding takes one off, and the last gives A.
    const deep = (n: number): string => '%' + '25'.repeat(n) + '41';
    const within = deep(DECODE_ROUNDS - 1);
    assert.equal(decodeLine(within).undecided, false, within);
    assert.equal(hasUnusualLetter(within), false);
    const beyond = deep(DECODE_ROUNDS + 1);
    assert.equal(decodeLine(beyond).undecided, true, beyond);
    assert.equal(hasUnusualLetter(beyond), true);
  });
});

describe('named references', () => {
  it('count as an unusual letter unless they are one of the six that are decoded, written plainly or escaped', () => {
    for (const text of ['br&ocy;ken', '&Rscr;eview', 'br%26ocy%3Bken', 'br&amp;ocy;ken']) {
      assert.equal(hasUnusualLetter(text), true, text);
    }
    assert.equal(hasOtherNamedReference('&ocy;'), true);
    for (const text of ['a &amp; b', '&lt;tag&gt;', '&quot;x&quot; &apos;y&apos;', 'a&nbsp;b', '&AMP;', 'R&D; not a reference', 'Tromsø & co']) {
      assert.equal(hasUnusualLetter(text), false, text);
    }
  });

  it('allow the symbols that render as no letter, by their exact names only', () => {
    const symbols = ['copy', 'reg', 'trade', 'deg', 'mdash', 'ndash', 'hellip', 'times', 'minus', 'plusmn', 'micro', 'middot', 'laquo', 'raquo', 'ldquo', 'rdquo', 'lsquo', 'rsquo', 'euro', 'pound'];
    for (const name of symbols) {
      for (const text of [`a&${name};b`, `a%26${name}%3Bb`, `a&amp;${name};b`]) {
        assert.equal(hasOtherNamedReference(`&${name};`), false, name);
        assert.equal(hasUnusualLetter(text), false, text);
      }
    }
    for (const text of ['caf&eacute;', 'caf&Eacute;', '&COPY;', '&Mdash;', '&TRADE;', '&constructor;', '&hasOwnProperty;', 'a%26eacute%3Bb', 'a&amp;eacute;b']) {
      assert.equal(hasUnusualLetter(text), true, text);
    }
  });

  it('decode the symbols, so that a term next to one is still seen', () => {
    assert.equal(decodeEscapes('a&mdash;b&hellip; &copy; &euro;5 &ldquo;x&rdquo;'), 'a\u2014b\u2026 \u00a9 \u20ac5 \u201cx\u201d');
    assert.equal(decodeEscapes('&Mdash;'), '&Mdash;');
    assert.deepEqual(hits(['opus'], '&ldquo;&#111;pus&rdquo;'), [0]);
    assert.deepEqual(hits(['opus'], 'Opus&trade;'), [0]);
    assert.deepEqual(hits(['opus'], '%26laquo%3B%4fpus%26raquo%3B'), [0]);
    assert.deepEqual(hits(['opus'], '&amp;rsquo;&amp;#79;pus&amp;rsquo;'), [0]);
  });
});
