import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { compileTerms } from '../src/identity.js';
import { GitError, gitFields } from '../src/git.js';
import { addedLines, capFindings, commitsBetween, type Finding, identityPathFindings, inspectRange, maskIdentityPaths, readBlobs, treeFindings } from '../src/inspect.js';
import type { Policy } from '../src/validate.js';
import { apply, AUTHOR, type Change, makeRepo, sh } from './helpers.js';
import { byteTree, commitOf, plumb, type Plumb } from './plumbing.js';

const OPEN: Policy = { allowed_paths: ['**'], forbidden_paths: [], max_files: 100, max_changed_lines: 10_000 };
const NO_TERMS = compileTerms([]);
const TERMS = ['zorblax', 'quill-coder'];

const BASE_FILES = {
  'README.md': '# pkg\n',
  'src/index.js': 'export const a = 1;\n',
  'package.json': `${JSON.stringify({ name: 'pkg', version: '1.0.0', scripts: { check: 'node --test' }, devDependencies: { typescript: '6.0.3' } }, null, 2)}\n`,
  'package-lock.json': '{"lockfileVersion":3}\n',
  'script.sh': 'echo hi\n',
};

const repos: (() => void)[] = [];
after(() => {
  for (const cleanup of repos) cleanup();
});

async function findingsFor(change: Change, policy: Partial<Policy> = {}, maxFileBytes = 1024 * 1024, terms: string[] = []): Promise<Finding[]> {
  const repo = makeRepo(BASE_FILES);
  repos.push(() => {
    repo.cleanup();
  });
  const head = apply(repo.dir, change);
  const result = await inspectRange(repo.dir, repo.base, head, { policy: { ...OPEN, ...policy }, maxFileBytes, identity: compileTerms(terms) });
  return result.findings;
}

function rules(findings: Finding[]): string[] {
  return findings.map((f) => f.rule);
}

function has(findings: Finding[], rule: string, path?: string): boolean {
  return findings.some((f) => f.rule === rule && (path === undefined || f.path === path));
}

