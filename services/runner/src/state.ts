// The life of one agent run as a small state machine. done and failed are
// final: once a run has ended nothing moves it again, so a background step
// that finishes after stop-all cannot bring a stopped run back.

export const RUN_STATUSES = ['queued', 'running', 'exporting', 'done', 'failed'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

const NEXT: Record<RunStatus, readonly RunStatus[]> = {
  queued: ['running', 'failed'],
  running: ['exporting', 'failed'],
  exporting: ['done', 'failed'],
  done: [],
  failed: [],
};

export function canMove(from: RunStatus, to: RunStatus): boolean {
  return NEXT[from].includes(to);
}

export function isFinal(status: RunStatus): boolean {
  return NEXT[status].length === 0;
}

export function isActive(status: RunStatus): boolean {
  return !isFinal(status);
}

export class TransitionError extends Error {
  override name = 'TransitionError';
}

/** Returns the new status, or throws when the move is not allowed. */
export function move(from: RunStatus, to: RunStatus): RunStatus {
  if (!canMove(from, to)) throw new TransitionError(`a run cannot move from ${from} to ${to}`);
  return to;
}

/** A FIFO limit on how many runs are past queued at once. */
export class Slots {
  #free: number;
  readonly #waiting: { id: string; resolve: () => void; reject: (err: Error) => void }[] = [];

  constructor(size: number) {
    this.#free = size;
  }

  acquire(id: string): Promise<void> {
    if (this.#free > 0 && this.#waiting.length === 0) {
      this.#free -= 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      this.#waiting.push({ id, resolve, reject });
    });
  }

  release(): void {
    const next = this.#waiting.shift();
    if (next !== undefined) next.resolve();
    else this.#free += 1;
  }

  /** Takes a waiting run out of the queue. Returns false when it was not waiting. */
  cancel(id: string, reason: Error): boolean {
    const index = this.#waiting.findIndex((w) => w.id === id);
    if (index === -1) return false;
    const [entry] = this.#waiting.splice(index, 1);
    entry?.reject(reason);
    return true;
  }

  get free(): number {
    return this.#free;
  }

  get waiting(): number {
    return this.#waiting.length;
  }
}
