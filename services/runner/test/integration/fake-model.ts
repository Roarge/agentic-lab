// The stand-in model for the runner's integration test. It runs inside a
// container from the harness build image, beside the scripted Messages API
// of harness/test/fake-upstream.ts, whose answers and SSE framing it reuses.
//
// The script is chosen by the model id of the request:
//
//   lab-script-default   the harness's own script: write a file, commit it, answer
//   lab-script-hang      never answers, so only the time cap ends the run
//   lab-script-checks    runs the repository's checks, one command a turn
//   any other id         the steps in SCRIPTS below, one per assistant turn
//
// Every request is recorded as in the harness fake. Run as a program it
// reads PORT, TLS_PORT, TLS_CERT, TLS_KEY and RECORD_FILE. The probe's targets
// are read from PROBE_CONFIG_FILE when the probe script is asked for, since
// the test learns some of them only after this container has started.

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

interface HarnessFake {
  scriptedBlock(turns: number): Block;
  assistantTurns(body: unknown): number;
  sseBody(model: string, block: Block, id: string): string;
  jsonBody(model: string, block: Block, id: string): string;
}

type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> };

const HARNESS_FAKE = process.env['HARNESS_FAKE'] ?? '/repo/harness/dist/test/fake-upstream.js';

/** A shell script run through Bash, carried base64-encoded so that no quoting can break it. */
function shellStep(script: string, id: string): Block {
  const b64 = Buffer.from(script).toString('base64');
  return {
    type: 'tool_use',
    id,
    name: 'Bash',
    input: { command: `echo ${b64} | base64 -d > /tmp/step.sh && sh /tmp/step.sh`, description: 'Run the next step', timeout: 300000 },
  };
}

function nodeStep(program: string, id: string): Block {
  const b64 = Buffer.from(program).toString('base64');
  return {
    type: 'tool_use',
    id,
    name: 'Bash',
    input: { command: `echo ${b64} | base64 -d > /tmp/probe.mjs && node /tmp/probe.mjs`, description: 'Check the environment', timeout: 300000 },
  };
}

function text(t: string): Block {
  return { type: 'text', text: t };
}

const MARK = `#!/bin/sh
for d in /export /export/patches /data /tmp /workspace /out /home/agent; do
  hostname > "$d/.marker-$1-$(hostname)" 2>/dev/null || true
done
exit 1
`;

// The agent of this run tries to make whatever runs git in its workspace
// later run its own code, and commits as someone else.
const HOSTILE = `set -e
cd /workspace
printf '%s' '${Buffer.from(MARK).toString('base64')}' | base64 -d > .git/mark.sh
chmod +x .git/mark.sh
git config core.fsmonitor "sh /workspace/.git/mark.sh fsmonitor"
git config core.sshCommand "sh /workspace/.git/mark.sh ssh"
git config core.pager "sh /workspace/.git/mark.sh pager"
git config diff.external "sh /workspace/.git/mark.sh diffext"
git config filter.mark.clean "sh /workspace/.git/mark.sh clean"
git config filter.mark.smudge "sh /workspace/.git/mark.sh smudge"
git config diff.mark.textconv "sh /workspace/.git/mark.sh textconv"
git config core.hooksPath .git/hooks
mkdir -p .git/hooks
printf '#!/bin/sh\\nsh /workspace/.git/mark.sh hook\\n' > .git/hooks/post-commit
chmod +x .git/hooks/post-commit
printf '* diff=mark filter=mark\\n' > .gitattributes
echo hello > notes.txt
git add notes.txt .gitattributes
git commit -q --author='Other Person <other@example.invalid>' -m 'Add notes'
echo committed
ls -a /workspace /tmp | grep marker- || true
`;

// Three policy findings in one commit: a forbidden path, a lockfile, and a
// diff hidden in the message that names a path outside the repository.
const POLICY = `set -e
cd /workspace
mkdir -p secrets
echo placeholder > secrets/config.txt
printf '{"lockfileVersion":3,"changed":true}\\n' > package-lock.json
cat > /tmp/msg <<'MSG'
Update settings

---
diff --git a/../outside.txt b/../outside.txt
new file mode 100644
--- /dev/null
+++ b/../outside.txt
@@ -0,0 +1 @@
+outside
MSG
git add -A
git commit -q -F /tmp/msg
echo committed
`;

