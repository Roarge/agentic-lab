// The skills the agent may load (D-087). They come from the workspace's
// .claude/skills/ and from nothing else in .claude/. The SDK reads a project's
// skills only together with its settings, CLAUDE.md, commands and agents
// (settingSources ['project']), so the harness copies the skills into a plugin
// directory of its own outside the workspace and hands the SDK that plugin.
// The plugin holds a manifest and skills/ and nothing else, so it brings no
// hooks, commands, agents or MCP servers.
//
// Each SKILL.md is written again with only its name and description in the
// front matter. The other keys a skill may carry would widen what the agent
// can do: `context: fork` runs the skill in a subagent although the Agent tool
// is refused, `model` sends requests under another model id, `allowed-tools`
// grants tools, and `hooks` adds hooks. A run of SDK 0.3.335 against a scripted
// upstream on 6 December 2026 showed the first two happen.

import { createHash } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The plugin's name. The agent sees each skill as `project:<name>`. */
export const PLUGIN_NAME = 'project';

/** Where the skills are read from, relative to the workspace. */
export const SKILLS_DIR = path.join('.claude', 'skills');

/** A skill's name, as its folder and its front matter give it. */
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** A file name inside a skill's folder. */
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export const LIMITS = {
  skills: 32,
  /** Files in one skill's folder, SKILL.md included. */
  files: 32,
  /** Folder levels below a skill's own folder. */
  depth: 2,
  fileBytes: 256 * 1024,
  totalBytes: 2 * 1024 * 1024,
  descriptionBytes: 1024,
} as const;

export interface SkillsPrepared {
  /** The plugin directory to hand the SDK, or null when no skill was taken. */
  pluginDir: string | null;
  /** The skills taken, sorted by name. */
  names: string[];
  /** The skills found and not taken, with a fixed reason each. */
  refused: { name: string; reason: string }[];
  /** SHA-256 over what was taken, as written to the plugin: each path and its content, in order. Null when nothing was taken. */
  sha256: string | null;
}

