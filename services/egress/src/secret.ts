import { inspect } from 'node:util';

/**
 * Holds the upstream key. Serialising or inspecting the holder yields a fixed
 * marker, so a key cannot reach a log line or a response by accident.
 */
export class Secret {
  #value: string | undefined;

  constructor(value: string) {
    this.#value = value;
  }

  /** The key, or undefined once it has been forgotten. */
  reveal(): string | undefined {
    return this.#value;
  }

  forget(): void {
    this.#value = undefined;
  }

  toJSON(): string {
    return '[redacted]';
  }

  toString(): string {
    return '[redacted]';
  }

  [inspect.custom](): string {
    return '[redacted]';
  }
}
