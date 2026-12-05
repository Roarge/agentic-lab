// In-tree .gitattributes, which an agent can commit, must not change what the
// runner counts, detects, serves or checks out. Every case runs the runner's
// own code: the export script, applyPatches and its inspection, the diff
// route, and cloneReachable followed by the checkout the runner does.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { applyPatches } from '../src/apply.js';
import { loadConfig } from '../src/config.js';
import type { Docker } from '../src/docker.js';
import { cloneReachable } from '../src/git.js';
import { compileTerms } from '../src/identity.js';
import { Runner } from '../src/runner.js';
import { EXPORT_SCRIPT } from '../src/sandbox.js';
import { Store, type WorkspaceRecord } from '../src/store.js';
import { apply, makeRepo, sh } from './helpers.js';
import { testTable } from './table.js';

// working-tree-encoding is given for *.ts only: with *, git add itself
// refuses every other file of the test's own commits for want of a BOM.
const WTE = '*.ts working-tree-encoding=UTF-16';
// The last one sets several through a macro, which only a top-level file may define.
const VARIANTS = ['* -diff', '* binary', '*.ts diff=agent', '* -text', '* eol=crlf', WTE, '* ident', '* filter=agent', '[attr]agentmacro -diff eol=crlf ident\n* agentmacro'];

const BASE_FILES = { 'src/a.ts': 'export const a = 1;\n', 'README.md': '# readme\n' };
const ADDED = 'export const a = 1;\nexport const b = "zorblax";\n// $Id$ Tromsø\n';
const BINARY = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x01, 0x02, 0x00, 0x7f]);

const roots: string[] = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function temp(): string {
  const d = mkdtempSync(path.join(tmpdir(), 'runner-attr-'));
  roots.push(d);
  return d;
}

/** The agent's change: the attributes file, two added lines with a term, and a new binary file. */
function change(attributes: string, withBinary: boolean): Parameters<typeof apply>[1] {
  // Under working-tree-encoding the agent's file on disk is UTF-16, and git add stores it as UTF-8, so the blob is ADDED either way.
  const a = attributes === WTE ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(ADDED, 'utf16le')]) : ADDED;
  return { write: { '.gitattributes': `${attributes}\n`, 'src/a.ts': a, ...(withBinary ? { 'bin.dat': BINARY } : {}) }, message: 'change' };
}

