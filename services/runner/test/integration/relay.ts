// The test's stand-in for n8n: a container on the loop network that passes
// the test's requests to the runner unchanged, since the runner publishes
// no port. Headers and bodies are passed on and never logged.
//
// It also stands in for the control service, which the runner asks before
// every run what the ledger holds under the run's reservation_ref. The ref
// says what the answer is: held-<nano>-<anything> is held for the provider
// the test maps the fake model's host to, with that many nano-dollars,
// other-<anything> is held for another provider, settled-<anything> is
// settled, and every other ref is unknown to the ledger. Every reservation
// it holds was made with the kind run, as a run's own.

import http from 'node:http';

const TARGET = new URL(process.env['TARGET'] ?? 'http://runner:8090');
const PROVIDER = process.env['PROVIDER'] ?? 'lab';
const LEDGER = '/ledger/reservations/';

function ledger(ref: string): { status: number; body: Record<string, unknown> } {
  const held = /^held-([1-9][0-9]*)-/.exec(ref);
  if (held !== null) return { status: 200, body: { ref, provider: PROVIDER, state: 'reserved', kind: 'run', reserved_nano: held[1], since: new Date().toISOString() } };
  if (ref.startsWith('other-')) return { status: 200, body: { ref, provider: `${PROVIDER}-other`, state: 'reserved', kind: 'run', reserved_nano: '5000000000', since: new Date().toISOString() } };
  if (ref.startsWith('settled-')) return { status: 200, body: { ref, provider: PROVIDER, state: 'settled', kind: 'run', spent_usd: 1 } };
  return { status: 404, body: { error: 'nothing is recorded under this ref', code: 'unknown_ref' } };
}

http
  .createServer((req, res) => {
    if (req.method === 'GET' && (req.url ?? '').startsWith(LEDGER)) {
      const answer = ledger((req.url ?? '').slice(LEDGER.length));
      res.writeHead(answer.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(answer.body));
      return;
    }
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
