// The one question the runner asks the control service: what the ledger
// holds under a ref. A run starts only under a reservation that is held, for
// the provider the run spends at, and the amount held is its cost cap
// (D-056). Any answer other than one of the forms below counts as no answer,
// and no run starts on no answer.

import { RESERVATION_REF } from './validate.js';

export type ReservationAnswer =
  /** Held, with the amount in nano-dollars, and whether it was reserved with the kind run, as a run's own. */
  | { kind: 'reserved'; provider: string; nano: bigint; forRun: boolean }
  /** Settled or released, so nothing is held under it any more. */
  | { kind: 'closed'; provider: string; state: 'settled' | 'released' }
  /** The ledger has never seen the ref. */
  | { kind: 'unknown' }
  /** No answer that can be trusted: unreachable, stopped, a fault, or an image without the route. */
  | { kind: 'unavailable'; detail: string };

export interface Reservations {
  read(ref: string): Promise<ReservationAnswer>;
}

const PROVIDER = /^[a-z][a-z0-9_-]{0,31}$/;
// A count of nano-dollars above zero, as the ledger writes it.
const NANO = /^[1-9][0-9]{0,29}$/;
const MAX_ANSWER_BYTES = 64 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The body as text, or undefined when it is longer than an answer of the ledger can be. */
async function capped(res: Response): Promise<string | undefined> {
  if (res.body === null) return '';
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += (chunk as Uint8Array).byteLength;
    if (size > MAX_ANSWER_BYTES) {
      await res.body.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Reads an answer of GET /ledger/reservations/{ref} strictly. Exported for tests. */
export function readAnswer(ref: string, status: number, text: string | undefined): ReservationAnswer {
  let body: unknown;
  try {
    body = text === undefined ? undefined : JSON.parse(text);
  } catch {
    body = undefined;
  }
  // 404 alone is not enough: a control image from before the route answers 404 to every path it does not know.
  if (status === 404) {
    return isRecord(body) && body['code'] === 'unknown_ref' ? { kind: 'unknown' } : { kind: 'unavailable', detail: 'the control service does not know the route' };
  }
  if (status !== 200) return { kind: 'unavailable', detail: `the control service answered ${String(status)}` };
  if (!isRecord(body) || body['ref'] !== ref || typeof body['provider'] !== 'string' || !PROVIDER.test(body['provider'])) {
    return { kind: 'unavailable', detail: 'the control service gave an answer that is not in the expected form' };
  }
  const provider = body['provider'];
  const state = body['state'];
  if (state === 'settled' || state === 'released') return { kind: 'closed', provider, state };
  // kind is "run" for a run's own reservation. A ledger from before kinds leaves it out, which means "not a run".
  const kind = body['kind'];
  if (kind !== undefined && kind !== null && kind !== 'run') return { kind: 'unavailable', detail: 'the control service gave an answer that is not in the expected form' };
  if (state === 'reserved' && typeof body['reserved_nano'] === 'string' && NANO.test(body['reserved_nano'])) {
    return { kind: 'reserved', provider, nano: BigInt(body['reserved_nano']), forRun: kind === 'run' };
  }
  return { kind: 'unavailable', detail: 'the control service gave an answer that is not in the expected form' };
}

/** The client of the control service at baseUrl, which has no path and no trailing slash. */
export function httpReservations(baseUrl: string, timeoutMs = 10_000): Reservations {
  return {
    async read(ref) {
      // The ref's letters stand for themselves in a path, so it is sent as it is. Encoding would turn : into %3A, which the ledger refuses.
      if (!RESERVATION_REF.test(ref)) return { kind: 'unavailable', detail: 'the ref is not in the form the ledger takes' };
      let res: Response;
      try {
        res = await fetch(`${baseUrl}/ledger/reservations/${ref}`, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
      } catch {
        return { kind: 'unavailable', detail: 'the control service did not answer' };
      }
      let text: string | undefined;
      try {
        text = await capped(res);
      } catch {
        return { kind: 'unavailable', detail: 'the answer of the control service broke off' };
      }
      return readAnswer(ref, res.status, text);
    },
  };
}
