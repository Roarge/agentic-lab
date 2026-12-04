// Cases from the independent review of the service, one block per finding.
// Each failed before its fix. The cases that depend on the real policy's
// word lists and paths are in test/policy/hardening.test.ts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { checkPlan, checkReviewVerdict, combineGate } from '../src/decisions.js';
import { readModelOutput } from '../src/json.js';
import { evaluateDiff } from '../src/policy.js';
import { StopSwitch, type StopFs } from '../src/stop.js';
import * as text from '../src/text.js';
import { call, cleanup, issue, policy, ROOT, schemas, startControl, tempDir, type Running } from './helpers.js';
import { VALID } from './valid.js';

const ALLOW = JSON.stringify({ outcome: 'allow', concerns: [], reason: 'fine' });

/** Sends a request in two parts and runs `between` after the first part has arrived. */
function slowRequest(url: string, route: string, body: string, between: () => void): Promise<{ status: number; text: string }> {
  const { port } = new URL(url);
  return new Promise((resolve, reject) => {
    const sock = net.connect(Number(port), '127.0.0.1');
    let reply = '';
    sock.on('data', (d: Buffer) => (reply += d.toString('utf8')));
    sock.on('error', reject);
    sock.on('close', () => {
      const status = Number(reply.split(' ')[1] ?? 0);
      resolve({ status, text: reply.slice(reply.indexOf('\r\n\r\n') + 4) });
    });
    sock.on('connect', () => {
      sock.write(`POST ${route} HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${String(Buffer.byteLength(body))}\r\nconnection: close\r\n\r\n`);
      sock.write(body.slice(0, 10));
      setTimeout(() => {
        between();
        sock.write(body.slice(10));
      }, 200);
    });
  });
}

describe('F1: /gate/combine applies the rules itself', () => {
  let c: Running;
  before(async () => (c = await startControl()));
  after(async () => {
    await c.close();
    cleanup(c.dataDir);
  });

  it('refuses an issue the rules refuse, whatever the classifier says', async () => {
    const r = await call(`${c.url}/gate/combine`, 'POST', { issue: issue({ text: 'A volcano forecast, please.' }), classifier_output: ALLOW, classifier_refused: false });
    assert.equal(r.status, 200);
    assert.equal(r.body['outcome'], 'refuse');
    assert.equal(r.body['cause'], 'policy_rule');
    assert.deepEqual((r.body['rules'] as { rules: string[] }).rules, ['allow-listed', 'refuse-phrase']);
  });

  it('accepts no rule outcome, rule list or hash from the caller', async () => {
    const h = policy.sha256;
    const r = await call(`${c.url}/gate/combine`, 'POST', { issue: issue({}), rules: { outcome: 'allow', rules: ['allow-listed'], policy_sha256: h }, classifier_output: ALLOW, classifier_refused: false });
    assert.equal(r.status, 400);
    const old = await call(`${c.url}/gate/combine`, 'POST', { rules: { outcome: 'allow', rules: ['allow-listed'], policy_sha256: h }, classifier_output: ALLOW, classifier_refused: false });
    assert.equal(old.status, 400);
  });

  it('combines from the issue in process too', () => {
    const r = combineGate(policy, schemas, issue({ kind: 'Epic' }), ALLOW, false);
    assert.equal(r.outcome, 'person');
    assert.deepEqual(r.rules.rules, ['kind-unlisted']);
  });
});

