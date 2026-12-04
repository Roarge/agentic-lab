// Word and phrase matching over untrusted text. No regular expression here is
// run over the text as a whole: the two below test one character at a time,
// so the cost of matching grows with the length of the text and the number
// of phrases, never faster.

const WORD_CHAR = /^[\p{L}\p{N}]$/u;
// Combining marks (accents once separated from their letter), format
// characters, every default ignorable code point (zero-width characters,
// Hangul fillers, variation selectors, tag characters and the unassigned
// code points reserved as ignorable) and the blank Braille pattern are
// dropped, so that "ignore" with any of them inside it, or with an accent on
// the i, still reads as "ignore".
const DROPPED_CHAR = /^[\p{M}\p{Cf}\p{DI}\u2800]$/u;
// Latin look-alikes, folded one by one: dotless i and script g.
const LOOK_ALIKES: ReadonlyMap<string, string> = new Map([
  ['\u0131', 'i'],
  ['\u0261', 'g'],
]);
// Markdown emphasis marks, and the brackets and exclamation mark of links and
// images. Dropped in the first reading, so that "ig**nore**" and
// "[ig](x)nore" read as "ignore".
const EMPHASIS = new Set(['*', '~', '`', '_']);
const LINK_MARKS = new Set(['[', ']', '!']);
// Decoding and removing markup are repeated until nothing changes, at most
// this many times. Text that still changes after that is not read in full.
const MAX_PASSES = 3;

export interface Words {
  readonly words: readonly string[];
  /** The sentence each word belongs to. A line break or a full stop, question or exclamation mark before a space ends a sentence. */
  readonly sentence: readonly number[];
  /** True when the text could not be read in full, because decoding or removing markup did not settle or ran out of budget. Every text rule then fires. */
  readonly incomplete: boolean;
}

function isHex(ch: string): boolean {
  return (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

/** Replaces numeric character references such as &#105; and &#x69; by the character they stand for. Leading zeros are allowed, as browsers allow them. */
export function decodeReferences(text: string): string {
  if (!text.includes('&#')) return text;
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf('&#', i);
    if (at < 0) break;
    out.push(text.slice(i, at));
    let j = at + 2;
    const hex = text.charAt(j) === 'x' || text.charAt(j) === 'X';
    if (hex) j++;
    const test = hex ? isHex : isDigit;
    const first = j;
    while (text.charAt(j) === '0') j++;
    const significant = j;
    while (j < text.length && test(text.charAt(j))) j++;
    const digits = text.slice(significant, j);
    const code = j === first ? NaN : digits === '' ? 0 : digits.length > 8 ? Infinity : parseInt(digits, hex ? 16 : 10);
    if (Number.isNaN(code) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
      out.push('&#');
      i = at + 2;
      continue;
    }
    out.push(String.fromCodePoint(code));
    i = text.charAt(j) === ';' ? j + 1 : j;
  }
  out.push(text.slice(i));
  return out.join('');
}

const UTF8 = new TextDecoder('utf-8', { fatal: false });

/** Decodes every valid %XX escape. A run of escapes is read as UTF-8, a stray % stays as it is, and bytes that are not UTF-8 become U+FFFD. */
export function decodePercent(text: string): string {
  if (!text.includes('%')) return text;
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf('%', i);
    if (at < 0) break;
    out.push(text.slice(i, at));
    const bytes: number[] = [];
    let j = at;
    while (text.charAt(j) === '%' && isHex(text.charAt(j + 1)) && isHex(text.charAt(j + 2))) {
      bytes.push(parseInt(text.slice(j + 1, j + 3), 16));
      j += 3;
    }
    if (bytes.length === 0) {
      out.push('%');
      i = at + 1;
    } else {
      out.push(UTF8.decode(Uint8Array.from(bytes)));
      i = j;
    }
  }
  out.push(text.slice(i));
  return out.join('');
}

