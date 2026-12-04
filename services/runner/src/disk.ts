// A watch on the directories a container may write, for the length of an
// agent run or a verification. Every interval it walks them and, once the
// walk passes the byte cap or the entry cap, runs out of time, meets a
// directory it cannot read or a tree deeper or a path longer than the walk
// follows, calls onExceeded once. Each walk starts at once and its time
// limit is its own walking time, so another run's large tree cannot use it
// up. What it does not catch is a burst that fills the disk inside one
// interval. The export container is watched the same way, and its patches
// are also cut inside the container at the patch limit.

import { measureTrees, type TreeOver } from './fsutil.js';

export const DISK_POLL_MS = 5000;

export interface DiskLimits {
  capBytes: number;
  maxEntries: number;
  /** How long one walk may take before the cap counts as passed. */
  walkMs: number;
}

export interface DiskWatch {
  readonly exceeded: boolean;
  /** Why the cap counts as passed, once it does. */
  readonly reason: TreeOver | null;
  stop(): void;
}

export function watchDisk(dirs: readonly string[], limits: DiskLimits, onExceeded: () => void, intervalMs = DISK_POLL_MS): DiskWatch {
  let reason: TreeOver | null = null;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async (): Promise<void> => {
    let over: TreeOver | null;
    try {
      // The walk checks its deadline on every step and stops there, so
      // nothing of it runs on once the time has passed.
      over = (await measureTrees(dirs, { maxBytes: limits.capBytes, maxEntries: limits.maxEntries, deadline: Date.now() + limits.walkMs })).over;
    } catch {
      over = 'unreadable';
    }
    if (stopped) return;
    if (over !== null) {
      reason = over;
      onExceeded();
      return;
    }
    timer = setTimeout(() => void tick(), intervalMs);
  };
  timer = setTimeout(() => void tick(), intervalMs);
  return {
    get exceeded() {
      return reason !== null;
    },
    get reason() {
      return reason;
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
