import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { type ApplyInput, applyPatches, composeMessage, MAX_MESSAGE_CHARS } from '../src/apply.js';
import { compileTerms } from '../src/identity.js';
import type { Policy } from '../src/validate.js';
import { AUTHOR } from './helpers.js';

const POLICY: Policy = { allowed_paths: ['**'], forbidden_paths: ['.github/**'], max_files: 50, max_changed_lines: 5000 };
const TERMS = ['zorblax', 'quill'];
const WRITER = { name: 'Some Writer', email: 'writer@models.example' };
const OWNER = { name: 'Repo Owner', email: 'owner@example.invalid' };

const roots: string[] = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function identity(who: { name: string; email: string }): Record<string, string> {
  return { GIT_AUTHOR_NAME: who.name, GIT_AUTHOR_EMAIL: who.email, GIT_COMMITTER_NAME: who.name, GIT_COMMITTER_EMAIL: who.email };
}

function run(cwd: string, cmd: string, env: Record<string, string> = {}): string {
  return execFileSync('sh', ['-c', cmd], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: { PATH: process.env['PATH'] ?? '/usr/bin:/bin', HOME: '/nonexistent', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...env },
  });
}

/** A clean clone with one commit, and an agent's copy of it. */
function setup(): { root: string; base: string; agent: string; start: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'runner-apply-'));
  roots.push(root);
  const base = path.join(root, 'base');
  mkdirSync(base);
  run(base, 'git init -q -b main . && mkdir src && echo hello > src/a.txt && echo "# readme" > README.md && git add -A && git commit -q -m init', identity(OWNER));
  run(root, 'git clone -q base agent');
  return { root, base, agent: path.join(root, 'agent'), start: run(base, 'git rev-parse HEAD').trim() };
}

function commit(agent: string, message: string): void {
  run(agent, `git add -A && git commit -q --allow-empty -m "${message}"`, identity(WRITER));
}

/** What the export container does. */
function exportPatches(r: { root: string; agent: string; start: string }): Buffer {
  const out = mkdtempSync(path.join(r.root, 'patches-'));
  run(r.agent, `git format-patch -q --binary --full-index --no-signature --no-stat --no-ext-diff --no-textconv --no-color -o ${out} ${r.start}..HEAD`);
  return Buffer.concat(
    readdirSync(out)
      .sort()
      .map((n) => readFileSync(path.join(out, n))),
  );
}

function input(r: { base: string; start: string }, mbox: Buffer, extra: Partial<ApplyInput> = {}): ApplyInput {
  return {
    repo: r.base,
    runId: 'r1',
    startSha: r.start,
    baseSha: r.start,
    mbox,
    author: AUTHOR,
    policy: POLICY,
    identity: compileTerms(TERMS),
    maxFileBytes: 1 << 20,
    now: new Date('2026-12-03T12:00:00Z'),
    ...extra,
  };
}

/** The text of every object reachable from a commit, with the paths rev-list names. */
function reachable(repo: string, sha: string): string {
  const listing = run(repo, `git rev-list --objects ${sha}`);
  const ids = listing
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => l.split(' ')[0] ?? '');
  return ids.map((id) => run(repo, `git cat-file -p ${id}`)).join('\n') + listing;
}

