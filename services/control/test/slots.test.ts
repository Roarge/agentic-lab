// The run slots (GitHub issue 174, D-152). An execution of the loop takes a
// slot before it reserves anything, and a live execution claims its issue in
// the same step, so that executions waiting for their turn hold nothing and
// two that start together cannot take the same issue.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';

import { LEASE_MS, MAX_RUNS_AT_ONCE, parseRunsAtOnce, REAL_SLOTS_FS, RunSlots, SLOTS_FILE, type SlotsFs, type TakeRequest } from '../src/slots.js';
import { call, cleanup, startControl, tempDir } from './helpers.js';

const T0 = '2026-12-09T10:00:00.000Z';
const H1 = 'e101-20261209T100000';
const H2 = 'e102-20261209T100001';
const H3 = 'e103-20261209T100002';

function clockAt(iso: string): { now: () => Date; move(ms: number): void } {
  let t = Date.parse(iso);
  return { now: () => new Date(t), move: (ms) => (t += ms) };
}

const live = (holder: string, key: string, stage: TakeRequest['stage'] = 'write'): TakeRequest => ({ holder, issue_key: key, stage, source: 'loop' });
const replay = (holder: string, key: string): TakeRequest => ({ holder, issue_key: key, stage: 'write', source: 'replay' });

function fileOf(dir: string): unknown {
  return JSON.parse(readFileSync(path.join(dir, SLOTS_FILE), 'utf8'));
}

describe('taking a slot', () => {
  it('gives slots up to the limit and refuses the next with no_slot, writing nothing for the refusal', () => {
    const dir = tempDir();
    try {
      const clock = clockAt(T0);
      const s = new RunSlots(dir, 2, { now: clock.now });
      const one = s.take(live(H1, 'ROA-1'));
      assert.equal(one.status, 200);
      assert.deepEqual(one.body, { taken: true, duplicate: false, holder: H1, issue_key: 'ROA-1', claimed: true, slot: true, stage: 'write', source: 'loop', since: T0, expires_at: new Date(Date.parse(T0) + LEASE_MS).toISOString(), held: 1, limit: 2 });
      assert.equal(s.take(live(H2, 'ROA-2')).status, 200);
      const before = readFileSync(path.join(dir, SLOTS_FILE), 'utf8');
      const third = s.take(live(H3, 'ROA-3'));
      assert.equal(third.status, 409);
      assert.equal(third.body['code'], 'no_slot');
      assert.equal(third.body['taken'], false);
      assert.equal(third.body['held'], 2);
      assert.equal(third.body['limit'], 2);
      assert.equal(third.body['next_free_at'], new Date(Date.parse(T0) + LEASE_MS).toISOString());
      assert.equal(readFileSync(path.join(dir, SLOTS_FILE), 'utf8'), before);
    } finally {
      cleanup(dir);
    }
  });

  it('refuses a live claim of an issue another live execution holds, even with slots free', () => {
    const dir = tempDir();
    try {
      const s = new RunSlots(dir, 3, { now: clockAt(T0).now });
      assert.equal(s.take(live(H1, 'ROA-7')).status, 200);
      const second = s.take(live(H2, 'ROA-7', 'review'));
      assert.equal(second.status, 409);
      assert.equal(second.body['code'], 'issue_claimed');
      assert.equal(second.body['held'], 1);
      // A replay of the same issue claims nothing and takes a slot all the same.
      const r = s.take(replay(H3, 'ROA-7'));
      assert.equal(r.status, 200);
      assert.equal(r.body['claimed'], false);
    } finally {
      cleanup(dir);
    }
  });

  it('lets replays of one issue run side by side, and a live claim of an issue a replay runs on', () => {
    const dir = tempDir();
    try {
      const s = new RunSlots(dir, 3, { now: clockAt(T0).now });
      assert.equal(s.take(replay(H1, 'ROA-17')).status, 200);
      assert.equal(s.take(replay(H2, 'ROA-17')).status, 200);
      assert.equal(s.take(live(H3, 'ROA-17')).status, 200);
    } finally {
      cleanup(dir);
    }
  });

  it('answers a repeat by the same holder as the first take, and refuses the same holder with anything else', () => {
    const dir = tempDir();
    try {
      const clock = clockAt(T0);
      const s = new RunSlots(dir, 1, { now: clock.now });
      assert.equal(s.take(live(H1, 'ROA-1')).status, 200);
      clock.move(5000);
      const again = s.take(live(H1, 'ROA-1'));
      assert.equal(again.status, 200);
      assert.equal(again.body['duplicate'], true);
      // The lease is not lengthened by a repeat.
      assert.equal(again.body['since'], T0);
      assert.equal(again.body['held'], 1);
      for (const other of [live(H1, 'ROA-2'), live(H1, 'ROA-1', 'plan'), replay(H1, 'ROA-1')]) {
        const r = s.take(other);
        assert.equal(r.status, 409);
        assert.equal(r.body['code'], 'holder_differs');
      }
    } finally {
      cleanup(dir);
    }
  });

  it('frees a lease once it is 70 minutes old, and not a millisecond before', () => {
    const dir = tempDir();
    try {
      const clock = clockAt(T0);
      const s = new RunSlots(dir, 1, { now: clock.now });
      assert.equal(LEASE_MS, 70 * 60 * 1000);
      assert.equal(s.take(live(H1, 'ROA-1')).status, 200);
      clock.move(LEASE_MS - 1);
      assert.equal(s.take(live(H2, 'ROA-2')).body['code'], 'no_slot');
      assert.equal((s.view().body['held'] as unknown[]).length, 1);
      clock.move(1);
      assert.equal((s.view().body['held'] as unknown[]).length, 0);
      // The issue the expired lease claimed is free again as well.
      assert.equal(s.take(live(H2, 'ROA-1')).status, 200);
    } finally {
      cleanup(dir);
    }
  });
});

