import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { applyPatches } from '../src/apply.js';
import { compileTerms } from '../src/identity.js';
import { EXPORT_SCRIPT, EXPORT_TOO_LARGE, EXPORT_TOO_MANY } from '../src/sandbox.js';
import { AUTHOR, sh } from './helpers.js';

const roots: string[] = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** A clean clone with a 100 KB file, and an agent's copy of it. */
function setup(): { root: string; base: string; agent: string; start: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'runner-export-'));
  roots.push(root);
  const base = path.join(root, 'base');
  mkdirSync(path.join(base, 'src'), { recursive: true });
  const lines = Array.from({ length: 2000 }, (_, i) => `  "k${String(i)}": "${String(i * 7919).padStart(40, '0')}",`);
  writeFileSync(path.join(base, 'src', 'big.json'), `${lines.join('\n')}\n`);
  writeFileSync(path.join(base, 'src', 'x.txt'), 'x\n');
  sh(base, ['init', '-q']);
  sh(base, ['add', '-A']);
  sh(base, ['commit', '-q', '-m', 'init']);
  const start = sh(base, ['rev-parse', 'HEAD']).trim();
  sh(base, ['checkout', '-q', '--detach', start]);
  sh(root, ['clone', '-q', base, 'agent']);
  return { root, base, agent: path.join(root, 'agent'), start };
}

