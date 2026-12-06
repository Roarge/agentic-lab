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
// term, a hyphen, an underscore or a space matches any one dash, the minus
// sign among them, underscore or space. Everything else in a term matches literally. A letter outside a
// short allow list (ASCII, Latin-1 Supplement and the Sami letters) is reported
// apart, without a term, since a look-alike spelling needs one. It catches
// the configured names and their look-alikes, and not a paraphrase or an
// encoding such as spaced letters. A line is matched as well on each form that
// decoding gives it, pass after pass until it stops changing, at most
// DECODE_ROUNDS passes: HTML character references, \u escapes, percent-escapes
// and \x escapes are replaced by the characters they stand for, and the
// non-breaking space by a space, so that cl&#97;ude, cl%61ude, cl\x61ude and
// cl%5Cu0061ude are found.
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

const NAMED_REFERENCES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// Named references to a symbol that no renderer shows as a letter. They are decoded like the six above, so a term
// written next to one is still read, and only by these exact names: &COPY; or &Mdash; counts as an unusual letter.
const SYMBOL_REFERENCES: Readonly<Record<string, string>> = {
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  times: '×',
  minus: '−',
  plusmn: '±',
  micro: 'µ',
  middot: '·',
  laquo: '«',
  raquo: '»',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  euro: '€',
  pound: '£',
};

/** The character a known named reference stands for, or undefined for any other name. */
function namedReference(name: string): string | undefined {
  // Own keys only, so that a name such as &constructor; is not taken for one through the prototype.
  if (Object.hasOwn(SYMBOL_REFERENCES, name)) return SYMBOL_REFERENCES[name];
  const lower = name.toLowerCase();
  return Object.hasOwn(NAMED_REFERENCES, lower) ? NAMED_REFERENCES[lower] : undefined;
}

/** How a run of escaped bytes is read: as UTF-8, or one byte to a character as Latin-1. */
export type ByteReading = 'utf-8' | 'latin1';

const UTF8 = new TextDecoder('utf-8', { fatal: false });

/**
 * A run of escaped bytes. As UTF-8 each sequence that is not valid becomes
 * U+FFFD and the valid ones around it are kept. As Latin-1 each byte is the
 * character of the same number.
 */
function decodeBytes(hex: readonly string[], reading: ByteReading): string {
  const bytes = Uint8Array.from(hex.map((h) => parseInt(h, 16)));
  if (reading === 'utf-8') return UTF8.decode(bytes);
  // In chunks, since a spread of a long run would pass more arguments than a call takes.
  let out = '';
  for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return out;
}

// One escape that names a character: an HTML character reference in hexadecimal
// or decimal or by one of the known names, or a \u escape with four digits or in
// braces. All are found in one pass, so a text encoded twice is decoded once.
const CODE_POINT_ESCAPE = /&#x([0-9a-f]{1,6});|&#([0-9]{1,7});|\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})|&(amp|lt|gt|quot|apos|nbsp|copy|reg|trade|deg|mdash|ndash|hellip|times|minus|plusmn|micro|middot|laquo|raquo|ldquo|rdquo|lsquo|rsquo|euro|pound);/giu;

interface CodePointEscape {
  start: number;
  end: number;
  cp: number;
  named?: string;
}

function codePointEscapes(text: string): CodePointEscape[] {
  return [...text.matchAll(CODE_POINT_ESCAPE)].map((m) => {
    if (m[5] !== undefined) return { start: m.index, end: m.index + m[0].length, cp: -1, named: namedReference(m[5]) ?? m[0] };
    const digits = m[1] ?? m[3] ?? m[4];
    return { start: m.index, end: m.index + m[0].length, cp: digits !== undefined ? parseInt(digits, 16) : parseInt(m[2] ?? '', 10) };
  });
}

const isHigh = (cp: number): boolean => cp >= 0xd800 && cp <= 0xdbff;
const isLow = (cp: number): boolean => cp >= 0xdc00 && cp <= 0xdfff;

/**
 * The code point escapes of a text, each replaced by its character. A high
 * surrogate escape followed at once by a low one, such as 😀, is
 * joined into the one code point the pair stands for. An escape of a lone
 * surrogate, or of no code point, is left as it is and counted.
 */
function decodeCodePoints(text: string): { text: string; lone: number } {
  let out = '';
  let at = 0;
  let lone = 0;
  const found = codePointEscapes(text);
  for (let i = 0; i < found.length; i++) {
    const e = found[i] as CodePointEscape;
    out += text.slice(at, e.start);
    at = e.end;
    const next = found[i + 1];
    if (e.named !== undefined) {
      out += e.named;
    } else if (isHigh(e.cp) && next !== undefined && next.start === e.end && isLow(next.cp)) {
      out += String.fromCodePoint(0x10000 + ((e.cp - 0xd800) << 10) + (next.cp - 0xdc00));
      at = next.end;
      i++;
    } else if (e.cp <= 0x10ffff && !isHigh(e.cp) && !isLow(e.cp)) {
      out += String.fromCodePoint(e.cp);
    } else {
      if (isHigh(e.cp) || isLow(e.cp)) lone++;
      out += text.slice(e.start, e.end);
    }
  }
  return { text: out + text.slice(at), lone };
}

