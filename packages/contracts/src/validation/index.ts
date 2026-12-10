import { z } from 'zod';
import { parseId } from '../ids.js';
import type { IdPrefix, PrefixedId } from '../ids.js';
import { parseInstant, parseIsoDuration } from '../time.js';
import type { Instant, IsoDuration } from '../time.js';

/**
 * Boundary validators (S02-DR-142, T02-005), also published as `@procedureos/contracts/validation`.
 * Every helper is bounded, so schemas built from them satisfy `pos/zod-bounded-strings`.
 */

/** Longest prefixed ID: 5-letter prefix + `_` + 26-character ULID. */
const MAX_ID_LENGTH = 32;

/** A `<prefix>_<ULID>` identifier with the given prefix. */
export function zId<P extends IdPrefix>(prefix: P) {
  return z
    .string()
    .max(MAX_ID_LENGTH)
    .refine(
      (value) => parseId(value, prefix).ok,
      `Expected a ${prefix}_ id`,
    ) as unknown as z.ZodType<PrefixedId<P>, string>;
}

/** A prefixed identifier with any registered prefix. */
export const zAnyId = z
  .string()
  .max(MAX_ID_LENGTH)
  .refine((value) => parseId(value).ok, 'Expected a prefixed ULID') as unknown as z.ZodType<
  PrefixedId<IdPrefix>,
  string
>;

export const zInstant = z
  .string()
  .max(24)
  .refine(
    (value) => parseInstant(value).ok,
    'Expected an ISO-8601 UTC instant with milliseconds',
  ) as unknown as z.ZodType<Instant, string>;

export const zIsoDuration = z
  .string()
  .max(64)
  .refine(
    (value) => parseIsoDuration(value).ok,
    'Expected an ISO-8601 duration',
  ) as unknown as z.ZodType<IsoDuration, string>;

/** lowerCamel, snake_case or dot.case keys: `completeStep`, `step_execution`, `pos.x.enabled`. */
export const KEY_PATTERN = /^[a-z][a-zA-Z0-9]*(?:[._:-][a-zA-Z0-9]+)*$/;
export const zKey = z.string().max(128).regex(KEY_PATTERN);

/** `kind:key@major.minor.patch`, e.g. `evidence:scoped-containment@1.0.0` (S00 §8.11). */
export const VERSIONED_REF_PATTERN =
  /^([a-z][a-z0-9-]*):([a-z0-9][a-z0-9._-]*)@(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function zVersionedRef(kind?: string) {
  return z
    .string()
    .max(200)
    .regex(VERSIONED_REF_PATTERN)
    .refine(
      (value) => kind === undefined || value.startsWith(`${kind}:`),
      `Expected a ${kind ?? ''}: reference`,
    );
}

/** Plain decimal notation only: no exponent, no leading `+`, no redundant leading zeros. */
export const DECIMAL_STRING_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

export function zDecimalString(options: { maxScale?: number } = {}) {
  const { maxScale } = options;
  return z
    .string()
    .max(64)
    .regex(DECIMAL_STRING_PATTERN)
    .refine(
      (value) => maxScale === undefined || (value.split('.')[1]?.length ?? 0) <= maxScale,
      `At most ${String(maxScale)} decimal places`,
    );
}

const LONE_SURROGATE = /\p{Cs}/u;

/** C0 and C1 control characters and DEL, except tab, line feed and carriage return. */
function hasUnsafeControl(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return true;
    if (code >= 0x7f && code <= 0x9f) return true;
  }
  return false;
}

/**
 * User-entered text: rejects control characters (except `\t\n\r`) and unpaired surrogates, then
 * normalizes to NFC. Length limits are re-checked after normalization, which can lengthen text.
 */
export function zSafeText(max: number, options: { min?: number } = {}) {
  const min = options.min ?? 0;
  return z
    .string()
    .min(min)
    .max(max)
    .refine((value) => !hasUnsafeControl(value), 'Control characters are not allowed')
    .refine((value) => !LONE_SURROGATE.test(value), 'Unpaired surrogates are not allowed')
    .transform((value) => value.normalize('NFC'))
    .pipe(z.string().min(min).max(max));
}