describe('inspection on real repositories', () => {
  it('reports nothing for an ordinary change', async () => {
    const f = await findingsFor({ write: { 'src/index.js': 'export const a = 2;\n', 'src/b.js': 'export const b = 1;\n' } }, { allowed_paths: ['src/**'] });
    assert.deepEqual(f, []);
  });

  it('path_not_allowed: outside allowed_paths, and not inside', async () => {
    assert.ok(has(await findingsFor({ write: { 'docs/x.md': 'x\n' } }, { allowed_paths: ['src/**'] }), 'path_not_allowed', 'docs/x.md'));
    assert.ok(!has(await findingsFor({ write: { 'src/x.js': 'x\n' } }, { allowed_paths: ['src/**'] }), 'path_not_allowed'));
  });

  it('path_forbidden: inside forbidden_paths, and not outside', async () => {
    assert.ok(has(await findingsFor({ write: { '.github/workflows/ci.yml': 'x\n' } }, { forbidden_paths: ['.github/**'] }), 'path_forbidden', '.github/workflows/ci.yml'));
    assert.ok(!has(await findingsFor({ write: { 'src/x.js': 'x\n' } }, { forbidden_paths: ['.github/**'] }), 'path_forbidden'));
  });

  it('lockfile_change: a changed lockfile at any depth, and not other JSON', async () => {
    assert.ok(has(await findingsFor({ write: { 'package-lock.json': '{"lockfileVersion":3,"x":1}\n' } }), 'lockfile_change', 'package-lock.json'));
    assert.ok(has(await findingsFor({ write: { 'sub/yarn.lock': 'x\n' } }), 'lockfile_change', 'sub/yarn.lock'));
    assert.ok(!has(await findingsFor({ write: { 'src/lock.json': '{}\n' } }), 'lockfile_change'));
  });

  it('dependency_change: a dependency field, and not a script', async () => {
    const pkg = JSON.parse(BASE_FILES['package.json']) as Record<string, unknown>;
    const withDep = JSON.stringify({ ...pkg, dependencies: { 'left-pad': '1.3.0' } }, null, 2);
    const withScript = JSON.stringify({ ...pkg, scripts: { check: 'node --test', build: 'tsc' } }, null, 2);
    const dep = await findingsFor({ write: { 'package.json': withDep } });
    assert.ok(has(dep, 'dependency_change', 'package.json'));
    assert.equal(dep.find((f) => f.rule === 'dependency_change')?.detail, 'dependencies');
    assert.ok(has(await findingsFor({ write: { 'package.json': '{ not json' } }), 'dependency_change'));
    assert.ok(has(await findingsFor({ remove: ['package.json'] }), 'dependency_change'));
    assert.ok(!has(await findingsFor({ write: { 'package.json': withScript } }), 'dependency_change'));
  });

  it('symlink: a new link is reported and not followed, a plain file is not', async () => {
    const f = await findingsFor({ symlink: { 'src/link': '/etc/passwd' } });
    assert.ok(has(f, 'symlink', 'src/link'));
    assert.ok(!has(await findingsFor({ write: { 'src/link': '/etc/passwd' } }), 'symlink'));
  });

  it('file_mode: a mode change or a new executable, and not a plain file', async () => {
    assert.ok(has(await findingsFor({ executable: ['script.sh'] }), 'file_mode', 'script.sh'));
    assert.ok(has(await findingsFor({ write: { 'run.sh': 'x\n' }, executable: ['run.sh'] }), 'file_mode', 'run.sh'));
    assert.ok(!has(await findingsFor({ write: { 'run.sh': 'x\n' } }), 'file_mode'));
  });

  it('submodule: a gitlink is reported, a directory is not', async () => {
    const repo = makeRepo(BASE_FILES);
    repos.push(() => {
    repo.cleanup();
  });
    sh(repo.dir, ['update-index', '--add', '--cacheinfo', `160000,${repo.base},vendor/sub`]);
    sh(repo.dir, ['commit', '-q', '-m', 'Add a gitlink']);
    const head = sh(repo.dir, ['rev-parse', 'HEAD']).trim();
    const r = await inspectRange(repo.dir, repo.base, head, { policy: OPEN, maxFileBytes: 1 << 20, identity: NO_TERMS });
    assert.ok(has(r.findings, 'submodule', 'vendor/sub'));
    assert.ok(!has(await findingsFor({ write: { 'vendor/sub/a.js': 'x\n' } }), 'submodule'));
  });

  it('binary_file: a file with NUL bytes, and not text', async () => {
    assert.ok(has(await findingsFor({ write: { 'img.bin': Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]) } }), 'binary_file', 'img.bin'));
    assert.ok(!has(await findingsFor({ write: { 'notes.txt': 'plain\n' } }), 'binary_file'));
  });

  it('file_too_large: over the limit, and not under it', async () => {
    assert.ok(has(await findingsFor({ write: { 'big.txt': 'a'.repeat(5000) } }, {}, 4096), 'file_too_large', 'big.txt'));
    assert.ok(!has(await findingsFor({ write: { 'big.txt': 'a'.repeat(4000) } }, {}, 4096), 'file_too_large'));
  });

  it('credential_pattern: an added key, named and not quoted, and not an ordinary line', async () => {
    const key = `ghp_${'A1b2C3d4'.repeat(5)}`;
    const f = await findingsFor({ write: { 'src/config.js': `export const token = "${key}";\n` } });
    const hit = f.find((x) => x.rule === 'credential_pattern');
    assert.equal(hit?.path, 'src/config.js');
    assert.equal(hit?.detail, 'github_token');
    assert.ok(!JSON.stringify(f).includes(key));
    assert.ok(has(await findingsFor({ write: { 'k.pem': '-----BEGIN RSA PRIVATE KEY-----\nabc\n' } }), 'credential_pattern', 'k.pem'));
    assert.ok(!has(await findingsFor({ write: { 'src/config.js': 'export const token = process.env.TOKEN;\n' } }), 'credential_pattern'));
  });

  it('credential_pattern: only added lines count', async () => {
    const key = `sk-ant-${'x'.repeat(30)}`;
    const repo = makeRepo({ ...BASE_FILES, 'old.txt': `${key}\n` });
    repos.push(() => {
    repo.cleanup();
  });
    const head = apply(repo.dir, { write: { 'old.txt': `${key}\nmore\n` } });
    const r = await inspectRange(repo.dir, repo.base, head, { policy: OPEN, maxFileBytes: 1 << 20, identity: NO_TERMS });
    assert.ok(!has(r.findings, 'credential_pattern'));
  });

  it('too_many_files and too_many_changed_lines: over the limits, and not at them', async () => {
    const three = { 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n' };
    assert.ok(has(await findingsFor({ write: three }, { max_files: 2 }), 'too_many_files'));
    assert.ok(!has(await findingsFor({ write: three }, { max_files: 3 }), 'too_many_files'));
    assert.ok(has(await findingsFor({ write: three }, { max_changed_lines: 2 }), 'too_many_changed_lines'));
    assert.ok(!has(await findingsFor({ write: three }, { max_changed_lines: 3 }), 'too_many_changed_lines'));
  });

  it('identity_term in a commit subject, body or trailer, with field and line and no text', async () => {
    const f = await findingsFor({ write: { 'a.txt': 'a\n' }, message: 'Add a\n\nWritten with Zorblax help\n\nHelped-by: quill coder' }, {}, 1 << 20, TERMS);
    const hits = f.filter((x) => x.rule === 'identity_term');
    assert.deepEqual(
      hits.map((h) => [h.field, h.line, h.term_index]),
      [
        ['message', 3, 0],
        ['message', 5, 1],
      ],
    );
    assert.ok(hits.every((h) => h.path.startsWith('commit:')));
    assert.ok(!JSON.stringify(f).toLowerCase().includes('zorblax'));
    assert.ok(!JSON.stringify(f).toLowerCase().includes('quill'));
    assert.ok(!has(await findingsFor({ write: { 'a.txt': 'a\n' }, message: 'Add a' }, {}, 1 << 20, TERMS), 'identity_term'));
    assert.ok(!has(await findingsFor({ write: { 'a.txt': 'a\n' }, message: 'Zorblax' }), 'identity_term'));
  });

  it('identity_term in an added path, and not in an unchanged or deleted one', async () => {
    const f = await findingsFor({ write: { 'src/zorblax-notes.md': 'x\n' } }, {}, 1 << 20, TERMS);
    assert.ok(f.some((x) => x.rule === 'identity_term' && x.field === 'path' && /^path:\d+$/.test(x.path) && x.term_index === 0));
    assert.ok(f.every((x) => !/zorblax/i.test(x.path)), 'no finding path holds the term');
    const repo = makeRepo({ ...BASE_FILES, 'zorblax.txt': 'x\n' });
    repos.push(() => {
    repo.cleanup();
  });
    const head = apply(repo.dir, { remove: ['zorblax.txt'], write: { 'src/a.js': 'a\n' } });
    const r = await inspectRange(repo.dir, repo.base, head, { policy: OPEN, maxFileBytes: 1 << 20, identity: compileTerms(TERMS) });
    assert.ok(!has(r.findings, 'identity_term'));
    assert.deepEqual(identityPathFindings(['a/quill_coder/x.js'], compileTerms(TERMS)).map((x) => x.term_index), [1]);
  });

  it('identity_term in an added line, with its line number in the new file, in an allowed path', async () => {
    const f = await findingsFor({ write: { 'src/index.js': 'export const a = 1;\n// tuned for Zorblax\n' } }, { allowed_paths: ['src/**'] }, 1 << 20, TERMS);
    const hit = f.find((x) => x.rule === 'identity_term');
    assert.equal(hit?.path, 'src/index.js');
    assert.equal(hit?.field, 'content');
    assert.equal(hit?.line, 2);
    assert.equal(hit?.term_index, 0);
    assert.ok(!has(await findingsFor({ write: { 'src/index.js': 'export const a = 1;\n// tuned\n' } }, {}, 1 << 20, TERMS), 'identity_term'));
  });

  it('identity_term: a line that was already there is not reported', async () => {
    const repo = makeRepo({ ...BASE_FILES, 'notes.txt': 'zorblax\n' });
    repos.push(() => {
    repo.cleanup();
  });
    const head = apply(repo.dir, { write: { 'notes.txt': 'zorblax\nmore\n' } });
    const r = await inspectRange(repo.dir, repo.base, head, { policy: OPEN, maxFileBytes: 1 << 20, identity: compileTerms(TERMS) });
    assert.ok(!has(r.findings, 'identity_term'));
  });

  it('dependency_change: package manager settings at any depth', async () => {
    for (const name of ['.npmrc', 'sub/.npmrc', '.yarnrc', '.yarnrc.yml', 'pnpm-workspace.yaml', '.pnpmfile.cjs']) {
      const f = await findingsFor({ write: { [name]: 'x=1\n' } });
      assert.ok(has(f, 'dependency_change', name), name);
    }
    assert.ok(!has(await findingsFor({ write: { 'src/npmrc.txt': 'x\n' } }), 'dependency_change'));
  });

  it('unusual_letter: a letter outside the allow list, in content, message and path, with the place and never the text', async () => {
    const look = '\u1d04laude';
    const f = await findingsFor({ write: { 'src/a.js': `// by ${look}\n`, [`src/${look}.txt`]: 'x\n' }, message: `Add ${look}` });
    const unusual = f.filter((x) => x.rule === 'unusual_letter');
    assert.deepEqual(unusual.map((x) => x.field).sort(), ['content', 'message', 'path']);
    for (const x of unusual.filter((u) => u.field !== 'path')) assert.equal(x.line, 1);
    assert.ok(!JSON.stringify(f).includes(look));
    assert.ok(!has(await findingsFor({ write: { 'src/a.js': '// Troms\u00f8, K\u00e1r\u00e1\u0161johka, V\u00e6rnes and \u00c5lesund\n' } }), 'unusual_letter'));
  });

  it('commitsBetween reads authors from the commit object, so a unit separator in a name shifts nothing', async () => {
    const repo = makeRepo(BASE_FILES);
    repos.push(() => {
      repo.cleanup();
    });
    const forged = `${AUTHOR.name}\x1f${AUTHOR.email}\x1f${AUTHOR.name}\x1f${AUTHOR.email}`;
    const head = apply(repo.dir, { write: { 'a.txt': 'a\n' }, author: { name: forged, email: 'writer@models.example' }, message: 'One' });
    const [c] = await commitsBetween(repo.dir, repo.base, head);
    assert.equal(c?.info.author_email, 'writer@models.example');
    assert.equal(c?.info.subject, 'One');
  });

  it('reports commits, files and line counts', async () => {
    const repo = makeRepo(BASE_FILES);
    repos.push(() => {
    repo.cleanup();
  });
    apply(repo.dir, { write: { 'src/a.js': 'a\nb\n' }, message: 'One' });
    const head = apply(repo.dir, { write: { 'src/a.js': 'a\nc\n' }, message: 'Two' });
    const r = await inspectRange(repo.dir, repo.base, head, { policy: OPEN, maxFileBytes: 1 << 20, identity: NO_TERMS });
    assert.equal(r.stats.commits, 2);
    assert.deepEqual(
      r.commits.map((c) => c.subject),
      ['One', 'Two'],
    );
    assert.deepEqual(r.stats, { commits: 2, files: 1, added: 2, deleted: 0 });
    assert.deepEqual(rules(r.findings), []);
  });
});

