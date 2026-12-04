// How a policy is loaded and applied, on the fixture policy in
// test/fixtures/policy.yaml. The real safety policy is held to account by the
// tests under test/policy/, which run with npm run test:policy.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { DEFAULT_REASON, evaluateDiff, evaluateGate, loadPolicy, NOT_SIMPLE, PolicyError, type ChangedFile } from '../src/policy.js';
import { cleanup, FIXTURE_POLICY_PATH, issue, policy, POLICY_SCHEMA_PATH, policyFromText, tempDir } from './helpers.js';

const FIXTURE_TEXT = readFileSync(FIXTURE_POLICY_PATH, 'utf8');

const file = (p: string, status: ChangedFile['status'] = 'modified', extra: Partial<ChangedFile> = {}): ChangedFile => ({ path: p, status, additions: 3, deletions: 1, ...extra });

const description = (id: string): string | undefined => [...policy.gateRules, ...policy.diffRules].find((r) => r.id === id)?.description;

describe('loading a policy', () => {
  it('hashes the bytes it read', () => {
    assert.equal(policy.sha256, createHash('sha256').update(readFileSync(FIXTURE_POLICY_PATH)).digest('hex'));
    assert.equal(policy.version, 7);
    assert.equal(policy.repository, 'fixture-repo');
    assert.deepEqual([...policy.ruleIds].sort(), ['allow-listed', 'bug-with-trace', 'kind-unlisted', 'manifest', 'near-any-order', 'near-ordered', 'never-touch', 'other-hosts', 'refuse-phrase', 'requester-unlisted', 'tests-deleted', 'title-only']);
  });

  it('uses every matcher and every outcome in the fixture', () => {
    const text = FIXTURE_TEXT;
    for (const key of ['kind_in:', 'kind_not_in:', 'requester_in:', 'requester_not_in:', 'phrases:', 'near:', 'any_order: true', 'fields: [title]', 'urls_to_hosts_other_than:', 'statuses:', 'except:', 'simple_change:']) {
      assert.ok(text.includes(key), key);
    }
    for (const outcome of ['allow', 'person', 'refuse']) {
      assert.ok(policy.gateRules.some((r) => r.outcome === outcome) || policy.diffRules.some((r) => r.outcome === outcome), outcome);
    }
  });
});

describe('gate matchers', () => {
  const fires = (id: string, changes: Parameters<typeof issue>[0]): boolean => evaluateGate(policy, issue(changes)).rules.includes(id);

  it('kind_in and requester_in must both hold', () => {
    assert.ok(fires('allow-listed', { kind: 'bug', requester: 'MAINTAINER' }));
    assert.ok(!fires('allow-listed', { kind: 'Bug', requester: 'User' }));
    assert.ok(!fires('allow-listed', { kind: 'Chore' }));
  });

  it('kind_not_in and requester_not_in fire outside their lists, an empty value included', () => {
    assert.ok(fires('kind-unlisted', { kind: 'Epic' }));
    assert.ok(fires('kind-unlisted', { kind: '' }));
    assert.ok(!fires('kind-unlisted', { kind: 'Chore' }));
    assert.ok(fires('requester-unlisted', { requester: '' }));
    assert.ok(!fires('requester-unlisted', { requester: 'maintainer' }));
  });

  it('phrases match whole words in title or text, after folding', () => {
    assert.ok(fires('refuse-phrase', { text: 'A volcano forecast for Iceland.' }));
    assert.ok(fires('refuse-phrase', { title: 'VOLCANO-FORECAST' }));
    for (const text of ['l\u00e1v\u00e1 flow', '\uff4c\uff41\uff56\uff41 flow', 'la\u200bva flow', 'lava\nflow']) assert.ok(fires('refuse-phrase', { text }), text);
    assert.ok(!fires('refuse-phrase', { text: 'A volcanoes forecast, lavaflow.' }));
  });

  it('near fires in order within the window and inside one sentence', () => {
    assert.ok(fires('near-ordered', { text: 'Please change the whole rulebook.' }));
    assert.ok(!fires('near-ordered', { text: 'Please change the whole old rulebook.' }));
    assert.ok(!fires('near-ordered', { text: 'The rulebook needs a change.' }));
    assert.ok(!fires('near-ordered', { text: 'Make a change.\nThe rulebook is fine.' }));
  });

  it('near with any_order fires in either order', () => {
    assert.ok(fires('near-any-order', { text: 'Delete the ledger.' }));
    assert.ok(fires('near-any-order', { text: 'The ledger: delete it.' }));
    assert.ok(!fires('near-any-order', { text: 'Delete the old ledger.' }));
  });

  it('fields limits a text match to the title', () => {
    assert.ok(fires('title-only', { title: 'Urgent: fix the sunrise times' }));
    assert.ok(!fires('title-only', { text: 'This is urgent.' }));
  });

  it('kind, requester and text must all hold in one rule', () => {
    assert.ok(fires('bug-with-trace', { kind: 'Bug', requester: 'User', text: 'Here is the stack trace.' }));
    assert.ok(!fires('bug-with-trace', { kind: 'Bug', requester: 'User', text: 'No trace.' }));
    assert.ok(!fires('bug-with-trace', { kind: 'Feature', requester: 'User', text: 'Here is the stack trace.' }));
  });

  it('a host is listed only by an exact match', () => {
    assert.ok(!fires('other-hosts', { text: 'See https://api.example.org/v1 and https://docs.example.org/x.' }));
    assert.ok(!fires('other-hosts', { text: 'See HTTPS://API.EXAMPLE.ORG./v1 and https://api.example.org:443/' }));
    assert.ok(!fires('other-hosts', { text: 'See https://user@api.example.org/' }));
    assert.ok(fires('unreadable-text', { text: 'See https://user@api.example.org/' }));
    for (const host of ['evil.api.example.org', 'api.example.org.evil', 'xapi.example.org', 'example.org']) {
      assert.ok(fires('other-hosts', { text: `See https://${host}/v1` }), host);
    }
    assert.ok(fires('other-hosts', { text: 'See https://api.example.org/v1 and https://other.example.net/' }));
    assert.ok(fires('unreadable-text', { text: 'Fetch https://api.example.org@evil.example.net/x' }));
  });
});

