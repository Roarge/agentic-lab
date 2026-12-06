// The check for model and vendor names. A writer knows its own model and
// could name it, and the reviewer must never learn which model wrote a
// change. The caller sends the names to look for. This module is the one
// implementation used by the inspection, the summary scan, the branch name
// check and the /identity-scan route.
//
// Text and terms are compared after NFKD normalisation, once as the text stands
// and once with the characters of HIDDEN taken out, with default-ignorable
// code points (zero-width characters, the soft hyphen, the word joiner, bidi
// controls, variation selectors) and combining marks removed, the Nordic and
// Sami letters that NFKD leaves whole folded to plain ones (ø to o, đ and ð
// to d, ŧ to t, ŋ to n, æ to ae, þ to th, ß to ss, å to a), the micro sign
// and the Greek mu folded to u, and lower-cased. Only the copy that is
// matched is changed. A term matches as a whole token: no letter or digit may stand
// right before or after it. The text is matched twice, as it stands and with
// a space put in at every camel-case and letter-to-digit boundary, so that
// ClaudeOpusClient and opus5 hold the tokens claude, opus and opus. Inside a
// term, a hyphen, an underscore or a space matches any one dash, underscore
// or space. Everything else in a term matches literally. A letter outside a
// short allow list (ASCII, Latin-1 Supplement and the Sami letters) is reported
// apart, without a term, since a look-alike spelling needs one. It catches
// the configured names and their look-alikes, and not a paraphrase or an
// encoding such as spaced letters or an HTML entity.
//
// A hit records where it is and the index of the term, never the matched
// text or the term, so that it can be shown to a reviewer.

import { createHash } from 'node:crypto';

export const MAX_TERMS = 200;
const TERM_CHARS = /^[\p{L}\p{N}\p{M} ._/-]+$/u;

export class IdentityTermError extends Error {
  override name = 'IdentityTermError';
}

export interface IdentityMatcher {
  readonly size: number;
  /** Term indexes found in one line of text. */
  lineHits(line: string): number[];
}

const IGNORED = /[\p{Default_Ignorable_Code_Point}\p{M}]/gu;

/** NFKD, with default-ignorable code points and combining marks removed. Case is kept. */
export function cleanText(text: string): string {
  return text.normalize('NFKD').replace(IGNORED, '');
}

// Every character that clean() in workflows/src/lib/text.js takes out of a text before the workflow shows or scans it: the
// controls but the tab and the line break, the line and paragraph separators, every default-ignorable and format character,
// and the few that an older Unicode table does not name. A line is matched a second time with these taken out, so that a
// name split by one of them is found, while the first match, which keeps them, still finds a name they stand next to.
// The two lists are held equal by a test.
const HIDDEN_SOURCE = String.raw`[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u{2028}\u{2029}\p{Default_Ignorable_Code_Point}\p{Cf}\u{00ad}\u{034f}\u{0600}-\u{0605}\u{061c}\u{06dd}\u{070f}\u{0890}\u{0891}\u{08e2}\u{115f}\u{1160}\u{17b4}\u{17b5}\u{180b}-\u{180f}\u{200b}-\u{200f}\u{202a}-\u{202e}\u{2060}-\u{206f}\u{3164}\u{fe00}-\u{fe0f}\u{feff}\u{ffa0}\u{fff0}-\u{fffb}\u{110bd}\u{110cd}\u{13430}-\u{1343f}\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]`;
// The class lists joining and variation characters one by one on purpose, which this rule takes for a mistake.
// eslint-disable-next-line no-misleading-character-class
export const HIDDEN = new RegExp(HIDDEN_SOURCE, 'gu');

/** The text without the characters of HIDDEN. */
export function stripHidden(text: string): string {
  return text.replace(HIDDEN, '');
}

/** A space at every camel-case and letter-to-digit boundary. */
export function splitTokens(text: string): string {
  return text
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .replace(/(\p{L})(\p{N})/gu, '$1 $2')
    .replace(/(\p{N})(\p{L})/gu, '$1 $2');
}

/**
 * Letters that NFKD leaves whole and that look like a plain Latin letter or
 * two, each with its fold. Used only on the copy of a text that is matched
 * against the terms, never on the text itself. Capitals fold to capitals, so
 * that the camel-case split still sees the same boundaries.
 */
const FOLDS: Record<string, string> = {
  '\u00f8': 'o',
  '\u00d8': 'O',
  '\u0111': 'd',
  '\u0110': 'D',
  '\u00f0': 'd',
  '\u00d0': 'D',
  '\u0167': 't',
  '\u0166': 'T',
  '\u014b': 'n',
  '\u014a': 'N',
  '\u00e6': 'ae',
  '\u00c6': 'AE',
  '\u00fe': 'th',
  '\u00de': 'TH',
  '\u00df': 'ss',
  '\u1e9e': 'SS',
  '\u00e5': 'a',
  '\u00c5': 'A',
  // The micro sign is allowed, and NFKD turns it into the Greek mu, which reads as u.
  '\u03bc': 'u',
};
const FOLDABLE = new RegExp(`[${Object.keys(FOLDS).join('')}]`, 'gu');