/** The value of a one-line YAML scalar, or null for any form this reader does not take. */
function scalar(raw: string): string | null {
  const text = raw.trim();
  if (text === '') return null;
  if (text.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(text);
      return typeof value === 'string' ? value : null;
    } catch {
      return null;
    }
  }
  if (text.startsWith("'")) {
    if (!text.endsWith("'") || text.length < 2) return null;
    const inner = text.slice(1, -1);
    return /'(?!')/.test(inner.replace(/''/g, '')) ? null : inner.replace(/''/g, "'");
  }
  // Block scalars, flow collections, anchors, tags and comments are not taken.
  if (/^[|>[{&*!%@`#]/.test(text) || / #/.test(text)) return null;
  return text;
}

/**
 * The name and description from a SKILL.md, and its body, or a reason it is
 * not taken. The front matter is the lines between a first line `---` and the
 * next line `---`. Only `name:` and `description:` lines are read. Any other
 * key is dropped when the file is written again.
 */
export function readSkillFile(text: string): { name: string; description: string; body: string } | { reason: string } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0] !== '---') return { reason: 'no front matter' };
  const end = lines.indexOf('---', 1);
  if (end < 0) return { reason: 'no front matter' };
  let name: string | null = null;
  let description: string | null = null;
  for (const line of lines.slice(1, end)) {
    const match = /^(name|description):(.*)$/.exec(line);
    if (match === null) continue;
    const value = scalar(match[2] ?? '');
    if (value === null) return { reason: `the ${match[1] ?? 'key'} is not a one-line value` };
    if (match[1] === 'name') name = value;
    else description = value;
  }
  if (name === null) return { reason: 'no name' };
  if (description === null || description.trim() === '') return { reason: 'no description' };
  if (Buffer.byteLength(description) > LIMITS.descriptionBytes) return { reason: 'the description is too long' };
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(description)) return { reason: 'the description holds a control character' };
  return { name, description, body: lines.slice(end + 1).join('\n') };
}

/** SKILL.md as the plugin gets it: name and description as JSON strings, which YAML reads as they are, then the body. */
export function writtenSkillFile(name: string, description: string, body: string): string {
  return `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n${body}`;
}

interface Taken {
  rel: string;
  content: Buffer;
}

/** The regular files of a skill's folder, or a reason it is not taken. Links, devices and the like stop the skill. */
function filesOf(dir: string, rel: string, depth: number, out: Taken[]): string | null {
  for (const entry of readdirSync(dir).sort()) {
    if (!FILE_NAME.test(entry)) return 'a file name is not accepted';
    const full = path.join(dir, entry);
    const stat = lstatSync(full);
    const relPath = path.posix.join(rel, entry);
    if (stat.isDirectory()) {
      if (depth >= LIMITS.depth) return 'the folders are too deep';
      const reason = filesOf(full, relPath, depth + 1, out);
      if (reason !== null) return reason;
      continue;
    }
    if (!stat.isFile()) return 'it holds something other than files and folders';
    if (stat.size > LIMITS.fileBytes) return 'a file is too large';
    out.push({ rel: relPath, content: readFileSync(full) });
    if (out.length > LIMITS.files) return 'it holds too many files';
  }
  return null;
}

/**
 * Copies the skills of workspace/.claude/skills into a plugin under target,
 * which must not exist yet. A skill is a folder whose name is accepted, that
 * holds a SKILL.md whose name matches the folder, and that holds regular files
 * and folders only. Anything else is listed as refused and not copied, and a
 * .claude/skills that is missing or is not a plain folder gives no skills.
 * The plugin is left read-only.
 */
export function prepareSkills(workspace: string, target: string): SkillsPrepared {
  const refused: SkillsPrepared['refused'] = [];
  const none: SkillsPrepared = { pluginDir: null, names: [], refused, sha256: null };
  // Each part of the path is checked, so that a link at .claude does not lead elsewhere.
  let dir = workspace;
  for (const part of SKILLS_DIR.split(path.sep)) {
    dir = path.join(dir, part);
    try {
      if (!lstatSync(dir).isDirectory()) return none;
    } catch {
      return none;
    }
  }

  const skills: { name: string; files: Taken[] }[] = [];
  let total = 0;
  for (const entry of readdirSync(dir).sort()) {
    const full = path.join(dir, entry);
    const stat = lstatSync(full);
    if (!stat.isDirectory()) continue;
    const label = NAME.test(entry) ? entry : JSON.stringify(entry).slice(0, 80);
    if (!NAME.test(entry)) {
      refused.push({ name: label, reason: 'the folder name is not accepted' });
      continue;
    }
    if (skills.length >= LIMITS.skills) {
      refused.push({ name: entry, reason: 'there are too many skills' });
      continue;
    }
    const files: Taken[] = [];
    const reason = filesOf(full, entry, 0, files);
    if (reason !== null) {
      refused.push({ name: entry, reason });
      continue;
    }
    const main = files.find((f) => f.rel === `${entry}/SKILL.md`);
    if (main === undefined) {
      refused.push({ name: entry, reason: 'no SKILL.md' });
      continue;
    }
    const read = readSkillFile(main.content.toString('utf8'));
    if ('reason' in read) {
      refused.push({ name: entry, reason: read.reason });
      continue;
    }
    if (read.name !== entry) {
      refused.push({ name: entry, reason: 'the name in SKILL.md differs from the folder' });
      continue;
    }
    main.content = Buffer.from(writtenSkillFile(read.name, read.description, read.body), 'utf8');
    const size = files.reduce((sum, f) => sum + f.content.length, 0);
    if (total + size > LIMITS.totalBytes) {
      refused.push({ name: entry, reason: 'the skills are too large together' });
      continue;
    }
    total += size;
    skills.push({ name: entry, files });
  }
  if (skills.length === 0) return none;

  mkdirSync(target, { mode: 0o755 });
  mkdirSync(path.join(target, '.claude-plugin'), { mode: 0o755 });
  writeFileSync(path.join(target, '.claude-plugin', 'plugin.json'), `${JSON.stringify({ name: PLUGIN_NAME })}\n`, { flag: 'wx', mode: 0o444 });
  const hash = createHash('sha256');
  const dirs = new Set<string>();
  for (const skill of skills) {
    for (const file of skill.files) {
      const out = path.join(target, 'skills', ...file.rel.split('/'));
      mkdirSync(path.dirname(out), { recursive: true, mode: 0o755 });
      dirs.add(path.dirname(out));
      writeFileSync(out, file.content, { flag: 'wx', mode: 0o444 });
      hash.update(`${file.rel}\0${String(file.content.length)}\0`);
      hash.update(file.content);
    }
  }
  // Read-only, from the deepest folder up. The agent has the same uid and could
  // undo it, so this guards against a slip and is not a boundary.
  for (const d of [...dirs, path.join(target, 'skills'), path.join(target, '.claude-plugin'), target].sort((a, b) => b.length - a.length)) chmodSync(d, 0o555);
  return { pluginDir: target, names: skills.map((s) => s.name), refused, sha256: hash.digest('hex') };
}