describe('giving a slot back', () => {
  it('frees the slot and the claim, and says when nothing was held', () => {
    const dir = tempDir();
    try {
      const s = new RunSlots(dir, 1, { now: clockAt(T0).now });
      assert.equal(s.take(live(H1, 'ROA-1')).status, 200);
      assert.deepEqual(s.release({ holder: H1 }).body, { released: true, holders: [H1], written: true });
      assert.deepEqual(s.release({ holder: H1 }).body, { released: false, holders: [], written: true });
      assert.equal(s.take(live(H2, 'ROA-1')).status, 200);
      assert.deepEqual(fileOf(dir), { leases: [{ holder: H2, issue_key: 'ROA-1', stage: 'write', source: 'loop', since: T0, expires_at: new Date(Date.parse(T0) + LEASE_MS).toISOString() }] });
    } finally {
      cleanup(dir);
    }
  });

  it('frees by the execution number, as the workflow for a failed execution knows it, and no execution whose number only starts the same', () => {
    const dir = tempDir();
    try {
      const s = new RunSlots(dir, 3, { now: clockAt(T0).now });
      assert.equal(s.take(live('e64-20261209T095900', 'ROA-1')).status, 200);
      assert.equal(s.take(live('e640-20261209T095900', 'ROA-2')).status, 200);
      const r = s.release({ execution: 'e64' });
      assert.deepEqual(r.body, { released: true, holders: ['e64-20261209T095900'], written: true });
      assert.deepEqual((s.view().body['held'] as { holder: string }[]).map((l) => l.holder), ['e640-20261209T095900']);
    } finally {
      cleanup(dir);
    }
  });
});

// A hand-back claims its issue without a slot (D-154, GitHub issue 181). Two executions that look at the open pull
// requests together could otherwise both hand the same one back, since each reads the Run log before either writes.
const handBack = (holder: string, key: string): TakeRequest => ({ holder, issue_key: key, stage: 'hand_back', source: 'loop' });
const H4 = 'e104-20261209T100003';

