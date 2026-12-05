import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { harnessTask } from '../src/runner.js';
import { credentialFromAuthorization, modelKeyFromHeaders, Secret } from '../src/secret.js';
import {
  parseIdentityScanRequest,
  parsePushRequest,
  parseRunRequest,
  parseTagRequest,
  parseVerifyRequest,
  parseWorkspaceRequest,
  ValidationError,
} from '../src/validate.js';

const HOSTS = new Set(['api.anthropic.com', 'api.fireworks.ai', 'fake:8443']);

export function runBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    reservation_ref: 'e101-20261204T100000-run',
    role: 'writer',
    upstream: 'https://api.anthropic.com',
    auth_header: 'x-api-key',
    model: 'claude-haiku-5-5',
    prices: { input: 1, output: 5, cache_read: 0.1, cache_write_5m: 1.25, cache_write_1h: 2 },
    caps: { requests: 400, max_in_flight: 4, wall_clock_s: 1800, max_turns: 80 },
    allowed_betas: [],
    system_prompt: 'You contribute to a small package.',
    prompt: 'Add a helper.',
    git_author: { name: 'Test Author', email: 'author@example.invalid' },
    effort: 'medium',
    max_output_tokens: 16000,
    disable_experimental_betas: false,
    policy: { allowed_paths: ['src/**'], forbidden_paths: ['.github/**'], max_files: 20, max_changed_lines: 800 },
    identity_terms: ['haiku', 'claude-haiku'],
    ...overrides,
  };
}

describe('workspace request', () => {
  it('accepts owner/name and a ref', () => {
    assert.deepEqual(parseWorkspaceRequest({ repo: 'owner/name', ref: 'main' }), { repo: 'owner/name', ref: 'main' });
    assert.equal(parseWorkspaceRequest({ repo: 'o/n', ref: 'a'.repeat(40) }).ref.length, 40);
  });

  it('refuses unknown fields and bad values', () => {
    const bad: unknown[] = [
      { repo: 'owner/name', ref: 'main', extra: 1 },
      { repo: 'owner', ref: 'main' },
      { repo: '../x', ref: 'main' },
      { repo: 'o/n/x', ref: 'main' },
      { repo: 'o/..', ref: 'main' },
      { repo: 'o/n', ref: '-x' },
      { repo: 'o/n', ref: 'a..b' },
      { repo: 'o/n', ref: 'x.lock' },
      { repo: 'o/n', ref: 'a b' },
      { repo: 'o/n' },
      [],
      null,
      'o/n',
    ];
    for (const body of bad) assert.throws(() => parseWorkspaceRequest(body), ValidationError, JSON.stringify(body));
  });

  it('accepts a merge with an author, and lists that default to empty', () => {
    const author = { name: 'Merge Bot', email: 'merge@example.invalid' };
    assert.deepEqual(parseWorkspaceRequest({ repo: 'o/n', ref: 'issue/x', merge: { author } }), { repo: 'o/n', ref: 'issue/x', merge: { author, append_only: [], closed: [] } });
    const full = parseWorkspaceRequest({ repo: 'o/n', ref: 'main', merge: { author, append_only: ['CHANGELOG.md', 'docs/news/list.md'], closed: ['.github/**', 'policy/*.yaml'] } });
    assert.deepEqual(full.merge, { author, append_only: ['CHANGELOG.md', 'docs/news/list.md'], closed: ['.github/**', 'policy/*.yaml'] });
  });

  it('refuses a merge without an author or with one in another form than a run\'s, an inexact path, too many, a duplicate and a bad glob', () => {
    const author = { name: 'Merge Bot', email: 'merge@example.invalid' };
    const merges: unknown[] = [
      {},
      { author: { name: 'Merge Bot' } },
      { author: { name: ' Merge Bot', email: 'merge@example.invalid' } },
      { author: { name: 'Merge <Bot>', email: 'merge@example.invalid' } },
      { author: { name: 'Merge Bot', email: 'no-at-sign' } },
      { author, extra: true },
      { author, append_only: 'CHANGELOG.md' },
      { author, append_only: ['*.md'] },
      { author, append_only: ['docs/[a]'] },
      { author, append_only: ['../CHANGELOG.md'] },
      { author, append_only: ['/CHANGELOG.md'] },
      { author, append_only: ['docs//x.md'] },
      { author, append_only: ['.git/config'] },
      { author, append_only: ['a\\b'] },
      { author, append_only: ['a\nb'] },
      { author, append_only: [''] },
      { author, append_only: ['x'.repeat(1025)] },
      { author, append_only: ['CHANGELOG.md', 'CHANGELOG.md'] },
      { author, append_only: Array.from({ length: 21 }, (_, i) => `f${String(i)}.md`) },
      { author, closed: ['[a'] },
      // U+FFFD, or a lone surrogate, which UTF-8 can only write as U+FFFD, stands for a path git holds as other bytes.
      { author, append_only: ['\uFFFD.md'] },
      { author, append_only: ['docs/\uD800.md'] },
      { author, closed: ['\uFFFD/**'] },
      { author, closed: ['docs/\uDC00*'] },
      { author, closed: Array.from({ length: 201 }, (_, i) => `d${String(i)}/**`) },
      [],
      'merge',
    ];
    for (const merge of merges) assert.throws(() => parseWorkspaceRequest({ repo: 'o/n', ref: 'main', merge }), ValidationError, JSON.stringify(merge));
    // Exactly twenty is the most.
    assert.equal(parseWorkspaceRequest({ repo: 'o/n', ref: 'main', merge: { author, append_only: Array.from({ length: 20 }, (_, i) => `f${String(i)}.md`) } }).merge?.append_only.length, 20);
  });
});

