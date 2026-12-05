// The harness's result.json, as the runner keeps it. The file is written in
// the agent's container, so it is the agent's word: a run's exit code and the
// proxy's usage are the authority on how the run went and what it cost. The
// runner keeps the known fields that are plain values of the expected type,
// each cut to a length limit, and drops everything else, so that nothing in
// the file can make the run record large or deep.

import { promises as fs, type Stats } from 'node:fs';
import path from 'node:path';

import { readUntrusted, type TruncateOutcome, truncateLines, writeAtomic } from './fsutil.js';

export const MAX_RESULT_BYTES = 4 * 1024 * 1024;
/** The harness cuts final_message to this many bytes of UTF-8. */
export const FINAL_MESSAGE_BYTES = 20_000;

type Kind = 'string' | 'number' | 'boolean';

interface Field {
  kind: Kind;
  nullable: boolean;
  /** For a string: the most bytes of UTF-8 kept. */
  maxBytes?: number;
}

const FIELDS: Readonly<Record<string, Field>> = {
  outcome: { kind: 'string', nullable: false, maxBytes: 32 },
  error: { kind: 'string', nullable: true, maxBytes: 2000 },
  sdk_version: { kind: 'string', nullable: true, maxBytes: 64 },
  claude_code_version: { kind: 'string', nullable: true, maxBytes: 64 },
  model: { kind: 'string', nullable: true, maxBytes: 128 },
  model_reported: { kind: 'string', nullable: true, maxBytes: 128 },
  turns: { kind: 'number', nullable: true },
  cost_usd_estimate: { kind: 'number', nullable: true },
  started_at: { kind: 'string', nullable: false, maxBytes: 64 },
  finished_at: { kind: 'string', nullable: false, maxBytes: 64 },
  duration_ms: { kind: 'number', nullable: false },
  system_prompt_sha256: { kind: 'string', nullable: true, maxBytes: 64 },
  final_message: { kind: 'string', nullable: true, maxBytes: FINAL_MESSAGE_BYTES },
  final_message_truncated: { kind: 'boolean', nullable: false },
};

/** A string cut to at most maxBytes of UTF-8, at a whole code point. */
function cutBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  let out = '';
  let bytes = 0;
  for (const ch of text) {
    const size = Buffer.byteLength(ch);
    if (bytes + size > maxBytes) break;
    out += ch;
    bytes += size;
  }
  return out;
}

/**
 * The known fields of a parsed result.json that hold a value of the expected
 * type, cut to their limits, with result_trusted: false added. Null when the
 * file does not hold an object.
 */
export function sanitiseResult(parsed: unknown): Record<string, unknown> | null {
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const source = parsed as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [name, field] of Object.entries(FIELDS)) {
    if (!Object.hasOwn(source, name)) continue;
    const value = source[name];
    if (value === null) {
      if (field.nullable) out[name] = null;
      continue;
    }
    if (typeof value !== field.kind) continue;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    if (typeof value === 'string') {
      const cut = cutBytes(value, field.maxBytes ?? 0);
      out[name] = cut;
      if (name === 'final_message' && cut !== value) out['final_message_truncated'] = true;
      continue;
    }
    // A cut made here stays recorded whatever the file said.
    out[name] = name === 'final_message_truncated' && out[name] === true ? true : value;
  }
  out['result_trusted'] = false;
  return out;
}

/** Reads and sanitises result.json. A fixed text when it cannot be read: a parse error would quote part of the file. */
export async function readRunResult(file: string): Promise<Record<string, unknown> | null> {
  let parsed: unknown;
  try {
    const raw = await readUntrusted(file, MAX_RESULT_BYTES);
    if (raw === null) return null;
    parsed = JSON.parse(raw.toString('utf8')) as unknown;
  } catch (err) {
    return { unreadable: err instanceof SyntaxError ? 'result.json is not valid JSON' : 'result.json could not be read', result_trusted: false };
  }
  return sanitiseResult(parsed);
}

/** The files of a run's out directory that are kept once the run has ended. */
const KEPT_OUTPUT = new Set(['transcript.jsonl', 'result.json']);

/** Room for the marker line after a cut transcript, which is under 100 bytes. */
export const MARKER_ROOM = 256;

/**
 * What stays of a run's out directory once the run has ended: the
 * transcript, cut to maxTranscriptBytes at a whole line with a marker line
 * after it, and result.json, rewritten as sanitiseResult leaves it. Anything
 * else, and either of the two when it is not a regular file, is removed
 * with remove, which the runner gives as a removal outside its memory, and
 * is not read, cut or removed here, whether remove took it away or not. A
 * transcript that is still longer than its kept size and the marker, and a
 * result.json that could not be rewritten, are given to remove as well, so
 * each kept name ends as a regular file within its size, or gone, or among
 * what remove could not take away. Returns what was kept of the transcript.
 * The marker line alone proves nothing, since an agent can write one, so the
 * caller records the cut in the run record.
 */
export async function keepRunOutput(outDir: string, maxTranscriptBytes: number, remove: (entry: string) => Promise<void>): Promise<TruncateOutcome> {
  const stat = (p: string): Promise<Stats | null> => fs.lstat(p).catch(() => null);
  const isFile = async (p: string): Promise<boolean> => (await stat(p))?.isFile() === true;
  const entries = await fs.readdir(outDir).catch(() => [] as string[]);
  for (const name of entries) {
    const entry = path.join(outDir, name);
    if (KEPT_OUTPUT.has(name) && (await isFile(entry))) continue;
    await remove(entry);
  }
  // A kept name is read or changed only as a regular file. Anything else is
  // what remove could not take away, and is not touched again here.
  const transcript = path.join(outDir, 'transcript.jsonl');
  let cut: TruncateOutcome = { kept_bytes: null, truncated: false };
  const found = await stat(transcript);
  if (found?.isFile() === true) {
    try {
      // The runner has the container's uid, so a file the container made
      // read-only or unreadable is opened up for the cut. lstat found a
      // regular file, and nothing writes the directory once the container
      // has ended.
      if ((found.mode & 0o600) !== 0o600) await fs.chmod(transcript, (found.mode & 0o777) | 0o600);
      cut = await truncateLines(transcript, maxTranscriptBytes, (kept, original) => JSON.stringify({ type: 'runner_truncated', kept_bytes: kept, original_bytes: original }));
    } catch {
      // Judged by its size below.
    }
    const after = await stat(transcript);
    if (after !== null && (!after.isFile() || after.size > maxTranscriptBytes + MARKER_ROOM)) {
      cut = { kept_bytes: null, truncated: false };
      await remove(transcript);
    }
  }
  const resultFile = path.join(outDir, 'result.json');
  if (await isFile(resultFile)) {
    try {
      // The rename replaces the file the container wrote.
      await writeAtomic(resultFile, `${JSON.stringify(await readRunResult(resultFile), null, 2)}\n`, 0o644);
    } catch {
      // What the container wrote is not left in place of the rewrite.
      await remove(resultFile);
    }
  }
  return cut;
}
