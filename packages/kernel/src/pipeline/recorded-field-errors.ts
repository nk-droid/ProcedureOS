import { CommandEnvelope } from '@procedureos/contracts';
import type { FieldError } from '@procedureos/contracts';
import { z } from 'zod';

/** What a recorded field-error path shows in place of a segment the client chose. */
export const MASKED_PATH_SEGMENT = '*';

type Schema = z.core.$ZodType;
type Segment = string | number;

/** A field error as the `REJECTION` audit row keeps it: path and code (S02-DR-026). */
export type RecordedFieldError = { readonly path: string; readonly code: string };

/**
 * `payload.items[2].name` → `payload`, `items`, `2`, `name`. A key holds any character but `.` and
 * `[`; one that held them splits into several segments, each matched (or masked) on its own.
 */
function parsePath(path: string): Segment[] {
  const segments: Segment[] = [];
  for (const [token] of path.matchAll(/\[\d+\]|[^.[]+|\[/g)) {
    const index = /^\[(\d+)\]$/.exec(token)?.[1];
    segments.push(index === undefined ? token : Number(index));
  }
  return segments;
}

/** The schemas `schema` stands for: wrappers unwrapped, unions and intersections spread. */
function unwrap(schema: Schema, seen = new Set<Schema>()): Schema[] {
  if (seen.has(schema)) return [];
  seen.add(schema);
  const all = (schemas: readonly Schema[]) => schemas.flatMap((inner) => unwrap(inner, seen));
  if (
    schema instanceof z.core.$ZodOptional ||
    schema instanceof z.core.$ZodNullable ||
    schema instanceof z.core.$ZodDefault ||
    schema instanceof z.core.$ZodPrefault ||
    schema instanceof z.core.$ZodNonOptional ||
    schema instanceof z.core.$ZodReadonly ||
    schema instanceof z.core.$ZodCatch
  ) {
    return all([schema._zod.def.innerType]);
  }
  if (schema instanceof z.core.$ZodPipe) return all([schema._zod.def.in, schema._zod.def.out]);
  if (schema instanceof z.core.$ZodLazy) return all([schema._zod.def.getter()]);
  if (schema instanceof z.core.$ZodUnion) return all(schema._zod.def.options);
  if (schema instanceof z.core.$ZodIntersection) {
    return all([schema._zod.def.left, schema._zod.def.right]);
  }
  return [schema];
}

/**
 * Where `segment` leads from `candidates`: the schemas of a key or index they declare, or, for
 * a key the client chose (a record or map key, an object's catch-all), the schemas of its value
 * with `declared: false`. No schema at all: the path left what the schema describes.
 */
function step(
  candidates: readonly Schema[],
  segment: Segment,
): { declared: boolean; next: Schema[] } {
  const declared: Schema[] = [];
  const chosen: Schema[] = [];
  for (const schema of candidates.flatMap((candidate) => unwrap(candidate))) {
    if (typeof segment === 'number') {
      if (schema instanceof z.core.$ZodArray) declared.push(schema._zod.def.element);
      if (schema instanceof z.core.$ZodTuple) {
        const { items, rest } = schema._zod.def;
        const item = items[segment] ?? rest;
        if (item !== null) declared.push(item);
      }
    } else if (schema instanceof z.core.$ZodObject) {
      const { shape, catchall } = schema._zod.def;
      const field = Object.hasOwn(shape, segment) ? shape[segment] : undefined;
      if (field !== undefined) declared.push(field);
      else if (catchall !== undefined && !(catchall instanceof z.core.$ZodNever)) {
        chosen.push(catchall);
      }
    } else if (schema instanceof z.core.$ZodRecord || schema instanceof z.core.$ZodMap) {
      chosen.push(schema._zod.def.valueType);
    }
  }
  return declared.length > 0
    ? { declared: true, next: declared }
    : { declared: false, next: chosen };
}

/**
 * `path` as it may be recorded (S02-DR-026: field-error paths and codes, never payload values):
 * keys `schema` declares and indices of its arrays and tuples are kept; a key the client chose
 * (a record or map key) becomes `*`, and a key or index the schema does not describe (an
 * unrecognized key, a path a handler made up) becomes `*` with nothing after it. Such keys are
 * client text like any value: `labels.<title>` must not put the title in the audit trail.
 */
export function maskFieldErrorPath(path: string, schema: Schema): string {
  let candidates: Schema[] = [schema];
  let out = '';
  for (const segment of parsePath(path)) {
    const { declared, next } = step(candidates, segment);
    if (declared) out += typeof segment === 'number' ? `[${String(segment)}]` : `.${segment}`;
    else out += `.${MASKED_PATH_SEGMENT}`;
    if (next.length === 0) break;
    candidates = next;
  }
  return out.startsWith('.') ? out.slice(1) : out;
}

const envelopes = new WeakMap<Schema, Schema>();

/** The envelope of a command whose payload is `payload`; `CommandEnvelope` for an unknown one. */
export function commandEnvelopeSchema(payload: Schema | undefined): Schema {
  if (payload === undefined) return CommandEnvelope;
  let envelope = envelopes.get(payload);
  if (envelope === undefined) {
    envelope = z.strictObject({ ...CommandEnvelope.shape, payload });
    envelopes.set(payload, envelope);
  }
  return envelope;
}

/**
 * `fieldErrors` as the `REJECTION` audit row records them: paths masked against the command's
 * envelope ({@link maskFieldErrorPath}), codes kept, default messages dropped. `payload` is the
 * command's payload schema; without one (an unknown command), nothing below `payload` is named.
 */
export function recordedFieldErrors(
  fieldErrors: readonly FieldError[],
  payload: Schema | undefined,
): RecordedFieldError[] {
  const envelope = commandEnvelopeSchema(payload);
  return fieldErrors.map(({ path, code }) => ({ path: maskFieldErrorPath(path, envelope), code }));
}
