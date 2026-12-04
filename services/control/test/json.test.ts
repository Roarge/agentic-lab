import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { MAX_MODEL_OUTPUT, readModelOutput, scanJson } from '../src/json.js';
import { pathProblem } from '../src/paths.js';

const limits = { maxDepth: 4, maxTokens: 100 };

describe('scanJson', () => {
  it('accepts plain JSON', () => {
    assert.equal(scanJson('{"a":[1,2,{"b":"x"}],"c":"}{[]\\""}', limits), undefined);
  });
  it('refuses a key repeated in one object, also when escaped differently', () => {
    assert.equal(scanJson('{"a":1,"a":2}', limits), 'duplicate_key');
    assert.equal(scanJson('{"a":1,"\\u0061":2}', limits), 'duplicate_key');
    assert.equal(scanJson('{"a":{"a":1},"b":[{"a":1},{"a":2}]}', limits), undefined);
  });
  it('refuses depth and structure past the limits', () => {
    assert.equal(scanJson('[[[[[1]]]]]', limits), 'too_deep');
    assert.equal(scanJson(`[${'1,'.repeat(200)}1]`, limits), 'too_many_tokens');
  });
  it('refuses an unterminated string', () => {
    assert.equal(scanJson('{"a', limits), 'not_json');
  });
});

describe('readModelOutput', () => {
  const ok = (raw: unknown): Record<string, unknown> => {
    const r = readModelOutput(raw);
    assert.ok(r.ok, JSON.stringify(raw));
    return r.value;
  };
  const bad = (raw: unknown, problem?: string): void => {
    const r = readModelOutput(raw);
    assert.ok(!r.ok, JSON.stringify(raw));
    if (problem !== undefined) assert.equal(r.problem, problem);
  };

  it('accepts an object, a bare JSON object and one in a fence', () => {
    assert.deepEqual(ok({ a: 1 }), { a: 1 });
    assert.deepEqual(ok('  {"a":1}\n'), { a: 1 });
    assert.deepEqual(ok('```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(ok('```\n{"a":"```"}\n```\n'), { a: '```' });
    assert.deepEqual(ok('```JSON\r\n{"a":1}\r\n```'), { a: 1 });
  });

  it('refuses prose, two objects, arrays, two fences and other wrappings', () => {
    bad('Here you go: {"a":1}', 'not_one_object');
    bad('{"a":1} Hope this helps', 'not_one_object');
    bad('{"a":1}{"b":2}', 'not_json');
    bad('[{"a":1}]', 'not_one_object');
    bad('```json\n{"a":1}\n```\n```json\n{"b":2}\n```');
    bad('```json\n{"a":1}```', 'not_one_object');
    bad('```json {"a":1}\n```', 'not_one_object');
    bad('~~~\n{"a":1}\n~~~', 'not_one_object');
    bad('', 'not_one_object');
    bad(42, 'not_one_object');
    bad(['x'], 'not_one_object');
    bad('{"a":1,"a":2}', 'duplicate_key');
  });

  it('refuses output over the size limit', () => {
    bad(`{"a":"${'x'.repeat(MAX_MODEL_OUTPUT)}"}`, 'too_long');
  });
});

describe('pathProblem', () => {
  it('accepts plain relative paths and refuses the rest', () => {
    assert.equal(pathProblem('test/acceptance/ROA-1/a.test.mts'), undefined);
    assert.equal(pathProblem('.github/workflows/ci.yml'), undefined);
    for (const bad of ['', '/etc/passwd', 'a/../b', './a', 'a//b', 'a/', 'a\\b', 'a\u0000b', 'a\nb', 'x'.repeat(401)]) {
      assert.ok(pathProblem(bad) !== undefined, JSON.stringify(bad));
    }
  });
});