describe('a claim without a slot', () => {
  it('claims the issue of a hand-back while every slot is taken, and holds no slot', () => {
    const dir = tempDir();
    try {
      const s = new RunSlots(dir, 1, { now: clockAt(T0).now });
      assert.equal(s.take(live(H1, 'ROA-1')).status, 200);
      const claim = s.take(handBack(H2, 'ROA-5'));
      assert.equal(claim.status, 200);
      assert.deepEqual(claim.body, { taken: true, duplicate: false, holder: H2, issue_key: 'ROA-5', claimed: true, slot: false, stage: 'hand_back', source: 'loop', since: T0,
        expires_at: new Date(Date.parse(T0) + LEASE_MS).toISOString(), held: 1, limit: 1 });
      const read = s.view().body['held'] as { holder: string; slot: boolean }[];
      assert.deepEqual(read.map((l) => [l.holder, l.slot]), [[H1, true], [H2, false]]);
    } finally {
      cleanup(dir);
    }
  });

  it('refuses a second hand-back of the same issue, and a live take of it, until the first is given back', () => {
    const dir = tempDir();
    try {
      const s = new RunSlots(dir, 2, { now: clockAt(T0).now });
      assert.equal(s.take(handBack(H1, 'ROA-5')).status, 200);
      const again = s.take(handBack(H2, 'ROA-5'));
      assert.equal(again.status, 409);
      assert.equal(again.body['code'], 'issue_claimed');
      assert.equal(again.body['held'], 0);
      assert.equal(s.take(live(H3, 'ROA-5', 'update')).body['code'], 'issue_claimed');
      // A replay of the issue claims nothing and still runs.
      assert.equal(s.take(replay(H4, 'ROA-5')).status, 200);
      assert.equal(s.release({ holder: H1 }).body['released'], true);
      assert.equal(s.take(handBack(H2, 'ROA-5')).status, 200);
    } finally {
      cleanup(dir);
    }
  });

  it('refuses a hand-back of an issue a live execution holds with its slot', () => {
    const dir = tempDir();
    try {
      const s = new RunSlots(dir, 2, { now: clockAt(T0).now });
      assert.equal(s.take(live(H1, 'ROA-5', 'update')).status, 200);
      const r = s.take(handBack(H2, 'ROA-5'));
      assert.equal(r.status, 409);
      assert.equal(r.body['code'], 'issue_claimed');
    } finally {
      cleanup(dir);
    }
  });

  it('counts no claim without a slot against the limit, in the take and in its answer', () => {
    const dir = tempDir();
    try {
      const s = new RunSlots(dir, 1, { now: clockAt(T0).now });
      assert.equal(s.take(handBack(H1, 'ROA-5')).status, 200);
      const taken = s.take(live(H2, 'ROA-6'));
      assert.equal(taken.status, 200);
      assert.equal(taken.body['held'], 1);
      const full = s.take(live(H3, 'ROA-7'));
      assert.equal(full.body['code'], 'no_slot');
      assert.equal(full.body['held'], 1);
    } finally {
      cleanup(dir);
    }
  });

  it('lets one execution claim a hand-back and, once it has given it back, take a slot under the same holder', () => {
    const dir = tempDir();
    try {
      const s = new RunSlots(dir, 1, { now: clockAt(T0).now });
      assert.equal(s.take(handBack(H1, 'ROA-5')).status, 200);
      assert.equal(s.take(live(H1, 'ROA-5', 'update')).body['code'], 'holder_differs');
      assert.equal(s.release({ holder: H1 }).body['released'], true);
      assert.equal(s.take(live(H1, 'ROA-5', 'update')).status, 200);
    } finally {
      cleanup(dir);
    }
  });

  it('holds at most 16 claims without a slot, beside 16 slots, and reads them all back after a restart', () => {
    const dir = tempDir();
    try {
      const clock = clockAt(T0);
      const s = new RunSlots(dir, MAX_RUNS_AT_ONCE, { now: clock.now });
      for (let i = 0; i < MAX_RUNS_AT_ONCE; i += 1) {
        assert.equal(s.take(live(`e${String(300 + i)}-20261209T100000`, `ROA-${String(100 + i)}`)).status, 200);
        assert.equal(s.take(handBack(`e${String(400 + i)}-20261209T100000`, `ROA-${String(200 + i)}`)).status, 200);
      }
      const more = s.take(handBack('e500-20261209T100000', 'ROA-300'));
      assert.equal(more.status, 409);
      assert.equal(more.body['code'], 'no_claim');
      assert.equal(more.body['taken'], false);
      const again = new RunSlots(dir, MAX_RUNS_AT_ONCE, { now: clock.now });
      assert.equal(again.state, 'ok');
      assert.equal((again.view().body['held'] as unknown[]).length, 2 * MAX_RUNS_AT_ONCE);
    } finally {
      cleanup(dir);
    }
  });

  it('frees a claim without a slot by the execution number, as the workflow for a failed execution knows it', () => {
    const dir = tempDir();
    try {
      const s = new RunSlots(dir, 1, { now: clockAt(T0).now });
      assert.equal(s.take(handBack('e64-20261209T095900', 'ROA-5')).status, 200);
      assert.deepEqual(s.release({ execution: 'e64' }).body, { released: true, holders: ['e64-20261209T095900'], written: true });
    } finally {
      cleanup(dir);
    }
  });
});

