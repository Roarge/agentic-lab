import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { API_VERSION } from '../src/docker.js';

/** compose.yaml at the repository root, found from this file upwards. */
function composeFile(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, 'compose.yaml');
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8');
    dir = path.dirname(dir);
  }
  throw new Error('compose.yaml not found');
}

/** The socket proxy's allow patterns, with the compose defaults filled in, anchored as the proxy anchors them. */
function patterns(): Record<'GET' | 'POST' | 'DELETE', RegExp> {
  const text = composeFile().replace(/\$\{[A-Z_]+:-([^}]*)\}/g, '$1');
  const get = (method: string): RegExp => {
    const m = new RegExp(`-allow${method}=(\\S+)`).exec(text);
    if (m?.[1] === undefined) throw new Error(`no -allow${method}`);
    return new RegExp(`^${m[1]}$`);
  };
  return { GET: get('GET'), POST: get('POST'), DELETE: get('DELETE') };
}

describe('socket proxy allow list', () => {
  const p = patterns();
  const v = `/${API_VERSION}`;

  it('lets the runner address its own containers and networks', () => {
    for (const path of [`${v}/containers/sandbox-run-r0123-agent/json`, `${v}/containers/sandbox-run-r0123-agent/logs`, `${v}/networks/sandbox-run-r0123-net`, `${v}/networks/agentic-lab_out`, `${v}/containers/json`, `${v}/_ping`]) {
      assert.ok(p.GET.test(path), path);
    }
    for (const path of [`${v}/containers/create`, `${v}/containers/sandbox-run-r0123-agent/start`, `${v}/containers/sandbox-run-r0123-agent/stop`, `${v}/containers/sandbox-run-r0123-agent/wait`, `${v}/networks/create`]) {
      assert.ok(p.POST.test(path), path);
    }
    for (const path of [`${v}/containers/sandbox-run-r0123-agent`, `${v}/networks/sandbox-run-r0123-net`]) assert.ok(p.DELETE.test(path), path);
  });

  it('refuses every other name and every id', () => {
    const others = ['agentic-lab-n8n-1', 'n8n', 'agentic-lab-socket-proxy-1', '0123456789ab', 'a'.repeat(64), 'sandbox-runner', 'xsandbox-run-r1', 'sandbox-run'];
    for (const name of others) {
      for (const route of ['json', 'logs']) assert.ok(!p.GET.test(`${v}/containers/${name}/${route}`), `GET ${name}/${route}`);
      for (const route of ['start', 'stop', 'wait', 'exec', 'kill', 'restart']) assert.ok(!p.POST.test(`${v}/containers/${name}/${route}`), `POST ${name}/${route}`);
      assert.ok(!p.DELETE.test(`${v}/containers/${name}`), `DELETE ${name}`);
      assert.ok(!p.DELETE.test(`${v}/networks/${name}`), `DELETE network ${name}`);
      assert.ok(!p.GET.test(`${v}/networks/${name}`), `GET network ${name}`);
    }
    assert.ok(!p.DELETE.test(`${v}/networks/agentic-lab_out`));
    assert.ok(!p.GET.test(`${v}/containers/sandbox-run-x/archive`));
    assert.ok(!p.GET.test(`${v}/info`));
  });
});
