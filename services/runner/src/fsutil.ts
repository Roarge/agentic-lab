// File access for directories that a container has written to. Nothing in
// them is followed: a symlink, a FIFO or a device in place of a file is
// refused, and every read has a size limit.

import { spawn } from 'node:child_process';
import { constants, type Dir, promises as fs, type Stats } from 'node:fs';
import path from 'node:path';

export class UnsafeFileError extends Error {
  override name = 'UnsafeFileError';
}

/**
 * Reads a regular file that a container may have written, without following
 * a symlink and without blocking on a FIFO. Returns null when it is missing.
 */
export async function readUntrusted(file: string, maxBytes: number): Promise<Buffer | null> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    if (code === 'ELOOP') throw new UnsafeFileError(`${path.basename(file)} is a symlink`);
    throw err;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new UnsafeFileError(`${path.basename(file)} is not a regular file`);
    if (stat.size > maxBytes) throw new UnsafeFileError(`${path.basename(file)} is larger than ${String(maxBytes)} bytes`);
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const { bytesRead } = await handle.read(buffer, offset, stat.size - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

/** Lists the regular files of a directory a container wrote, by name. Anything else is refused. */
export async function listUntrustedFiles(dir: string, maxEntries: number): Promise<string[]> {
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory()) throw new UnsafeFileError(`${path.basename(dir)} is not a directory`);
  const entries = await fs.readdir(dir, { withFileTypes: true });
  if (entries.length > maxEntries) throw new UnsafeFileError(`${path.basename(dir)} holds more than ${String(maxEntries)} entries`);
  return entries.filter((e) => e.isFile()).map((e) => e.name);
}

/** What truncateLines did: the bytes of the file it kept, before any marker, and whether it cut. Null bytes when there was no regular file. */
export interface TruncateOutcome {
  kept_bytes: number | null;
  truncated: boolean;
}

/**
 * Cuts a file a container wrote to at most maxBytes, at the end of a whole
 * line, and adds the marker line after the cut. A link, a FIFO or anything
 * else that is not a regular file is left as it is, unread, for the caller to
 * remove with a bound. A missing file is left missing.
 */
export async function truncateLines(file: string, maxBytes: number, marker: (keptBytes: number, originalBytes: number) => string): Promise<TruncateOutcome> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(file, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    // Missing, a link or anything else that cannot be opened as a file.
    return { kept_bytes: null, truncated: false };
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { kept_bytes: null, truncated: false };
    if (stat.size <= maxBytes) return { kept_bytes: stat.size, truncated: false };
    const head = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(head, 0, maxBytes, 0);
    const cut = head.subarray(0, bytesRead).lastIndexOf(0x0a) + 1;
    await handle.truncate(cut);
    await handle.write(`${marker(cut, stat.size)}\n`, cut);
    return { kept_bytes: cut, truncated: true };
  } finally {
    await handle.close();
  }
}

/**
 * Writes a file through a temporary name and a rename, so a reader never sees
 * half of it. The temporary file is made afresh, with O_EXCL, so a name that
 * is already there, a symlink included, fails the write and is never written
 * through. The name holds a random part, so two writes of one file at once
 * each have their own.
 */