describe('agent run request', () => {
  it('accepts a full body', () => {
    const run = parseRunRequest(runBody(), HOSTS);
    assert.equal(run.upstream_host, 'api.anthropic.com');
    assert.equal(run.reservation_ref, 'e101-20261204T100000-run');
    assert.deepEqual(run.caps, { requests: 400, max_in_flight: 4, wall_clock_s: 1800, max_turns: 80 });
    assert.deepEqual(run.identity_terms, ['haiku', 'claude-haiku']);
    assert.deepEqual(parseRunRequest(runBody({ identity_terms: [] }), HOSTS).identity_terms, []);
  });

  it('accepts the optional fields', () => {
    const run = parseRunRequest(
      runBody({
        long_prompt: { threshold_tokens: 200000, input: 2, output: 10, cache_read: 0.2, cache_write_5m: 2.5, cache_write_1h: 4 },
        drop_system_blocks: ['x'],
        max_structural_tokens: 1000,
        upstream: 'https://api.fireworks.ai/inference',
        auth_header: 'bearer',
        policy: { allowed_paths: ['**'], forbidden_paths: [], max_files: 1, max_changed_lines: 1 },
      }),
      HOSTS,
    );
    assert.equal(run.long_prompt?.threshold_tokens, 200000);
    assert.deepEqual(run.drop_system_blocks, ['x']);
    assert.equal(run.max_structural_tokens, 1000);
    assert.equal(run.disable_experimental_betas, false);
    assert.equal(parseRunRequest(runBody({ disable_experimental_betas: true }), HOSTS).disable_experimental_betas, true);
    assert.equal(run.upstream, 'https://api.fireworks.ai/inference');
  });

  it('refuses an unknown field at every level', () => {
    assert.throws(() => parseRunRequest(runBody({ key: 'x' }), HOSTS), /not accepted/);
    assert.throws(() => parseRunRequest(runBody({ caps: { ...(runBody()['caps'] as object), extra: 1 } }), HOSTS), /not accepted/);
    assert.throws(() => parseRunRequest(runBody({ policy: { ...(runBody()['policy'] as object), x: 1 } }), HOSTS), /not accepted/);
    assert.throws(() => parseRunRequest(runBody({ git_author: { name: 'A', email: 'a@b.c', date: 1 } }), HOSTS), /not accepted/);
    assert.throws(() => parseRunRequest(runBody({ prices: { ...(runBody()['prices'] as object), batch: 1 } }), HOSTS), /not accepted/);
  });

  it('refuses an upstream that is not https or not allowed', () => {
    for (const upstream of ['http://api.anthropic.com', 'https://evil.example', 'https://user@api.anthropic.com', 'https://api.anthropic.com/?x=1', 'ftp://x', 42]) {
      assert.throws(() => parseRunRequest(runBody({ upstream }), HOSTS), ValidationError, String(upstream));
    }
  });

  it('refuses a name or an address that git would change, for a run and a merge alike, and accepts what git keeps as it is', () => {
    // git 2.43 removes from both ends of each what it counts as crud, bytes up to the space and , : ; < > " \\ ', and the rest of the form already refuses spaces, controls, < and >.
    const names = ["'Merge Bot'", '"Merge Bot"', 'Merge Bot,', ',Merge Bot', 'Merge Bot:', ';Merge Bot', 'Merge Bot\\', "'", ':;'];
    const emails = ["'m@example.invalid", 'm@example.invalid,', 'm@example.invalid;', '"m@example.invalid"', ':m@example.invalid', 'm@example.invalid\\'];
    const bad = [...names.map((name) => ({ name, email: 'm@example.invalid' })), ...emails.map((email) => ({ name: 'Merge Bot', email }))];
    for (const author of bad) {
      assert.throws(() => parseWorkspaceRequest({ repo: 'o/n', ref: 'issue/x', merge: { author } }), ValidationError, JSON.stringify(author));
      assert.throws(() => parseRunRequest(runBody({ git_author: author }), HOSTS), ValidationError, JSON.stringify(author));
    }
    // Inside a name or an address, and a full stop at either end, git keeps them.
    const good = [{ name: 'Merge Bot.', email: 'm@example.invalid' }, { name: '.', email: 'm@example.invalid' }, { name: "O'Brien, Merge", email: "o'brien@example.invalid" }, { name: '\u00c6rlig Bot', email: 'm@example.invalid' }];
    for (const author of good) {
      assert.deepEqual(parseWorkspaceRequest({ repo: 'o/n', ref: 'issue/x', merge: { author } }).merge?.author, author);
      assert.deepEqual(parseRunRequest(runBody({ git_author: author }), HOSTS).git_author, author);
    }
  });

  it('refuses bad caps, author, effort, betas and policy', () => {
    const bad: Record<string, unknown>[] = [
      { caps: { requests: 0, max_in_flight: 1, wall_clock_s: 60, max_turns: 1 } },
      { caps: { requests: 1, max_in_flight: 17, wall_clock_s: 60, max_turns: 1 } },
      { caps: { requests: 1, max_in_flight: 1, wall_clock_s: 5, max_turns: 1 } },
      { caps: { requests: 1, max_in_flight: 1, wall_clock_s: 60, max_turns: 1001 } },
      { caps: { requests: 1.5, max_in_flight: 1, wall_clock_s: 60, max_turns: 1 } },
      { git_author: { name: 'A <b>', email: 'a@b.c' } },
      { git_author: { name: 'A', email: 'not-an-email' } },
      { git_author: { name: ' A', email: 'a@b.c' } },
      { effort: 'extreme' },
      { effort: undefined },
      { max_output_tokens: 0 },
      { allowed_betas: ['UPPER'] },
      { allowed_betas: ['a', 'a'] },
      { role: 'Writer!' },
      { model: '-bad' },
      { prompt: '' },
      { prompt: '   ' },
      { system_prompt: 7 },
      { policy: { allowed_paths: [], forbidden_paths: [], max_files: 1, max_changed_lines: 1 } },
      { policy: { allowed_paths: ['../x'], forbidden_paths: [], max_files: 1, max_changed_lines: 1 } },
      { policy: { allowed_paths: ['**'], forbidden_paths: [], max_files: 1, max_changed_lines: 1, message_patterns: ['x'] } },
      { identity_terms: undefined },
      { identity_terms: 'opus' },
      { identity_terms: ['o'] },
      { identity_terms: ['x'.repeat(81)] },
      { identity_terms: ['op(us|al)'] },
      { identity_terms: ['a\u0000b'] },
      { identity_terms: Array.from({ length: 201 }, (_, i) => `term${String(i)}`) },
      { drop_system_blocks: 'x' },
      { drop_system_blocks: [''] },
      { drop_system_blocks: ['   '] },
      { drop_system_blocks: ['x'.repeat(501)] },
      { drop_system_blocks: [7] },
      { drop_system_blocks: Array.from({ length: 17 }, (_, i) => `block ${String(i)}`) },
      { max_structural_tokens: -1 },
      { max_structural_tokens: 999 },
      { max_structural_tokens: 20_000_001 },
      { max_output_tokens: 128_001 },
      { disable_experimental_betas: undefined },
      { disable_experimental_betas: 'true' },
    ];
    for (const overrides of bad) assert.throws(() => parseRunRequest(runBody(overrides), HOSTS), ValidationError, JSON.stringify(Object.keys(overrides)));
  });

  it('needs the ref of a reservation, named first, and refuses a cost cap of its own', () => {
    // A body as the workflow sent it before reservations were asked for: the first fault named is the missing ref.
    const old = runBody({ caps: { cost_usd: 1, requests: 400, max_in_flight: 4, wall_clock_s: 1800, max_turns: 80 } });
    delete old['reservation_ref'];
    assert.throws(() => parseRunRequest(old, HOSTS), { name: 'ValidationError', message: 'body.reservation_ref must be a string' });
    // The cap is the amount the reservation holds. One in the request is refused, not ignored.
    assert.throws(() => parseRunRequest(runBody({ caps: { cost_usd: 1, requests: 400, max_in_flight: 4, wall_clock_s: 1800, max_turns: 80 } }), HOSTS), {
      name: 'ValidationError',
      message: 'body.caps has a field that is not accepted: "cost_usd"',
    });
    for (const ref of [7, null, '']) {
      assert.throws(() => parseRunRequest(runBody({ reservation_ref: ref }), HOSTS), /body\.reservation_ref must be/, String(ref));
    }
    for (const ref of ['-e1', '.e1', 'e1/run', 'e1 run', 'e1%3Arun', 'e1?x', `e${'1'.repeat(64)}`, 'e1\u0000']) {
      assert.throws(() => parseRunRequest(runBody({ reservation_ref: ref }), HOSTS), ValidationError, ref);
    }
    // Every letter the ledger takes in a ref, and the longest ref it takes.
    for (const ref of ['e1:a.b_c-D', `e${'1'.repeat(63)}`, 'R']) {
      assert.equal(parseRunRequest(runBody({ reservation_ref: ref }), HOSTS).reservation_ref, ref);
    }
  });

  it('never repeats a value in an error', () => {
    try {
      parseRunRequest(runBody({ reservation_ref: 'secret-ref-value/x' }), HOSTS);
      assert.fail('expected an error');
    } catch (err) {
      assert.ok(err instanceof ValidationError);
      assert.ok(!err.message.includes('secret-ref-value'));
    }
    try {
      parseRunRequest(runBody({ upstream: 'https://secret-host-value.example' }), HOSTS);
      assert.fail('expected an error');
    } catch (err) {
      assert.ok(err instanceof ValidationError);
      assert.ok(!err.message.includes('secret-host-value'));
    }
  });
});

