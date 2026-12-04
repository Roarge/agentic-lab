import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { readRunResult, sanitiseResult } from '../src/result.js';

const dirs: string[] = [];
after(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const GOOD = {
  outcome: 'completed',
  error: null,
  sdk_version: '0.3.1',
  claude_code_version: '2.5.0',
  model: 'claude-haiku-5-5',
  model_reported: 'claude-haiku-5-5',
  turns: 12,
  cost_usd_estimate: 0.12,
  started_at: '2026-12-04T10:00:00.000Z',
  finished_at: '2026-12-04T10:05:00.000Z',
  duration_ms: 300000,
  system_prompt_sha256: 'a'.repeat(64),
  final_message: 'Done.',
  final_message_truncated: false,
};

describe('result.json', () => {
  it('keeps only the known scalar fields, and the result is marked as the agent word', () => {
    const out = sanitiseResult({ ...GOOD, usage: { input_tokens: 5 }, loaded: { skills: ['x'] }, tools: ['Bash'], extra: 'no', __proto__: { polluted: true } });
    assert.deepEqual(out, { ...GOOD, result_trusted: false });
  });

  it('drops a field of the wrong type and cuts long text', () => {
    const out = sanitiseResult({ ...GOOD, turns: '12', cost_usd_estimate: Number.NaN, model: { name: 'x' }, error: 'e'.repeat(10_000), final_message: 'é'.repeat(30_000), final_message_truncated: false }) as Record<string, unknown>;
    assert.equal('turns' in out, false);
    assert.equal('model' in out, false);
    assert.equal('cost_usd_estimate' in out, false);
    assert.ok(typeof out['error'] === 'string' && out['error'].length <= 2000);
    assert.ok(typeof out['final_message'] === 'string' && Buffer.byteLength(out['final_message']) <= 20_000);
    assert.equal(out['final_message_truncated'], true);
    assert.equal(sanitiseResult([1, 2]), null);
    assert.equal(sanitiseResult('text'), null);
  });

  it('reads a deeply nested file into something that can be saved', async () => {
    const d = mkdtempSync(path.join(tmpdir(), 'runner-result-'));
    dirs.push(d);
    const depth = 200_000;
    writeFileSync(path.join(d, 'result.json'), `{"outcome":"completed","final_message":"ok","usage":${'['.repeat(depth)}${']'.repeat(depth)}}`);
    const result = await readRunResult(path.join(d, 'result.json'));
    assert.doesNotThrow(() => JSON.stringify(result));
    assert.deepEqual(result, { outcome: 'completed', final_message: 'ok', result_trusted: false });
  });
});

describe('recording an applied run', () => {
  it('fails the run before the workspace head moves when the run cannot be saved', async () => {
    const { recordApplied } = await import('../src/runner.js');
    const start = 'a'.repeat(40);
    const head = 'b'.repeat(40);
    const ws = { id: 'w', head_sha: start, last_inspection: null } as unknown as Parameters<typeof recordApplied>[0]['ws'];
    const run = { id: 'r', applied: false, head_sha: null, branch: null, findings: [], commits: [], files: [], stats: null } as unknown as Parameters<typeof recordApplied>[0]['run'];
    const inspection = { commits: [], files: [], stats: { commits: 1, files: 1, added: 1, deleted: 0 }, findings: [] };
    const outcome = { kind: 'applied' as const, head, branch: 'run/r', agent_commits: 1, own: inspection, whole: inspection, findings: [], whole_findings: [] };
    let undone = false;
    let workspaceSaved = false;
    await assert.rejects(
      recordApplied({
        run,
        ws,
        outcome,
        findings: [],
        termsDigest: '0'.repeat(64),
        saveRun: () => Promise.reject(new RangeError('Maximum call stack size exceeded')),
        saveWorkspace: () => {
          workspaceSaved = true;
          return Promise.resolve();
        },
        undo: () => {
          undone = true;
          return Promise.resolve();
        },
        signal: new AbortController().signal,
      }),
      RangeError,
    );
    assert.equal(ws.head_sha, start);
    assert.equal(ws.last_inspection, null);
    assert.equal(workspaceSaved, false);
    assert.equal(undone, true);
    assert.equal(run.applied, false);
    assert.equal(run.head_sha, null);
  });
});

describe('stop-all while a run is applied', () => {
  it('leaves the head where it was when the stop came before the head moved', async () => {
    const { recordApplied } = await import('../src/runner.js');
    const start = 'a'.repeat(40);
    const ws = { id: 'w', head_sha: start, last_inspection: null } as unknown as Parameters<typeof recordApplied>[0]['ws'];
    const run = { id: 'r', applied: false, head_sha: null, branch: null, findings: [], commits: [], files: [], stats: null } as unknown as Parameters<typeof recordApplied>[0]['run'];
    const inspection = { commits: [], files: [], stats: { commits: 1, files: 1, added: 1, deleted: 0 }, findings: [] };
    const outcome = { kind: 'applied' as const, head: 'b'.repeat(40), branch: 'run/r', agent_commits: 1, own: inspection, whole: inspection, findings: [], whole_findings: [] };
    let undone = false;
    const stop = new AbortController();
    await assert.rejects(
      recordApplied({
        run,
        ws,
        outcome,
        findings: [],
        termsDigest: '0'.repeat(64),
        // The stop arrives while the run record is being saved.
        saveRun: () => {
          stop.abort();
          return Promise.resolve();
        },
        saveWorkspace: () => Promise.resolve(),
        undo: () => {
          undone = true;
          return Promise.resolve();
        },
        signal: stop.signal,
      }),
      /stopped/,
    );
    assert.equal(ws.head_sha, start);
    assert.equal(undone, true);
    assert.equal(run.applied, false);
  });
});