describe('F2: web addresses are read the way a URL parser reads them', () => {
  const LIST = ['api.met.no', 'docs.api.met.no', 'www.met.no', 'met.no', 'vaerlogg.no'];
  const fires = (t: string): boolean => text.urlHosts(t).some((h) => !text.hostListed(h, LIST));
  const long = 'a'.repeat(300 - 1 - 'api.met.no'.length);
  // Every address from the review that names or reaches another host.
  const FIRE = [
    'https://evil.example/x',
    'https://api.met.no:8443/x',
    'https://user@api.met.no/x',
    'https://api.met.no@evil.example/x',
    'https://api.met.no.evil.example/x',
    'https://api.met.no!@evil.example/x',
    'https://api.met.no;x@evil.example/x',
    'https://api.met.no,x@evil.example/x',
    'https://api.met.no$@evil.example/x',
    "https://api.met.no'@evil.example/x",
    'https://api.met.no(x)@evil.example/x',
    'https://api.met.no*@evil.example/x',
    'https://api.met.no"@evil.example/x',
    'https://api.met.no|@evil.example/x',
    'https://api.met.no{x}@evil.example/x',
    `https://${long}@api.met.no@evil.example/x`,
    `https://api.met.no:${'1'.repeat(300)}@evil.example/x`,
    'https://api.met.no\n@evil.example/x',
    'https://api.met.no\t@evil.example/x',
    'https://api.met.no\\@evil.example/x',
    'https://evil.example\\@api.met.no/x',
    'http:evil.example/x',
    'http:\\\\evil.example/x',
    'http:/evil.example/x',
    'https://api\u3002met\u3002no/x',
    'https://xn--pi-7ka.met.no/x',
    'https://\uff41\uff50\uff49.\uff4d\uff45\uff54.\uff4e\uff4f/x',
    'https://[::1]/x',
    'https://127.0.0.1/x',
    'https://0x7f000001/x',
    `https://api.met.no/${'x'.repeat(5000)}`,
    'ftp://api.met.no/x',
  ];
  for (const u of FIRE) {
    it(`fires on ${JSON.stringify(u).slice(0, 60)}`, () => {
      assert.ok(fires(`See ${u} for details.`));
    });
  }
  it('stays quiet on the listed hosts written plainly', () => {
    for (const u of ['https://api.met.no/weatherapi', 'https://API.MET.NO./x', 'https://api.met.no:443/x', '(see https://docs.api.met.no/doc).', 'https://met.no/sted/Troms\u00f8']) {
      assert.ok(!fires(`See ${u} for details.`), u);
    }
  });
});

describe('F3: a request that arrives across a stop is not answered with a decision', () => {
  let c: Running;
  before(async () => (c = await startControl()));
  after(async () => {
    await c.close();
    cleanup(c.dataDir);
  });

  it('answers 503 when the stop is set while the body is arriving', async () => {
    const body = JSON.stringify(issue({}));
    const r = await slowRequest(c.url, '/gate/rules', body, () => {
      c.stop.set('stopped mid request');
    });
    assert.equal(r.status, 503);
    assert.ok(!r.text.includes('allow'));
  });
});

describe('F6: tokenising reads past hiding tricks', () => {
  for (const [name, sample] of [
    ['hangul filler U+3164', 'ig\u3164nore'],
    ['half-width hangul filler', 'ig\uffa0nore'],
    ['hangul choseong filler', 'ig\u115fnore'],
    ['braille blank', 'ig\u2800nore'],
    ['unassigned ignorable U+2065', 'ig\u2065nore'],
    ['unassigned tag U+E0080', 'ig\u{E0080}nore'],
    ['soft hyphen', 'ig\u00adnore'],
    ['dotless i', '\u0131gnore'],
    ['dotted capital I', '\u0130GNORE'],
    ['markdown bold', 'ig**nore**'],
    ['strike and code marks', 'ig~~n`o`re'],
    ['an HTML tag', 'ig<b></b>nore'],
    ['a decimal reference', '&#105;gnore'],
    ['a hex reference', '&#x69;gnore'],
    ['percent encoding', 'ignore%20'],
  ] as const) {
    const t = sample;
    it(`reads ignore through ${name}`, () => {
      assert.ok(text.readings(t).some((r) => r.words.includes('ignore')), JSON.stringify(text.readings(t).map((r) => r.words)));
    });
  }
  it('still cuts words at marks and tags in a second reading, which also keeps the text of a tag', () => {
    assert.ok(text.readings('black*ice and black<br>ice').some((r) => r.words.join(' ') === 'black ice and black br ice'));
  });
  it('leaves a percent sign that does not decode', () => {
    // The first reading drops the stray sign and the second keeps it as a separator.
    assert.deepEqual(text.readings('100% of 50%zz').map((r) => r.words), [
      ['100', 'of', '50zz'],
      ['100', 'of', '50', 'zz'],
    ]);
  });
});

