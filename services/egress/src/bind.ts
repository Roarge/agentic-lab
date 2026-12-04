import { isIP } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';

/**
 * Checks the admin bind address. It must be one IP address, and not an
 * unspecified one such as 0.0.0.0 or ::, which would listen on every
 * interface, the writer's network included.
 */
export function adminBindProblem(address: string | undefined): string | undefined {
  if (address === undefined || address === '') return 'ADMIN_BIND must be set';
  const family = isIP(address);
  if (family === 0) return 'ADMIN_BIND must be an IP address';
  if (family === 4) {
    return address.split('.').every((octet) => Number(octet) === 0) ? 'ADMIN_BIND must not be an unspecified address' : undefined;
  }
  let normalised: string;
  try {
    // The URL parser writes an IPv6 address in its shortest form.
    normalised = new URL(`http://[${address}]/`).hostname;
  } catch {
    return 'ADMIN_BIND must be an IPv6 address without a zone';
  }
  // :: is unspecified. ::ffff:0:0 is 0.0.0.0 written as an IPv4-mapped address.
  if (normalised === '[::]' || normalised === '[::ffff:0:0]') return 'ADMIN_BIND must not be an unspecified address';
  return undefined;
}

/**
 * The address the writer listener binds: the proxy's address on the run
 * network. The proxy sits on two networks, the run network and out, and its
 * address on out is ADMIN_BIND. So it is the one IPv4 address of the
 * container that is neither loopback nor ADMIN_BIND. Docker gives that
 * address at start, so it is found here and not passed in. When there is no
 * such address, or more than one, the proxy does not start: binding every
 * interface would open the model port on out as well.
 */
export function writerBindAddress(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
  adminBind: string,
): { address: string } | { problem: string } {
  const candidates = new Set<string>();
  for (const list of Object.values(interfaces)) {
    for (const info of list ?? []) {
      if (info.family === 'IPv4' && !info.internal && info.address !== adminBind) candidates.add(info.address);
    }
  }
  if (candidates.size !== 1) return { problem: `the writer listener needs exactly one address besides ADMIN_BIND, and there are ${String(candidates.size)}` };
  return { address: [...candidates][0] ?? '' };
}