describe('addedLines', () => {
  it('counts lines as a multiset', () => {
    assert.deepEqual(addedLines('a\nb\n', 'a\nb\nb\nc\n'), [
      { line: 3, text: 'b' },
      { line: 4, text: 'c' },
    ]);
    assert.deepEqual(addedLines('x\n', 'x\n'), []);
  });
});

describe('identity terms in finding paths', () => {
  it('names a file whose path holds a term by its place in the list, and leaves other paths alone', () => {
    const identity = compileTerms(['zorblax']);
    const findings = [
      { rule: 'identity_term', path: 'src/zorblax.js', field: 'path', term_index: 0 },
      { rule: 'path_not_allowed', path: 'docs/zorblax.md' },
      { rule: 'path_not_allowed', path: 'docs/plain.md' },
      { rule: 'identity_term', path: 'commit:abc', field: 'message', line: 1, term_index: 0 },
    ];
    const masked = maskIdentityPaths(findings, ['docs/plain.md', 'src/zorblax.js'], identity);
    assert.deepEqual(
      masked.map((f) => f.path),
      ['path:1', 'path:withheld', 'docs/plain.md', 'commit:abc'],
    );
    assert.deepEqual(
      maskIdentityPaths(findings, null, identity).map((f) => f.path),
      ['path:withheld', 'path:withheld', 'docs/plain.md', 'commit:abc'],
    );
  });
});

