import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  DomainEventEnvelope,
  EVENT_DEFAULT_MAX_BYTES,
  EventDefinitionError,
  EventSizeError,
  FORBIDDEN_EVENT_FIELD_NAMES,
  defineEvent,
} from './events.js';
import type { CorrelationId, PrefixedId, TenantId } from './ids.js';
import { formatInstant } from './time.js';

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const TENANT = `tnt_${ULID}` as TenantId;

const FlagChanged = defineEvent({
  type: 'FeatureFlagChanged',
  schemaVersion: 1,
  producer: 'S02',
  data: z.strictObject({ flagKey: z.string().max(64), enabled: z.boolean() }),
});

const envelope = {
  eventId: `obx_${ULID}` as PrefixedId<'obx'>,
  tenantId: TENANT,
  aggregate: { type: 'feature_flag', id: `ffl_${ULID}`, revision: 2 },
  occurredAt: formatInstant(new Date('2026-12-16T09:30:00.000Z')),
  correlationId: `cor_${ULID}` as CorrelationId,
  causationId: null,
  dataOrigin: 'LIVE' as const,
};

describe('defineEvent', () => {
  it('builds the registry key and defaults maxBytes to 16 KiB', () => {
    expect(FlagChanged.key).toBe('FeatureFlagChanged@1');
    expect(FlagChanged.maxBytes).toBe(EVENT_DEFAULT_MAX_BYTES);
  });

  it.each(FORBIDDEN_EVENT_FIELD_NAMES)(
    'rejects the forbidden field name %s, even nested',
    (name) => {
      const nested = z.strictObject({ ref: z.strictObject({ [name]: z.string().max(10) }) });
      expect(() =>
        defineEvent({ type: 'SomethingHappened', schemaVersion: 1, producer: 'S02', data: nested }),
      ).toThrow(EventDefinitionError);
    },
  );

  it.each([
    ['an unbounded string', z.string()],
    ['a 513-character string', z.string().max(513)],
    ['an unbounded string in an array', z.array(z.string())],
    ['an optional unbounded string', z.string().optional()],
    ['an unknown member', z.unknown()],
    ['a Date', z.date()],
  ])('rejects data with %s', (_label, member) => {
    expect(() =>
      defineEvent({
        type: 'SomethingHappened',
        schemaVersion: 1,
        producer: 'S02',
        data: z.strictObject({ field: member }),
      }),
    ).toThrow(EventDefinitionError);
  });

  it.each([
    ['a camelCase type', { type: 'somethingHappened' }],
    ['schemaVersion 0', { schemaVersion: 0 }],
    ['an unknown producer', { producer: 'S99' as const }],
    ['maxBytes over 64 KiB', { maxBytes: 64 * 1024 + 1 }],
  ])('rejects %s', (_label, patch) => {
    expect(() =>
      defineEvent({
        type: 'SomethingHappened',
        schemaVersion: 1,
        producer: 'S02',
        data: z.strictObject({ n: z.number() }),
        ...patch,
      }),
    ).toThrow(EventDefinitionError);
  });
});

describe('EventDefinition.build', () => {
  it('fills type and version and validates strictly', () => {
    const event = FlagChanged.build({
      ...envelope,
      data: { flagKey: 'designer.v2', enabled: true },
    });
    expect(event).toMatchObject({ eventType: 'FeatureFlagChanged', schemaVersion: '1' });
    expect(DomainEventEnvelope.safeParse(event).success).toBe(true);
  });

  it('accepts tenant-level events with revision 0', () => {
    expect(() =>
      FlagChanged.build({
        ...envelope,
        aggregate: { type: 'tenant', id: TENANT, revision: 0 },
        data: { flagKey: 'k', enabled: false },
      }),
    ).not.toThrow();
  });

  it.each([
    ['an extra data field', { data: { flagKey: 'k', enabled: true, note: 'x' } }],
    ['an extra envelope field', { actor: 'someone' }],
    ['a non-obx event id', { eventId: `aud_${ULID}` }],
    ['an unprefixed aggregate id', { aggregate: { type: 'feature_flag', id: ULID, revision: 1 } }],
    [
      'a negative revision',
      { aggregate: { type: 'feature_flag', id: `ffl_${ULID}`, revision: -1 } },
    ],
    ['an unknown data origin', { dataOrigin: 'TEST' }],
    ['a non-canonical instant', { occurredAt: '2026-12-16T09:30:00Z' }],
  ])('rejects %s', (_label, patch) => {
    expect(() =>
      FlagChanged.build({ ...envelope, data: { flagKey: 'k', enabled: true }, ...patch } as never),
    ).toThrow(z.ZodError);
  });

  it('enforces maxBytes on the canonical form', () => {
    const Tiny = defineEvent({
      type: 'TinyEvent',
      schemaVersion: 1,
      producer: 'S02',
      maxBytes: 500,
      data: z.strictObject({ note: z.string().max(512) }),
    });
    expect(() => Tiny.build({ ...envelope, data: { note: 'x'.repeat(10) } })).not.toThrow();
    expect(() => Tiny.build({ ...envelope, data: { note: 'x'.repeat(200) } })).toThrow(
      EventSizeError,
    );
  });
});

describe('EventDefinition.parse', () => {
  const event = { ...envelope, eventType: 'FeatureFlagChanged', schemaVersion: '1' };

  it('ignores additive fields from newer producers', () => {
    const parsed = FlagChanged.parse({
      ...event,
      producedBy: 'newer',
      data: { flagKey: 'k', enabled: true, reason: 'NEW_FIELD' },
    });
    expect(parsed.data).toEqual({ flagKey: 'k', enabled: true });
    expect(parsed).not.toHaveProperty('producedBy');
  });

  it('still rejects a different type or version', () => {
    expect(() =>
      FlagChanged.parse({ ...event, schemaVersion: '2', data: { flagKey: 'k', enabled: true } }),
    ).toThrow(z.ZodError);
  });
});