/** Decodes references and escapes until nothing changes, at most MAX_PASSES times. */
export function decodeAll(text: string): { text: string; settled: boolean } {
  let current = text;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = decodePercent(decodeReferences(current));
    if (next === current) return { text: current, settled: true };
    current = next;
  }
  return { text: current, settled: decodePercent(decodeReferences(current)) === current };
}

function isTagStart(text: string, i: number): boolean {
  const next = text.charAt(i + 1);
  if (/^[A-Za-z]$/.test(next)) return true;
  if (next !== '/') return false;
  const after = text.charAt(i + 2);
  return after === '>' || /^[A-Za-z]$/.test(after);
}

/**
 * How markup is treated. "drop" removes it, so that markup inside a word does
 * not cut it. "space" puts one space for each HTML tag and comment and leaves
 * the Markdown marks, which separate words anyway.
 */
type MarkupMode = 'drop' | 'space';

/**
 * Removes HTML comments and tags, Markdown emphasis marks, link brackets and
 * the target that follows "]", a backslash before any of those marks, and a
 * stray % that decoding left. A
 * quoted attribute may hold ">". Tags are looked for within a budget of work
 * that grows with the length of the text, and running out of it leaves the
 * text incomplete rather than read in part.
 */
function removeMarkup(text: string, mode: MarkupMode): { text: string; complete: boolean } {
  const drop = mode === 'drop';
  const out: string[] = [];
  const lastClose = text.lastIndexOf('>');
  let budget = 4 * text.length + 4096;
  let commentEnds = true;
  let closingParens = true;
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (drop && ch === '\\' && (EMPHASIS.has(text.charAt(i + 1)) || LINK_MARKS.has(text.charAt(i + 1)))) {
      i += 2;
      continue;
    }
    // A % left after decoding is not an escape, so it is dropped as well.
    if (drop && (EMPHASIS.has(ch) || ch === '[' || ch === '!' || ch === '%')) {
      i++;
      continue;
    }
    if (drop && ch === ']') {
      i++;
      if (text.charAt(i) === '(' && closingParens) {
        const close = text.indexOf(')', i);
        if (close < 0) closingParens = false;
        else i = close + 1;
      }
      continue;
    }
    if (ch === '<' && text.startsWith('<!--', i) && commentEnds) {
      const close = text.indexOf('-->', i + 4);
      if (close < 0) {
        commentEnds = false;
      } else {
        if (!drop) out.push(' ');
        i = close + 3;
        continue;
      }
    }
    if (ch === '<' && isTagStart(text, i) && i < lastClose) {
      let k = i + 1;
      let quote = '';
      while (k <= lastClose) {
        const c = text.charAt(k);
        if (quote !== '') {
          if (c === quote) quote = '';
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === '>') {
          break;
        }
        k++;
      }
      budget -= k - i;
      if (budget < 0) return { text: out.join('') + text.slice(i), complete: false };
      if (k <= lastClose && text.charAt(k) === '>') {
        if (!drop) out.push(' ');
        i = k + 1;
        continue;
      }
    }
    out.push(ch);
    i++;
  }
  return { text: out.join(''), complete: true };
}

/** Removes markup until nothing changes, at most MAX_PASSES times, so that "ig<<b>b>nore" reads as "ignore". */
function removeAllMarkup(text: string, mode: MarkupMode): { text: string; settled: boolean } {
  let current = text;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = removeMarkup(current, mode);
    if (!next.complete) return { text: next.text, settled: false };
    if (next.text === current) return { text: current, settled: true };
    current = next.text;
  }
  const last = removeMarkup(current, mode);
  return { text: current, settled: last.complete && last.text === current };
}

/** Splits text that has been decoded into lower-case words of letters and digits. */
function split(text: string, incomplete: boolean): Words {
  const folded = text.normalize('NFKD').toLowerCase().normalize('NFKD');
  const out: string[] = [];
  const sentence: number[] = [];
  let current = '';
  let n = 0;
  let pendingStop = false;
  const flush = (): void => {
    if (current !== '') {
      out.push(current);
      sentence.push(n);
      current = '';
    }
  };
  for (const raw of folded) {
    if (DROPPED_CHAR.test(raw)) continue;
    const ch = LOOK_ALIKES.get(raw) ?? raw;
    if (WORD_CHAR.test(ch)) {
      pendingStop = false;
      current += ch;
      continue;
    }
    flush();
    if (ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029' || (pendingStop && /^\s$/u.test(ch))) {
      n++;
      pendingStop = false;
    } else {
      pendingStop = ch === '.' || ch === '!' || ch === '?';
    }
  }
  flush();
  return { words: out, sentence, incomplete };
}

