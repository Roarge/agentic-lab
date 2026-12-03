import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { compileGlobs, globProblem, globToRegExp } from '../src/glob.js';

describe('glob', () => {
  const cases: [string, string, boolean][] = [
    ['src/**', 'src/a.ts', true],
    ['src/**', 'src/deep/er/a.ts', true],
    ['src/**', 'src', false],
    ['src/**', 'srcx/a.ts', false],
    ['src/*.ts', 'src/a.ts', true],
    ['src/*.ts', 'src/deep/a.ts', false],
    ['**/*.test.ts', 'a.test.ts', true],
    ['**/*.test.ts', 'x/y/a.test.ts', true],
    ['**/*.test.ts', 'x/y/a.test.js', false],
    ['*.md', 'README.md', true],
    ['*.md', 'docs/README.md', false],
    ['docs/**/index.md', 'docs/index.md', true],
    ['docs/**/index.md', 'docs/a/b/index.md', true],
    ['file?.txt', 'file1.txt', true],
    ['file?.txt', 'file12.txt', false],
    ['file?.txt', 'file/.txt', false],
    ['a.b', 'axb', false],
    ['**', 'anything/at/all', true],
    ['package.json', 'package.json', true],
    ['package.json', 'sub/package.json', false],
  ];
  for (const [pattern, path, expected] of cases) {
    it(`${pattern} ${expected ? 'matches' : 'does not match'} ${path}`, () => {
      assert.equal(globToRegExp(pattern).test(path), expected);
    });
  }

  it('compiles a list into one matcher', () => {
    const m = compileGlobs(['src/**', 'README.md']);
    assert.equal(m('src/x.js'), true);
    assert.equal(m('README.md'), true);
    assert.equal(m('test/x.js'), false);
  });

  it('refuses patterns that escape or are malformed', () => {
    for (const bad of ['', '/abs', '../x', 'a/../b', 'a//b', './a', 'a/**b', 'a[bc]', 'a\\b', 'x'.repeat(301)]) {
      assert.notEqual(globProblem(bad), undefined, bad);
      assert.throws(() => globToRegExp(bad));
    }
  });
});
