// File access for directories that a container has written to. Nothing in
// them is followed: a symlink, a FIFO or a device in place of a file is
// refused, and every read has a size limit.

import { constants, promises as fs } from 'node:fs';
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

/** Writes a file through a temporary name and a rename, so a reader never sees half of it. */
export async function writeAtomic(file: string, data: string | Buffer, mode = 0o600): Promise<void> {
  const tmp = `${file}.${String(process.pid)}.${String(Date.now())}.tmp`;
  await fs.writeFile(tmp, data, { mode });
  await fs.rename(tmp, file);
}

/**
 * Removes a tree that a container may have written. Symlinks are removed and
 * never followed. Directories the container made unwritable are opened up
 * first, which works because the runner has the same uid.
 */
export async function removeTree(target: string): Promise<void> {
  try {
    await fs.rm(target, { recursive: true, force: true });
    return;
  } catch {
    // Fall through and open up directories first.
  }
  await openUp(target);
  await fs.rm(target, { recursive: true, force: true });
}

async function openUp(target: string): Promise<void> {
  let stat;
  try {
    stat = await fs.lstat(target);
  } catch {
    return;
  }
  if (!stat.isDirectory()) return;
  await fs.chmod(target, 0o700).catch(() => undefined);
  const entries = await fs.readdir(target, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isDirectory()) await openUp(path.join(target, entry.name));
  }
}

/**
 * The bytes under a directory a container may be writing: the larger of
 * each entry's size and its allocated blocks, summed over every entry,
 * found with lstat and never following a link. It stops counting once the
 * sum passes stopAbove. Entries that vanish while it walks are skipped.
 */
export async function treeBytes(root: string, stopAbove = Number.POSITIVE_INFINITY): Promise<number> {
  let total = 0;
  const stack = [root];
  while (stack.length > 0 && total <= stopAbove) {
    const dir = stack.pop() ?? '';
    let stat;
    try {
      stat = await fs.lstat(dir);
    } catch {
      continue;
    }
    total += Math.max(stat.size, stat.blocks * 512);
    if (!stat.isDirectory()) continue;
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch {
      continue;
    }
    for (const name of names) stack.push(path.join(dir, name));
  }
  return total;
}