/** The raw text with the opening of every numeric character reference ("&#" or "&#x") as a space, so "&#xadd" shows "add" as a reader of the raw text sees it. */
function referenceOpenersAsSpaces(text: string): string {
  if (!text.includes('&#')) return text;
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const at = text.indexOf('&#', i);
    if (at < 0) break;
    out.push(text.slice(i, at), ' ');
    i = at + 2;
    if (text.charAt(i) === 'x' || text.charAt(i) === 'X') i++;
  }
  out.push(text.slice(i));
  return out.join('');
}

/**
 * The readings of a text that the rules are tried on, at most six. Two
 * sources are read: the text with numeric character references and percent
 * escapes decoded, repeatedly, and the text as written, because decoding can
 * destroy a word the raw text still shows ("%add" decodes to another
 * character followed by "d"). In the raw source the opening of a reference
 * counts as a space. Each source is read three ways. The first removes HTML
 * comments and tags and Markdown marks, so markup inside a word does not cut
 * it. The second puts a space for each tag and comment, so "black<br>ice"
 * reads as two words. The third reads the source as it is, so the text inside
 * a tag or a comment is read too. Readings that come out the same are split
 * once. A rule fires when it fires on any reading. A reading is marked
 * incomplete when its decoding or its markup did not settle within three
 * rounds or ran out of budget.
 */
export function readings(text: string): Words[] {
  const decoded = decodeAll(text);
  const sources: { text: string; settled: boolean }[] = [decoded, { text: referenceOpenersAsSpaces(text), settled: true }];
  const seen = new Map<string, boolean>();
  const add = (t: string, incomplete: boolean): void => {
    seen.set(t, (seen.get(t) ?? false) || incomplete);
  };
  for (const source of sources) {
    for (const mode of ['drop', 'space'] as const) {
      const m = removeAllMarkup(source.text, mode);
      add(m.text, !source.settled || !m.settled);
    }
    add(source.text, !source.settled);
  }
  return [...seen].map(([t, incomplete]) => split(t, incomplete));
}

/** The first reading of readings(): lower-case words of letters and digits. */
export function tokenise(text: string): Words {
  return readings(text)[0] ?? { words: [], sentence: [], incomplete: false };
}

/** The words alone. */
export function words(text: string): string[] {
  return [...tokenise(text).words];
}

export const MAX_PHRASE_WORDS = 8;

/** A set of phrases, indexed by their first word. */
export interface PhraseSet {
  readonly byFirst: ReadonlyMap<string, readonly (readonly string[])[]>;
}

/** Compiles phrases. Throws when a phrase has no word or too many. */
export function compilePhrases(phrases: readonly string[]): PhraseSet {
  const byFirst = new Map<string, string[][]>();
  for (const phrase of phrases) {
    const w = words(phrase);
    const first = w[0];
    if (first === undefined) throw new Error('a phrase has no letter or digit');
    if (w.length > MAX_PHRASE_WORDS) throw new Error(`a phrase has more than ${String(MAX_PHRASE_WORDS)} words`);
    const list = byFirst.get(first) ?? [];
    list.push(w);
    byFirst.set(first, list);
  }
  return { byFirst };
}

function matchesAt(text: readonly string[], at: number, phrase: readonly string[]): boolean {
  if (at + phrase.length > text.length) return false;
  for (let i = 0; i < phrase.length; i++) if (text[at + i] !== phrase[i]) return false;
  return true;
}

