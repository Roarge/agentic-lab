// The stop switch. Held in memory and in one file under the data directory,
// so that it survives a restart. Setting it is easy and clearing it is
// strict: a stop that cannot be written is still held in memory, and a stop
// file that cannot be removed or read keeps the service stopped.

import { randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';

import { isRecord } from './json.js';

export interface StopState {
  stopped: boolean;
  reason?: string;
  since?: string;
}

/** The file operations the switch uses, so that tests can watch their order. */
export interface StopFs {
  openFile(path: string, flags: string): number;
  write(fd: number, text: string): void;
  fsync(fd: number): void;
  close(fd: number): void;
  rename(from: string, to: string): void;
  remove(path: string): void;
}

const REAL_FS: StopFs = {
  openFile: (p, flags) => openSync(p, flags, 0o600),
  write: (fd, text) => {
    writeSync(fd, text);
  },
  fsync: (fd) => {
    fsyncSync(fd);
  },
  close: (fd) => {
    closeSync(fd);
  },
  rename: (from, to) => {
    renameSync(from, to);
  },
  remove: (p) => {
    rmSync(p, { force: true });
  },
};

export const STOP_FILE = 'stop.json';
export const UNREADABLE_REASON = 'The stop file could not be read, so the service stays stopped until the stop is cleared.';

export class StopSwitch {
  private state: StopState;
  private readonly file: string;
  private readonly dir: string;

  constructor(
    dataDir: string,
    private readonly fs: StopFs = REAL_FS,
  ) {
    this.dir = dataDir;
    this.file = path.join(dataDir, STOP_FILE);
    this.state = this.readFile();
  }

  private readFile(): StopState {
    let text: string;
    try {
      text = readFileSync(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { stopped: false };
      return { stopped: true, reason: UNREADABLE_REASON, since: new Date().toISOString() };
    }
    try {
      const data: unknown = JSON.parse(text);
      if (isRecord(data) && typeof data['reason'] === 'string' && typeof data['since'] === 'string') {
        return { stopped: true, reason: data['reason'], since: data['since'] };
      }
    } catch {
      // Falls through to the fail-safe answer below.
    }
    return { stopped: true, reason: UNREADABLE_REASON, since: new Date().toISOString() };
  }

  get(): StopState {
    return { ...this.state };
  }

  get stopped(): boolean {
    return this.state.stopped;
  }

  /**
   * Sets the stop. A stop already set keeps its reason and time. Returns
   * false when the file could not be written. The stop holds in memory
   * either way.
   */
  set(reason: string): boolean {
    if (!this.state.stopped) this.state = { stopped: true, reason, since: new Date().toISOString() };
    const tmp = `${this.file}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      const fd = this.fs.openFile(tmp, 'wx');
      try {
        this.fs.write(fd, JSON.stringify({ reason: this.state.reason, since: this.state.since }));
        this.fs.fsync(fd);
      } finally {
        this.fs.close(fd);
      }
      this.fs.rename(tmp, this.file);
    } catch {
      try {
        this.fs.remove(tmp);
      } catch {
        // Nothing more can be done. The stop holds in memory.
      }
      return false;
    }
    // The rename is durable only once the directory that holds the name is.
    try {
      const dirFd = this.fs.openFile(this.dir, 'r');
      try {
        this.fs.fsync(dirFd);
      } finally {
        this.fs.close(dirFd);
      }
    } catch {
      return false;
    }
    return true;
  }

  /** Clears the stop. Returns false, and stays stopped, when the file could not be removed. */
  clear(): boolean {
    try {
      this.fs.remove(this.file);
    } catch {
      return false;
    }
    this.state = { stopped: false };
    return true;
  }
}