function exportPatches(agent: string, start: string): Buffer {
  const out = path.join(temp(), 'export');
  mkdirSync(out);
  execFileSync('sh', ['-c', EXPORT_SCRIPT], {
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: out, START: start, WORK: agent, OUT: out, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const dir = path.join(out, 'patches');
  return Buffer.concat(
    execFileSync('ls', [dir], { encoding: 'utf8' })
      .split('\n')
      .filter((n) => n !== '')
      .map((n) => readFileSync(path.join(dir, n))),
  );
}

describe('in-tree attributes', () => {
  for (const attributes of VARIANTS) {
    it(`${JSON.stringify(attributes)}: changes neither the counts, the binary detection nor the identity scan`, async () => {
      const repo = makeRepo(BASE_FILES);
      roots.push(repo.dir);
      const agent = path.join(temp(), 'agent');
      sh(path.dirname(agent), ['clone', '-q', repo.dir, agent]);
      apply(agent, change(attributes, true));
      const out = await applyPatches({
        repo: repo.dir,
        runId: 'r1',
        startSha: repo.base,
        baseSha: repo.base,
        mbox: exportPatches(agent, repo.base),
        author: { name: 'Test Author', email: 'author@example.invalid' },
        policy: { allowed_paths: ['**'], forbidden_paths: [], max_files: 50, max_changed_lines: 5000 },
        identity: compileTerms(['zorblax']),
        maxFileBytes: 1 << 20,
        now: new Date('2026-12-04T12:00:00Z'),
        limits: { applyBytes: 64 << 20, cloneBytes: 1 << 30, maxEntries: 200_000, walkMs: 30_000 },
      });
      assert.equal(out.kind, 'applied', JSON.stringify(out));
      if (out.kind !== 'applied') return;
      // Every point is checked, and the test names each one that failed.
      const problems: string[] = [];
      // (1) Two lines in src/a.ts and those of .gitattributes.
      const expected = 2 + attributes.split('\n').length;
      if (out.own.stats.added !== expected || out.own.stats.deleted !== 0) problems.push(`1: counted ${String(out.own.stats.added)} added and ${String(out.own.stats.deleted)} deleted, not ${String(expected)} and 0`);
      // (2) Only the file with NUL bytes is binary.
      const binary = out.findings.filter((f) => f.rule === 'binary_file').map((f) => f.path);
      if (JSON.stringify(binary) !== JSON.stringify(['bin.dat'])) problems.push(`2: binary_file for ${JSON.stringify(binary)}`);
      // (4) The term in the changed file is found.
      if (!out.findings.some((f) => f.rule === 'identity_term' && f.path === 'src/a.ts' && f.field === 'content')) problems.push('4: no identity_term in src/a.ts');
      // The attributes file is reported as a rule of its own.
      if (!out.findings.some((f) => f.rule === 'gitattributes' && f.path === '.gitattributes')) problems.push('no gitattributes finding');
      assert.deepEqual(problems, []);
    });

    it(`${JSON.stringify(attributes)}: the diff route serves the text diff of the blobs`, async () => {
      const data = temp();
      const base = path.join(data, 'ws', 'wattr', 'base');
      mkdirSync(base, { recursive: true });
      sh(base, ['init', '-q']);
      const start = apply(base, { write: BASE_FILES, message: 'init' });
      const head = apply(base, change(attributes, false));
      sh(base, ['checkout', '-q', '--detach', head]);
      const store = new Store(data);
      await store.load();
      await store.saveWorkspace({ id: 'wattr', repo: 'o/n', ref: 'main', base_sha: start, default_branch: 'main', head_sha: head, created_at: new Date().toISOString(), deps: { key: null, status: 'none' }, last_inspection: null, created_branches: [], pushes: [], tags: [], active_run: null, runs: [], identity_terms: [] } as unknown as WorkspaceRecord);
      const config = loadConfig({ RUNNER_BIND: '127.0.0.1', RUNNER_DATA_DIR: data, RUNNER_DATA_VOLUME: 'unused', RUNNER_OUT_NETWORK: 'unused', RUNNER_HARNESS_IMAGE: 'unused', RUNNER_EGRESS_IMAGE: 'unused', RUNNER_NPM_IMAGE: 'unused' });
      const docker: Docker = { request: () => Promise.resolve({ status: 200, body: Buffer.from('[]') }) };
      const runner = new Runner(config, docker, store, () => undefined, testTable());
      for (const forReview of [false, true]) {
        const { diff } = (await runner.diff('wattr', undefined, forReview)) as { diff: string };
        // (3)
        const problems: string[] = [];
        if (/Binary files|GIT binary patch/.test(diff)) problems.push('3: a binary diff');
        if (!diff.includes('\n+export const b = "zorblax";\n')) problems.push('3: the added line is missing');
        if (!diff.includes('\n+// $Id$ Troms\u00f8\n')) problems.push('3: the $Id$ line is missing or expanded');
        for (const line of attributes.split('\n')) if (!diff.includes(`\n+${line}\n`)) problems.push('3: an attributes line is missing');
        assert.deepEqual(problems, [], `for review: ${String(forReview)}`);
      }
    });

    it(`${JSON.stringify(attributes)}: a copy the runner makes holds the bytes of the blobs`, async () => {
      const repo = makeRepo(BASE_FILES);
      roots.push(repo.dir);
      const head = apply(repo.dir, change(attributes, true));
      const copy = path.join(temp(), 'copy');
      // (5) As #recreateWork and #verify do it: cloneReachable, then a forced checkout of the head.
      await cloneReachable(repo.dir, copy);
      sh(copy, ['checkout', '-q', '-f', '--detach', head]);
      for (const file of ['src/a.ts', '.gitattributes', 'bin.dat', 'README.md']) {
        const blob = execFileSync('git', ['cat-file', 'blob', `${head}:${file}`], { cwd: copy, env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
        assert.deepEqual(readFileSync(path.join(copy, file)), blob, `${attributes}: ${file}`);
      }
    });
  }
});
