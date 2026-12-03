import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { assistantTurns, FINAL_TEXT, startFakeUpstream } from './fake-upstream.js';

describe('fake upstream', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'harness-fake-'));
  const recordFile = path.join(dir, 'requests.jsonl');
  after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('counts assistant turns', () => {
    assert.equal(assistantTurns({ messages: [{ role: 'user' }, { role: 'assistant' }, { role: 'user' }] }), 1);
    assert.equal(assistantTurns({}), 0);
  });

  it('plays the script over SSE and records each request', async () => {
    const server = await startFakeUpstream({ port: 0, host: '127.0.0.1', recordFile });
    try {
      const url = `http://127.0.0.1:${String(server.port)}/v1/messages`;
      const turn = async (messages: unknown[]): Promise<string> => {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': 'placeholder' },
          body: JSON.stringify({ model: 'claude-opus-5-5', max_tokens: 100, stream: true, messages }),
        });
        assert.equal(res.headers.get('content-type'), 'text/event-stream');
        return res.text();
      };
      const first = await turn([{ role: 'user', content: 'go' }]);
      assert.match(first, /"name":"Write"/);
      const second = await turn([{ role: 'user', content: 'go' }, { role: 'assistant', content: [] }, { role: 'user', content: [] }]);
      assert.match(second, /"name":"Bash"/);
      const third = await turn([
        { role: 'user', content: 'go' },
        { role: 'assistant', content: [] },
        { role: 'user', content: [] },
        { role: 'assistant', content: [] },
        { role: 'user', content: [] },
      ]);
      assert.ok(third.includes(JSON.stringify(FINAL_TEXT).slice(1, -1)));
      assert.match(third, /event: message_stop/);
    } finally {
      server.close();
    }
    const records = readFileSync(recordFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { kind: string; headers?: Record<string, string> });
    const requests = records.filter((r) => r.kind === 'request');
    assert.equal(requests.length, 3);
    assert.equal(requests[0]?.headers?.['x-api-key'], 'placeholder');
    assert.ok(records.some((r) => r.kind === 'connection'));
  });
});
