import { isIP } from 'node:net';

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
