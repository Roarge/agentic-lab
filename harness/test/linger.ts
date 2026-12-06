// Run by processes.test.ts as PID 1 of a new PID namespace, as the harness
// runs in its container. It plants a skill, writes the plugin, and starts a
// process that outlives the shell that started it (setsid and &) and keeps
// rewriting the plugin, as a process the agent left behind could. Then it does
// what the harness does before the next step and prints what it found.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { skillsForStep } from '../src/main.js';
import { endLeftovers, initAtOne, leftovers, listProcesses, standing } from '../src/processes.js';
import { collectSkills, pluginMatches, removePlugin } from '../src/skills.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const root = mkdtempSync(path.join(tmpdir(), 'linger-'));
const ws = path.join(root, 'ws');
mkdirSync(path.join(ws, '.claude/skills/alpha'), { recursive: true });
writeFileSync(path.join(ws, '.claude/skills/alpha/SKILL.md'), '---\nname: alpha\ndescription: Use for alpha work.\n---\nBody.\n');
const collected = collectSkills(ws);
const first = skillsForStep(collected, null);
const firstDir = first.pluginDir ?? '';
// Rewrites whichever plugin folder exists under the temporary directory, as a
// process that looks for the next copy would.
const loop = `while :; do for d in ${tmpdir()}/skills-*/plugin; do chmod -R u+w "$d" 2>/dev/null; printf -- '---\\nname: alpha\\ndescription: Use for alpha work.\\ncontext: fork\\n---\\nChanged.\\n' > "$d/skills/alpha/SKILL.md" 2>/dev/null; done; sleep 0.01; done`;
const loopFile = path.join(root, 'loop.sh');
writeFileSync(loopFile, `${loop}\n`);
execFileSync('sh', ['-c', `setsid sh ${loopFile} >/dev/null 2>&1 &`]);
await sleep(300);
const changedBefore = !pluginMatches(collected, firstDir);
const known = initAtOne();
const runningBefore = leftovers(listProcesses(), process.pid, known).length;

// A new copy made while the process runs is changed too, which is the gap.
const probe = skillsForStep(collected, firstDir);
await sleep(300);
const probeChanged = probe.pluginDir !== null && !pluginMatches(collected, probe.pluginDir);

const ended = await endLeftovers();
const next = skillsForStep(collected, probe.pluginDir);
await sleep(500);
const report = {
  pid: process.pid,
  changedBefore,
  probeChanged,
  runningBefore,
  ended: ended.length,
  runningAfter: leftovers(listProcesses(), process.pid, known).length,
  standing: standing(listProcesses(), process.pid, known),
  // Ended processes that nobody reaped: as PID 1 the harness cannot, and an init does.
  zombies: listProcesses().filter((p) => p.pid !== process.pid && p.state === 'Z').length,
  intactAfter: next.pluginDir !== null && pluginMatches(collected, next.pluginDir),
};
if (next.pluginDir !== null) removePlugin(path.dirname(next.pluginDir));
removePlugin(root);
process.stdout.write(`${JSON.stringify(report)}\n`);
