import { formatInstant } from '@procedureos/contracts';
import type { IdPrefix, Instant, JsonValue, PrefixedId } from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';

/** Conversions between stored rows and the repositories' records. */

export type JsonObject = Record<string, JsonValue>;

/** A stored value the migrations' CHECKs should have refused: fail closed. */
export function invalidStored(what: string, value: unknown): never {
  throw new KernelInvariantError(
    'integration.stored_value_invalid',
    `stored ${what} is malformed: ${typeof value === 'string' ? value : typeof value}`,
  );
}

export function prefixed<P extends IdPrefix>(prefix: P, value: string): PrefixedId<P> {
  return value.startsWith(`${prefix}_`)
    ? (value as PrefixedId<P>)
    : invalidStored(`${prefix} id`, value);
}

export function nullablePrefixed<P extends IdPrefix>(
  prefix: P,
  value: string | null,
): PrefixedId<P> | null {
  return value === null ? null : prefixed(prefix, value);
}

export const instant = (value: Date): Instant => formatInstant(value);

export const nullableInstant = (value: Date | null): Instant | null =>
  value === null ? null : formatInstant(value);

/** `bigint` columns, which node-postgres returns as strings. */
export const bigintNumber = (value: string): number => Number(value);

/** A `jsonb` object column as node-postgres decodes it. */
export function jsonObject(value: unknown, what: string): JsonObject {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as JsonObject;
  }
  return invalidStored(what, value);
}

export function nullableJsonObject(value: unknown, what: string): JsonObject | null {
  return value === null ? null : jsonObject(value, what);
}

/** A `jsonb` array column as node-postgres decodes it. */
export function jsonArray(value: unknown, what: string): JsonValue[] {
  return Array.isArray(value) ? (value as JsonValue[]) : invalidStored(what, value);
}

/** `jsonb` parameters are sent as JSON text: node-postgres would send arrays as SQL arrays. */
export const jsonText = (value: JsonValue): string => JSON.stringify(value);

export const nullableJsonText = (value: JsonValue | null): string | null =>
  value === null ? null : JSON.stringify(value);

/**
 * The defined entries of an update for `TenantRepository.updateWithRevision`: an `undefined`
 * field leaves its column unchanged, `null` clears it.
 */
export function compact<Row>(values: {
  readonly [K in Exclude<keyof Row, 'tenant_id'>]?: Row[K] | undefined;
}): Partial<Omit<Row, 'tenant_id'>> {
  const defined: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(values)) {
    if (value !== undefined) defined[column] = value;
  }
  return defined as Partial<Omit<Row, 'tenant_id'>>;
}

/** Binds an optional instant where a repository row types the timestamp as `Date`. */
export const optionalDate = (value: Instant | null | undefined): Date | null | undefined =>
  value === undefined || value === null ? value : new Date(value);