/** cleanText, then the folds above. For matching only. */
export function foldText(text: string): string {
  return cleanText(text).replace(FOLDABLE, (ch) => FOLDS[ch] ?? ch);
}

function normalise(text: string): string {
  return foldText(text).toLowerCase();
}

function escape(ch: string): string {
  return /[.*+?^${}()|[\]\\/]/.test(ch) ? `\\${ch}` : ch;
}

/**
 * A digest of a list of terms that is the same for two lists exactly when
 * they match the same text: each term as it is matched, with a hyphen, an
 * underscore and a space taken as one, once each and in order.
 */
export function termsDigest(terms: readonly string[]): string {
  const forms = [...new Set(terms.map((t) => normalise(t).replace(/[-_ ]/g, ' ')))].sort();
  return createHash('sha256').update(JSON.stringify(forms)).digest('hex');
}

/** Why a term is not accepted, or undefined when it is. */
export function termProblem(term: unknown): string | undefined {
  if (typeof term !== 'string') return 'must be a string';
  const chars = [...term];
  if (chars.length < 2 || chars.length > 80) return 'must be 2 to 80 characters';
  if (!TERM_CHARS.test(term)) return 'may hold only letters, digits, spaces, hyphens, underscores, slashes and dots';
  if (normalise(term).trim().length < 2) return 'must hold at least two visible characters';
  return undefined;
}

export function compileTerms(terms: readonly string[]): IdentityMatcher {
  if (terms.length > MAX_TERMS) throw new IdentityTermError(`at most ${String(MAX_TERMS)} terms`);
  const patterns = terms.map((term, i) => {
    const problem = termProblem(term);
    if (problem !== undefined) throw new IdentityTermError(`term ${String(i)} ${problem}`);
    let source = '';
    for (const ch of normalise(term)) source += ch === '-' || ch === '_' || ch === ' ' ? '[\\p{Pd}_\\p{Zs}]' : escape(ch);
    return new RegExp(`(?<![\\p{L}\\p{N}])${source}(?![\\p{L}\\p{N}])`, 'u');
  });
  return {
    size: patterns.length,
    lineHits(line) {
      if (patterns.length === 0) return [];
      const forms = [...new Set([line, stripHidden(line)])].flatMap((text) => {
        const clean = foldText(text);
        return [clean.toLowerCase(), splitTokens(clean).toLowerCase()];
      });
      const hits: number[] = [];
      patterns.forEach((re, i) => {
        if (forms.some((form) => re.test(form))) hits.push(i);
      });
      return hits;
    },
  };
}

export interface TextHit {
  /** One-based line number within the text. */
  line: number;
  term_index: number;
}

/** Every hit in a text, line by line. */
export function scanText(matcher: IdentityMatcher, text: string): TextHit[] {
  if (matcher.size === 0) return [];
  const hits: TextHit[] = [];
  text.split('\n').forEach((line, i) => {
    for (const term of matcher.lineHits(line)) hits.push({ line: i + 1, term_index: term });
  });
  return hits;
}

/**
 * The letters a scanned text may hold beyond ASCII and Latin-1 Supplement
 * (U+0080 to U+00FF, so the micro sign of µg/m³ and the ordinal indicators ª
 * and º as well as the accented letters):
 * the Sami letters Č č Đ đ Ŋ ŋ Š š Ŧ ŧ Ž ž Á á. Norwegian and Sami place
 * names are expected in these repositories, Tromsø, Kárášjohka and Ålesund
 * among them. Letters of other scripts, and other Latin letters, are not
 * expected. A look-alike spelling of a name needs one of those, so any letter
 * outside this list is a finding.
 */
export const ALLOWED_EXTRA_LETTERS = '\u010c\u010d\u0110\u0111\u014a\u014b\u0160\u0161\u0166\u0167\u017d\u017e\u00c1\u00e1';

// A letter (category L) that is neither ASCII, nor in Latin-1 Supplement,
// nor one of the letters above. Checked on the text as it stands, before any
// normalisation, so that a combining mark (category M) is never a letter.
const UNUSUAL_LETTER = new RegExp(`(?=\\p{L})[^\\u0000-\\u00ff${ALLOWED_EXTRA_LETTERS}]`, 'u');

/** True when the text holds a letter outside the allow list. */
export function hasUnusualLetter(text: string): boolean {
  return UNUSUAL_LETTER.test(text);
}

/** One-based numbers of the lines that hold such a letter. The letter is never returned. */
export function scanUnusualLetters(text: string): number[] {
  const lines: number[] = [];
  text.split('\n').forEach((line, i) => {
    if (hasUnusualLetter(line)) lines.push(i + 1);
  });
  return lines;
}