/** Runs the export script as the export container would, with the work copy and the export directory at test paths. */
function runExport(agent: string, out: string, start: string): void {
  mkdirSync(out, { recursive: true });
  const r = spawnSync('sh', ['-c', EXPORT_SCRIPT], {
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: out, START: start, WORK: agent, OUT: out, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  if (r.status !== 0) throw new Error(`the export exited with ${String(r.status)}: ${r.stderr}`);
}

/** As runExport, with the limits set and the exit status returned. */
function runLimited(agent: string, out: string, start: string, maxBytes: number, maxCommits: number): number | null {
  mkdirSync(out, { recursive: true });
  const r = spawnSync('sh', ['-c', EXPORT_SCRIPT], {
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: out, START: start, WORK: agent, OUT: out, MAX_PATCH_BYTES: String(maxBytes), MAX_COMMITS: String(maxCommits), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return r.status;
}

/** Every byte under a directory, followed nowhere. */
function bytesUnder(dir: string): number {
  return Number(execFileSync('du', ['-sb', '--apparent-size', dir], { encoding: 'utf8' }).split('\t')[0]);
}

function patchText(out: string): string {
  const dir = path.join(out, 'patches');
  return readdirSync(dir)
    .sort()
    .map((n) => readFileSync(path.join(dir, n), 'utf8'))
    .join('');
}

describe('the export', () => {
  it('ignores the diff and format settings of the agent\'s repository', async () => {
    const r = setup();
    // What a hostile agent can put in its own .git/config.
    for (const [key, value] of [
      ['diff.renames', 'copies'],
      ['diff.noprefix', 'true'],
      ['format.headers', 'X-Agent-Header: 1'],
      ['format.signature', 'agent-signature'],
      ['format.subjectPrefix', 'AGENT'],
      ['diff.algorithm', 'histogram'],
    ] as const) {
      sh(r.agent, ['config', key, value]);
    }
    for (let i = 0; i < 5; i++) writeFileSync(path.join(r.agent, 'src', `c${String(i)}.json`), readFileSync(path.join(r.agent, 'src', 'big.json')));
    // Attributes in the agent's tree that would hide a change as binary, or run a filter.
    writeFileSync(path.join(r.agent, '.gitattributes'), '* -diff filter=agent\n');
    // git looks for copies among the files a commit modifies, so the source is edited too.
    writeFileSync(path.join(r.agent, 'src', 'big.json'), readFileSync(path.join(r.agent, 'src', 'big.json'), 'utf8').replace('"k0"', '"k0x"'));
    sh(r.agent, ['add', '-A']);
    sh(r.agent, ['commit', '-q', '-m', 'copies']);
    const out = path.join(r.root, 'export');
    runExport(r.agent, out, r.start);
    const text = patchText(out);
    assert.doesNotMatch(text, /^(copy|rename) (from|to) /m);
    assert.doesNotMatch(text, /X-Agent-Header|agent-signature|\[AGENT/);
    assert.match(text, /^diff --git a\/src\/c0\.json b\/src\/c0\.json$/m);
    assert.match(text, /^\+ {2}"k0x": /m);
    assert.doesNotMatch(text, /GIT binary patch|Binary files/);
    const hint = JSON.parse(readFileSync(path.join(out, 'export.json'), 'utf8')) as Record<string, unknown>;
    assert.deepEqual(hint, { head: sh(r.agent, ['rev-parse', 'HEAD']).trim(), ancestor: true, commits: 1, merges: 0 });
    assert.deepEqual(readdirSync(out).sort(), ['export.json', 'patches']);
    const applied = await applyPatches({
      repo: r.base,
      runId: 'r1',
      startSha: r.start,
      baseSha: r.start,
      mbox: Buffer.from(text),
      author: AUTHOR,
      policy: { allowed_paths: ['src/**', '.gitattributes'], forbidden_paths: [], max_files: 50, max_changed_lines: 50_000 },
      identity: compileTerms([]),
      maxFileBytes: 1 << 20,
      now: new Date(),
      limits: { applyBytes: 64 << 20, cloneBytes: 1 << 30, maxEntries: 200_000, walkMs: 30_000 },
    });
    assert.equal(applied.kind, 'applied');
  });

  it('reports a head that does not descend from the start, and exports nothing', () => {
    const r = setup();
    sh(r.agent, ['checkout', '-q', '--orphan', 'other']);
    writeFileSync(path.join(r.agent, 'src', 'x.txt'), 'z\n');
    sh(r.agent, ['add', '-A']);
    sh(r.agent, ['commit', '-q', '-m', 'unrelated']);
    const out = path.join(r.root, 'export');
    runExport(r.agent, out, r.start);
    const hint = JSON.parse(readFileSync(path.join(out, 'export.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(hint['ancestor'], false);
    assert.equal(hint['commits'], 0);
    assert.deepEqual(existsSync(path.join(out, 'patches')) ? readdirSync(path.join(out, 'patches')) : [], []);
  });

  it('stops writing at the patch limit, whatever the work copy holds, and says so with an exit code of its own', () => {
    const r = setup();
    // A file of one repeated line packs to almost nothing, and every commit that adds it back writes all of it as patch text.
    writeFileSync(path.join(r.agent, 'big.txt'), `${'a'.repeat(63)}\n`.repeat(32 * 1024));
    for (let i = 0; i < 12; i++) {
      if (i % 2 === 0) sh(r.agent, ['add', 'big.txt']);
      else sh(r.agent, ['rm', '-q', '--cached', 'big.txt']);
      sh(r.agent, ['commit', '-q', '-m', `step ${String(i)}`]);
    }
    const out = path.join(r.root, 'export');
    const limit = 1024 * 1024;
    const status = runLimited(r.agent, out, r.start, limit, 500);
    assert.equal(status, EXPORT_TOO_LARGE);
    // At most one byte past the limit, and the fresh repository is gone.
    assert.ok(bytesUnder(path.join(out, 'patches')) <= limit + 1 + 4096, String(bytesUnder(out)));
    assert.equal(existsSync(path.join(out, 'repo')), false);
  });

  it('refuses more commits than the limit before writing a patch', () => {
    const r = setup();
    for (let i = 0; i < 5; i++) {
      writeFileSync(path.join(r.agent, 'src', 'x.txt'), `${String(i)}\n`);
      sh(r.agent, ['commit', '-q', '-am', `c${String(i)}`]);
    }
    const out = path.join(r.root, 'export');
    assert.equal(runLimited(r.agent, out, r.start, 1024 * 1024, 3), EXPORT_TOO_MANY);
    assert.equal(existsSync(path.join(out, 'repo')), false);
    assert.equal(runLimited(r.agent, path.join(r.root, 'export2'), r.start, 1024 * 1024, 5), 0);
  });
});
