// Paths as git writes them. git stores a path as bytes, which need not be
// UTF-8, and a decoder that replaces what it cannot read with U+FFFD gives two
// different paths the same text. Every path the runner reads from git's output
// goes through pathText, so that no two paths share a key, and isUtf8Path
// tells the paths the runner reads as text from the rest.

const STRICT = new TextDecoder('utf-8', { fatal: true });

/** True when a path's bytes are strict UTF-8 and hold no U+FFFD. */
export function isUtf8Path(bytes: Buffer): boolean {
  try {
    return !STRICT.decode(bytes).includes('�');
  } catch {
    return false;
  }
}

function escapeByte(b: number): string {
  return `\\x${b.toString(16).padStart(2, '0')}`;
}

/** The length of the UTF-8 sequence a lead byte opens, or 0 for a byte that cannot open one. */
function sequenceLength(lead: number): number {
  if (lead < 0x80) return 1;
  if (lead >= 0xc2 && lead <= 0xdf) return 2;
  if (lead >= 0xe0 && lead <= 0xef) return 3;
  if (lead >= 0xf0 && lead <= 0xf4) return 4;
  return 0;
}

/**
 * A path as text. A path of strict UTF-8 that holds no U+FFFD and no
 * backslash is its UTF-8. In any other path, each byte that is not part of
 * such a character, the bytes of each U+FFFD and each backslash are written
 * as \xNN. Every backslash in the text then starts an escape, and a path the
 * runner reads as UTF-8 has none, so no two paths give the same text.
 */
export function pathText(bytes: Buffer): string {
  if (isUtf8Path(bytes) && !bytes.includes(0x5c)) return bytes.toString('utf8');
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const lead = bytes[i] ?? 0;
    const n = sequenceLength(lead);
    if (n === 1) {
      out += lead === 0x5c ? escapeByte(lead) : String.fromCharCode(lead);
      i += 1;
      continue;
    }
    let ch: string | null = null;
    if (n > 1 && i + n <= bytes.length) {
      try {
        ch = STRICT.decode(bytes.subarray(i, i + n));
      } catch {
        ch = null;
      }
    }
    if (ch === null || ch === '�') {
      const width = ch === '�' ? n : 1;
      for (let k = 0; k < width; k++) out += escapeByte(bytes[i + k] ?? 0);
      i += width;
      continue;
    }
    out += ch;
    i += n;
  }
  return out;
}

/** The NUL-separated fields of git's -z output, as bytes, without the empty field after the last NUL. */
export function splitZ(buffer: Buffer): Buffer[] {
  const fields: Buffer[] = [];
  let start = 0;
  while (start < buffer.length) {
    const nul = buffer.indexOf(0, start);
    if (nul === -1) {
      fields.push(buffer.subarray(start));
      break;
    }
    fields.push(buffer.subarray(start, nul));
    start = nul + 1;
  }
  return fields;
}

/** A path's bytes as a key that is the same for the same bytes and different for different ones. */
export function byteKey(bytes: Buffer): string {
  return bytes.toString('latin1');
}

/** The bytes of a path the runner holds as text from pathText. Exact for a path that pathText gave back as its UTF-8. */
export function pathBytes(text: string): Buffer {
  return Buffer.from(text, 'utf8');
}
