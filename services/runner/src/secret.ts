// A credential held in memory for one request or one run. It serialises to a
// fixed marker, so passing it to a logger or JSON.stringify by mistake does
// not reveal it.

import { inspect } from 'node:util';

const MARKER = '[secret]';

export class Secret {
  #value: string | null;

  constructor(value: string) {
    this.#value = value;
  }

  /** The value, for the one place that has to hand it on. Throws once forgotten. */
  reveal(): string {
    if (this.#value === null) throw new Error('the secret was already forgotten');
    return this.#value;
  }

  forget(): void {
    this.#value = null;
  }

  /** Replaces every occurrence of the value, and of the forms given, in text. */
  redact(text: string, ...forms: string[]): string {
    let out = text;
    for (const form of [this.#value, ...forms]) {
      if (form !== null && form.length >= 4) out = out.split(form).join(MARKER);
    }
    return out;
  }

  toJSON(): string {
    return MARKER;
  }

  toString(): string {
    return MARKER;
  }

  [inspect.custom](): string {
    return MARKER;
  }
}

// Visible ASCII without spaces, as tokens and keys are.
const CREDENTIAL = /^[\x21-\x7e]{8,4096}$/;

/** The credential part of an Authorization header of any scheme. */
export function credentialFromAuthorization(header: string | undefined): Secret | undefined {
  if (header === undefined) return undefined;
  const match = /^[A-Za-z][A-Za-z0-9._-]{0,31} +(\S+) *$/.exec(header);
  const value = match?.[1];
  if (value === undefined || !CREDENTIAL.test(value)) return undefined;
  return new Secret(value);
}

/** The model key, from x-api-key or from Authorization: Bearer. */
export function modelKeyFromHeaders(headers: Record<string, string | string[] | undefined>): Secret | undefined {
  const apiKey = headers['x-api-key'];
  if (typeof apiKey === 'string') return CREDENTIAL.test(apiKey) ? new Secret(apiKey) : undefined;
  const auth = headers['authorization'];
  if (typeof auth !== 'string') return undefined;
  const match = /^Bearer +(\S+) *$/i.exec(auth);
  const value = match?.[1];
  return value !== undefined && CREDENTIAL.test(value) ? new Secret(value) : undefined;
}