describe('the check of a planning run\'s answer', () => {
  const check = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    kind: 'plan',
    issue_key: 'ROA-14',
    criteria: ['1', '2', '3'],
    tries: 2,
    again_prompt: 'The check found:\n\n{{findings}}\n\nSend it again.',
    ...over,
  });

  it('is absent unless asked for, and kept as given when it is', () => {
    assert.equal(parseRunRequest(runBody(), HOSTS).answer_check, undefined);
    assert.deepEqual(parseRunRequest(runBody({ answer_check: check() }), HOSTS).answer_check, check());
  });

  it('refuses a check out of its bounds', () => {
    const bad: Record<string, unknown>[] = [
      { kind: 'route' },
      { issue_key: 'roa-14' },
      { issue_key: 'ROA-14 ' },
      { criteria: [] },
      { criteria: ['1', '1'] },
      { criteria: ['-1'] },
      { criteria: Array.from({ length: 51 }, (_, i) => String(i + 1)) },
      { tries: 0 },
      { tries: 4 },
      { tries: 1.5 },
      { again_prompt: 'No place for the findings.' },
      { again_prompt: '{{findings}} and {{findings}}' },
      { again_prompt: `${'x'.repeat(16 * 1024)}{{findings}}` },
      { again_prompt: 'a\u0000{{findings}}' },
      { extra: 1 },
    ];
    for (const over of bad) assert.throws(() => parseRunRequest(runBody({ answer_check: check(over) }), HOSTS), ValidationError, JSON.stringify(over));
    assert.throws(() => parseRunRequest(runBody({ answer_check: 'plan' }), HOSTS), ValidationError);
  });

  it('leaves the harness task of a run without it as it was before the check existed, and adds the tries last when given', () => {
    const plain = harnessTask(parseRunRequest(runBody(), HOSTS));
    // The fields and their order as on e7e5e26, so that task.json is the same bytes.
    assert.deepEqual(Object.keys(plain), ['model', 'system_prompt', 'prompt', 'max_turns', 'git_author', 'effort', 'max_output_tokens', 'disable_experimental_betas']);
    const checked = harnessTask(parseRunRequest(runBody({ answer_check: check() }), HOSTS));
    assert.deepEqual(Object.keys(checked), [...Object.keys(plain), 'answer_tries']);
    assert.equal(checked.answer_tries, 2);
    assert.equal(JSON.stringify({ ...checked, answer_tries: undefined }), JSON.stringify(plain));
  });
});