export async function writeAtomic(file: string, data: string | Buffer, mode = 0o600): Promise<void> {
  const tmp = `${file}.${String(process.pid)}.${String(Date.now())}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, data, { mode, flag: 'wx' });
  await fs.rename(tmp, file);
}

/** The longest the removal of one tree may take. */
export const REMOVE_TIMEOUT_MS = 300_000;

/** How long a tool of the removal has to end once it is killed, before the removal gives up waiting for it. */
export const REMOVE_GRACE_MS = 5_000;

/**
 * Removes a tree that an agent or a container could have filled, without
 * walking it in the runner's memory: Node's own recursive removal held about
 * 735 MB to remove 65,000 empty files with paths of 3,764 bytes. rm -rf runs
 * in a child process, with no shell and the path as one argument after --,
 * and is killed at the time limit. The path must lie inside root and must
 * not be root itself. rm removes a symlink and never follows one. When rm
 * fails, as it does on directories a container made unwritable, chmod -R
 * u+rwx opens the tree, which it does only for a real directory, and rm runs
 * again in what is left of the time. chmod follows no symlink it meets while
 * it walks. A path that is not there is no failure. Each tool is waited for
 * until it has ended, killed or not, and the removal is judged by whether the
 * path is still there after that: a tree rm removed just as its time ran out
 * was removed, and an error means the path is there. A tool that has not
 * ended REMOVE_GRACE_MS after the kill, as a process waiting on a disk may
 * not, is given up, and the error says so, so the removal always ends within
 * its time limit and the grace. killSignal and graceMs are for tests.
 */
export async function removeTreeUnder(
  target: string,
  root: string,
  options: { timeoutMs?: number; rm?: string; killSignal?: NodeJS.Signals; graceMs?: number } = {},
): Promise<void> {
  const full = path.resolve(target);
  const rel = path.relative(path.resolve(root), full);
  if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) throw new Error(`the path to remove is not inside ${root}`);
  const timeoutMs = options.timeoutMs ?? REMOVE_TIMEOUT_MS;
  const deadline = monotonicNow() + timeoutMs;
  const late = (): Error => new Error(`the removal took longer than ${String(timeoutMs)} ms`);
  const left = (): number => {
    const ms = deadline - monotonicNow();
    if (ms <= 0) throw late();
    return ms;
  };
  const rm = options.rm ?? 'rm';
  const kill = { signal: options.killSignal ?? 'SIGKILL', graceMs: options.graceMs ?? REMOVE_GRACE_MS };
  const there = async (): Promise<boolean> => (await fs.lstat(full).catch(() => null)) !== null;
  try {
    if ((await runTool(rm, ['-rf', '--', full], left(), late, kill)) === 'done') return;
    const st = await fs.lstat(full).catch(() => null);
    if (st?.isDirectory() === true) await runTool('chmod', ['-R', 'u+rwx', '--', full], left(), late, kill);
    if ((await runTool(rm, ['-rf', '--', full], left(), late, kill)) !== 'done') throw new Error('rm could not remove the tree');
  } catch (err) {
    if (!(await there())) return;
    throw err;
  }
}

/**
 * Runs a tool with no shell and no output read, and says whether it ended
 * with 0. Killed at the time limit, and then an error, but only once it has
 * ended, so that nothing it does comes after the answer. One that has not
 * ended graceMs after the kill is given up with an error that says so.
 */
function runTool(
  command: string,
  args: readonly string[],
  timeoutMs: number,
  late: () => Error,
  kill: { signal: NodeJS.Signals; graceMs: number },
): Promise<'done' | 'failed'> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: 'ignore', env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', LC_ALL: 'C' } });
    let killed = false;
    let settled = false;
    let grace: NodeJS.Timeout | undefined;
    const settle = (end: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      end();
    };
    const timer = setTimeout(() => {
      killed = true;
      child.kill(kill.signal);
      grace = setTimeout(() => {
        // Nothing waits for it any more, and it holds no pipe of the runner's.
        child.unref();
        settle(() => {
          reject(new Error(`${late().message}, and ${path.basename(command)} had not ended ${String(kill.graceMs)} ms after it was killed`));
        });
      }, kill.graceMs);
    }, timeoutMs);
    child.on('error', (err) => {
      settle(() => {
        reject(err);
      });
    });
    child.on('close', (code) => {
      settle(() => {
        if (killed) reject(late());
        else resolve(code === 0 ? 'done' : 'failed');
      });
    });
  });
}


/** The least an entry counts for: one block, so that empty files and inodes are not free. */
export const MIN_ENTRY_BYTES = 4096;

export interface TreeLimits {
  maxBytes: number;
  maxEntries: number;
  /** How long the walk may take, from when it starts. Walks start at once, so this is the walk's own time. */
  walkMs: number;
  /**
   * The clock the walk's time is read from, in milliseconds. By default the monotonic clock, which stands still while
   * the machine sleeps, so a jump of the wall clock on waking ends no walk (D-160). For tests.
   */
  clock?: () => number;
}

/** The clock of the time limits of the walks, the type checks and the removals: monotonic, so a sleep of the machine passes none of them (D-160). */
export const monotonicNow = (): number => performance.now();

/**
 * Why a walk stopped short: a limit passed, the time ran out, a directory
 * could not be read, or the tree was deeper or its paths longer than the
 * walk follows. Each counts as over the cap.
 */
export type TreeOver = 'bytes' | 'entries' | 'time' | 'unreadable' | 'depth' | 'path';

export interface TreeSize {
  bytes: number;
  entries: number;
  /** Null when the whole tree was counted and stayed within every limit. */
  over: TreeOver | null;
}

/** Directories below a root that the walk enters. One more level counts as over the cap. */
export const MAX_WALK_DEPTH = 64;
/** The longest path, in bytes, that the walk enters or counts. */
export const MAX_WALK_PATH_BYTES = 4096;

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** A directory being read: a descriptor that pins it, and an iterator opened through that descriptor. */
interface Frame {
  handle: fs.FileHandle;
  dir: Dir;
  /** The descriptor's name in /proc, through which entries are reached. */
  proc: string;
  /** The path as the tree names it, for the length limit. */
  shown: string;
  depth: number;
}

/**
 * Opens a directory without following a link: O_NOFOLLOW refuses a link in
 * the last place, and O_DIRECTORY anything that is not a directory. The
 * entries are then read through /proc/self/fd, so a name swapped for a link
 * after the open still reads the directory that was opened. Null when it has
 * gone, 'unreadable' for anything else, a refused link and a refused mode
 * included.
 */
async function openFrame(where: string, shown: string, depth: number): Promise<Frame | null | 'unreadable'> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(where, DIR_FLAGS);
  } catch (err) {
    return errorCode(err) === 'ENOENT' ? null : 'unreadable';
  }
  const proc = `/proc/self/fd/${String(handle.fd)}`;
  try {
    const dir = await fs.opendir(proc, { bufferSize: 32 });
    return { handle, dir, proc, shown, depth };
  } catch {
    await handle.close().catch(() => undefined);
    return 'unreadable';
  }
}

async function closeFrame(frame: Frame): Promise<void> {
  await frame.dir.close().catch(() => undefined);
  await frame.handle.close().catch(() => undefined);
}

/**
 * The bytes under directories a container may be writing: for each entry the
 * largest of its size, its allocated blocks and MIN_ENTRY_BYTES, found with
 * lstat. Nothing is followed and nothing is changed: every directory is
 * opened with O_NOFOLLOW and O_DIRECTORY and read through its descriptor, so
 * a directory swapped for a link is refused, and no mode is set. The walk
 * holds one open iterator per level, so its memory grows with the depth of
 * the tree and not with the number of entries in a directory. It stops as
 * soon as the bytes, the entry count or the time pass their limit, the tree
 * is deeper than MAX_WALK_DEPTH, a path is longer than MAX_WALK_PATH_BYTES or
 * a directory cannot be read, and says which. The time is checked on every
 * step. Walks do not wait for one another: each starts at once, so its
 * deadline is its own walking time. Several may run at the same time, which
 * is safe because each holds memory and descriptors for its depth only, at
 * most MAX_WALK_DEPTH levels of two descriptors each.
 */
export async function measureTrees(roots: readonly string[], limits: TreeLimits): Promise<TreeSize> {
  return walk(roots, limits);
}

async function walk(roots: readonly string[], limits: TreeLimits): Promise<TreeSize> {
  let bytes = 0;
  let entries = 0;
  const clock = limits.clock ?? monotonicNow;
  const deadline = clock() + limits.walkMs;
  const stack: Frame[] = [];
  const result = (over: TreeOver | null): TreeSize => ({ bytes, entries, over });
  const over = (): TreeOver | null => {
    if (bytes > limits.maxBytes) return 'bytes';
    if (entries > limits.maxEntries) return 'entries';
    if (clock() > deadline) return 'time';
    return null;
  };
  const count = (stat: Stats): void => {
    bytes += Math.max(stat.size, stat.blocks * 512, MIN_ENTRY_BYTES);
    entries += 1;
  };
  try {
    for (const root of roots) {
      let stop = over();
      if (stop !== null) return result(stop);
      let stat: Stats;
      try {
        stat = await fs.lstat(root);
      } catch (err) {
        if (errorCode(err) === 'ENOENT') continue;
        return result('unreadable');
      }
      count(stat);
      stop = over();
      if (stop !== null) return result(stop);
      if (!stat.isDirectory()) continue;
      const frame = await openFrame(root, root, 0);
      if (frame === null) continue;
      if (frame === 'unreadable') return result('unreadable');
      stack.push(frame);
      while (stack.length > 0) {
        stop = over();
        if (stop !== null) return result(stop);
        const top = stack[stack.length - 1] as Frame;
        let entry;
        try {
          entry = await top.dir.read();
        } catch (err) {
          if (errorCode(err) !== 'ENOENT') return result('unreadable');
          entry = null;
        }
        if (entry === null) {
          stack.pop();
          await closeFrame(top);
          continue;
        }
        const shown = `${top.shown}/${entry.name}`;
        if (Buffer.byteLength(shown) > MAX_WALK_PATH_BYTES) return result('path');
        const where = `${top.proc}/${entry.name}`;
        let child: Stats;
        try {
          child = await fs.lstat(where);
        } catch (err) {
          if (errorCode(err) === 'ENOENT') continue;
          return result('unreadable');
        }
        count(child);
        stop = over();
        if (stop !== null) return result(stop);
        if (!child.isDirectory()) continue;
        if (top.depth + 1 > MAX_WALK_DEPTH) return result('depth');
        const next = await openFrame(where, shown, top.depth + 1);
        if (next === null) continue;
        if (next === 'unreadable') return result('unreadable');
        stack.push(next);
      }
    }
    return result(over());
  } finally {
    for (const frame of stack) await closeFrame(frame);
  }
}
