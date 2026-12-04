import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { type ApplyInput, applyPatches, composeMessage, MAX_MESSAGE_CHARS } from '../src/apply.js';
import { cloneReachable } from '../src/git.js';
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
    limits: { applyBytes: 64 << 20, cloneBytes: 1 << 30, maxEntries: 200_000, walkMs: 30_000 },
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

/** The text of every object stored in a repository, loose and packed, reachable or not. */
function everyObject(repo: string): string {
  const ids = run(repo, 'git cat-file --batch-all-objects --batch-check="%(objectname)"')
    .split('\n')
    .filter((l) => l !== '');
  return ids.map((id) => run(repo, `git cat-file -p ${id}`)).join('\n');
}

describe('what an agent added and removed again', () => {
  // The leaked text, and the writer's address, which only the agent's own commits carry.
  const markers = ['RUN1-PRIVATE', 'writer@models.example'];

  it('is gone from the clean clone, from a fresh work copy and from a verify copy', async () => {
    const r = setup();
    run(r.agent, 'echo "RUN1-PRIVATE note" > src/leak.txt');
    commit(r.agent, 'first try');
    run(r.agent, 'git rm -q src/leak.txt && echo y >> src/a.txt');
    commit(r.agent, 'tidy');
    const out = await applyPatches(input(r, exportPatches(r)));
    assert.equal(out.kind, 'applied');
    const inBase = everyObject(r.base);
    for (const m of markers) assert.ok(!inBase.includes(m), `clean clone holds ${m}`);
    for (const name of ['work', 'verify-copy']) {
      const copy = path.join(r.root, name);
      await cloneReachable(r.base, copy);
      const all = everyObject(copy);
      for (const m of markers) assert.ok(!all.includes(m), `${name} holds ${m}`);
      assert.ok(all.includes('tidy'), 'the runner commit travels');
    }
  });

  it('is gone from the clean clone after a refusal too', async () => {
    const r = setup();
    run(r.agent, 'echo "RUN1-PRIVATE note" > src/leak.txt');
    commit(r.agent, 'first try');
    writeFileSync(path.join(r.agent, 'node_modules'), 'x\n');
    commit(r.agent, 'add node_modules');
    const out = await applyPatches(input(r, exportPatches(r)));
    assert.equal(out.kind, 'refused');
    const inBase = everyObject(r.base);
    for (const m of markers) assert.ok(!inBase.includes(m), `clean clone holds ${m}`);
  });

  it('cloneReachable leaves behind objects no ref reaches', async () => {
    const r = setup();
    const dangling = run(r.base, 'echo "RUN1-PRIVATE dangling" | git hash-object -w --stdin').trim();
    const copy = path.join(r.root, 'copy');
    await cloneReachable(r.base, copy);
    assert.throws(() => run(copy, `git cat-file -e ${dangling}`));
    assert.equal(run(copy, 'git rev-parse HEAD').trim(), r.start);
  });
});

describe('after git am refuses the patches', () => {
  it('leaves no half-done git am behind, so the next run applies', async () => {
    const r = setup();
    run(r.agent, 'echo changed > src/a.txt');
    commit(r.agent, 'change a');
    const good = exportPatches(r);
    // The same patch against a file the clean clone does not have.
    const bad = Buffer.from(good.toString('utf8').replaceAll('src/a.txt', 'src/missing.txt'));
    assert.equal((await applyPatches(input(r, bad))).kind, 'refused');
    assert.equal(existsSync(path.join(r.base, '.git', 'rebase-apply')), false);
    assert.equal((await applyPatches(input(r, good, { runId: 'r2' }))).kind, 'applied');
  });
});