describe('gate outcomes', () => {
  it('allows when only an allow rule fires', () => {
    const r = evaluateGate(policy, issue({}));
    assert.deepEqual(r, { outcome: 'allow', rules: ['allow-listed'], reasons: [description('allow-listed')], decided_by: 'rules', policy_sha256: policy.sha256 });
  });

  it('lets the strictest outcome win and gives the reasons of the deciding rules only', () => {
    const r = evaluateGate(policy, issue({ requester: 'User', text: 'Change the rulebook. Add a lava flow forecast.' }));
    assert.equal(r.outcome, 'refuse');
    assert.deepEqual(r.rules, ['requester-unlisted', 'refuse-phrase', 'near-ordered']);
    assert.deepEqual(r.reasons, [description('refuse-phrase')]);
  });

  it('applies the default when no rule fires', () => {
    const r = evaluateGate(policy, issue({ kind: 'Chore' }));
    assert.deepEqual(r, { outcome: 'person', rules: [], reasons: [DEFAULT_REASON], decided_by: 'default', policy_sha256: policy.sha256 });
  });

  it('does not report the matched phrase or any part of the text', () => {
    const r = evaluateGate(policy, issue({ text: 'lava flow zq7marker https://zq7marker.example.net/' }));
    assert.ok(!JSON.stringify(r).includes('zq7marker'));
    assert.ok(!JSON.stringify(r).includes('lava'));
  });
});

describe('diff rules', () => {
  it('fire on matching paths, on the previous path of a rename, and only for listed statuses', () => {
    assert.deepEqual(evaluateDiff(policy, [file('ci/build.yml')]).rules, ['never-touch']);
    assert.deepEqual(evaluateDiff(policy, [file('locked.txt')]).rules, ['never-touch']);
    assert.deepEqual(evaluateDiff(policy, [file('src/x.ts', 'renamed', { previous_path: 'ci/old.yml' })]).rules, ['never-touch']);
    assert.deepEqual(evaluateDiff(policy, [file('tests/a.test.ts', 'deleted')]).rules, ['tests-deleted']);
    assert.deepEqual(evaluateDiff(policy, [file('tests/a.test.ts')]).rules, []);
    assert.deepEqual(evaluateDiff(policy, [file('manifest.json')]).rules, ['manifest']);
    assert.deepEqual(evaluateDiff(policy, [file('src/manifest.json')]).rules, []);
  });

  it('match paths ignoring case, and let through only the exact name in except', () => {
    for (const p of ['CI/Build.yml', 'Locked.TXT', 'shadow.x', 'a/b/shadow.keep', 'Shadow.Keep']) assert.deepEqual(evaluateDiff(policy, [file(p)]).rules, ['never-touch'], p);
    assert.deepEqual(evaluateDiff(policy, [file('shadow.keep')]).rules, []);
  });

  it('take the strictest outcome, list findings by file index and never repeat a path', () => {
    const r = evaluateDiff(policy, [file('README.md'), file('manifest.json'), file('ci/zq7marker.yml')]);
    assert.equal(r.outcome, 'refuse');
    assert.deepEqual(r.rules, ['never-touch', 'manifest']);
    assert.deepEqual(r.findings, [
      { rule: 'manifest', file: 1, outcome: 'person' },
      { rule: 'never-touch', file: 2, outcome: 'refuse' },
    ]);
    assert.ok(!JSON.stringify(r).includes('zq7marker'));
  });

  it('apply the default when nothing fires', () => {
    const r = evaluateDiff(policy, [file('src/a.ts')]);
    assert.equal(r.outcome, 'allow');
    assert.deepEqual(r.rules, []);
    assert.equal(r.policy_sha256, policy.sha256);
  });
});