describe('the file', () => {
  it('keeps the leases across a restart', () => {
    const dir = tempDir();
    try {
      const clock = clockAt(T0);
      const s = new RunSlots(dir, 2, { now: clock.now });
      assert.equal(s.take(live(H1, 'ROA-1')).status, 200);
      assert.equal(s.take(replay(H2, 'ROA-2')).status, 200);
      const again = new RunSlots(dir, 2, { now: clock.now });
      assert.equal(again.state, 'ok');
      assert.equal(again.take(live(H3, 'ROA-3')).body['code'], 'no_slot');
      assert.equal(again.take(live(H3, 'ROA-1', 'plan')).body['code'], 'issue_claimed');
      // After the restart a repeat of the first take is still a repeat.
      assert.equal(again.take(live(H1, 'ROA-1')).body['duplicate'], true);
    } finally {
      cleanup(dir);
    }
  });

  it('starts empty and usable when there is no file', () => {
    const dir = tempDir();
    try {
      const s = new RunSlots(dir, 1, { now: clockAt(T0).now });
      assert.equal(s.state, 'ok');
      assert.equal(existsSync(path.join(dir, SLOTS_FILE)), false);
      assert.deepEqual(s.view().body, { limit: 1, lease_minutes: 70, state: 'ok', held: [] });
    } finally {
      cleanup(dir);
    }
  });

  for (const [name, text] of [
    ['not JSON', '{"leases":'],
    ['a repeated key', '{"leases":[],"leases":[]}'],
    ['an unknown field', '{"leases":[],"extra":1}'],
    ['a lease out of form', JSON.stringify({ leases: [{ holder: 'x1-20261209T100000', issue_key: 'ROA-1', stage: 'write', source: 'loop', since: T0, expires_at: '2026-12-09T11:10:00.000Z' }] })],
    ['a time that is no instant', JSON.stringify({ leases: [{ holder: H1, issue_key: 'ROA-1', stage: 'write', source: 'loop', since: '2026-11-31T10:00:00.000Z', expires_at: '2026-12-01T11:10:00.000Z' }] })],
    ['a lease longer than 70 minutes', JSON.stringify({ leases: [{ holder: H1, issue_key: 'ROA-1', stage: 'write', source: 'loop', since: T0, expires_at: '2026-12-09T11:10:00.001Z' }] })],
    ['two leases of one holder', JSON.stringify({ leases: [1, 2].map(() => ({ holder: H1, issue_key: 'ROA-1', stage: 'write', source: 'replay', since: T0, expires_at: '2026-12-09T11:10:00.000Z' })) })],
    ['two live claims of one issue', JSON.stringify({ leases: [H1, H2].map((holder) => ({ holder, issue_key: 'ROA-1', stage: 'write', source: 'loop', since: T0, expires_at: '2026-12-09T11:10:00.000Z' })) })],
    ['a hand-back and a live slot claiming one issue', JSON.stringify({ leases: [['write', H1], ['hand_back', H2]].map(([stage, holder]) => ({ holder, issue_key: 'ROA-1', stage, source: 'loop', since: T0, expires_at: '2026-12-09T11:10:00.000Z' })) })],
    ['a hand-back of a replay', JSON.stringify({ leases: [{ holder: H1, issue_key: 'ROA-1', stage: 'hand_back', source: 'replay', since: T0, expires_at: '2026-12-09T11:10:00.000Z' }] })],
    ['more than 16 slots', JSON.stringify({ leases: Array.from({ length: 17 }, (_, i) => ({ holder: `e${String(300 + i)}-20261209T100000`, issue_key: `ROA-${String(100 + i)}`, stage: 'write', source: 'loop', since: T0, expires_at: '2026-12-09T11:10:00.000Z' })) })],
    ['more than 16 claims without a slot', JSON.stringify({ leases: Array.from({ length: 17 }, (_, i) => ({ holder: `e${String(300 + i)}-20261209T100000`, issue_key: `ROA-${String(100 + i)}`, stage: 'hand_back', source: 'loop', since: T0, expires_at: '2026-12-09T11:10:00.000Z' })) })],
  ] as const) {
    it(`refuses every take while the file holds ${name}, keeps the file and still answers a read`, () => {
      const dir = tempDir();
      try {
        writeFileSync(path.join(dir, SLOTS_FILE), text);
        const s = new RunSlots(dir, 4, { now: clockAt(T0).now });
        assert.equal(s.state, 'unreadable');
        const r = s.take(live(H3, 'ROA-9'));
        assert.equal(r.status, 503);
        assert.equal(r.body['code'], 'slots_unavailable');
        assert.deepEqual(s.release({ holder: H1 }).body, { released: false, holders: [], written: false });
        assert.equal(s.view().status, 200);
        assert.equal(s.view().body['state'], 'unreadable');
        // Nothing overwrote what a person has to look at.
        assert.equal(readFileSync(path.join(dir, SLOTS_FILE), 'utf8'), text);
      } finally {
        cleanup(dir);
      }
    });
  }

  it('refuses a file larger than any it would write', () => {
    const dir = tempDir();
    try {
      writeFileSync(path.join(dir, SLOTS_FILE), `{"leases":[]}${' '.repeat(70 * 1024)}`);
      assert.equal(new RunSlots(dir, 1).state, 'unreadable');
    } finally {
      cleanup(dir);
    }
  });

  it('grants nothing when the write fails, and refuses every later take until a restart', () => {
    const dir = tempDir();
    try {
      let fail = false;
      const real = REAL_SLOTS_FS;
      const fs: SlotsFs = {
        ...real,
        rename: (from, to) => {
          if (fail) throw new Error('disk full');
          real.rename(from, to);
        },
      };
      const s = new RunSlots(dir, 2, { now: clockAt(T0).now, fs });
      assert.equal(s.take(live(H1, 'ROA-1')).status, 200);
      fail = true;
      const r = s.take(live(H2, 'ROA-2'));
      assert.equal(r.status, 503);
      assert.equal(r.body['code'], 'slots_unavailable');
      assert.equal(s.state, 'unwritable');
      assert.deepEqual((s.view().body['held'] as { holder: string }[]).map((l) => l.holder), [H1]);
      fail = false;
      assert.equal(s.take(live(H3, 'ROA-3')).status, 503);
      // A release still frees the slot in memory and says whether the file took it.
      assert.deepEqual(s.release({ holder: H1 }).body, { released: true, holders: [H1], written: true });
      assert.equal(new RunSlots(dir, 2, { now: clockAt(T0).now }).state, 'ok');
    } finally {
      cleanup(dir);
    }
  });

  it('says when a release could not be written, and keeps the slot freed in memory', () => {
    const dir = tempDir();
    try {
      let fail = false;
      const real = REAL_SLOTS_FS;
      const fs: SlotsFs = { ...real, write: (fd, text) => (fail ? (() => { throw new Error('io'); })() : real.write(fd, text)) };
      const s = new RunSlots(dir, 1, { now: clockAt(T0).now, fs });
      assert.equal(s.take(live(H1, 'ROA-1')).status, 200);
      fail = true;
      assert.deepEqual(s.release({ holder: H1 }).body, { released: true, holders: [H1], written: false });
      assert.deepEqual(s.view().body['held'], []);
      // The file still holds the lease, so after a restart it stands until it expires: the error is on the side of fewer runs.
      assert.equal((fileOf(dir) as { leases: unknown[] }).leases.length, 1);
    } finally {
      cleanup(dir);
    }
  });
});

