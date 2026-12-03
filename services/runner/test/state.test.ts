import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { canMove, isActive, isFinal, move, RUN_STATUSES, Slots, TransitionError } from '../src/state.js';

describe('run state machine', () => {
  it('follows queued, running, exporting, done', () => {
    let s = move('queued', 'running');
    s = move(s, 'exporting');
    s = move(s, 'done');
    assert.equal(s, 'done');
  });

  it('lets every live state fail', () => {
    for (const s of ['queued', 'running', 'exporting'] as const) assert.equal(move(s, 'failed'), 'failed');
  });

  it('never leaves a final state', () => {
    for (const from of ['done', 'failed'] as const) {
      assert.equal(isFinal(from), true);
      for (const to of RUN_STATUSES) assert.equal(canMove(from, to), false);
      assert.throws(() => move(from, 'running'), TransitionError);
    }
  });

  it('does not skip a step or go back', () => {
    assert.throws(() => move('queued', 'exporting'), TransitionError);
    assert.throws(() => move('queued', 'done'), TransitionError);
    assert.throws(() => move('running', 'done'), TransitionError);
    assert.throws(() => move('exporting', 'running'), TransitionError);
    assert.throws(() => move('running', 'queued'), TransitionError);
  });

  it('reports which states are active', () => {
    assert.deepEqual(
      RUN_STATUSES.filter((s) => isActive(s)),
      ['queued', 'running', 'exporting'],
    );
  });
});

describe('Slots', () => {
  it('admits up to its size and queues the rest in order', async () => {
    const slots = new Slots(2);
    const order: string[] = [];
    await slots.acquire('a');
    await slots.acquire('b');
    const c = slots.acquire('c').then(() => order.push('c'));
    const d = slots.acquire('d').then(() => order.push('d'));
    assert.equal(slots.waiting, 2);
    slots.release();
    await c;
    slots.release();
    await d;
    assert.deepEqual(order, ['c', 'd']);
    slots.release();
    slots.release();
    assert.equal(slots.free, 2);
  });

  it('takes a cancelled run out of the queue', async () => {
    const slots = new Slots(1);
    await slots.acquire('a');
    const b = slots.acquire('b');
    assert.equal(slots.cancel('b', new Error('stopped')), true);
    await assert.rejects(b, /stopped/);
    assert.equal(slots.cancel('b', new Error('stopped')), false);
    slots.release();
    assert.equal(slots.free, 1);
  });
});