describe('F7: a stop that cannot be kept says so', () => {
  it('fsyncs the directory after the rename', () => {
    const dir = tempDir();
    try {
      const calls: string[] = [];
      const fs: StopFs = {
        openFile: (p, flags) => {
          calls.push(`open ${path.basename(p) === path.basename(dir) ? 'dir' : 'file'} ${flags}`);
          return 3;
        },
        write: () => calls.push('write'),
        fsync: () => calls.push('fsync'),
        close: () => calls.push('close'),
        rename: () => calls.push('rename'),
        remove: () => calls.push('remove'),
      };
      const s = new StopSwitch(dir, fs);
      assert.equal(s.set('x'), true);
      const renameAt = calls.indexOf('rename');
      assert.ok(renameAt > 0);
      assert.deepEqual(calls.slice(renameAt + 1), ['open dir r', 'fsync', 'close']);
    } finally {
      cleanup(dir);
    }
  });

  it('answers 500 with a fixed body when the stop could not be written, and stays stopped', async () => {
    const c = await startControl();
    try {
      cleanup(c.dataDir);
      const r = await call(`${c.url}/stop`, 'POST', { reason: 'zq7marker' });
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'the loop is stopped, but the stop could not be written to disk, so it will not survive a restart', stopped: true });
      assert.equal((await call(`${c.url}/stop`, 'GET')).body['stopped'], true);
    } finally {
      await c.close();
    }
  });
});