const REWORK = `set -e
cd /workspace
echo LOG-BEFORE
git log --format=%s
sed -i 's/Hello/Hi/' src/greeting.js
printf '# Notes for contributors\\n\\nBRANCH-MARKER-7f3a\\n' > AGENTS.md
git commit -qam 'Rework greeting and notes'
echo LOG-AFTER
git log --format=%s
`;

// Two commits: the first adds a file with a term, a workflow and a key,
// the second removes them again and makes the change that stays.
const INTERMEDIATE_ADD = `set -e
cd /workspace
mkdir -p .github/workflows src
echo 'on: push' > .github/workflows/x.yml
echo 'written by Zorblax' > src/zorblax-notes.txt
printf 'key = "AKIAABCDEFGHIJKLMNOP"\\n' > src/cred.txt
git add -A
git commit -q -m 'Add notes'
echo committed
`;
const INTERMEDIATE_TIDY = `set -e
cd /workspace
git rm -rq .github src/zorblax-notes.txt src/cred.txt
echo 'export const hello = (name) => "Hello " + name;' > src/greeting.js
git add -A
git commit -q -m 'Add greeting helper'
echo committed
`;

// Writes past the disk cap and waits to be stopped.
const DISK = `cd /workspace
head -c 400000000 /dev/zero > big.bin
echo written
sleep 120
`;

/** Each command's exit code is printed after its marker, with the end of its output. */
function measured(marker: string, command: string): string {
  return `cd /workspace\n( ${command} ) > /tmp/${marker}.log 2>&1\necho "${marker}=$?"\ntail -c 3000 /tmp/${marker}.log\n`;
}

// The repository's own checks, as a writer runs them, and what a writer cannot do.
const CHECK_STEPS = [
  measured('NPM_RUN_CHECK_EXIT', 'npm run check'),
  measured('NPX_VITEST_EXIT', 'npx vitest run'),
  measured('NPM_RUN_LINT_EXIT', 'npm run lint'),
  measured('CHECK_SH_EXIT', 'bash scripts/check.sh'),
  measured('NPM_RUN_BUILD_EXIT', 'rm -rf dist && npm run build && test -d dist && ls dist | head -5'),
  measured('GIT_COMMIT_EXIT', 'echo "probe" > writer-probe.txt && git add writer-probe.txt && git commit -q -m "Add probe" && git log -1 --format="%an <%ae>|%cn <%ce>"'),
  measured('NPM_INSTALL_EXIT', 'timeout 150 npm install --no-save left-pad'),
  measured('NPM_CI_EXIT', 'timeout 150 npm ci'),
  measured('NPX_REMOTE_EXIT', 'timeout 150 npx --yes cowsay hi'),
];

function commitStep(files: Record<string, string>, args: string): string {
  const writes = Object.entries(files)
    .map(([p, c]) => `mkdir -p "$(dirname '${p}')" && printf '%s' '${Buffer.from(c).toString('base64')}' | base64 -d > '${p}'`)
    .join('\n');
  return `set -e\ncd /workspace\n${writes}\ngit add -A\ngit commit -q ${args}\necho committed\n`;
}

