import { utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { canonicalize } from './canonical-json.js';
import { DataOrigin } from './enums.js';
import { AGGREGATE_NAME_PATTERN } from './envelopes.js';
import { isCorrelationId, parseId } from './ids.js';
import type { CorrelationId, IdPrefix, PrefixedId, TenantId } from './ids.js';
import { parseInstant } from './time.js';
import type { Instant } from './time.js';

/**
 * Domain event envelope and definitions (S02-DR-100–102, S00 §11, T02-004). Type-specific fields
 * are nested under `data` (PA-S02-10) and stay compact: IDs, revisions, hashes, enum values,
 * timestamps and counts — never document bodies or restricted content.
 */

export const EVENT_DEFAULT_MAX_BYTES = 16 * 1024;
/** Request limit for events (S02-DR-141). */
export const EVENT_MAX_BYTES_LIMIT = 64 * 1024;
export const EVENT_STRING_MAX_LENGTH = 512;
export const FORBIDDEN_EVENT_FIELD_NAMES = [
  'body',
  'content',
  'html',
  'email',
  'displayName',
  'token',
  'summary',
] as const;
export const EVENT_TYPE_PATTERN = /^[A-Z][A-Za-z0-9]{2,63}$/;
export const SPEC_ID_PATTERN = /^S(?:0\d|1\d|2[0-3])$/;

export type SpecId = `S${number}`;

export type EventAggregate = { type: string; id: string; revision: number };

export type DomainEvent<T extends string = string, D = unknown> = {
  eventId: PrefixedId<'obx'>;
  eventType: T;
  schemaVersion: string;
  tenantId: TenantId;
  /** Tenant-level events use `{ type: 'tenant', id: tenantId, revision: 0 }`. */
  aggregate: EventAggregate;
  occurredAt: Instant;
  correlationId: CorrelationId;
  causationId: string | null;
  dataOrigin: DataOrigin;
  /** Demo namespace (`demo:<name>`); absent for LIVE data (S00 §19.12). */
  namespace?: string;
  data: D;
};

function zPrefixedId<P extends IdPrefix>(prefix: P) {
  return z.custom<PrefixedId<P>>(
    (value) => typeof value === 'string' && parseId(value, prefix).ok,
    `Expected a ${prefix}_ id`,
  );
}

const envelopeShape = {
  eventId: zPrefixedId('obx'),
  eventType: z.string().regex(EVENT_TYPE_PATTERN),
  schemaVersion: z.string().regex(/^[1-9]\d{0,3}$/),
  tenantId: zPrefixedId('tnt'),
  aggregate: z.strictObject({
    type: z.string().regex(AGGREGATE_NAME_PATTERN),
    id: z.string().refine((value) => parseId(value).ok, 'Expected a prefixed ULID'),
    revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  }),
  occurredAt: z.custom<Instant>(
    (value) => typeof value === 'string' && parseInstant(value).ok,
    'Expected an ISO-8601 UTC instant',
  ),
  correlationId: z.custom<CorrelationId>(
    (value) => typeof value === 'string' && isCorrelationId(value),
    'Expected a cor_ id',
  ),
  causationId: z.string().min(1).max(128).nullable(),
  dataOrigin: DataOrigin,
  namespace: z.string().min(1).max(64).optional(),
};

/** Envelope with opaque `data`, for routing before the event type is known. Ignores unknown keys. */
export const DomainEventEnvelope = z.object({ ...envelopeShape, data: z.unknown() });

export class EventDefinitionError extends Error {
  constructor(eventKey: string, problems: readonly string[]) {
    super(`Invalid event definition ${eventKey}: ${problems.join('; ')}`);
    this.name = 'EventDefinitionError';
  }
}

export class EventSizeError extends Error {
  constructor(eventKey: string, bytes: number, maxBytes: number) {
    super(`Event ${eventKey} is ${String(bytes)} bytes; the limit is ${String(maxBytes)}`);
    this.name = 'EventSizeError';
  }
}

export type EventDefinition<T extends string = string, D extends z.ZodType = z.ZodType> = {
  readonly type: T;
  readonly schemaVersion: number;
  readonly producer: SpecId;
  readonly data: D;
  readonly maxBytes: number;
  /** Registry key, `type@schemaVersion`. */
  readonly key: string;
  /** Producer-side: strict envelope and data, exact type and version, size-limited. */
  build(
    event: Omit<DomainEvent<T, z.input<D>>, 'eventType' | 'schemaVersion'>,
  ): DomainEvent<T, z.output<D>>;
  /** Consumer-side: accepts additive envelope and top-level `data` fields from newer producers. */
  parse(value: unknown): DomainEvent<T, z.output<D>>;
};

export function defineEvent<T extends string, D extends z.ZodType>(def: {
  type: T;
  schemaVersion: number;
  producer: SpecId;
  data: D;
  maxBytes?: number;
}): EventDefinition<T, D> {
  const maxBytes = def.maxBytes ?? EVENT_DEFAULT_MAX_BYTES;
  const key = `${def.type}@${String(def.schemaVersion)}`;
  const problems = [
    ...(EVENT_TYPE_PATTERN.test(def.type) ? [] : ['type must be PascalCase']),
    ...(Number.isInteger(def.schemaVersion) && def.schemaVersion >= 1
      ? []
      : ['schemaVersion must be a positive integer']),
    ...(SPEC_ID_PATTERN.test(def.producer) ? [] : ['producer must be a spec id S00–S23']),
    ...(Number.isInteger(maxBytes) && maxBytes > 0 && maxBytes <= EVENT_MAX_BYTES_LIMIT
      ? []
      : [`maxBytes must be 1–${String(EVENT_MAX_BYTES_LIMIT)}`]),
    ...dataSchemaProblems(def.data, 'data'),
  ];
  if (problems.length > 0) throw new EventDefinitionError(key, problems);

  const fixed = {
    eventType: z.literal(def.type),
    schemaVersion: z.literal(String(def.schemaVersion)),
  };
  const producerSchema = z.strictObject({ ...envelopeShape, ...fixed, data: def.data });
  const consumerSchema = z.object({ ...envelopeShape, ...fixed, data: lenient(def.data) });

  return {
    type: def.type,
    schemaVersion: def.schemaVersion,
    producer: def.producer,
    data: def.data,
    maxBytes,
    key,
    build(event) {
      const built = producerSchema.parse({
        ...event,
        eventType: def.type,
        schemaVersion: String(def.schemaVersion),
      }) as DomainEvent<T, z.output<D>>;
      const bytes = utf8ToBytes(canonicalize(built)).length;
      if (bytes > maxBytes) throw new EventSizeError(key, bytes, maxBytes);
      return built;
    },
    parse(value) {
      return consumerSchema.parse(value) as DomainEvent<T, z.output<D>>;
    },
  };
}

/** Strips unknown top-level `data` keys instead of rejecting them. */
function lenient(schema: z.ZodType): z.ZodType {
  return schema instanceof z.ZodObject ? z.object(schema.shape) : schema;
}

/**
 * Structural checks for S02-DR-102: no forbidden field names, every string bounded to 512
 * characters, and no untyped (`unknown`/`any`) or non-JSON (`date`) members.
 */
export function dataSchemaProblems(schema: z.ZodType, path: string): string[] {
  const def = schema.def as unknown as {
    type: string;
    innerType?: z.ZodType;
    element?: z.ZodType;
    options?: readonly z.ZodType[];
    valueType?: z.ZodType;
    in?: z.ZodType;
  };
  switch (def.type) {
    case 'object': {
      const shape = (schema as z.ZodObject).shape as Record<string, z.ZodType>;
      return Object.entries(shape).flatMap(([name, child]) => [
        ...((FORBIDDEN_EVENT_FIELD_NAMES as readonly string[]).includes(name)
          ? [`${path}.${name} is a forbidden field name`]
          : []),
        ...dataSchemaProblems(child, `${path}.${name}`),
      ]);
    }
    case 'string': {
      const max = (schema as z.ZodString).maxLength;
      return max !== null && max <= EVENT_STRING_MAX_LENGTH
        ? []
        : [`${path} must be a string with max ≤ ${String(EVENT_STRING_MAX_LENGTH)}`];
    }
    case 'optional':
    case 'nullable':
    case 'default':
    case 'readonly':
    case 'nonoptional':
      return def.innerType ? dataSchemaProblems(def.innerType, path) : [];
    case 'array':
      return def.element ? dataSchemaProblems(def.element, `${path}[]`) : [];
    case 'union':
      return (def.options ?? []).flatMap((option) => dataSchemaProblems(option, path));
    case 'record':
      return def.valueType ? dataSchemaProblems(def.valueType, `${path}{}`) : [];
    case 'pipe':
      return def.in ? dataSchemaProblems(def.in, path) : [];
    case 'unknown':
    case 'any':
      return [`${path} must be typed (no unknown/any)`];
    case 'date':
      return [`${path} must be an Instant string, not a Date`];
    default:
      return [];
  }
}