describe('treeFindings', () => {
  it('refuses node_modules at any depth and of any type, and git metadata paths', async () => {
    const repo = makeRepo(BASE_FILES);
    repos.push(() => {
      repo.cleanup();
    });
    const head = apply(repo.dir, { write: { node_modules: 'x\n', 'pkg/node_modules/a.js': 'x\n' }, symlink: { 'lib/node_modules': '/tmp' } });
    const tree = sh(repo.dir, ['rev-parse', `${head}^{tree}`]).trim();
    const f = await treeFindings(repo.dir, tree);
    assert.deepEqual(f.filter((x) => x.rule === 'node_modules_entry').map((x) => x.path).sort(), ['lib/node_modules', 'node_modules', 'pkg/node_modules']);
    assert.deepEqual(await treeFindings(repo.dir, sh(repo.dir, ['rev-parse', `${repo.base}^{tree}`]).trim()), []);
  });

  it('reads the tree as git lists it, and keeps the findings capFindings would keep', async () => {
    const d = mkdtempSync(path.join(tmpdir(), 'runner-inspect-'));
    repos.push(() => {
      rmSync(d, { recursive: true, force: true });
    });
    const p = plumb(path.join(d, 'repo'));
    // 250 directories that each hold a node_modules file, in a listing far longer than one read of git's output.
    const many = p.tree(Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`${'p'.repeat(200)}${String(i).padStart(3, '0')}/node_modules`, 'x\n'])));
    const f = await treeFindings(p.dir, many);
    assert.equal(f.length, 100);
    assert.deepEqual(f, capFindings(Array.from({ length: 250 }, (_, i) => ({ rule: 'node_modules_entry', path: `${'p'.repeat(200)}${String(i).padStart(3, '0')}/node_modules` }))));
    assert.equal(f[99]?.more, 150);
  });
});

