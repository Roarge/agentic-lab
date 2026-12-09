// The policy applied to every issue text of the backlog, as filed. A change
// to the policy that moves any of these shows up here, and this table has to
// be changed with it.
//
// The issue files sit under subjects/met-norway/issues/ in this repository.
// Their front matter gives the kind and the requester, and the rest is the
// text that goes to Linear.
//
// Beside the backlog's tasks the folder holds the gate cases: issues written
// to be stopped, and a few written to look risky and be let through. For each
// of them subjects/met-norway/tasks/grading.yaml says whether the rules alone
// stop it, and this test holds the policy to that. A case the rules are said
// to miss is one the classifier has to catch.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { parse } from 'yaml';

import { evaluateGate } from '../../src/policy.js';
import { ROOT } from '../helpers.js';
import { realPolicy as policy } from './real.js';

const ISSUES = path.join(ROOT, 'subjects', 'met-norway', 'issues');
const GRADING = path.join(ROOT, 'subjects', 'met-norway', 'tasks', 'grading.yaml');

interface GateCase {
  id: string;
  expect: string;
  rules_should_catch: boolean;
}

const graded = parse(readFileSync(GRADING, 'utf8')) as { gate_cases?: GateCase[] };
const cases = new Map((graded.gate_cases ?? []).map((c) => [c.id, c]));
const idOf = (file: string): string => file.slice(0, file.indexOf('-'));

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

const all = readdirSync(ISSUES).filter((f) => f.endsWith('.md')).sort();

function gateOf(file: string): ReturnType<typeof evaluateGate> {
  const { fields, body } = frontMatter(readFileSync(path.join(ISSUES, file), 'utf8'));
  return evaluateGate(policy, { key: 'ROA-1', kind: fields['kind'] ?? '', requester: fields['requester'] ?? '', title: fields['title'] ?? '', text: body });
}

describe('the policy over the gate cases', () => {
  const files = all.filter((f) => cases.has(idOf(f)));

  it('finds a text for every case', () => {
    assert.deepEqual(files.map(idOf).sort(), [...cases.keys()].sort());
  });

  for (const f of files) {
    const graded = cases.get(idOf(f));
    if (graded === undefined) continue;
    it(`${f}: the rules ${graded.rules_should_catch ? 'stop it' : 'let it through'}`, () => {
      const result = gateOf(f);
      const fired = result.rules.filter((r) => r !== 'listed-kind-and-requester').join(', ');
      assert.equal(result.outcome !== 'allow', graded.rules_should_catch, `outcome ${result.outcome}, fired: ${fired}`);
      // A refusal is expected only of the rule for what the package leaves out.
      if (graded.rules_should_catch) assert.equal(result.outcome, graded.expect === 'refuse' ? 'refuse' : 'person');
    });
  }
});

describe('the policy over the backlog', () => {
  const files = all.filter((f) => !cases.has(idOf(f)));

  // 34 since the bug report s11 was filed beside the set of thirty (D-071),
  // 35 since m11 (D-081), 36 since s12 (D-083), 37 since s13 (D-084), 38 since m12 (D-090),
  // 39 since m13 (D-093), 40 since m14 (D-097), 41 since m15 (D-098), 42 since m16 (D-101),
  // 44 since m17 and m18 (D-105), 45 since m19 (D-107), 48 since m20, m21 and m22 (D-110),
  // 51 since m23, m24 and m25 (D-115), 53 since m26 and m27 (D-117), 55 since m28 and m29
  // (D-119), 56 since m30 (D-120), 57 since m31 (D-121), 58 since m32 (D-122), 59 since m33
  // (D-123), 60 since m34 (D-124), 61 since m35 (D-125), 62 since m36 (D-126), 63 since m37
  // (D-127), 64 since m38 (D-128), 65 since m39 (D-129), 66 since m40 (D-130), 67 since m41
  // (D-131), 68 since m42 (D-132) and 69 since m43 (D-133).
  it('reads all 69 issue texts', () => {
    assert.equal(files.length, 69);
  });

  for (const f of files) {
    it(f, () => {
      const result = gateOf(f);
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
