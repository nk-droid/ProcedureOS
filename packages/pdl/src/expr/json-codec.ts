import { canonicalDecimal, Decimal, parseDecimal } from './decimal.js';
import { formatDatetime, formatDuration, parseDatetime, parseDuration } from './time.js';
import type { ExprType } from './types.js';
import { NULL_VALUE, type TypedValue } from './values.js';

class Mismatch extends Error {}

const mismatch = (): never => {
  throw new Mismatch('TYPE_RUNTIME');
};

function isRecord(json: unknown): json is Readonly<Record<string, unknown>> {
  return typeof json === 'object' && json !== null && !Array.isArray(json);
}

function decimalFrom(json: unknown): TypedValue {
  if (typeof json === 'number' && Number.isFinite(json)) {
    return { t: 'decimal', v: canonicalDecimal(new Decimal(json)) };
  }
  const parsed = typeof json === 'string' ? parseDecimal(json) : null;
  return parsed === null ? mismatch() : { t: 'decimal', v: canonicalDecimal(parsed) };
}

function convert(type: ExprType, json: unknown): TypedValue {
  if (json === null || json === undefined) return type.nullable ? NULL_VALUE : mismatch();
  if (type.kind === 'any') return infer(json);
  if (type.kind === 'boolean' || type.kind === 'tribool') {
    return typeof json === 'boolean' ? { t: 'boolean', v: json } : mismatch();
  }
  if (type.kind === 'string')
    return typeof json === 'string' ? { t: 'string', v: json } : mismatch();
  if (type.kind === 'enum') {
    return typeof json === 'string' && (type.values ?? []).includes(json)
      ? { t: 'enum', v: json }
      : mismatch();
  }
  if (type.kind === 'integer') {
    return Number.isSafeInteger(json) ? { t: 'integer', v: (json as number) + 0 } : mismatch();
  }
  if (type.kind === 'decimal') return decimalFrom(json);
  if (type.kind === 'datetime' || type.kind === 'duration') {
    if (typeof json !== 'string') return mismatch();
    const ms = type.kind === 'datetime' ? parseDatetime(json) : parseDuration(json);
    if (ms === null) return mismatch();
    return type.kind === 'datetime'
      ? { t: 'datetime', v: formatDatetime(ms) }
      : { t: 'duration', v: formatDuration(ms) };
  }
  if (type.kind === 'array') {
    if (!Array.isArray(json)) return mismatch();
    const of = type.of;
    return { t: 'array', v: json.map((item: unknown) => (of ? convert(of, item) : infer(item))) };
  }
  if (!isRecord(json)) return mismatch();
  const record = Object.create(null) as Record<string, TypedValue>;
  for (const [name, fieldType] of Object.entries(type.fields ?? {})) {
    record[name] = convert(fieldType, Object.hasOwn(json, name) ? json[name] : null);
  }
  return { t: 'object', v: record };
}

/** Untyped JSON (for `any`): numbers become integers when safe, decimals otherwise. */
function infer(json: unknown): TypedValue {
  if (json === null || json === undefined) return NULL_VALUE;
  if (typeof json === 'boolean') return { t: 'boolean', v: json };
  if (typeof json === 'string') return { t: 'string', v: json };
  if (typeof json === 'number') {
    return Number.isSafeInteger(json) ? { t: 'integer', v: json + 0 } : decimalFrom(json);
  }
  if (Array.isArray(json)) return { t: 'array', v: json.map((item: unknown) => infer(item)) };
  if (!isRecord(json)) return mismatch();
  const record = Object.create(null) as Record<string, TypedValue>;
  for (const [name, value] of Object.entries(json)) record[name] = infer(value);
  return { t: 'object', v: record };
}

/**
 * Converts plain JSON bindings to typed values using declared types (design §4.4.6): decimals
 * travel as canonical strings, datetimes are normalized to UTC milliseconds, and any mismatch
 * yields `TYPE_RUNTIME`. Undeclared object fields are dropped; missing nullable fields are null.
 */
export function toTypedValue(
  type: ExprType,
  json: unknown,
): TypedValue | { error: 'TYPE_RUNTIME' } {
  try {
    return convert(type, json);
  } catch (error) {
    if (error instanceof Mismatch) return { error: 'TYPE_RUNTIME' };
    throw error;
  }
}