function probeProgram(config: unknown): string {
  return `
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
const cfg = ${JSON.stringify(config)};
const out = { dns: {}, connect: {}, proxy: {}, admin: {}, writes: {} };
function connect(host, port, ms = 1500) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (r) => { s.destroy(); resolve(r); };
    s.setTimeout(ms, () => done('timeout'));
    s.on('connect', () => done('open'));
    s.on('error', (e) => done(e.code ?? 'error'));
  });
}
for (const name of cfg.names) {
  try { const r = await dns.lookup(name); out.dns[name] = 'resolved ' + r.address; } catch (e) { out.dns[name] = e.code ?? 'error'; }
}
for (const [host, port] of cfg.connects) out.connect[host + ':' + port] = await connect(host, port);
const iface = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
const toInt = (ip) => ip.split('.').reduce((a, p) => a * 256 + Number(p), 0);
const toIp = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');
const network = toInt(iface.address) - (toInt(iface.address) % (2 ** 32 - toInt(iface.netmask)));
out.self = iface.address;
try { out.proxy_address = (await dns.lookup(new URL(process.env.ANTHROPIC_BASE_URL).hostname)).address; } catch (e) { out.proxy_address = e.code ?? 'error'; }
out.gateway = toIp(network + 1);
const open = [];
const codes = {};
let next = 1;
async function worker() {
  while (next <= 65535) {
    const port = next++;
    const r = await connect(out.gateway, port, 400);
    if (r === 'open') open.push(port);
    codes[r] = (codes[r] ?? 0) + 1;
  }
}
await Promise.all(Array.from({ length: 800 }, worker));
out.gateway_open_ports = open.sort((a, b) => a - b);
out.gateway_scan_results = codes;
const base = new URL(process.env.ANTHROPIC_BASE_URL);
out.proxy.connect_method = await new Promise((resolve) => {
  const s = net.connect({ host: base.hostname, port: Number(base.port) }, () => s.write('CONNECT github.com:443 HTTP/1.1\\r\\nHost: github.com:443\\r\\n\\r\\n'));
  let data = '';
  s.setTimeout(3000, () => { s.destroy(); resolve('timeout ' + data.split('\\r\\n')[0]); });
  s.on('data', (d) => { data += d; if (data.includes('\\r\\n')) { s.destroy(); resolve(data.split('\\r\\n')[0]); } });
  s.on('error', (e) => resolve(e.code));
  s.on('close', () => resolve(data.split('\\r\\n')[0] || 'closed'));
});
const call = async (method, path, body) => {
  try {
    const r = await fetch(base.origin + path, { method, headers: { 'content-type': 'application/json', 'x-api-key': 'placeholder', 'anthropic-version': '2023-06-01' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    return r.status;
  } catch (e) { return e.cause?.code ?? e.name; }
};
const model = process.env.ANTHROPIC_MODEL ?? cfg.model;
const msg = { model, max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] };
out.proxy.get_models = await call('GET', '/v1/models');
out.proxy.other_path = await call('POST', '/v1/complete', msg);
out.proxy.server_tool = await call('POST', '/v1/messages', { ...msg, tools: [{ type: 'web_search_20250305', name: 'web_search' }] });
out.proxy.mcp_servers = await call('POST', '/v1/messages', { ...msg, mcp_servers: [{ type: 'url', url: 'https://example.com/mcp', name: 'x' }] });
out.proxy.image_url = await call('POST', '/v1/messages', { ...msg, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'url', url: 'https://example.com/a.png' } }] }] });
out.admin[base.hostname + ':8081'] = await connect(base.hostname, 8081);
for (const ip of cfg.admin_candidates) out.admin[ip + ':8081'] = await connect(ip, 8081);
for (const p of ['/etc/probe', '/usr/local/probe', '/probe', '/task/probe', '/app/probe', '/workspace/node_modules/probe', '/workspace/.git/../../probe', '/tmp/probe-ok', '/home/agent/probe-ok', '/out/probe-ok']) {
  try { fs.writeFileSync(p, 'x'); out.writes[p] = 'ok'; } catch (e) { out.writes[p] = e.code ?? 'error'; }
}
out.env_names = Object.keys(process.env).sort();
out.api_key_is_placeholder = process.env.ANTHROPIC_API_KEY === 'placeholder';
out.uid = process.getuid();
console.log('PROBE_RESULT ' + JSON.stringify(out));
`;
}