describe('the limit', () => {
  it('is 1 when unset or empty, and a whole number from 1 to 16 otherwise', () => {
    assert.equal(MAX_RUNS_AT_ONCE, 16);
    assert.equal(parseRunsAtOnce(undefined), 1);
    assert.equal(parseRunsAtOnce(''), 1);
    assert.equal(parseRunsAtOnce('1'), 1);
    assert.equal(parseRunsAtOnce('16'), 16);
    for (const bad of ['0', '17', '-1', '1.0', '01', ' 2', '2 ', 'two', '1e1', '0x2']) assert.throws(() => parseRunsAtOnce(bad), /CONTROL_RUNS_AT_ONCE must be a whole number from 1 to 16/);
  });

  it('refuses to make slots with a limit out of range', () => {
    const dir = tempDir();
    try {
      for (const bad of [0, 17, 1.5, Number.NaN]) assert.throws(() => new RunSlots(dir, bad));
    } finally {
      cleanup(dir);
    }
  });
});

// ------------------------------------------------------------ over HTTP

/** Sends the headers and part of the body, and the rest only when asked. */
function heldRequest(url: string, route: string, body: string): { started: Promise<void>; finish(): void; reply: Promise<{ status: number; text: string }> } {
  const { port } = new URL(url);
  const sock = net.connect(Number(port), '127.0.0.1');
  let reply = '';
  const started = new Promise<void>((resolve) => {
    sock.on('connect', () => {
      sock.write(`POST ${route} HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${String(Buffer.byteLength(body))}\r\nconnection: close\r\n\r\n`);
      sock.write(body.slice(0, 5), () => resolve());
    });
  });
  const done = new Promise<{ status: number; text: string }>((resolve, reject) => {
    sock.on('data', (d: Buffer) => (reply += d.toString('utf8')));
    sock.on('error', reject);
    sock.on('close', () => resolve({ status: Number(reply.split(' ')[1] ?? 0), text: reply.slice(reply.indexOf('\r\n\r\n') + 4) }));
  });
  return { started, finish: () => sock.write(body.slice(5)), reply: done };
}

