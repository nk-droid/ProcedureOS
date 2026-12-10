import type { ParseResult } from './ids.js';

/**
 * Time conventions (S00 §8.3, T02-001). Instants are ISO-8601 UTC with milliseconds; durations
 * are ISO-8601 (`PT120S`). Contracts never read the clock: the kernel `Clock` port supplies now.
 */

/** ISO-8601 UTC instant with milliseconds, e.g. `2026-12-16T09:30:00.000Z`. */
export type Instant = string & { readonly __brand: 'Instant' };

/** ISO-8601 duration, e.g. `PT120S`, `P7D`. */
export type IsoDuration = string & { readonly __brand: 'IsoDuration' };

export const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Years, months, weeks, days, then hours, minutes, seconds (fractional seconds allowed). */
export const ISO_DURATION_PATTERN =
  /^P(?!$)(?:\d+Y)?(?:\d+M)?(?:\d+W)?(?:\d+D)?(?:T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?$/;

export type InstantParseFailure = 'MALFORMED' | 'INVALID_DATE';

/** Accepts only the canonical form; calendar-invalid dates such as Feb 30 are rejected. */
export function parseInstant(value: string): ParseResult<Instant, InstantParseFailure> {
  if (!INSTANT_PATTERN.test(value)) return { ok: false, reason: 'MALFORMED' };
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date.toISOString() !== value) {
    return { ok: false, reason: 'INVALID_DATE' };
  }
  return { ok: true, value: value as Instant };
}

/** Formats a `Date` (supplied by the caller's clock) as an `Instant`. */
export function formatInstant(date: Date): Instant {
  return date.toISOString() as Instant;
}

export function parseIsoDuration(value: string): ParseResult<IsoDuration, 'MALFORMED'> {
  if (!ISO_DURATION_PATTERN.test(value)) {
    return { ok: false, reason: 'MALFORMED' };
  }
  return { ok: true, value: value as IsoDuration };
}