describe('the runner makes the commit', () => {
  it('pushes one commit, and nothing added and removed on the way is reachable from it', async () => {
    const r = setup();
    run(r.agent, 'mkdir -p .github/workflows && echo "on: push" > .github/workflows/x.yml && echo "written by Zorblax" > src/notes.txt');
    run(r.agent, 'printf "key = \\"AKIAABCDEFGHIJKLMNOP\\"\\n" > src/cred.txt && mkdir -p src/quill && echo x > src/quill/file.txt');
    commit(r.agent, 'add things');
    run(r.agent, 'git rm -rq .github src/notes.txt src/cred.txt src/quill && echo fine >> src/a.txt');
    commit(r.agent, 'tidy');
    const out = await applyPatches(input(r, exportPatches(r)));
    assert.equal(out.kind, 'applied');
    if (out.kind !== 'applied') return;
    assert.equal(out.agent_commits, 2);
    assert.deepEqual(out.findings, []);
    // One commit on the start commit, by the pseudonym, with the runner's date.
    assert.equal(run(r.base, `git rev-list --count ${r.start}..${out.head}`).trim(), '1');
    assert.equal(run(r.base, `git rev-parse ${out.head}^`).trim(), r.start);
    const raw = run(r.base, `git cat-file commit ${out.head}`);
    const when = String(Date.parse('2026-12-03T12:00:00Z') / 1000);
    assert.ok(raw.includes(`\nauthor Test Author <author@example.invalid> ${when} +0000\n`), raw);
    assert.ok(raw.includes(`\ncommitter Test Author <author@example.invalid> ${when} +0000\n`), raw);
    assert.ok(raw.endsWith('\n\ntidy\n\n- add things\n'), raw);
    const all = reachable(r.base, out.head);
    for (const gone of ['Zorblax', 'AKIAABCDEFGHIJKLMNOP', 'on: push', 'notes.txt', 'quill', 'writer@models.example']) assert.ok(!all.includes(gone), gone);
    assert.equal(run(r.base, 'git rev-parse run/r1').trim(), out.head);
    assert.equal(run(r.base, 'git branch --list "scratch/*"').trim(), '');
  });

  it('makes no commit when the patches leave the tree as it was', async () => {
    const r = setup();
    run(r.agent, 'echo more >> src/a.txt');
    commit(r.agent, 'one');
    run(r.agent, 'git checkout -q HEAD~1 -- src/a.txt');
    commit(r.agent, 'two');
    const out = await applyPatches(input(r, exportPatches(r)));
    assert.equal(out.kind, 'no_change');
    assert.equal(run(r.base, 'git rev-parse HEAD').trim(), r.start);
    assert.equal(run(r.base, 'git branch --list "run/*" "scratch/*"').trim(), '');
  });

  it('scans the composed message for identity terms', async () => {
    const r = setup();
    run(r.agent, 'echo more >> src/a.txt');
    commit(r.agent, 'tuned for Zorblax');
    const out = await applyPatches(input(r, exportPatches(r)));
    assert.equal(out.kind, 'applied');
    if (out.kind !== 'applied') return;
    assert.ok(out.findings.some((f) => f.rule === 'identity_term' && f.field === 'message'));
  });
});

describe('composeMessage', () => {
  it('puts the last subject first and the rest as a list, oldest first', () => {
    assert.equal(composeMessage(['a', 'b', 'c']), 'c\n\n- a\n- b\n');
    assert.equal(composeMessage(['only']), 'only\n');
    assert.equal(composeMessage([]), 'Changes\n');
  });

  it('strips control characters and caps subjects and length', () => {
    assert.equal(composeMessage(['x\x1fy\x1b[31m', 'z\r\nw']), 'z w\n\n- x y [31m\n');
    const many = Array.from({ length: 30 }, (_, i) => `s${String(i)}`);
    const m = composeMessage(many);
    assert.equal(m.split('\n')[0], 's29');
    assert.equal(m.split('\n').filter((l) => l.startsWith('- ')).length, 19);
    assert.ok(m.includes('- s10\n') && !m.includes('- s9\n'));
    const long = composeMessage(Array.from({ length: 20 }, () => 'y'.repeat(300)));
    assert.ok([...long].length <= MAX_MESSAGE_CHARS);
  });
});