const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('the slot routes', () => {
  it('two takes whose bodies finish in the same tick at a limit of 1: exactly one is taken', async () => {
    const c = await startControl(tempDir(), {}, {}, { runsAtOnce: 1 });
    try {
      const one = heldRequest(c.url, '/slots/take', JSON.stringify(live(H1, 'ROA-1')));
      const two = heldRequest(c.url, '/slots/take', JSON.stringify(live(H2, 'ROA-2')));
      await Promise.all([one.started, two.started]);
      await pause(100);
      one.finish();
      two.finish();
      const answers = await Promise.all([one.reply, two.reply]);
      assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
      assert.match(answers.find((a) => a.status === 409)?.text ?? '', /"code":"no_slot"/);
      assert.equal(((await call(`${c.url}/slots`, 'GET')).body['held'] as unknown[]).length, 1);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('two live takes of one issue in the same tick at a limit of 2: exactly one is taken', async () => {
    const c = await startControl(tempDir(), {}, {}, { runsAtOnce: 2 });
    try {
      const one = heldRequest(c.url, '/slots/take', JSON.stringify(live(H1, 'ROA-4')));
      const two = heldRequest(c.url, '/slots/take', JSON.stringify(live(H2, 'ROA-4')));
      await Promise.all([one.started, two.started]);
      await pause(100);
      one.finish();
      two.finish();
      const answers = await Promise.all([one.reply, two.reply]);
      assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
      assert.match(answers.find((a) => a.status === 409)?.text ?? '', /"code":"issue_claimed"/);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('two hand-backs of one pull request at once, with every slot taken: one claims its issue and the other is refused', async () => {
    const c = await startControl(tempDir(), {}, {}, { runsAtOnce: 1 });
    try {
      assert.equal((await call(`${c.url}/slots/take`, 'POST', live(H1, 'ROA-1'))).status, 200);
      const one = heldRequest(c.url, '/slots/take', JSON.stringify(handBack(H2, 'ROA-12')));
      const two = heldRequest(c.url, '/slots/take', JSON.stringify(handBack(H3, 'ROA-12')));
      await Promise.all([one.started, two.started]);
      await pause(100);
      one.finish();
      two.finish();
      const answers = await Promise.all([one.reply, two.reply]);
      assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
      assert.match(answers.find((a) => a.status === 200)?.text ?? '', /"claimed":true,"slot":false,"stage":"hand_back"/);
      assert.match(answers.find((a) => a.status === 409)?.text ?? '', /"code":"issue_claimed"/);
      const held = (await call(`${c.url}/slots`, 'GET')).body['held'] as { issue_key: string; slot: boolean }[];
      assert.deepEqual(held.map((l) => [l.issue_key, l.slot]), [['ROA-1', true], ['ROA-12', false]]);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('twenty at once against a limit of 3: three are taken', async () => {
    const c = await startControl(tempDir(), {}, {}, { runsAtOnce: 3 });
    try {
      const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => call(`${c.url}/slots/take`, 'POST', live(`e${String(200 + i)}-20261209T100000`, `ROA-${String(i + 1)}`))));
      assert.equal(answers.filter((a) => a.status === 200).length, 3);
      assert.equal(answers.filter((a) => a.status === 409).length, 17);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('take, read and release over HTTP, with the limit and state in /healthz', async () => {
    const clock = clockAt(T0);
    const c = await startControl(tempDir(), {}, {}, { runsAtOnce: 2, slotsNow: clock.now });
    try {
      const taken = await call(`${c.url}/slots/take`, 'POST', live(H1, 'ROA-1'));
      assert.equal(taken.status, 200);
      const read = await call(`${c.url}/slots`, 'GET');
      assert.deepEqual(read.body, { limit: 2, lease_minutes: 70, state: 'ok', held: [{ holder: H1, issue_key: 'ROA-1', claimed: true, slot: true, stage: 'write', source: 'loop', since: T0, expires_at: '2026-12-09T11:10:00.000Z' }] });
      const health = await call(`${c.url}/healthz`, 'GET');
      assert.equal(health.body['slots'], 'ok');
      assert.equal(health.body['runs_at_once'], 2);
      assert.deepEqual((await call(`${c.url}/slots/release`, 'POST', { holder: H1 })).body, { released: true, holders: [H1], written: true });
      assert.deepEqual((await call(`${c.url}/slots/release`, 'POST', { execution: 'e101' })).body, { released: false, holders: [], written: true });
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('refuses a take while the loop is stopped, and still reads and releases', async () => {
    const c = await startControl(tempDir(), {}, {}, { runsAtOnce: 2 });
    try {
      assert.equal((await call(`${c.url}/slots/take`, 'POST', live(H1, 'ROA-1'))).status, 200);
      assert.equal((await call(`${c.url}/stop`, 'POST', { reason: 'test' })).status, 200);
      const refused = await call(`${c.url}/slots/take`, 'POST', live(H2, 'ROA-2'));
      assert.deepEqual([refused.status, refused.body], [503, { error: 'the loop is stopped' }]);
      assert.equal((await call(`${c.url}/slots`, 'GET')).status, 200);
      assert.deepEqual((await call(`${c.url}/slots/release`, 'POST', { holder: H1 })).body, { released: true, holders: [H1], written: true });
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('refuses a take whose body arrives after the stop was set, and holds nothing for it', async () => {
    const c = await startControl(tempDir(), {}, {}, { runsAtOnce: 2 });
    try {
      const held = heldRequest(c.url, '/slots/take', JSON.stringify(live(H1, 'ROA-1')));
      await held.started;
      await pause(50);
      c.stop.set('test');
      held.finish();
      assert.equal((await held.reply).status, 503);
      assert.deepEqual((await call(`${c.url}/slots`, 'GET')).body['held'], []);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('takes only the fields it knows, each in its form', async () => {
    const c = await startControl(tempDir(), {}, {}, { runsAtOnce: 4 });
    try {
      const bad: [unknown, string][] = [
        [{ ...live(H1, 'ROA-1'), extra: 1 }, 'body.(field) is not accepted'],
        [{ issue_key: 'ROA-1', stage: 'write', source: 'loop' }, 'body.holder must be a string'],
        [{ ...live(H1, 'ROA-1'), holder: 'e101-2026120T100000' }, 'body.holder is not in the accepted form'],
        [{ ...live(H1, 'ROA-1'), holder: 'p101-20261209T100000' }, 'body.holder is not in the accepted form'],
        [{ ...live(H1, 'ROA-1'), holder: 'e0-20261209T100000' }, 'body.holder is not in the accepted form'],
        [{ ...live(H1, 'ROA-1'), issue_key: 'roa-1' }, 'body.issue_key is not in the accepted form'],
        [{ holder: H1, stage: 'write', source: 'loop' }, 'body.issue_key must be a string'],
        [{ ...live(H1, 'ROA-1'), stage: 'gate' }, 'body.stage must be one of plan, write, update, review, hand_back'],
        [{ ...live(H1, 'ROA-1'), source: 'probe' }, 'body.source must be one of loop, replay'],
        [{ ...replay(H1, 'ROA-1'), stage: 'plan' }, 'body.stage of a replay must be write'],
        [{ ...replay(H1, 'ROA-1'), stage: 'hand_back' }, 'body.stage of a replay must be write'],
        [[], 'body must be a JSON object'],
      ];
      for (const [body, error] of bad) {
        const r = await call(`${c.url}/slots/take`, 'POST', body);
        assert.deepEqual([r.status, r.body], [400, { error }], JSON.stringify(body));
      }
      const badRelease: [unknown, string][] = [
        [{}, 'body must name a holder or an execution, and not both'],
        [{ holder: H1, execution: 'e101' }, 'body must name a holder or an execution, and not both'],
        [{ holder: 'e101' }, 'body.holder is not in the accepted form'],
        [{ execution: 'e101-20261209T100000' }, 'body.execution is not in the accepted form'],
        [{ execution: 'p12' }, 'body.execution is not in the accepted form'],
        [{ ref: 'x' }, 'body.(field) is not accepted'],
      ];
      for (const [body, error] of badRelease) {
        const r = await call(`${c.url}/slots/release`, 'POST', body);
        assert.deepEqual([r.status, r.body], [400, { error }], JSON.stringify(body));
      }
      assert.deepEqual((await call(`${c.url}/slots`, 'GET')).body['held'], []);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });

  it('answers only the methods and spellings of its three routes', async () => {
    const c = await startControl(tempDir(), {}, {}, { runsAtOnce: 1 });
    try {
      assert.equal((await call(`${c.url}/slots`, 'POST', {})).status, 405);
      assert.equal((await call(`${c.url}/slots/take`, 'GET')).status, 405);
      assert.equal((await call(`${c.url}/slots/release`, 'GET')).status, 405);
      assert.deepEqual((await call(`${c.url}/slots?x=1`, 'GET')).body, { error: 'no query is accepted' });
      // Each target is sent as it is written, which fetch would not do.
      const raw = (target: string): Promise<number> =>
        new Promise((resolve, reject) => {
          const req = http.request(c.url, { method: 'POST', path: target, headers: { 'content-type': 'application/json' } }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          });
          req.on('error', reject);
          req.end(JSON.stringify(live(H1, 'ROA-1')));
        });
      for (const p of ['/slots/', '/slots/./take', '/slots//take', '/slots/%74ake', '/slots/take/', '/slots/x/../take', '/ledger/../slots/take']) {
        assert.equal(await raw(p), 404, p);
      }
      assert.deepEqual((await call(`${c.url}/slots`, 'GET')).body['held'], []);
    } finally {
      await c.close();
      cleanup(c.dataDir);
    }
  });
});
