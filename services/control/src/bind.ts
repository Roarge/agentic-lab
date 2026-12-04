// The address the API listens on. CONTROL_BIND names it, as an IP address or
// as a name that only the loop network resolves (compose gives the service
// the alias control-api there). The name must resolve to exactly one address
// of this container. An unspecified address such as 0.0.0.0 or :: is
// refused, because it would listen on every network the container joins.

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

/** Why an address may not be listened on, or undefined if it may. */
export function bindAddressProblem(address: string): string | undefined {
  const family = isIP(address);
  if (family === 0) return 'is not an IP address';
  if (family === 4) return address.split('.').every((octet) => Number(octet) === 0) ? 'is an unspecified address' : undefined;
  let normalised: string;
  try {
    // The URL parser writes an IPv6 address in its shortest form.
    normalised = new URL(`http://[${address}]/`).hostname;
  } catch {
    return 'is not an IPv6 address without a zone';
  }
  // :: is unspecified. ::ffff:0:0 is 0.0.0.0 written as an IPv4-mapped address.
  if (normalised === '[::]' || normalised === '[::ffff:0:0]') return 'is an unspecified address';
  return undefined;
}

/** The resolved addresses that belong to an interface of this container. Exactly one must remain. */
export function chooseBindAddress(resolved: readonly string[], local: readonly string[]): { address: string } | { problem: string } {
  const own = [...new Set(resolved.filter((a) => local.includes(a)))];
  if (own.length === 0) return { problem: 'CONTROL_BIND resolves to no address of this container' };
  if (own.length > 1) return { problem: 'CONTROL_BIND resolves to more than one address of this container' };
  const address = own[0] ?? '';
  const problem = bindAddressProblem(address);
  return problem === undefined ? { address } : { problem: `CONTROL_BIND ${problem}` };
}

function localAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((i) => i !== undefined)
    .map((i) => i.address);
}

/** Resolves CONTROL_BIND at start, retrying while the name is not yet known. */
export async function resolveBindAddress(bind: string, attempts = 30): Promise<string> {
  if (isIP(bind) !== 0) {
    const problem = bindAddressProblem(bind);
    if (problem !== undefined) throw new Error(`CONTROL_BIND ${problem}`);
    return bind;
  }
  let last = 'CONTROL_BIND could not be resolved';
  for (let i = 0; i < attempts; i++) {
    try {
      const resolved = (await lookup(bind, { all: true })).map((r) => r.address);
      const choice = chooseBindAddress(resolved, localAddresses());
      if ('address' in choice) return choice.address;
      last = choice.problem;
    } catch {
      last = 'CONTROL_BIND could not be resolved';
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(last);
}
