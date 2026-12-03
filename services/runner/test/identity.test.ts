import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { compileTerms, hasMixedScriptToken, IdentityTermError, scanMixedScript, scanText, termProblem } from '../src/identity.js';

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

  it('reports a token that mixes Latin with Cyrillic or Greek, without the token', () => {
    assert.equal(hasMixedScriptToken('\u0441laude'), true);
    assert.equal(hasMixedScriptToken('op\u03c5s'), true);
    assert.equal(hasMixedScriptToken('\u043f\u0440\u0438\u0432\u0435\u0442 world'), false);
    assert.equal(hasMixedScriptToken('\u03c0 = 3.14'), false);
    assert.deepEqual(scanMixedScript('fine\nby \u0441laude\n'), [2]);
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
