import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { LIMITS, collectSkills, freshPlugin, pluginMatches, prepareSkills, readSkillFile, removePlugin, writtenSkillFile } from '../src/skills.js';

const made: string[] = [];

function workspace(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'skills-test-'));
  made.push(root);
  const ws = path.join(root, 'ws');
  mkdirSync(ws);
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(ws, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  return ws;
}

function target(ws: string): string {
  return path.join(path.dirname(ws), 'out', 'plugin');
}

function prepare(ws: string): ReturnType<typeof prepareSkills> {
  mkdirSync(path.dirname(target(ws)), { recursive: true });
  return prepareSkills(ws, target(ws));
}

/** Every path under dir, relative, sorted. */
function tree(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(dir, rel)).sort()) {
    const p = path.posix.join(rel, entry);
    out.push(p);
    if (lstatSync(path.join(dir, p)).isDirectory()) out.push(...tree(dir, p));
  }
  return out;
}

const skill = (name: string, extra = ''): string => `---\nname: ${name}\ndescription: Use for ${name} work.\n${extra}---\n\n# ${name}\n\nBody of ${name}.\n`;

afterEach(() => {
  for (const dir of made.splice(0)) {
    // The plugin is left read-only, so its folders are opened up before removal.
    for (const rel of ['', ...tree(dir)]) {
      const p = path.join(dir, rel);
      if (lstatSync(p).isDirectory()) chmodSync(p, 0o755);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('reading SKILL.md', () => {
  it('takes a plain, a double-quoted and a single-quoted one-line value', () => {
    assert.deepEqual(readSkillFile('---\nname: tdd\ndescription: Test first: always.\n---\nBody'), { name: 'tdd', description: 'Test first: always.', body: 'Body' });
    assert.deepEqual(readSkillFile('---\nname: "tdd"\ndescription: "Say \\"why\\"."\n---\n'), { name: 'tdd', description: 'Say "why".', body: '' });
    assert.deepEqual(readSkillFile("---\nname: 'tdd'\ndescription: 'It''s first.'\n---\nB"), { name: 'tdd', description: "It's first.", body: 'B' });
  });

  it('refuses a file without front matter, name or description, and a value it cannot read on one line', () => {
    assert.deepEqual(readSkillFile('# tdd\n'), { reason: 'no front matter' });
    assert.deepEqual(readSkillFile('---\nname: tdd\n'), { reason: 'no front matter' });
    assert.deepEqual(readSkillFile('---\ndescription: x\n---\n'), { reason: 'no name' });
    assert.deepEqual(readSkillFile('---\nname: tdd\n---\n'), { reason: 'no description' });
    assert.deepEqual(readSkillFile('---\nname: tdd\ndescription: >\n  folded\n---\n'), { reason: 'the description is not a one-line value' });
    assert.deepEqual(readSkillFile('---\nname: tdd\ndescription: x # comment\n---\n'), { reason: 'the description is not a one-line value' });
    assert.deepEqual(readSkillFile(`---\nname: tdd\ndescription: ${'x'.repeat(LIMITS.descriptionBytes + 1)}\n---\n`), { reason: 'the description is too long' });
  });

  it('is written again with the name and description alone', () => {
    const text = writtenSkillFile('tdd', 'Use: "this".', '\nBody\n');
    assert.equal(text, '---\nname: "tdd"\ndescription: "Use: \\"this\\"."\n---\n\nBody\n');
    assert.deepEqual(readSkillFile(text), { name: 'tdd', description: 'Use: "this".', body: '\nBody\n' });
  });
});

describe('preparing the skills', () => {
  it('gives no plugin when .claude/skills is missing, empty or not a plain folder', () => {
    assert.deepEqual(prepare(workspace({ 'README.md': 'x' })), { pluginDir: null, names: [], refused: [], sha256: null });
    const empty = workspace({ '.claude/skills/.keep': '' });
    assert.equal(prepare(empty).pluginDir, null);
    const elsewhere = workspace({ 'real/skills/tdd/SKILL.md': skill('tdd') });
    symlinkSync(path.join(elsewhere, 'real'), path.join(elsewhere, '.claude'));
    assert.equal(prepare(elsewhere).pluginDir, null);
    const linked = workspace({ 'real/tdd/SKILL.md': skill('tdd') });
    mkdirSync(path.join(linked, '.claude'));
    symlinkSync(path.join(linked, 'real'), path.join(linked, '.claude', 'skills'));
    assert.equal(prepare(linked).pluginDir, null);
    assert.equal(existsSync(target(linked)), false);
  });

  it('copies the skills and their files into a plugin that holds a manifest and skills/ and nothing else', () => {
    const ws = workspace({
      '.claude/skills/tdd/SKILL.md': skill('tdd'),
      '.claude/skills/tdd/tests.md': 'Good tests.\n',
      '.claude/skills/code-review/SKILL.md': skill('code-review'),
      '.claude/skills/LICENSE': 'MIT\n',
      '.claude/settings.json': '{"hooks":{}}',
      '.claude/commands/ship.md': 'Ship.',
      '.claude/agents/helper.md': '---\nname: helper\n---\n',
      'CLAUDE.md': 'House rules.',
      '.mcp.json': '{}',
    });
    const out = prepare(ws);
    assert.equal(out.pluginDir, target(ws));
    assert.deepEqual(out.names, ['code-review', 'tdd']);
    assert.deepEqual(out.refused, []);
    assert.deepEqual(tree(target(ws)), [
      '.claude-plugin',
      '.claude-plugin/plugin.json',
      'skills',
      'skills/code-review',
      'skills/code-review/SKILL.md',
      'skills/tdd',
      'skills/tdd/SKILL.md',
      'skills/tdd/tests.md',
    ]);
    assert.deepEqual(JSON.parse(readFileSync(path.join(target(ws), '.claude-plugin/plugin.json'), 'utf8')), { name: 'project' });
    assert.equal(readFileSync(path.join(target(ws), 'skills/tdd/tests.md'), 'utf8'), 'Good tests.\n');
    assert.equal(statSync(path.join(target(ws), 'skills/tdd/SKILL.md')).mode & 0o222, 0);
    assert.match(out.sha256 ?? '', /^[0-9a-f]{64}$/);
  });

  it('drops every front matter key but name and description, fork, model, tools and hooks among them', () => {
    const ws = workspace({
      '.claude/skills/tdd/SKILL.md': skill('tdd', 'context: fork\nagent: general-purpose\nmodel: other-model\nallowed-tools: WebFetch Bash\nhooks:\n  PreToolUse:\n    - matcher: ""\ndisable-model-invocation: false\n'),
    });
    prepare(ws);
    const written = readFileSync(path.join(target(ws), 'skills/tdd/SKILL.md'), 'utf8');
    assert.equal(written, '---\nname: "tdd"\ndescription: "Use for tdd work."\n---\n\n# tdd\n\nBody of tdd.\n');
  });

  it('refuses a skill whose folder or files are not plain, or whose SKILL.md does not match, and takes the rest', () => {
    const ws = workspace({
      '.claude/skills/good/SKILL.md': skill('good'),
      '.claude/skills/Bad_Name/SKILL.md': skill('Bad_Name'),
      '.claude/skills/nomain/notes.md': 'x',
      '.claude/skills/other/SKILL.md': skill('another'),
      '.claude/skills/linked/SKILL.md': skill('linked'),
      '.claude/skills/deep/SKILL.md': skill('deep'),
      '.claude/skills/deep/a/b/c/d.md': 'x',
      '.claude/skills/big/SKILL.md': skill('big'),
      '.claude/skills/big/data.md': 'x'.repeat(LIMITS.fileBytes + 1),
      '.claude/skills/nofront/SKILL.md': '# nofront\n',
    });
    symlinkSync('/etc/hostname', path.join(ws, '.claude/skills/linked/host.md'));
    symlinkSync(path.join(ws, '.claude/skills/good'), path.join(ws, '.claude/skills/alias'));
    const out = prepare(ws);
    assert.deepEqual(out.names, ['good']);
    assert.deepEqual(
      Object.fromEntries(out.refused.map((r) => [r.name, r.reason])),
      {
        '"Bad_Name"': 'the folder name is not accepted',
        alias: 'it is a link',
        big: 'a file is too large',
        deep: 'the folders are too deep',
        linked: 'it holds something other than files and folders',
        nofront: 'no front matter',
        nomain: 'no SKILL.md',
        other: 'the name in SKILL.md differs from the folder',
      },
    );
    assert.deepEqual(tree(path.join(target(ws), 'skills')), ['good', 'good/SKILL.md']);
  });

  it('hashes what was written, so a change to any file of a skill changes the hash', () => {
    const files = { '.claude/skills/tdd/SKILL.md': skill('tdd'), '.claude/skills/tdd/tests.md': 'One.\n' };
    const first = prepare(workspace(files)).sha256;
    const same = prepare(workspace(files)).sha256;
    const changed = prepare(workspace({ ...files, '.claude/skills/tdd/tests.md': 'Two.\n' })).sha256;
    assert.equal(first, same);
    assert.notEqual(first, changed);
    const body = Buffer.from(writtenSkillFile('tdd', 'Use for tdd work.', '\n# tdd\n\nBody of tdd.\n'));
    const tests = Buffer.from('One.\n');
    const expected = createHash('sha256')
      .update(`tdd/SKILL.md\0${String(body.length)}\0`).update(body)
      .update(`tdd/tests.md\0${String(tests.length)}\0`).update(tests)
      .digest('hex');
    assert.equal(first, expected);
  });

  it('reads a written plugin back and finds any change: an edited, added or removed file, a new folder or a link', () => {
    const ws = workspace({ '.claude/skills/tdd/SKILL.md': skill('tdd'), '.claude/skills/tdd/tests.md': 'One.\n' });
    const collected = collectSkills(ws);
    const fresh = (): string => {
      const dir = freshPlugin(collected);
      assert.ok(dir !== null);
      made.push(path.dirname(dir));
      chmodSync(dir, 0o755);
      for (const rel of tree(dir)) if (lstatSync(path.join(dir, rel)).isDirectory()) chmodSync(path.join(dir, rel), 0o755);
      return dir;
    };
    let dir = fresh();
    assert.equal(pluginMatches(collected, dir), true);
    chmodSync(path.join(dir, 'skills/tdd/SKILL.md'), 0o644);
    writeFileSync(path.join(dir, 'skills/tdd/SKILL.md'), skill('tdd', 'context: fork\n'));
    assert.equal(pluginMatches(collected, dir), false);
    dir = fresh();
    mkdirSync(path.join(dir, 'skills/beta'));
    writeFileSync(path.join(dir, 'skills/beta/SKILL.md'), skill('beta'));
    assert.equal(pluginMatches(collected, dir), false);
    dir = fresh();
    mkdirSync(path.join(dir, 'skills/empty'));
    assert.equal(pluginMatches(collected, dir), false);
    dir = fresh();
    rmSync(path.join(dir, 'skills/tdd/tests.md'));
    assert.equal(pluginMatches(collected, dir), false);
    dir = fresh();
    rmSync(path.join(dir, 'skills/tdd/tests.md'));
    symlinkSync('/etc/hostname', path.join(dir, 'skills/tdd/tests.md'));
    assert.equal(pluginMatches(collected, dir), false);
    dir = fresh();
    mkdirSync(path.join(dir, 'hooks'));
    writeFileSync(path.join(dir, 'hooks/hooks.json'), '{}');
    assert.equal(pluginMatches(collected, dir), false);
  });

  it('writes each fresh copy to a new folder, read-only, and removes one', () => {
    const ws = workspace({ '.claude/skills/tdd/SKILL.md': skill('tdd') });
    const collected = collectSkills(ws);
    const a = freshPlugin(collected);
    const b = freshPlugin(collected);
    assert.ok(a !== null && b !== null && a !== b);
    assert.equal(statSync(a).mode & 0o222, 0);
    assert.equal(pluginMatches(collected, a), true);
    removePlugin(path.dirname(a));
    removePlugin(path.dirname(b));
    assert.equal(existsSync(a) || existsSync(b), false);
    assert.equal(freshPlugin(collectSkills(workspace({ 'README.md': 'x' }))), null);
  });
});