describe('what an apply may write', () => {
  it('refuses copy and rename headers, which can write far more than the patch holds', async () => {
    const r = setup();
    writeFileSync(path.join(r.agent, 'src', 'big.txt'), `${Array.from({ length: 4000 }, (_, i) => `line ${String(i)} of a large file`).join('\n')}\n`);
    commit(r.agent, 'big');
    // An agent's own configuration, which an export made with it would follow.
    run(r.agent, 'git config diff.renames copies');
    for (let i = 0; i < 20; i++) run(r.agent, `cp src/big.txt src/copy${String(i)}.txt`);
    run(r.agent, 'echo edited >> src/big.txt && git mv src/a.txt src/moved.txt');
    commit(r.agent, 'copies');
    const mbox = exportPatches(r);
    assert.match(mbox.toString('utf8'), /^copy from /m);
    assert.match(mbox.toString('utf8'), /^rename from /m);
    const out = await applyPatches(input(r, mbox));
    assert.equal(out.kind, 'refused');
    assert.ok(out.findings.some((f) => f.rule === 'rename_or_copy'));
    assert.equal(run(r.base, 'git rev-parse HEAD').trim(), r.start);
    assert.equal(run(r.base, 'git ls-files src/copy0.txt').trim(), '');
  });

  it('refuses a patch whose added lines and literal hunks pass the apply limit, before git am', async () => {
    const r = setup();
    writeFileSync(path.join(r.agent, 'src', 'b.txt'), `${'y'.repeat(100)}\n`.repeat(50));
    commit(r.agent, 'add b');
    const out = await applyPatches(input(r, exportPatches(r), { limits: { applyBytes: 4000, cloneBytes: 1 << 30, maxEntries: 200_000, walkMs: 30_000 } }));
    assert.equal(out.kind, 'refused');
    assert.ok(out.findings.some((f) => f.rule === 'apply_too_large'));
    assert.equal(run(r.base, 'git rev-parse HEAD').trim(), r.start);
  });

  it('undoes an apply that leaves the clean clone over the cap', async () => {
    const r = setup();
    writeFileSync(path.join(r.agent, 'src', 'b.txt'), `${'y'.repeat(100)}\n`.repeat(50));
    commit(r.agent, 'add b');
    // A cap just below what the clean clone holds once the file is in.
    const before = Number(run(r.root, 'du -sb --apparent-size base').split('\t')[0]);
    const out = await applyPatches(input(r, exportPatches(r), { limits: { applyBytes: 64 << 20, cloneBytes: before, maxEntries: 200_000, walkMs: 30_000 } }));
    assert.equal(out.kind, 'refused');
    assert.ok(out.findings.some((f) => f.rule === 'workspace_too_large'));
    assert.equal(run(r.base, 'git rev-parse HEAD').trim(), r.start);
    assert.equal(run(r.base, 'git ls-files src/b.txt').trim(), '');
    assert.equal(existsSync(path.join(r.base, 'src', 'b.txt')), false);
  });

  it('leaves nothing of a half-applied series in the clean clone', async () => {
    const r = setup();
    const mail = (subject: string, body: string): string =>
      `From 0000000000000000000000000000000000000000 Mon Sep 17 00:00:00 2001\nFrom: Agent <agent@writer.example>\nDate: Mon, 1 Jan 2024 00:00:00 +0000\nSubject: [PATCH] ${subject}\n\n---\n${body}`;
    const ok = 'diff --git a/src/new.txt b/src/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/src/new.txt\n@@ -0,0 +1 @@\n+hello zorblax\n';
    const bad = 'diff --git a/src/a.txt b/src/a.txt\n--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1 +1 @@\n-not there\n+y\n';
    const out = await applyPatches(input(r, Buffer.from(`${mail('one', ok)}\n${mail('two', bad)}`)));
    assert.equal(out.kind, 'refused');
    const holding = run(r.root, `grep -rlE 'agent@writer.example|runner@example.invalid|zorblax' base/.git || true`).trim();
    assert.equal(holding, '');
    assert.equal(everyObject(r.base).includes('hello zorblax'), false);
  });
});

