/**
 * Secret values from configuration (S02-DR-112). The wrapped value is only reachable through
 * `reveal()`; string conversion, JSON serialisation and Node inspection all print a placeholder,
 * so a secret that reaches a log line, an error message or a config dump stays redacted.
 */
export const REDACTED = '[redacted]';

const inspectCustom = Symbol.for('nodejs.util.inspect.custom');

export class Secret<T = string> {
  readonly #value: T;

  constructor(value: T) {
    this.#value = value;
    Object.freeze(this);
  }

  /** Returns the wrapped value. Call at the point of use; never store the result. */
  reveal(): T {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [Symbol.toPrimitive](): string {
    return REDACTED;
  }

  [inspectCustom](): string {
    return `Secret(${REDACTED})`;
  }
}

export function isSecret(value: unknown): value is Secret<unknown> {
  return value instanceof Secret;
}
