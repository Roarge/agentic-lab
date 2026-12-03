// The check for model and vendor names. A writer knows its own model and
// could name it, and the reviewer must never learn which model wrote a
// change. The caller sends the names to look for. This module is the one
// implementation used by the inspection, the summary scan, the branch name
// check and the /identity-scan route.
//
// Text and terms are compared after NFKD normalisation, with default-ignorable
// code points (zero-width characters, the soft hyphen, the word joiner, bidi
// controls, variation selectors) and combining marks removed, and
// lower-cased. A term matches as a whole token: no letter or digit may stand
// right before or after it. The text is matched twice, as it stands and with
// a space put in at every camel-case and letter-to-digit boundary, so that
// ClaudeOpusClient and opus5 hold the tokens claude, opus and opus. Inside a
// term, a hyphen, an underscore or a space matches any one dash, underscore
// or space. Everything else in a term matches literally. A token that mixes
// Latin letters with Cyrillic or Greek ones is reported apart, without a
// term. It catches the configured names and not a paraphrase or an encoding.
//
// A hit records where it is and the index of the term, never the matched
// text or the term, so that it can be shown to a reviewer.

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

/** A space at every camel-case and letter-to-digit boundary. */
export function splitTokens(text: string): string {
  return text
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2')
    .replace(/(\p{L})(\p{N})/gu, '$1 $2')
    .replace(/(\p{N})(\p{L})/gu, '$1 $2');
}

function normalise(text: string): string {
  return cleanText(text).toLowerCase();
}

function escape(ch: string): string {
  return /[.*+?^${}()|[\]\\/]/.test(ch) ? `\\${ch}` : ch;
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
      const clean = cleanText(line);
      const forms = [clean.toLowerCase(), splitTokens(clean).toLowerCase()];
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

const LATIN = /\p{Script=Latin}/u;
const CYRILLIC_OR_GREEK = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;

/** True when a token of the line mixes Latin letters with Cyrillic or Greek ones, as a look-alike spelling would. */
export function hasMixedScriptToken(line: string): boolean {
  for (const token of cleanText(line).match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (LATIN.test(token) && CYRILLIC_OR_GREEK.test(token)) return true;
  }
  return false;
}

/** One-based numbers of the lines that hold a mixed-script token. The token is never returned. */
export function scanMixedScript(text: string): number[] {
  const lines: number[] = [];
  text.split('\n').forEach((line, i) => {
    if (hasMixedScriptToken(line)) lines.push(i + 1);
  });
  return lines;
}