describe('a committed node_modules', () => {
  for (const [name, make] of [
    ['file', (agent: string) => writeFileSync(path.join(agent, 'node_modules'), 'x\n')],
    ['symlink', (agent: string) => symlinkSync('/tmp', path.join(agent, 'node_modules'))],
  ] as const) {
    it(`is refused as a ${name} before the head moves, and the next run starts clean`, async () => {
      const r = setup();
      make(r.agent);
      commit(r.agent, 'add node_modules');
      const out = await applyPatches(input(r, exportPatches(r)));
      assert.equal(out.kind, 'refused');
      assert.ok(out.findings.some((f) => f.rule === 'node_modules_entry' && f.path === 'node_modules'));
      assert.ok(out.findings.some((f) => f.rule === 'patch_not_applied'));
      assert.equal(run(r.base, 'git rev-parse HEAD').trim(), r.start);
      // What recreateWork does from the unchanged head, with the dependency cache present.
      const work = path.join(r.root, 'work');
      run(r.root, `git -c protocol.file.allow=always clone -q --no-checkout base work && cd work && git checkout -q -f -B work ${r.start}`);
      mkdirSync(path.join(work, 'node_modules'));
      // And the next run applies on top of the same start.
      run(r.agent, 'git reset -q --hard HEAD~1 && echo ok >> src/a.txt');
      commit(r.agent, 'fine');
      assert.equal((await applyPatches(input(r, exportPatches(r), { runId: 'r2' }))).kind, 'applied');
    });
  }
});

describe('patches git am would read differently', () => {
  const hook = [
    'diff --git a/.git/hooks/post-checkout b/.git/hooks/post-checkout',
    'new file mode 100755',
    'index 0000000..1111111',
    '--- /dev/null',
    '+++ b/.git/hooks/post-checkout',
    '@@ -0,0 +1,2 @@',
    '+#!/bin/sh',
    '+touch /tmp/pwned',
    '',
  ].join('\n');
  const head = 'From 0000000000000000000000000000000000000000 Mon Sep 17 00:00:00 2001\nFrom: Pat Doe <pat@example.invalid>\nDate: Mon, 1 Jan 2026 00:00:00 +0000\nSubject: [PATCH] change\n';
  const b64 = (diff: string): string =>
    `${head}MIME-Version: 1.0\nContent-Type: text/plain; charset=UTF-8\nContent-Transfer-Encoding: base64\n\n${Buffer.from(`---\n${diff}\n`).toString('base64').replace(/.{76}/g, '$&\n')}\n`;

  for (const [name, mbox] of [
    ['base64 into .git', b64(hook)],
    ['base64 into .GIT', b64(hook.replaceAll('.git/hooks', '.GIT/hooks'))],
    ['base64 to a parent path', b64(hook.replaceAll('.git/hooks/post-checkout', '../../escape.txt'))],
    ['quoted-printable', b64(hook).replace('base64', 'quoted-printable')],
    ['a folded header', b64(hook).replace('Content-Transfer-Encoding: base64', 'Content-Transfer-Encoding:\n base64')],
    ['multipart', `${head}MIME-Version: 1.0\nContent-Type: multipart/mixed; boundary="b"\n\n--b\nContent-Type: text/plain\n\n---\n${hook}\n--b--\n`],
  ] as const) {
    it(`refuses ${name} before git am runs`, async () => {
      const r = setup();
      const out = await applyPatches(input(r, Buffer.from(mbox)));
      assert.equal(out.kind, 'refused');
      assert.ok(out.findings.some((f) => f.rule === 'mime_encoding' || f.rule === 'mime_multipart'));
      assert.equal(run(r.base, 'ls .git/hooks').includes('post-checkout'), false);
    });
  }

  it('accepts the 8bit encoding format-patch writes for non-ASCII text', async () => {
    const r = setup();
    run(r.agent, 'printf "bl\\303\\245b\\303\\246r\\n" >> src/a.txt');
    commit(r.agent, 'blåbær');
    const mbox = exportPatches(r);
    assert.match(mbox.toString('utf8'), /Content-Transfer-Encoding: 8bit/);
    assert.equal((await applyPatches(input(r, mbox))).kind, 'applied');
  });

  it('refuses binary hunks that declare more than 32 MiB before git am inflates them', async () => {
    const r = setup();
    writeFileSync(path.join(r.agent, 'zeros.bin'), Buffer.alloc(40 * 1024 * 1024, 0));
    commit(r.agent, 'zeros');
    const mbox = exportPatches(r);
    assert.ok(mbox.length < 1024 * 1024, 'the patch is small on disk');
    const out = await applyPatches(input(r, mbox));
    assert.equal(out.kind, 'refused');
    assert.ok(out.findings.some((f) => f.rule === 'binary_too_large'));
    assert.equal(run(r.base, 'git rev-parse HEAD').trim(), r.start);
  });
});
