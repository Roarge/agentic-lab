// The test's stand-in for n8n: a container on the loop network that passes
// the test's requests to the runner unchanged, since the runner publishes
// no port. Headers and bodies are passed on and never logged.

import http from 'node:http';

const TARGET = new URL(process.env['TARGET'] ?? 'http://runner:8090');

http
  .createServer((req, res) => {
    const up = http.request(
      { host: TARGET.hostname, port: Number(TARGET.port), method: req.method, path: req.url, headers: req.headers },
      (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      },
    );
    up.on('error', (err: NodeJS.ErrnoException) => {
      process.stdout.write(`${JSON.stringify({ event: 'upstream_error', code: err.code ?? 'unknown' })}\n`);
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.on('error', (err: NodeJS.ErrnoException) => {
      process.stdout.write(`${JSON.stringify({ event: 'client_error', code: err.code ?? 'unknown' })}\n`);
    });
    res.on('error', () => undefined);
    req.pipe(up);
  })
  .listen(8080, '0.0.0.0', () => {
    process.stdout.write('{"event":"listening"}\n');
  });
process.once('SIGTERM', () => process.exit(0));