describe('identity scan request', () => {
  it('accepts terms and named texts', () => {
    assert.deepEqual(parseIdentityScanRequest({ terms: ['opus'], texts: { branch: 'issue/x', body: 'text' } }).terms, ['opus']);
  });

  it('refuses too many texts, too much text, bad names and missing terms', () => {
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`t${String(i)}`, 'x']));
    assert.throws(() => parseIdentityScanRequest({ terms: [], texts: many }), ValidationError);
    assert.throws(() => parseIdentityScanRequest({ terms: [], texts: { a: 'x'.repeat(200_001) } }), ValidationError);
    assert.throws(() => parseIdentityScanRequest({ terms: [], texts: { 'a b': 'x' } }), ValidationError);
    assert.throws(() => parseIdentityScanRequest({ texts: { a: 'x' } }), ValidationError);
    assert.throws(() => parseIdentityScanRequest({ terms: [], texts: { a: 1 } }), ValidationError);
    assert.throws(() => parseIdentityScanRequest({ terms: [], texts: {}, extra: 1 }), ValidationError);
  });

  it('never repeats a term in an error', () => {
    try {
      parseIdentityScanRequest({ terms: ['ok-term', 'secret(term)'], texts: {} });
      assert.fail('expected an error');
    } catch (err) {
      assert.ok(err instanceof ValidationError);
      assert.ok(!err.message.includes('secret'));
    }
  });
});

