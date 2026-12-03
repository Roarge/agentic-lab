// A watch on the directories a container may write, for the length of an
// agent run or a verification. Every interval it sums them and, once the sum
// passes the cap, calls onExceeded once. A burst that fills the disk inside
// one interval is not caught by this.

import { treeBytes } from './fsutil.js';

export const DISK_POLL_MS = 5000;

export interface DiskWatch {
  readonly exceeded: boolean;
  stop(): void;
}

export function watchDisk(dirs: readonly string[], capBytes: number, onExceeded: () => void, intervalMs = DISK_POLL_MS): DiskWatch {
  let exceeded = false;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const tick = async (): Promise<void> => {
    let total = 0;
    for (const dir of dirs) {
      total += await treeBytes(dir, capBytes - total);
      if (total > capBytes) break;
    }
    if (stopped) return;
    if (total > capBytes) {
      exceeded = true;
      onExceeded();
      return;
    }
    timer = setTimeout(() => void tick(), intervalMs);
  };
  timer = setTimeout(() => void tick(), intervalMs);
  return {
    get exceeded() {
      return exceeded;
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
