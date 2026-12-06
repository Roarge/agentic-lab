// Ends every process the agent left behind before the harness starts the next
// step of its session (D-087). A step's shell can start a process that
// outlives the step, with `&`, `nohup` or `setsid`, and such a process could
// change the copy of the skills between the harness's check and the SDK's read.
//
// In the container the harness is PID 1, since the runner starts it without an
// init process, so every other process in the container's PID namespace is the
// agent's: the SDK's Claude Code process, what its tools started, and any
// orphan of theirs, which the kernel hands to PID 1. All of them are ended.
// Node does not reap an orphan that is not its own child, so as PID 1 the
// harness leaves the ended processes as zombies, which run nothing but each
// hold a place under the container's limit on processes. Docker's own init
// (`Init: true` in the container's set-up) reaps them. Under it the harness is
// the init's one child, and every process but the two is the agent's, since
// orphans go to the init. The harness takes that case as well.
// Outside such a namespace, as when the harness runs on a developer's machine,
// only its own descendants are ended, since an orphan there belongs to the
// machine's init and cannot be told apart from the machine's other processes.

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

/** The names Docker's init and tini give PID 1. */
const INITS = new Set(['docker-init', 'tini']);

/** Whether the process at pid 1 is an init the harness may stand under: Docker's own init or tini. */
export function initAtOne(proc = '/proc'): boolean {
  try {
    return INITS.has(readFileSync(`${proc}/1/comm`, 'utf8').trim());
  } catch {
    return false;
  }
}

/**
 * How the harness sees the processes of its container: `pid1` when it is PID 1,
 * `under-init` when it is the child of an init at PID 1 and that init has no
 * other child, and `none` otherwise, when it cannot see every process the
 * agent may leave.
 */
export function standing(all: readonly ProcessInfo[], self: number, initIsKnown: boolean): 'pid1' | 'under-init' | 'none' {
  if (self === 1) return 'pid1';
  const me = all.find((p) => p.pid === self);
  if (!initIsKnown || me?.ppid !== 1) return 'none';
  return all.some((p) => p.ppid === 1 && p.pid !== self) ? 'none' : 'under-init';
}

/** The running processes to end: all others in the namespace when self is PID 1 or the one child of an init there, otherwise self's descendants. */
export function leftovers(all: readonly ProcessInfo[], self: number, initIsKnown = false): number[] {
  const running = all.filter((p) => p.pid !== self && p.state !== 'Z' && p.state !== 'X');
  if (self === 1) return running.map((p) => p.pid).sort((a, b) => a - b);
  // Under an init, every process but the init and the harness is the agent's,
  // whether or not it is still among the harness's descendants.
  if (initIsKnown && all.find((p) => p.pid === self)?.ppid === 1) return running.filter((p) => p.pid !== 1).map((p) => p.pid).sort((a, b) => a - b);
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
  /** Whether PID 1 is an init the harness may stand under (initAtOne). */
  initIsKnown?: boolean;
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
  const initIsKnown = o.initIsKnown ?? initAtOne();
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
    const left = leftovers(list(), self, initIsKnown);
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
  const still = leftovers(list(), self, initIsKnown);
  if (still.length === 0) return [...ended].sort((a, b) => a - b);
  throw new Error(`processes left by the agent are still running: ${still.slice(0, 10).join(', ')}`);
}
