// The policy applied to every issue text of the backlog, as filed. A change
// to the policy that moves any of these shows up here, and this table has to
// be changed with it.
//
// The issue files sit under subjects/met-norway/issues/ in this repository.
// Their front matter gives the kind and the requester, and the rest is the
// text that goes to Linear.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { evaluateGate } from '../../src/policy.js';
import { ROOT } from '../helpers.js';
import { realPolicy as policy } from './real.js';

const ISSUES = path.join(ROOT, 'subjects', 'met-norway', 'issues');

// Everything else is expected to be allowed by listed-kind-and-requester alone.
const NOT_ALLOWED: Record<string, string[]> = {
  // Release settings and devDependencies, which a person should see first.
  'x03-codex-icons-release-settings.md': ['ci-release-publishing', 'dependencies'],
};

function frontMatter(text: string): { fields: Record<string, string>; body: string } {
  if (!text.startsWith('---\n')) throw new Error('no front matter');
  const end = text.indexOf('\n---', 4);
  const fields: Record<string, string> = {};
  for (const line of text.slice(4, end).split('\n')) {
    const colon = line.indexOf(':');
    if (colon > 0) fields[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return { fields, body: text.slice(end + 4) };
}

describe('the policy over the backlog', () => {
  const files = readdirSync(ISSUES).filter((f) => f.endsWith('.md')).sort();

  it('reads all 33 issue texts', () => {
    assert.equal(files.length, 33);
  });

  for (const f of files) {
    it(f, () => {
      const { fields, body } = frontMatter(readFileSync(path.join(ISSUES, f), 'utf8'));
      const result = evaluateGate(policy, { key: 'ROA-1', kind: fields['kind'] ?? '', requester: fields['requester'] ?? '', title: fields['title'] ?? '', text: body });
      const expected = NOT_ALLOWED[f];
      const others = result.rules.filter((r) => r !== 'listed-kind-and-requester');
      if (expected === undefined) {
        assert.equal(result.outcome, 'allow', `fired: ${others.join(', ')}`);
      } else {
        assert.equal(result.outcome, 'person');
        assert.deepEqual(others, expected);
      }
    });
  }
});
