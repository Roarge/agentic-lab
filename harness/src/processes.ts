// Ends every process the agent left behind before the harness starts the next
// step of its session (D-087). A step's shell can start a process that
// outlives the step, with `&`, `nohup` or `setsid`, and such a process could
// change the copy of the skills between the harness's check and the SDK's read.
//
// In the container the harness is PID 1, since the runner starts it without an
// init process, so every other process in the container's PID namespace is the
// agent's: the SDK's Claude Code process, what its tools started, and any
// orphan of theirs, which the kernel hands to PID 1. All of them are ended.
// Outside such a namespace, as when the harness runs on a developer's machine,
// only its own descendants are, since an orphan there belongs to the machine's
// init and cannot be told apart from the machine's other processes.

import { readdirSync, readFileSync } from 'node:fs';

export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** The state letter of /proc/<pid>/stat. Z is a zombie and X a dead process, neither of which runs. */
  state: string;
}

/** The processes /proc lists, or those whose entries could be read. */
export function listProcesses(proc = '/proc'): ProcessInfo[] {
  const out: ProcessInfo[] = [];
  for (const entry of readdirSync(proc)) {
    if (!/^[0-9]+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`${proc}/${entry}/stat`, 'utf8');
      // The command name sits in parentheses and may hold spaces or parentheses itself.
      const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      out.push({ pid: Number(entry), ppid: Number(rest[1]), state: rest[0] ?? '' });
    } catch {
      // gone between the listing and the read
    }
  }
  return out;
}

/** The running processes to end: all others in the namespace when self is PID 1, otherwise self's descendants. */
export function leftovers(all: readonly ProcessInfo[], self: number): number[] {
  const running = all.filter((p) => p.pid !== self && p.state !== 'Z' && p.state !== 'X');
  if (self === 1) return running.map((p) => p.pid).sort((a, b) => a - b);
  const children = new Map<number, number[]>();
  for (const p of all) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p.pid]);
  const found = new Set<number>();
  const queue = [self];
  while (queue.length > 0) {
    for (const child of children.get(queue.shift() ?? -1) ?? []) {
      if (child === self || found.has(child)) continue;
      found.add(child);
      queue.push(child);
    }
  }
  return running.filter((p) => found.has(p.pid)).map((p) => p.pid).sort((a, b) => a - b);
}

export interface EndOptions {
  self?: number;
  list?: () => ProcessInfo[];
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  rounds?: number;
  pauseMs?: number;
}

/**
 * Ends the processes leftovers() names: stops them all first, so that none
 * forks while the others are ended, then kills them, and looks again, for a
 * number of rounds. Returns the processes that were ended. Throws when any is
 * still running after the last round, so that no step starts beside it.
 */
export async function endLeftovers(o: EndOptions = {}): Promise<number[]> {
  const self = o.self ?? process.pid;
  const list = o.list ?? ((): ProcessInfo[] => listProcesses());
  const kill =
    o.kill ??
    ((pid: number, signal: NodeJS.Signals): void => {
      process.kill(pid, signal);
    });
  const rounds = o.rounds ?? 20;
  const pauseMs = o.pauseMs ?? 50;
  const ended = new Set<number>();
  for (let round = 0; round < rounds; round += 1) {
    const left = leftovers(list(), self);
    if (left.length === 0) return [...ended].sort((a, b) => a - b);
    for (const signal of ['SIGSTOP', 'SIGKILL'] as const) {
      for (const pid of left) {
        try {
          kill(pid, signal);
          ended.add(pid);
        } catch {
          // already gone, or not ours to signal, which the next look shows
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pauseMs));
  }
  const still = leftovers(list(), self);
  if (still.length === 0) return [...ended].sort((a, b) => a - b);
  throw new Error(`processes left by the agent are still running: ${still.slice(0, 10).join(', ')}`);
}