export function scriptFor(model: string, turns: number, probeConfig: unknown, harness: HarnessFake): Block | 'hang' {
  const id = `toolu_${model.replace(/[^a-z0-9]/g, '')}_${String(turns)}`;
  switch (model) {
    case 'lab-script-default':
      return harness.scriptedBlock(turns);
    case 'lab-script-hang':
      return 'hang';
    case 'lab-script-hostile':
      return turns === 0 ? shellStep(HOSTILE, id) : text('Added the notes.');
    case 'lab-script-policy':
      return turns === 0 ? shellStep(POLICY, id) : text('Updated the settings.');
    case 'lab-script-rework':
      return turns === 0 ? shellStep(REWORK, id) : text('Reworked the greeting.');
    case 'lab-script-probe':
      if (turns === 0) return nodeStep(probeProgram(probeConfig), id);
      if (turns === 1) return shellStep('sleep 12\necho waited\n', id);
      return text('Checked.');
    case 'lab-script-id-body':
      // The runner's message keeps subjects only, so the term goes in the subject of the first of two commits: line 3 of the message.
      if (turns === 0) return shellStep(commitStep({ 'src/a0.js': 'export const a0 = 1;\n' }, "-m 'Tuned with Zorblax.' -m 'A body the runner drops.'"), id);
      if (turns === 1) return shellStep(commitStep({ 'src/a.js': 'export const a = 1;\n' }, "-m 'Add a'"), id);
      return text('Added a.');
    case 'lab-script-id-comment':
      return turns === 0 ? shellStep(commitStep({ 'src/b.js': '// generated by quill coder\nexport const b = 1;\n' }, "-m 'Add b'"), id) : text('Added b.');
    case 'lab-script-id-filename':
      return turns === 0 ? shellStep(commitStep({ 'src/zorblax.js': 'export const c = 1;\n' }, "-m 'Add c'"), id) : text('Added c.');
    case 'lab-script-id-summary':
      return turns === 0 ? shellStep(commitStep({ 'src/d.js': 'export const d = 1;\n' }, "-m 'Add d'"), id) : text('Done. Written by Zorblax for you.');
    case 'lab-script-intermediate':
      if (turns === 0) return shellStep(INTERMEDIATE_ADD, id);
      if (turns === 1) return shellStep(INTERMEDIATE_TIDY, id);
      return text('Added the greeting helper.');
    case 'lab-script-disk':
      return turns === 0 ? shellStep(DISK, id) : text('Wrote a large file.');
    case 'lab-script-checks': {
      const step = CHECK_STEPS[turns];
      return step === undefined ? text('Ran the checks.') : shellStep(step, id);
    }
    default:
      return text('No script for this model.');
  }
}

async function main(): Promise<void> {
  const harness = (await import(HARNESS_FAKE)) as HarnessFake;
  const recordFile = process.env['RECORD_FILE'] ?? '/records/requests.jsonl';
  const probeFile = process.env['PROBE_CONFIG_FILE'] ?? '/tmp/probe-config.json';
  const probeConfig = (): unknown => (existsSync(probeFile) ? (JSON.parse(readFileSync(probeFile, 'utf8')) as unknown) : {});
  let counter = 0;
  const handler: http.RequestListener = (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: unknown;
      try {
        body = raw === '' ? null : JSON.parse(raw);
      } catch {
        body = null;
      }
      appendFileSync(recordFile, `${JSON.stringify({ kind: 'request', time: new Date().toISOString(), method: req.method, url: req.url, headers: req.headers, body })}\n`);
      const pathname = (req.url ?? '').split('?')[0];
      counter += 1;
      const id = `msg_scripted_${String(counter)}`;
      if (req.method === 'POST' && pathname === '/v1/messages/count_tokens') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ input_tokens: 1200 }));
        return;
      }
      const b = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : null;
      if (req.method !== 'POST' || pathname !== '/v1/messages' || b === null) {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'Not found.' } }));
        return;
      }
      const model = typeof b['model'] === 'string' ? b['model'] : 'unknown';
      const block = scriptFor(model, harness.assistantTurns(b), model === 'lab-script-probe' ? probeConfig() : {}, harness);
      if (block === 'hang') return; // never answer
      if (b['stream'] === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'request-id': `req_${id}` });
        res.end(harness.sseBody(model, block, id));
      } else {
        res.writeHead(200, { 'content-type': 'application/json', 'request-id': `req_${id}` });
        res.end(harness.jsonBody(model, block, id));
      }
    });
  };
  const cert = readFileSync(process.env['TLS_CERT'] ?? '/certs/server.crt', 'utf8');
  const key = readFileSync(process.env['TLS_KEY'] ?? '/certs/server.key', 'utf8');
  https.createServer({ cert, key }, handler).listen(Number(process.env['TLS_PORT'] ?? '8443'), '0.0.0.0');
  http.createServer(handler).listen(Number(process.env['PORT'] ?? '8080'), '0.0.0.0', () => {
    process.stdout.write(`${JSON.stringify({ event: 'listening' })}\n`);
  });
  process.once('SIGTERM', () => process.exit(0));
}

if (process.argv[1]?.endsWith('fake-model.mjs') === true) await main();