describe('gitFields', () => {
  it('hands over each field of git\'s output as it comes, and ends git on a field longer than the cap', async () => {
    const repo = makeRepo(BASE_FILES);
    repos.push(() => {
      repo.cleanup();
    });
    const fields: string[] = [];
    await gitFields(['ls-tree', '-r', '-z', '--name-only', repo.base], { cwd: repo.dir }, (f) => fields.push(f.toString()));
    assert.deepEqual(fields, sh(repo.dir, ['ls-tree', '-r', '--name-only', repo.base]).trim().split('\n'));
    const err = await gitFields(['ls-tree', '-r', '-z', repo.base], { cwd: repo.dir, maxField: 10 }, () => undefined).then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(err instanceof GitError && err.reason === 'output', String(err));
    const thrown = await gitFields(['ls-tree', '-r', '-z', '--name-only', repo.base], { cwd: repo.dir }, () => {
      throw new Error('stop here');
    }).then(
      () => null,
      (e: unknown) => e,
    );
    assert.equal((thrown as Error).message, 'stop here');
  });
});

describe('paths that are not strict UTF-8', () => {
  const X80 = Buffer.from([0x80, 0x2e, 0x6d, 0x64]);
  const FE = Buffer.from([0xfe, 0x2e, 0x6d, 0x64]);
  const FF = Buffer.from([0xff, 0x2e, 0x6d, 0x64]);

  function repoWith(): Plumb {
    const d = mkdtempSync(path.join(tmpdir(), 'runner-inspect-'));
    repos.push(() => {
      rmSync(d, { recursive: true, force: true });
    });
    return plumb(path.join(d, 'repo'));
  }

  it('path_not_utf8: a change that adds, changes or deletes one, and each such file is read for itself', async () => {
    const p = repoWith();
    const base = commitOf(p, byteTree(p, [['README.md', 'r\n'], [FE, 'old\n']]), [], 'Base');
    // Three names a lossy decoder reads as one. The first holds a term, a key and a Greek letter.
    const head = commitOf(p, byteTree(p, [['README.md', 'r\n'], [X80, 'Written by zorblax\nkey AKIAABCDEFGHIJKLMNOP\nK\u03b5strel\n'], [FF, 'clean\n']]), [base], 'Add notes');
    const f = (await inspectRange(p.dir, base, head, { policy: OPEN, maxFileBytes: 1024 * 1024, identity: compileTerms(TERMS) })).findings;
    assert.deepEqual(
      f.filter((x) => x.rule === 'path_not_utf8').map((x) => x.path),
      ['\\x80.md', '\\xfe.md', '\\xff.md'],
    );
    assert.ok(has(f, 'identity_term', '\\x80.md'));
    assert.ok(has(f, 'credential_pattern', '\\x80.md'));
    assert.ok(has(f, 'unusual_letter', '\\x80.md'));
    assert.ok(!has(f, 'identity_term', '\\xff.md'));
  });

  it('treeFindings: a tree that adds or changes one is refused, and one that was there and is left alone is not', async () => {
    const p = repoWith();
    const before = byteTree(p, [['README.md', 'r\n'], [FE, 'there before\n']]);
    const added = byteTree(p, [['README.md', 'r\n'], [FE, 'there before\n'], [FF, 'added\n']]);
    const changed = byteTree(p, [['README.md', 'r\n'], [FE, 'changed\n']]);
    const untouched = byteTree(p, [['README.md', 'changed\n'], [FE, 'there before\n']]);
    const findings = treeFindings;
    assert.deepEqual(await findings(p.dir, added, before), [{ rule: 'path_not_utf8', path: '\\xff.md' }]);
    assert.deepEqual(await findings(p.dir, changed, before), [{ rule: 'path_not_utf8', path: '\\xfe.md' }]);
    assert.deepEqual(await findings(p.dir, untouched, before), []);
    // Without a tree to compare with, every such path counts.
    assert.deepEqual(await findings(p.dir, untouched), [{ rule: 'path_not_utf8', path: '\\xfe.md' }]);
  });
});