describe('verify, push and tag requests', () => {
  it('accepts good bodies', () => {
    assert.deepEqual(parseVerifyRequest({ command: ['npm', 'run', 'check'], timeout_s: 600 }), { command: ['npm', 'run', 'check'], timeout_s: 600 });
    const sha = 'a1'.repeat(20);
    assert.deepEqual(parsePushRequest({ branch: 'issue/abc-1', expect_sha: sha }), { branch: 'issue/abc-1', force: false, expect_sha: sha });
    assert.deepEqual(parsePushRequest({ branch: 'issue/abc-1', force: true, expect_sha: sha }), { branch: 'issue/abc-1', force: true, expect_sha: sha });
    assert.deepEqual(parseTagRequest({ tag: 'tests/abc/v1', expect_sha: sha }), { tag: 'tests/abc/v1', expect_sha: sha });
  });

  it('requires expect_sha on push and tag, as 40 lower-case hex characters', () => {
    for (const parse of [(e: Record<string, unknown>) => parsePushRequest({ branch: 'issue/x', ...e }), (e: Record<string, unknown>) => parseTagRequest({ tag: 'tests/x/v1', ...e })]) {
      assert.throws(() => parse({}), /expect_sha/);
      for (const bad of ['', 'a'.repeat(39), 'a'.repeat(41), 'A'.repeat(40), 'g'.repeat(40), 'a'.repeat(64), 7, null, ['a'.repeat(40)]]) {
        assert.throws(() => parse({ expect_sha: bad }), ValidationError, JSON.stringify(bad));
      }
    }
  });

  it('refuses bad bodies', () => {
    assert.throws(() => parseVerifyRequest({ command: [], timeout_s: 1 }), ValidationError);
    assert.throws(() => parseVerifyRequest({ command: ['a\u0000'], timeout_s: 1 }), ValidationError);
    assert.throws(() => parseVerifyRequest({ command: ['a'], timeout_s: 0 }), ValidationError);
    assert.throws(() => parseVerifyRequest({ command: ['a'], timeout_s: 1, env: {} }), ValidationError);
    assert.throws(() => parsePushRequest({ branch: 'issue/x', force: 'yes', expect_sha: 'a'.repeat(40) }), ValidationError);
    assert.throws(() => parsePushRequest({ branch: '-f', expect_sha: 'a'.repeat(40) }), ValidationError);
    assert.throws(() => parsePushRequest({ branch: 'a', remote: 'x' }), ValidationError);
    assert.throws(() => parseTagRequest({ tag: 'a..b' }), ValidationError);
  });
});

