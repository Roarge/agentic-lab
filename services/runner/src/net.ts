// IPv4 arithmetic for choosing a fixed address for each run's proxy on the
// out network. Docker hands out addresses from the network's ip_range, so
// the runner takes its own from the rest of the subnet.

export function ipToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) throw new Error('not an IPv4 address');
  return parts.reduce((acc, p) => acc * 256 + p, 0);
}

export function intToIp(n: number): string {
  return [24, 16, 8, 0].map((shift) => String(Math.floor(n / 2 ** shift) % 256)).join('.');
}

export function parseCidr(cidr: string): { first: number; last: number } {
  const [ip = '', bitsText = ''] = cidr.split('/');
  const bits = Number(bitsText);
  if (!Number.isInteger(bits) || bits < 8 || bits > 30) throw new Error('not an IPv4 network of /8 to /30');
  const size = 2 ** (32 - bits);
  const first = Math.floor(ipToInt(ip) / size) * size;
  return { first, last: first + size - 1 };
}

/**
 * The highest address in subnet that is outside the dynamic range, is not
 * the network, broadcast or gateway address, and is not taken.
 */
export function pickStaticAddress(subnet: string, dynamicRange: string, gateway: string | undefined, taken: ReadonlySet<string>): string | undefined {
  const net = parseCidr(subnet);
  const dyn = parseCidr(dynamicRange);
  const gw = gateway === undefined || gateway === '' ? net.first + 1 : ipToInt(gateway);
  for (let n = net.last - 1; n > net.first; n--) {
    if (n >= dyn.first && n <= dyn.last) continue;
    if (n === gw) continue;
    const ip = intToIp(n);
    if (!taken.has(ip)) return ip;
  }
  return undefined;
}