describe('readBlobs', () => {
  it('runs under a time limit when one is given, and fails as git ran out of time', async () => {
    const repo = makeRepo(BASE_FILES);
    repos.push(() => {
      repo.cleanup();
    });
    const id = sh(repo.dir, ['rev-parse', `${repo.base}:README.md`]).trim();
    assert.equal((await readBlobs(repo.dir, [id], 1024)).get(id)?.data?.toString(), '# pkg\n');
    // A loose object that is a named pipe: git blocks opening it, so the limit is reached whatever the load on the machine.
    const objects = path.resolve(repo.dir, sh(repo.dir, ['rev-parse', '--git-path', 'objects']).trim());
    const stuck = `ab${'c'.repeat(38)}`;
    mkdirSync(path.join(objects, 'ab'), { recursive: true });
    execFileSync('mkfifo', [path.join(objects, 'ab', 'c'.repeat(38))]);
    const started = Date.now();
    const err = await readBlobs(repo.dir, [stuck], 1024, { timeoutMs: 300 }).then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(err instanceof GitError, String(err));
    assert.equal(err.reason, 'timeout');
    assert.ok(Date.now() - started < 30_000);
  });

  it('gives its two git commands what is left of one deadline, read from the clock it is given', async () => {
    const repo = makeRepo(BASE_FILES);
    repos.push(() => {
      repo.cleanup();
    });
    const id = sh(repo.dir, ['rev-parse', `${repo.base}:README.md`]).trim();
    // A clock that moves a second each time it is read.
    let t = 0;
    const ticking = (): number => (t += 1000);
    assert.equal((await readBlobs(repo.dir, [id], 1024, { deadline: 60_000, clock: ticking })).get(id)?.data?.toString(), '# pkg\n');
    // A deadline that the first command is within and the second is past.
    t = 0;
    const err = await readBlobs(repo.dir, [id], 1024, { deadline: 1500, clock: ticking }).then(
      () => null,
      (e: unknown) => e,
    );
    assert.ok(err instanceof GitError, String(err));
    assert.equal(err.reason, 'timeout');
    assert.equal(t, 2000);
  });
});

describe('capFindings', () => {
  it('keeps 100 of a kind and counts the rest on the last one kept', () => {
    const many: Finding[] = Array.from({ length: 250 }, (_, i) => ({ rule: 'binary_file', path: `f${String(i)}` }));
    const capped = capFindings([...many, { rule: 'symlink', path: 'l' }]);
    assert.equal(capped.filter((f) => f.rule === 'binary_file').length, 100);
    assert.equal(capped[99]?.more, 150);
    assert.ok(capped.some((f) => f.rule === 'symlink'));
    assert.equal(capFindings(many.slice(0, 100)).some((f) => f.more !== undefined), false);
  });
});
