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

/** ISO-8601 UTC instant with milliseconds, e.g. `2026-12-16T09:30:00.000Z` (S00 §8.3). */
export type Instant = string;

export const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
