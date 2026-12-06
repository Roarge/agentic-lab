import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { MAX_NAMES, skillSetAt } from '../src/skills.js';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function g(repo: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' } }).trim();
}

/** A repository with the files given, committed, and the commit's id. */
function repoWith(files: Record<string, string>, links: Record<string, string> = {}): { repo: string; commit: string } {
  const repo = mkdtempSync(path.join(tmpdir(), 'runner-skills-'));
  dirs.push(repo);
  g(repo, 'init', '-q', '-b', 'main');
  for (const [rel, content] of Object.entries({ 'README.md': 'x\n', ...files })) {
    mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    writeFileSync(path.join(repo, rel), content);
  }
  for (const [rel, to] of Object.entries(links)) {
    mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    symlinkSync(to, path.join(repo, rel));
  }
  g(repo, 'add', '-A');
  g(repo, 'commit', '-q', '-m', 'c');
  return { repo, commit: g(repo, 'rev-parse', 'HEAD') };
}

describe('the skill set at a commit', () => {
  it('is null and empty when the commit has no .claude/skills folder', async () => {
    const { repo, commit } = repoWith({ '.claude/settings.json': '{}' });
    assert.deepEqual(await skillSetAt(repo, commit), { tree: null, names: [] });
  });

  it('gives the tree id of .claude/skills and the folders that hold a SKILL.md, sorted', async () => {
    const { repo, commit } = repoWith(
      {
        '.claude/skills/tdd/SKILL.md': 'a',
        '.claude/skills/code-review/SKILL.md': 'b',
        '.claude/skills/notes/README.md': 'c',
        '.claude/skills/Upper/SKILL.md': 'd',
        '.claude/skills/LICENSE': 'MIT',
      },
      { '.claude/skills/linked/SKILL.md': '../tdd/SKILL.md' },
    );
    const set = await skillSetAt(repo, commit);
    assert.equal(set.tree, g(repo, 'rev-parse', `${commit}:.claude/skills`));
    assert.deepEqual(set.names, ['code-review', 'tdd']);
  });

  it('changes its tree id with any change to any file under .claude/skills, and reads the commit and not the work tree', async () => {
    const { repo, commit } = repoWith({ '.claude/skills/tdd/SKILL.md': 'a', '.claude/skills/tdd/tests.md': 'one' });
    writeFileSync(path.join(repo, '.claude/skills/tdd/tests.md'), 'two');
    g(repo, 'commit', '-q', '-am', 'd');
    const next = g(repo, 'rev-parse', 'HEAD');
    writeFileSync(path.join(repo, '.claude/skills/tdd/tests.md'), 'three, not committed');
    const before = await skillSetAt(repo, commit);
    const later = await skillSetAt(repo, next);
    assert.notEqual(before.tree, later.tree);
    assert.equal(later.tree, g(repo, 'rev-parse', `${next}:.claude/skills`));
  });

  it('is null and empty when .claude/skills is a file, and lists at most MAX_NAMES skills', async () => {
    const file = repoWith({ '.claude/skills': 'not a folder' });
    assert.deepEqual(await skillSetAt(file.repo, file.commit), { tree: null, names: [] });
    const many: Record<string, string> = {};
    for (let i = 0; i < MAX_NAMES + 3; i++) many[`.claude/skills/s${String(i).padStart(2, '0')}/SKILL.md`] = 'x';
    const big = repoWith(many);
    assert.equal((await skillSetAt(big.repo, big.commit)).names.length, MAX_NAMES);
  });
});
