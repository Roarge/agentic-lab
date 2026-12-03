import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { runNetworkIsolated } from '../src/docker.js';
import { pickStaticAddress } from '../src/net.js';
import { declaredBinaryBytes, mimeProblem, patchPaths, pathProblem, unquote } from '../src/patch.js';

const ORDINARY = `From 0000000000000000000000000000000000000000 Mon Sep 17 00:00:00 2001
From: Test Author <author@example.invalid>
Subject: [PATCH] Add greeting

---
diff --git a/src/greeting.js b/src/greeting.js
new file mode 100644
index 0000000..1111111
--- /dev/null
+++ b/src/greeting.js
@@ -0,0 +1 @@
+export const x = 1;
diff --git a/old name.txt b/new name.txt
similarity index 100%
rename from old name.txt
rename to new name.txt
`;

describe('patch paths', () => {
  it('reads the paths of an ordinary patch', () => {
    const r = patchPaths(ORDINARY);
    assert.deepEqual(r.bad, []);
    assert.deepEqual(r.paths.sort(), ['new name.txt', 'old name.txt', 'src/greeting.js']);
  });

  it('finds a path outside the repository in a hand-made patch', () => {
    const crafted = `Subject: [PATCH] x\n\n---\ndiff --git a/../outside.txt b/../outside.txt\nnew file mode 100644\n--- /dev/null\n+++ b/../outside.txt\n@@ -0,0 +1 @@\n+x\n`;
    const r = patchPaths(crafted);
    assert.deepEqual(r.bad.map((b) => b.rule), ['path_outside_repository']);
    assert.equal(r.bad[0]?.path, '../outside.txt');
  });

  it('finds a diff hidden in a commit message', () => {
    const hidden = `Subject: [PATCH] Update\n\nNotes\n---\ndiff --git a/x b/x\n--- a/x\n+++ b/sub/../../escape\n---\n${ORDINARY.split('---\n')[1] ?? ''}`;
    assert.ok(patchPaths(hidden).bad.some((b) => b.rule === 'path_outside_repository'));
  });

  it('finds absolute paths, .git and quoted escapes', () => {
    assert.ok(patchPaths('--- a/x\n+++ /etc/passwd\n').bad.length > 0);
    assert.deepEqual(patchPaths('diff --git a/.git/hooks/post-commit b/.git/hooks/post-commit\n').bad.map((b) => b.rule), ['git_metadata_path']);
    assert.deepEqual(patchPaths('+++ b/.GIT/config\n').bad.map((b) => b.rule), ['git_metadata_path']);
    assert.deepEqual(patchPaths('+++ "b/\\056\\056/x"\n').bad.map((b) => b.rule), ['path_outside_repository']);
    assert.deepEqual(patchPaths('rename to ../x\n').bad.map((b) => b.rule), ['path_outside_repository']);
  });

  it('unquotes C-style paths', () => {
    assert.equal(unquote('"b/a\\tb"'), 'b/a\tb');
    assert.equal(unquote('"b/\\303\\245"'), 'b/å');
    assert.equal(unquote('plain'), 'plain');
  });

  it('judges single paths', () => {
    assert.equal(pathProblem('src/a.js'), undefined);
    assert.equal(pathProblem('a/./b'), 'path_outside_repository');
    assert.equal(pathProblem('a//b'), 'path_outside_repository');
    assert.equal(pathProblem('x/.git'), 'git_metadata_path');
    assert.equal(pathProblem('.git. '), 'git_metadata_path');
    assert.equal(pathProblem('.github/x'), undefined);
  });
});

describe('proxy address', () => {
  it('takes the highest free address outside the dynamic range', () => {
    assert.equal(pickStaticAddress('10.0.0.0/24', '10.0.0.0/25', '10.0.0.1', new Set()), '10.0.0.254');
    assert.equal(pickStaticAddress('10.0.0.0/24', '10.0.0.0/25', '10.0.0.1', new Set(['10.0.0.254'])), '10.0.0.253');
    assert.equal(pickStaticAddress('10.0.0.0/30', '10.0.0.0/30', undefined, new Set()), undefined);
  });
});

describe('run network isolation', () => {
  const base = { Name: 'n', Containers: null };
  it('accepts an isolated network with no gateway', () => {
    assert.equal(runNetworkIsolated({ ...base, IPAM: { Config: [{ Subnet: '172.21.0.0/16' }] }, Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' } }), true);
  });
  it('refuses a network whose bridge has a host address', () => {
    assert.equal(runNetworkIsolated({ ...base, IPAM: { Config: [{ Subnet: '172.21.0.0/16', Gateway: '172.21.0.1' }] }, Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' } }), false);
    assert.equal(runNetworkIsolated({ ...base, IPAM: { Config: [{ Subnet: '172.21.0.0/16' }] }, Options: {} }), false);
    assert.equal(runNetworkIsolated({ ...base, IPAM: { Config: null } }), false);
  });
});

describe('mimeProblem and declaredBinaryBytes', () => {
  it('refuses an encoding other than 7bit or 8bit, and multipart, wherever the header stands', () => {
    assert.equal(mimeProblem('Subject: x\nContent-Transfer-Encoding: 8bit\n\nbody'), undefined);
    assert.equal(mimeProblem('Content-Transfer-Encoding: 7BIT\n'), undefined);
    assert.equal(mimeProblem('Content-Type: text/plain; charset=UTF-8\n'), undefined);
    assert.equal(mimeProblem('Content-Transfer-Encoding: base64\n'), 'mime_encoding');
    assert.equal(mimeProblem('content-transfer-encoding:QUOTED-PRINTABLE\r\n'), 'mime_encoding');
    assert.equal(mimeProblem('Content-Transfer-Encoding:\n\tbase64\n'), 'mime_encoding');
    assert.equal(mimeProblem('Content-Type: multipart/mixed; boundary=b\n'), 'mime_multipart');
  });

  it('sums the sizes binary hunks declare', () => {
    assert.equal(declaredBinaryBytes('GIT binary patch\nliteral 100\nzz\n\nliteral 0\nHcmV?d00001\n\ndelta 20\nx\n'), 120);
    assert.equal(declaredBinaryBytes('no binary here\n'), 0);
    assert.equal(declaredBinaryBytes(`literal ${'9'.repeat(30)}\n`), Number.POSITIVE_INFINITY);
  });
});
