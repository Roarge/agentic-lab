// A stand-in for GitHub in the runner's integration test: git's own
// http-backend behind a small HTTP server that requires the test token as
// GitHub does, as Basic credentials for x-access-token. A second token,
// also known only by its hash, is taken as valid and not allowed, and
// answered 403 as GitHub answers an app without access. It runs in a
// container from the harness image, which has git and node. The token is
// known to it only by its SHA-256, so it is in no container's environment.
// Each request is logged with its method, path and whether it was
// authorised, never with a header value.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import http from 'node:http';

const ROOT = process.env['GIT_ROOT'] ?? '/srv/git';
const LOG = process.env['LOG_FILE'] ?? '/srv/git/requests.jsonl';
const EXPECTED = process.env['TOKEN_SHA256'] ?? '';
const FORBIDDEN = process.env['FORBIDDEN_SHA256'] ?? '';

/** The SHA-256 of the x-access-token password in a Basic header, or null. */
function tokenHash(header: string | undefined): string | null {
  const m = /^Basic (\S+)$/.exec(header ?? '');
  if (m?.[1] === undefined) return null;
  const decoded = Buffer.from(m[1], 'base64').toString('utf8');
  const colon = decoded.indexOf(':');
  if (colon === -1 || decoded.slice(0, colon) !== 'x-access-token') return null;
  return createHash('sha256').update(decoded.slice(colon + 1)).digest('hex');
}

http
  .createServer((req, res) => {
    const hash = tokenHash(req.headers.authorization);
    const ok = hash !== null && hash === EXPECTED;
    const forbidden = hash !== null && FORBIDDEN !== '' && hash === FORBIDDEN;
    const url = new URL(req.url ?? '/', 'http://git');
    appendFileSync(LOG, `${JSON.stringify({ method: req.method, path: url.pathname, service: url.searchParams.get('service'), authorised: ok, forbidden })}\n`);
    if (forbidden) {
      req.resume();
      res.writeHead(403);
      res.end();
      return;
    }
    if (!ok) {
      req.resume();
      res.writeHead(401, { 'www-authenticate': 'Basic realm="test"' });
      res.end();
      return;
    }
    const child = spawn('git', ['http-backend'], {
      env: {
        PATH: process.env['PATH'] ?? '/usr/bin:/bin',
        HOME: '/tmp',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_PROJECT_ROOT: ROOT,
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: 'test',
        REMOTE_ADDR: req.socket.remoteAddress ?? '',
        REQUEST_METHOD: req.method ?? 'GET',
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
        GIT_PROTOCOL: String(req.headers['git-protocol'] ?? ''),
      },
    });
    req.pipe(child.stdin);
    let head = Buffer.alloc(0);
    let headerDone = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (headerDone) {
        res.write(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf('\r\n\r\n');
      if (end === -1) return;
      headerDone = true;
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of head.subarray(0, end).toString('latin1').split('\r\n')) {
        const i = line.indexOf(':');
        if (i === -1) continue;
        const name = line.slice(0, i).trim().toLowerCase();
        const value = line.slice(i + 1).trim();
        if (name === 'status') status = Number(value.split(' ')[0]);
        else headers[name] = value;
      }
      res.writeHead(status, headers);
      res.write(head.subarray(end + 4));
    });
    child.stdout.on('end', () => {
      if (!headerDone) res.writeHead(500);
      res.end();
    });
    child.stderr.resume();
  })
  .listen(8080, '0.0.0.0', () => {
    process.stdout.write('{"event":"listening"}\n');
  });
process.once('SIGTERM', () => process.exit(0));