/**
 * One pass of every decoder, for matching only: HTML character references
 * (decimal, hexadecimal and the few named ones) and \u escapes, then
 * percent-escapes and \x escapes, whose runs are read as the bytes they name,
 * as UTF-8 or as Latin-1, and the non-breaking space becomes a space.
 */
export function decodeEscapes(text: string, reading: ByteReading = 'utf-8'): string {
  return decodeCodePoints(text)
    .text.replace(/(?:%[0-9a-f]{2})+/giu, (run: string) => decodeBytes(run.slice(1).split('%'), reading))
    .replace(/(?:\\x[0-9a-f]{2})+/giu, (run: string) => decodeBytes(run.slice(2).split(/\\x/iu), reading))
    .replace(/\u00a0/gu, ' ');
}

/** The most passes of decoding a line is given, and the longest line that is decoded at all, in UTF-16 code units. */
export const DECODE_ROUNDS = 4;
export const MAX_DECODED_LINE = 1_048_576;

export interface Decoded {
  /** Every form the passes gave, for each reading of escaped bytes, the line itself not among them. */
  forms: string[];
  /** The line was too long to decode, or still changed after the last pass, so what it hides is not known. */
  undecided: boolean;
  /** A form holds an escape of a surrogate that no other half joins. */
  lone: boolean;
}

/**
 * The line decoded again and again until it stops changing, at most
 * DECODE_ROUNDS times for each reading, so that an escape inside another, such
 * as %5Cu0435 or \x5cu0435, is read whatever order the decoders run in. The
 * terms and the letters are matched on every form on the way.
 */
export function decodeLine(line: string): Decoded {
  if (line.length > MAX_DECODED_LINE) return { forms: [], undecided: true, lone: false };
  const forms = new Set<string>();
  let undecided = false;
  let lone = decodeCodePoints(line).lone > 0;
  for (const reading of ['utf-8', 'latin1'] as const) {
    let current = line;
    let settled = false;
    for (let round = 0; round < DECODE_ROUNDS; round++) {
      const next = decodeEscapes(current, reading);
      if (next === current) {
        settled = true;
        break;
      }
      forms.add(next);
      if (decodeCodePoints(next).lone > 0) lone = true;
      current = next;
    }
    if (!settled && decodeEscapes(current, reading) !== current) undecided = true;
  }
  forms.delete(line);
  return { forms: [...forms], undecided, lone };
}

/** The forms of a line, as decodeLine gives them. */
export function decodedForms(text: string): string[] {
  return decodeLine(text).forms;
}

/** True when the text, or a form of it, holds an escape of a surrogate that no other half joins. */
export function hasLoneSurrogateEscape(text: string): boolean {
  return decodeLine(text).lone;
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
    for (const ch of normalise(term)) source += ch === '-' || ch === '_' || ch === ' ' ? '[\\p{Pd}\\u{2212}_\\p{Zs}]' : escape(ch);
    return new RegExp(`(?<![\\p{L}\\p{N}])${source}(?![\\p{L}\\p{N}])`, 'u');
  });
  return {
    size: patterns.length,
    lineHits(line) {
      if (patterns.length === 0) return [];
      // The line as it stands and without the characters of HIDDEN, each decoded pass after pass, and each decoded form
      // without those characters as well.
      const bases = [...new Set([line, stripHidden(line)])];
      const forms = [...new Set(bases.flatMap((b) => [b, ...decodedForms(b)]).flatMap((t) => [t, stripHidden(t)]))].flatMap((text) => {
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

// An HTML named reference, such as &ocy; or &Rscr;, which a Markdown renderer shows as the character it names. Only the six
// and the symbols that decodeEscapes reads are known, and any other, &eacute; among them, counts as an unusual letter
// rather than being looked up in a table.
const NAMED_REFERENCE = /&([A-Za-z][A-Za-z0-9]{1,31});/gu;

/** True when the text holds a named reference other than those that are decoded. */
export function hasOtherNamedReference(text: string): boolean {
  for (const m of text.matchAll(NAMED_REFERENCE)) if (namedReference(m[1] ?? '') === undefined) return true;
  return false;
}

/**
 * True when the text holds a letter outside the allow list, as it stands or
 * after the one pass of decoding the identity match makes, so that a letter
 * written as an HTML reference, a percent-escape or a \x escape is found too,
 * whichever way its bytes are read. An escape of a lone surrogate counts as
 * such a letter, since no reading of it is a character, and so does a named
 * reference other than those that are decoded, and a line
 * too long to decode or one still changing after the last pass of decoding:
 * such a line is reported, never skipped.
 * Every check of letters in the runner goes through here: the inspection of a
 * change and its paths, the branch name, the summary, and the scans of a review.
 */
export function hasUnusualLetter(text: string): boolean {
  if (UNUSUAL_LETTER.test(text) || hasOtherNamedReference(text)) return true;
  const decoded = decodeLine(text);
  return decoded.undecided || decoded.lone || decoded.forms.some((form) => UNUSUAL_LETTER.test(form) || hasOtherNamedReference(form));
}

/** One-based numbers of the lines that hold such a letter. The letter is never returned. */
export function scanUnusualLetters(text: string): number[] {
  const lines: number[] = [];
  text.split('\n').forEach((line, i) => {
    if (hasUnusualLetter(line)) lines.push(i + 1);
  });
  return lines;
}
