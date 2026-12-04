import assert from 'node:assert/strict';
import type { NetworkInterfaceInfo } from 'node:os';
import { describe, it } from 'node:test';

import { writerBindAddress } from '../src/bind.js';

function v4(address: string, internal = false): NetworkInterfaceInfo {
  return { address, netmask: '255.255.255.0', family: 'IPv4', mac: '02:42:00:00:00:00', internal, cidr: `${address}/24` };
}

function v6(address: string): NetworkInterfaceInfo {
  return { address, netmask: 'ffff:ffff:ffff:ffff::', family: 'IPv6', mac: '02:42:00:00:00:00', internal: false, cidr: `${address}/64`, scopeid: 0 };
}

describe('the writer bind address', () => {
  it('is the one address that is not loopback and not the admin address', () => {
    const interfaces = { lo: [v4('127.0.0.1', true)], eth0: [v4('172.30.0.2'), v6('fe80::1')], eth1: [v4('10.231.1.5')] };
    assert.deepEqual(writerBindAddress(interfaces, '10.231.1.5'), { address: '172.30.0.2' });
  });

  it('is refused when there is no such address or more than one, and never falls back to every interface', () => {
    assert.ok('problem' in writerBindAddress({ lo: [v4('127.0.0.1', true)], eth1: [v4('10.231.1.5')] }, '10.231.1.5'));
    assert.ok('problem' in writerBindAddress({ eth0: [v4('172.30.0.2')], eth1: [v4('172.31.0.2')], eth2: [v4('10.231.1.5')] }, '10.231.1.5'));
    assert.ok('problem' in writerBindAddress({ eth0: [v4('172.30.0.2')], eth1: [v4('172.31.0.2')] }, '10.231.1.5'));
  });
});