describe('what a patch may name', () => {
  const mail = (body: string): Buffer =>
    Buffer.from(`From 0000000000000000000000000000000000000000 Mon Sep 17 00:00:00 2001\nFrom: Test Author <author@example.invalid>\nDate: Mon, 1 Jan 2024 00:00:00 +0000\nSubject: [PATCH] files\n\n---\n${body}`);
  const empty = (p: string): string => `diff --git a/${p} b/${p}\nnew file mode 100644\nindex 0000000000000000000000000000000000000000..e69de29bb2d1d6434b8b29ae775ad8c2e48c5391\n`;
  const dirsUnder = (dir: string): number => Number(run(dir, 'find . -path ./.git -prune -o -type d -print | wc -l').trim());

  it('refuses a patch that names more files than the limit, before git am creates a directory', async () => {
    const r = setup();
    const before = dirsUnder(r.base);
    // 2,000 empty files, each 60 directories deep under a directory of its own: 120,000 directories from a patch of about 1 MB.
    const deep = (i: number): string => `d${String(i)}/${Array.from({ length: 59 }, () => 'x').join('/')}/f`;
    const mbox = mail(Array.from({ length: 2000 }, (_, i) => empty(deep(i))).join(''));
    const out = await applyPatches(input(r, mbox));
    const made = dirsUnder(r.base) - before;
    assert.equal(out.kind, 'refused', `applied, and made ${String(made)} directories`);
    assert.ok(out.findings.some((f) => f.rule === 'patch_path_limit'), JSON.stringify(out.findings.map((f) => [f.rule, f.detail])));
    assert.equal(made, 0);
  });

  it('refuses a path deeper than 64 directories or longer than 4,096 bytes, before git am', async () => {
    for (const p of [`${Array.from({ length: 100 }, () => 'y').join('/')}/f`, `${Array.from({ length: 21 }, () => 'z'.repeat(200)).join('/')}/f`]) {
      const r = setup();
      const before = dirsUnder(r.base);
      const out = await applyPatches(input(r, mail(empty(p))));
      assert.equal(out.kind, 'refused');
      assert.ok(out.findings.some((f) => f.rule === 'patch_path_limit'), JSON.stringify(out.findings.map((f) => [f.rule, f.detail])));
      assert.equal(dirsUnder(r.base) - before, 0);
    }
  });
});

describe('composeMessage', () => {
  it('puts the last subject first and the rest as a list, oldest first', () => {
    assert.equal(composeMessage(['a', 'b', 'c']), 'c\n\n- a\n- b\n');
    assert.equal(composeMessage(['only']), 'only\n');
    assert.equal(composeMessage([]), 'Changes\n');
  });

  it('drops subjects shaped like a trailer and keeps ordinary prefixes', () => {
    assert.equal(composeMessage(['fix: parse dates', 'Co-authored-by: Someone <someone@example.invalid>']), 'fix: parse dates\n');
    assert.equal(composeMessage(['Signed-off-by: x', 'feat: add helper', 'reviewed-BY:\tx', 'Tested-by: y']), 'feat: add helper\n');
    assert.equal(composeMessage(['Co-authored-by: a', 'Signed-off-by: b']), 'Changes\n');
    assert.equal(composeMessage(['chore: bump', 'docs: note on by: usage', 'Fixed-by-hand']), 'Fixed-by-hand\n\n- chore: bump\n- docs: note on by: usage\n');
  });

  it('drops every subject that starts with a hyphenated word and a colon, however it is spelt', () => {
    const shaped = [
      'Co-authored-by:Evil <e@example.invalid>',
      'Co-authored-by : Evil',
      'Co\u2010authored\u2010by: Evil',
      'Co\u2011authored\u2013by: Evil',
      ' Co-authored-by: Evil',
      '\u200bCo-authored-by: Evil',
      'Co-\u00adauthored-by: Evil',
      'Generated-with: some tool',
      'Reviewed-on: https://example.invalid/1',
      'Change-Id: I0123',
      '\uff23o-authored-by\uff1a Evil',
    ];
    for (const subject of shaped) assert.equal(composeMessage(['fix: keep me', subject]), 'fix: keep me\n', JSON.stringify(subject));
    // Without a hyphenated word before the colon, a subject stays, as it stands.
    assert.equal(composeMessage(['feat(tide): add station', 'fix: x', 'WIP: draft', 'see a-b for why: it helps']), 'see a-b for why: it helps\n\n- feat(tide): add station\n- fix: x\n- WIP: draft\n');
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

  it('refuses a delta binary hunk outright, since its size is not the size of the result', async () => {
    const r = setup();
    const piece = Buffer.from(Array.from({ length: 65536 }, (_, i) => (i * 7919 + (i >> 8) * 104729) % 251));
    writeFileSync(path.join(r.agent, 'grow.bin'), piece);
    commit(r.agent, 'add');
    writeFileSync(path.join(r.agent, 'grow.bin'), Buffer.concat(Array.from({ length: 64 }, () => piece)));
    commit(r.agent, 'grow');
    const mbox = exportPatches(r);
    assert.match(mbox.toString('utf8'), /^delta [0-9]+$/m);
    const out = await applyPatches(input(r, mbox));
    assert.equal(out.kind, 'refused');
    assert.ok(out.findings.some((f) => f.rule === 'binary_delta'));
    assert.equal(run(r.base, 'git rev-parse HEAD').trim(), r.start);
    assert.equal(run(r.base, 'git ls-files grow.bin').trim(), '');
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
