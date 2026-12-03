// Money is held as integers. Prices arrive as USD per million tokens and are
// stored as micro-USD per million tokens. A token count multiplied by such a
// price is then an exact amount in pico-USD (1e-12 USD), so sums never drift.

export const PRICE_DECIMALS = 6;
const PICO_PER_MICRO = 1_000_000n;

/**
 * Converts a non-negative JSON number to an integer scaled by 10^decimals.
 * The shortest decimal form that JavaScript prints for a double is the form
 * the sender wrote, so 0.3 becomes exactly 300000 at six decimals.
 * Returns undefined for anything that cannot be represented exactly.
 */
export function toScaledInteger(value: number, decimals: number): bigint | undefined {
  if (!Number.isFinite(value) || value < 0) return undefined;
  const text = String(value);
  // Exponent notation appears only below 1e-6 or at 1e21 and above, and both
  // are outside any range this service accepts.
  if (!/^\d+(\.\d+)?$/.test(text)) return undefined;
  const [whole = '0', fraction = ''] = text.split('.');
  if (fraction.length > decimals) return undefined;
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, '0') || '0');
}

/** Formats a non-negative amount in pico-USD as a plain decimal string in USD. */
export function formatPicoUsd(pico: bigint): string {
  const whole = pico / 1_000_000_000_000n;
  const fraction = (pico % 1_000_000_000_000n).toString().padStart(12, '0').replace(/0+$/, '');
  return fraction.length > 0 ? `${whole.toString()}.${fraction}` : whole.toString();
}

/** USD with at most six decimals, as micro-USD, to pico-USD. */
export function microToPico(micro: bigint): bigint {
  return micro * PICO_PER_MICRO;
}
