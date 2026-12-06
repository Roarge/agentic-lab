// The skill set a run had (D-087): what .claude/skills/ held at the commit the
// run's work copy was made at, read from the runner's clean clone and not
// from anything the agent wrote. The harness copies the same folder into its
// plugin before the agent starts, so this is the set the agent could load,
// less any skill the harness refused, which result.json lists.

import { git } from './git.js';

export interface SkillSet {
  /** The git tree id of .claude/skills at the commit, or null when the commit has no such folder. */
  tree: string | null;
  /** The folders under it that hold a SKILL.md file, sorted, at most MAX_NAMES. */
  names: string[];
}

export const SKILLS_PATH = '.claude/skills';
export const MAX_NAMES = 32;
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** Entries of `git ls-tree -z`: mode, type, id and name. */
function entries(out: string): { mode: string; type: string; id: string; name: string }[] {
  return out
    .split('\0')
    .filter((line) => line !== '')
    .map((line) => {
      const tab = line.indexOf('\t');
      const [mode = '', type = '', id = ''] = line.slice(0, tab).split(' ');
      return { mode, type, id, name: line.slice(tab + 1) };
    });
}

/** The skill set at a commit of the repository at repo. */
export async function skillSetAt(repo: string, commit: string): Promise<SkillSet> {
  const top = entries(await git(['ls-tree', '-z', commit, '--', SKILLS_PATH], { cwd: repo })).find((e) => e.name === SKILLS_PATH);
  if (top === undefined || top.type !== 'tree') return { tree: null, names: [] };
  const names: string[] = [];
  for (const dir of entries(await git(['ls-tree', '-z', top.id], { cwd: repo }))) {
    if (dir.type !== 'tree' || !NAME.test(dir.name)) continue;
    const inside = entries(await git(['ls-tree', '-z', dir.id, '--', 'SKILL.md'], { cwd: repo }));
    if (inside.some((e) => e.name === 'SKILL.md' && e.type === 'blob' && (e.mode === '100644' || e.mode === '100755'))) names.push(dir.name);
    if (names.length >= MAX_NAMES) break;
  }
  return { tree: top.id, names: names.sort() };
}
