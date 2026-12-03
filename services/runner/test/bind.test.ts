import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { bindAddressProblem, chooseBindAddress, resolveBindAddress } from '../src/bind.js';

describe('listening address', () => {
  it('refuses unspecified addresses and accepts a specific one', () => {
    for (const bad of ['0.0.0.0', '::', '0:0:0:0:0:0:0:0', '::ffff:0.0.0.0', '::ffff:0:0', 'runner-api', '']) {
      assert.notEqual(bindAddressProblem(bad), undefined, bad);
    }
    assert.equal(bindAddressProblem('172.18.0.5'), undefined);
    assert.equal(bindAddressProblem('fd00::5'), undefined);
  });

  it('keeps the one resolved address that belongs to this container', () => {
    assert.deepEqual(chooseBindAddress(['172.18.0.5'], ['127.0.0.1', '172.18.0.5', '172.20.0.2', '10.231.0.2']), { address: '172.18.0.5' });
    assert.deepEqual(chooseBindAddress(['172.18.0.5', '172.18.0.5'], ['172.18.0.5']), { address: '172.18.0.5' });
  });

  it('refuses a name that resolves to none, or to several, of this container\'s addresses', () => {
    assert.ok('problem' in chooseBindAddress(['172.18.0.9'], ['172.18.0.5']));
    assert.ok('problem' in chooseBindAddress([], ['172.18.0.5']));
    assert.ok('problem' in chooseBindAddress(['172.18.0.5', '10.231.0.2'], ['172.18.0.5', '10.231.0.2']));
    assert.ok('problem' in chooseBindAddress(['0.0.0.0'], ['0.0.0.0']));
  });

  it('takes a literal address without a lookup, and refuses a wildcard', async () => {
    assert.equal(await resolveBindAddress('127.0.0.1'), '127.0.0.1');
    await assert.rejects(resolveBindAddress('0.0.0.0'), /unspecified/);
    await assert.rejects(resolveBindAddress('::'), /unspecified/);
  });
});
