/**
 * Identifier conventions (S00 §8.1): `<prefix>_<ULID>`. Generation lives outside pure packages
 * (kernel `IdGenerator`); contracts only describe and validate the format.
 */
const ULID = '[0-9A-HJKMNP-TV-Z]{26}';

export const CORRELATION_ID_PATTERN = new RegExp(`^cor_${ULID}$`);

export type CorrelationId = `cor_${string}`;

export function isCorrelationId(value: string): value is CorrelationId {
  return CORRELATION_ID_PATTERN.test(value);
}

/** Outcome of parsing untrusted input into a branded or narrowed type. */
export type ParseResult<T, R extends string = string> =
  { ok: true; value: T } | { ok: false; reason: R };