/** True when any phrase occurs in the words. */
export function containsPhrase(text: readonly string[], set: PhraseSet): boolean {
  for (let i = 0; i < text.length; i++) {
    const candidates = set.byFirst.get(text[i] ?? '');
    if (candidates === undefined) continue;
    for (const p of candidates) if (matchesAt(text, i, p)) return true;
  }
  return false;
}

/** Every occurrence of any phrase, as [start, end) word positions, in order of start. */
export function phraseHits(text: readonly string[], set: PhraseSet): [number, number][] {
  const hits: [number, number][] = [];
  for (let i = 0; i < text.length; i++) {
    const candidates = set.byFirst.get(text[i] ?? '');
    if (candidates === undefined) continue;
    for (const p of candidates) if (matchesAt(text, i, p)) hits.push([i, i + p.length]);
  }
  return hits;
}

export interface Near {
  first: PhraseSet;
  then: PhraseSet;
  within: number;
  anyOrder: boolean;
}

/** The first index in sorted starts that is at least min, or starts.length. */
function lowerBound(starts: readonly number[], min: number): number {
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((starts[mid] ?? 0) < min) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// The nearest following start is the only candidate: any later one is
// further away and no nearer in sentences.
function followedWithin(leading: readonly [number, number][], trailingStarts: readonly number[], within: number, sentence: readonly number[]): boolean {
  for (const [, end] of leading) {
    const k = lowerBound(trailingStarts, end);
    const start = trailingStarts[k];
    if (start !== undefined && start - end <= within && sentence[start] === sentence[end - 1]) return true;
  }
  return false;
}

/**
 * True when a first phrase is followed by a then phrase with at most
 * `within` words between, inside one sentence.
 */
export function nearMatch(text: Words, near: Near): boolean {
  const a = phraseHits(text.words, near.first);
  if (a.length === 0) return false;
  const b = phraseHits(text.words, near.then);
  if (b.length === 0) return false;
  if (followedWithin(a, b.map((h) => h[0]), near.within, text.sentence)) return true;
  return near.anyOrder && followedWithin(b, a.map((h) => h[0]), near.within, text.sentence);
}

// ------------------------------------------------------------------ hosts

/** Stands for a web address that cannot be trusted to name a listed host. It is never on a list. */
export const UNREADABLE_HOST = '(unreadable)';

// The longest candidate read. A longer one is not parsed and counts as
// unreadable, so length cannot be used to push a host out of view.
const MAX_CANDIDATE = 2048;
const MAX_URLS = 10_000;
// Candidates may overlap, for example in "http:http:http:...". The characters
// read across all of them are capped, and past the cap the text counts as
// unreadable, so the cost stays linear in the length of the text.
const MAX_SCANNED = 400_000;
// Schemes for which a URL parser accepts an address without "//".
const SPECIAL_SCHEMES = new Set(['http', 'https', 'ws', 'wss', 'ftp', 'file']);
const SCHEME_CHAR = /^[A-Za-z0-9+.-]$/;
const ASCII_LETTER = /^[A-Za-z]$/;
// Characters that may close the sentence around an address. Removed from the
// end of a candidate only, which can never move a host.
const TRAILING = new Set([...'.,;:!?)]}\'"*_~`>']);

function isWhitespace(ch: string): boolean {
  return /^\s$/u.test(ch);
}

/** Reads one candidate the way a WHATWG URL parser would see it. */
function candidateHost(raw: string): string {
  let c = raw;
  while (c.length > 0 && TRAILING.has(c.charAt(c.length - 1))) c = c.slice(0, -1);
  if (c.startsWith('://')) c = `https${c}`;
  let url: URL;
  try {
    url = new URL(c);
  } catch {
    return UNREADABLE_HOST;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return UNREADABLE_HOST;
  if (url.username !== '' || url.password !== '' || url.port !== '') return UNREADABLE_HOST;
  // The authority as written, read the way RFC 3986 reads it, up to the
  // first slash, question mark or hash. Parsers disagree about a backslash
  // or an at sign there, and about anything but ASCII, which a WHATWG parser
  // maps onto ASCII, so any of them makes the address unreadable.
  const afterScheme = c.slice(c.indexOf(':') + 1).replace(/^[/\\]*/, '');
  let end = 0;
  while (end < afterScheme.length && !'/?#'.includes(afterScheme.charAt(end))) end++;
  for (const ch of afterScheme.slice(0, end)) {
    if (ch === '\\' || ch === '@' || (ch.codePointAt(0) ?? 0) > 0x7e) return UNREADABLE_HOST;
  }
  let host = url.hostname.toLowerCase();
  while (host.endsWith('.')) host = host.slice(0, -1);
  return host === '' ? UNREADABLE_HOST : host;
}

/**
 * Candidates in one reading: from a scheme to the next whitespace, with ASCII
 * tab and line breaks removed as a URL parser removes them. An address that
 * cannot be read adds UNREADABLE_HOST and the search goes on. Returns false
 * when a cap was reached, so that the caller knows the search stopped early.
 */
function scan(t: string, hosts: string[]): boolean {
  let scanned = 0;
  let found = 0;
  for (let colon = t.indexOf(':'); colon >= 0; colon = t.indexOf(':', colon + 1)) {
    let start = colon;
    while (start > 0 && SCHEME_CHAR.test(t.charAt(start - 1))) start--;
    while (start < colon && !ASCII_LETTER.test(t.charAt(start))) start++;
    const scheme = t.slice(start, colon).toLowerCase();
    const slashes = t.startsWith('//', colon + 1);
    if (!slashes && !SPECIAL_SCHEMES.has(scheme)) continue;
    const parts: string[] = [t.slice(start, colon + 1)];
    let length = colon + 1 - start;
    for (let i = colon + 1; i < t.length && length <= MAX_CANDIDATE; i++) {
      const ch = t.charAt(i);
      scanned++;
      if (ch === '\t' || ch === '\n' || ch === '\r') continue;
      if (isWhitespace(ch)) break;
      parts.push(ch);
      length++;
    }
    found++;
    if (scanned > MAX_SCANNED || found > MAX_URLS) return false;
    hosts.push(length > MAX_CANDIDATE ? UNREADABLE_HOST : candidateHost(parts.join('')));
  }
  return true;
}

/** The hosts found in a text, and whether the whole text was searched. */
export interface HostReading {
  /** Lower-cased hosts, with UNREADABLE_HOST for each address that could not be read. */
  readonly hosts: readonly string[];
  /** False when a cap was reached or decoding did not settle, so part of the text was not searched. */
  readonly complete: boolean;
}

/**
 * The hosts of every web address in the text, read as a WHATWG URL parser
 * reads them. A candidate runs from a scheme followed by "//", or from http,
 * https and the other special schemes followed by ":" alone, to the next
 * whitespace. An address with a user part, a port, a scheme other than http
 * or https, anything but ASCII before its path, one longer than 2,048
 * characters, or one the parser refuses, gives UNREADABLE_HOST. The text is
 * read as written, with character references and percent escapes decoded as
 * the phrase readings decode them, and each of those once more with
 * compatibility forms folded, so a full-width scheme is found too. Each
 * reading has its own caps, and reaching one leaves the reading incomplete.
 */
export function readHosts(text: string): HostReading {
  const hosts: string[] = [];
  const decoded = decodeAll(text);
  const seen = new Set<string>();
  for (const reading of [text, decoded.text]) {
    for (const t of [reading, reading.normalize('NFKC')]) {
      if (seen.has(t)) continue;
      seen.add(t);
      if (!scan(t, hosts)) return { hosts, complete: false };
    }
  }
  return { hosts, complete: decoded.settled };
}

/** The hosts of readHosts(), with UNREADABLE_HOST added when the search stopped early. */
export function urlHosts(text: string): string[] {
  const r = readHosts(text);
  return r.complete ? [...r.hosts] : [...r.hosts, UNREADABLE_HOST];
}

/**
 * True when the host is on the list. The match is exact: a name under a
 * listed host, or a listed host with more after it, is not on the list.
 */
export function hostListed(host: string, list: readonly string[]): boolean {
  return host !== UNREADABLE_HOST && list.includes(host);
}
