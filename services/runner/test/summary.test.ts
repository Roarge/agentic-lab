import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { alignLockfileTime, summaryOf } from '../src/runner.js';

describe('the writer summary', () => {
  it('is final_message of result.json', () => {
    assert.equal(summaryOf({ outcome: 'completed', final_message: 'Done.', final_message_truncated: false }), 'Done.');
  });

  it('is nothing when the harness recorded no text, or the file was unreadable', () => {
    assert.equal(summaryOf({ outcome: 'error', final_message: null }), null);
    assert.equal(summaryOf({ unreadable: 'bad json' }), null);
    assert.equal(summaryOf(null), null);
    assert.equal(summaryOf({ final_message: 7 }), null);
  });

  it('does not fall back to other fields', () => {
    assert.equal(summaryOf({ sdk_result: { result: 'Done.' }, summary: 'Done.' }), null);
  });
});

describe('lockfile time in a verify copy', () => {
  const made: string[] = [];
  after(() => {
    for (const d of made) rmSync(d, { recursive: true, force: true });
  });

  function setup(copyLock: string, cacheLock: string): { copy: string; deps: string; key: string; installed: Date } {
    const root = mkdtempSync(path.join(tmpdir(), 'runner-lock-'));
    made.push(root);
    const copy = path.join(root, 'copy');
    const deps = path.join(root, 'deps');
    mkdirSync(copy);
    mkdirSync(path.join(deps, 'node_modules'), { recursive: true });
    writeFileSync(path.join(copy, 'package-lock.json'), copyLock);
    writeFileSync(path.join(deps, 'node_modules', '.package-lock.json'), '{}');
    const installed = new Date('2026-12-01T10:00:00Z');
    utimesSync(path.join(deps, 'node_modules', '.package-lock.json'), installed, installed);
    return { copy, deps, key: createHash('sha256').update(cacheLock).digest('hex'), installed };
  }

  it('sets the time of the same lockfile to just before the cache', async () => {
    const s = setup('{"lockfileVersion":3}\n', '{"lockfileVersion":3}\n');
    assert.equal(await alignLockfileTime(s.copy, s.deps, s.key), true);
    assert.equal(statSync(path.join(s.copy, 'package-lock.json')).mtimeMs, s.installed.getTime() - 1000);
  });

  it('leaves a different lockfile alone', async () => {
    const s = setup('{"lockfileVersion":3,"changed":true}\n', '{"lockfileVersion":3}\n');
    const before = statSync(path.join(s.copy, 'package-lock.json')).mtimeMs;
    assert.equal(await alignLockfileTime(s.copy, s.deps, s.key), false);
    assert.equal(statSync(path.join(s.copy, 'package-lock.json')).mtimeMs, before);
  });

  it('does not follow a lockfile that is a symlink', async () => {
    const s = setup('x', '{"lockfileVersion":3}\n');
    const target = path.join(path.dirname(s.copy), 'elsewhere.json');
    writeFileSync(target, '{"lockfileVersion":3}\n');
    rmSync(path.join(s.copy, 'package-lock.json'));
    symlinkSync(target, path.join(s.copy, 'package-lock.json'));
    const before = statSync(target).mtimeMs;
    assert.equal(await alignLockfileTime(s.copy, s.deps, s.key), false);
    assert.equal(statSync(target).mtimeMs, before);
  });
});