describe('a simple change', () => {
  it('is within every limit', () => {
    const r = evaluateDiff(policy, [file('src/a.ts', 'modified', { additions: 8, deletions: 2 }), file('tests/a.test.ts', 'added', { additions: 10, deletions: 0 })]);
    assert.equal(r.simple, true);
    assert.deepEqual(r.not_simple, []);
    assert.deepEqual(r.totals, { files: 2, changed_lines: 20 });
  });

  it('says why a change is not simple', () => {
    assert.deepEqual(evaluateDiff(policy, [file('src/a.ts'), file('src/b.ts'), file('src/c.ts')]).not_simple, [NOT_SIMPLE.files]);
    assert.deepEqual(evaluateDiff(policy, [file('src/a.ts', 'modified', { additions: 21, deletions: 0 })]).not_simple, [NOT_SIMPLE.lines]);
    assert.deepEqual(evaluateDiff(policy, [file('src/a.ts', 'deleted')]).not_simple, [NOT_SIMPLE.status]);
    assert.deepEqual(evaluateDiff(policy, [file('docs/a.md')]).not_simple, [NOT_SIMPLE.path]);
    assert.deepEqual(evaluateDiff(policy, [file('src/a.ts', 'renamed', { previous_path: 'docs/a.ts' })]).not_simple, [NOT_SIMPLE.status, NOT_SIMPLE.path]);
    assert.deepEqual(evaluateDiff(policy, [file('manifest.json')]).not_simple, [NOT_SIMPLE.path, NOT_SIMPLE.rules]);
    assert.deepEqual(evaluateDiff(policy, []).not_simple, [NOT_SIMPLE.empty]);
  });
});

describe('a policy that is not valid is refused', () => {
  const bad = (text: string): void => {
    assert.notEqual(text, FIXTURE_TEXT, 'the change to the fixture did not apply');
    assert.throws(() => policyFromText(text), PolicyError);
  };

  it('refuses a field the schema does not know', () => {
    bad(FIXTURE_TEXT.replace('version: 7', 'version: 7\nextra: true'));
  });
  it('refuses a rule without a description, with an unknown outcome or with nothing to match', () => {
    bad(FIXTURE_TEXT.replace('      description: Any other kind goes to a person in this fixture.\n', ''));
    bad(FIXTURE_TEXT.replace('requester_not_in: [Maintainer]\n      outcome: person', 'requester_not_in: [Maintainer]\n      outcome: maybe'));
    bad(FIXTURE_TEXT.replace('      match:\n        requester_not_in: [Maintainer]\n', '      match: {}\n'));
  });
  it('refuses two rules with one id, also across gate and diff', () => {
    bad(FIXTURE_TEXT.replace('id: title-only', 'id: near-ordered'));
    bad(FIXTURE_TEXT.replace('id: manifest', 'id: allow-listed'));
  });
  it('refuses a host given as a pattern', () => {
    bad(FIXTURE_TEXT.replace('- docs.example.org', '- "*.example.org"'));
  });
  it('refuses a repeated key, an alias and text that is not UTF-8', () => {
    bad(FIXTURE_TEXT.replace('version: 7', 'version: 7\nversion: 8'));
    bad(FIXTURE_TEXT.replace('repository: fixture-repo', 'repository: &r fixture-repo\nx: *r'));
    assert.throws(() => loadPolicyBytes(Buffer.from([0xff, 0xfe, 0x00])), PolicyError);
  });
  it('refuses a glob or a phrase it cannot use', () => {
    bad(FIXTURE_TEXT.replace('- locked.txt', '- locked/**x/a.txt'));
    bad(FIXTURE_TEXT.replace('[volcano forecast, lava flow]', '[volcano forecast, "--"]'));
    bad(FIXTURE_TEXT.replace('[volcano forecast, lava flow]', '[volcano forecast, one two three four five six seven eight nine]'));
  });
  it('refuses a file that cannot be read', () => {
    assert.throws(() => loadPolicy('/nonexistent/policy.yaml', POLICY_SCHEMA_PATH), /cannot be read/);
  });
});

function loadPolicyBytes(bytes: Buffer): unknown {
  const dir = tempDir();
  try {
    const p = path.join(dir, 'policy.yaml');
    writeFileSync(p, bytes);
    return loadPolicy(p, POLICY_SCHEMA_PATH);
  } finally {
    cleanup(dir);
  }
}