describe('credentials from headers', () => {
  it('takes the credential of any Authorization scheme', () => {
    assert.equal(credentialFromAuthorization('Bearer abcdefgh123')?.reveal(), 'abcdefgh123');
    assert.equal(credentialFromAuthorization('token abcdefgh123')?.reveal(), 'abcdefgh123');
    assert.equal(credentialFromAuthorization('abcdefgh123'), undefined);
    assert.equal(credentialFromAuthorization('Bearer short'), undefined);
    assert.equal(credentialFromAuthorization(undefined), undefined);
  });

  it('takes the model key from x-api-key or Bearer', () => {
    assert.equal(modelKeyFromHeaders({ 'x-api-key': 'sk-test-12345678' })?.reveal(), 'sk-test-12345678');
    assert.equal(modelKeyFromHeaders({ authorization: 'Bearer fw-test-12345678' })?.reveal(), 'fw-test-12345678');
    assert.equal(modelKeyFromHeaders({ authorization: 'Basic abcdefghijk' }), undefined);
  });

  it('never serialises a secret', () => {
    const s = new Secret('very-secret-value');
    assert.equal(JSON.stringify({ s }), '{"s":"[secret]"}');
    assert.equal(String(s), '[secret]');
    assert.equal(s.redact('a very-secret-value b'), 'a [secret] b');
    s.forget();
    assert.throws(() => s.reveal());
  });
});