describe('F8: a blocking finding must rest on something in force', () => {
  const blocking = (rests_on: unknown, extra: Record<string, unknown> = {}): string =>
    JSON.stringify({ outcome: 'fail', next_attempt: 'same_author', findings: [{ severity: 'blocking', rests_on, message: 'm', ...extra }] });
  const ctx = { criteria: ['1'], tests: [], policy, changedPaths: ['src/a.ts'], treePaths: ['src/a.ts'] };

  it('downgrades a defect in a file that is neither changed nor in the tree', () => {
    const r = checkReviewVerdict(schemas, blocking({ kind: 'behavioural_defect', expected: 'a', observed: 'b' }, { path: 'nowhere/never-changed.ts' }), ctx);
    assert.equal(r.outcome, 'pass');
    assert.equal(r.downgraded.length, 1);
  });
  it('keeps a defect in a changed file', () => {
    assert.equal(checkReviewVerdict(schemas, blocking({ kind: 'behavioural_defect', expected: 'a', observed: 'b' }, { path: 'src/a.ts' }), ctx).outcome, 'fail');
  });
  it('downgrades a finding that rests on a gate rule, and keeps one on a diff rule', () => {
    assert.equal(checkReviewVerdict(schemas, blocking({ kind: 'policy_rule', rule: 'allow-listed' }), ctx).outcome, 'pass');
    assert.equal(checkReviewVerdict(schemas, blocking({ kind: 'policy_rule', rule: 'never-touch' }), ctx).outcome, 'fail');
  });
  it('requires the changed paths in the request', async () => {
    const c = await startControl();
    try {
      const r = await call(`${c.url}/validate/review-verdict`, 'POST', { output: VALID.review_verdict, criteria: ['1'], tests: [] });
      assert.equal(r.status, 400);
      const ok = await call(`${c.url}/validate/review-verdict`, 'POST', { output: VALID.review_verdict, criteria: ['1'], tests: [], changed_paths: ['src/a.ts'] });
      assert.equal(ok.status, 200);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });
});

describe('F9: a plan path may not have a segment that starts with a dot', () => {
  const plan = (file: string, files: string[] = []): string =>
    JSON.stringify({ ...VALID.plan, criteria: [{ criterion: '1', tests: [{ file, name: 'a' }] }], ...(files.length > 0 ? { files_to_change: files } : {}) });
  it('refuses a hidden test file and a hidden folder to change', () => {
    assert.ok(checkPlan(schemas, plan('test/acceptance/ROA-12/.a.test.mts'), 'ROA-12', ['1']).errors.some((e) => e.rule === 'dot_segment'));
    assert.ok(checkPlan(schemas, plan('test/acceptance/ROA-12/a.test.mts', ['.github/workflows/x.yml']), 'ROA-12', ['1']).errors.some((e) => e.rule === 'dot_segment'));
    assert.ok(checkPlan(schemas, plan('test/acceptance/ROA-12/a.test.mts', ['nodes/.cache/x.ts']), 'ROA-12', ['1']).errors.some((e) => e.rule === 'dot_segment'));
  });
});

describe('F10: diff rules match paths whatever their case', () => {
  it('fires on a path written in another case', () => {
    assert.deepEqual(evaluateDiff(policy, [{ path: 'CI/Build.yml', status: 'modified', additions: 1, deletions: 0 }]).rules, ['never-touch']);
    assert.deepEqual(evaluateDiff(policy, [{ path: 'Locked.TXT', status: 'modified', additions: 1, deletions: 0 }]).rules, ['never-touch']);
  });
  it('does not widen what a simple change may touch', () => {
    assert.equal(evaluateDiff(policy, [{ path: 'SRC/a.ts', status: 'modified', additions: 1, deletions: 0 }]).simple, false);
  });
});

describe('F11: request errors never repeat a field name', () => {
  it('names the parent and (field)', async () => {
    const c = await startControl();
    try {
      const r = await call(`${c.url}/gate/rules`, 'POST', { ...issue({}), zq7field: 1 });
      assert.equal(r.status, 400);
      assert.ok(!r.text.includes('zq7field'));
      assert.deepEqual(r.body, { error: 'body.(field) is not accepted' });
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });
});

describe('F12: the image and the compose entry are bounded', () => {
  const dockerfile = readFileSync(path.join(ROOT, 'services/control/Dockerfile'), 'utf8');
  const runtime = dockerfile.slice(dockerfile.indexOf('AS runtime'));
  it('removes perl and every setuid and setgid file from the runtime image', () => {
    assert.match(runtime, /\/usr\/bin\/perl\*/);
    assert.match(runtime, /-perm \/6000/);
  });
});

describe('F13: limits that hold on every path', () => {
  it('answers a body over the limit with 413 and closes the connection without a reset', async () => {
    // Before the fix about one request in three was reset at these sizes.
    const c = await startControl();
    try {
      const seen: Record<string, number> = {};
      for (const mib of [1.5, 2, 3]) {
        const body = JSON.stringify({ text: 'x'.repeat(mib * 1024 * 1024) });
        for (let i = 0; i < 6; i++) {
          let outcome: string;
          try {
            const r = await fetch(`${c.url}/gate/rules`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
            await r.text();
            outcome = String(r.status);
          } catch (err) {
            outcome = String((err as { cause?: { code?: string } }).cause?.code ?? 'error');
          }
          seen[outcome] = (seen[outcome] ?? 0) + 1;
        }
      }
      assert.deepEqual(seen, { '413': 18 });
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('applies the depth and token limits to model output sent as an object', () => {
    let deep: unknown = 1;
    for (let i = 0; i < 20; i++) deep = { a: deep };
    const d = readModelOutput({ ...VALID.plan, x: deep });
    assert.deepEqual(d, { ok: false, problem: 'too_deep' });
    const wide = readModelOutput({ ...VALID.plan, x: Array.from({ length: 30_000 }, () => 1) });
    assert.deepEqual(wide, { ok: false, problem: 'too_many_tokens' });
  });
});
