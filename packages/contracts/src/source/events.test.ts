import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { buildEventRegistry } from '../event-registry.js';
import type { CorrelationId, PrefixedId, TenantId } from '../ids.js';
import { formatInstant } from '../time.js';
import {
  ClauseReviewRecorded,
  SOURCE_EVENTS,
  SourceImported,
  SourceSyncFailed,
  SourceSyncRecovered,
  SourceVersionDetected,
  sourceEventDataJsonSchemas,
} from './events.js';

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const TENANT = `tnt_${ULID}` as TenantId;
const HASH = `sha256:${'a'.repeat(64)}`;
const AT = formatInstant(new Date('2026-12-11T09:30:00.000Z'));

const envelope = {
  eventId: `obx_${ULID}` as PrefixedId<'obx'>,
  tenantId: TENANT,
  aggregate: { type: 'source', id: `src_${ULID}`, revision: 1 },
  occurredAt: AT,
  correlationId: `cor_${ULID}` as CorrelationId,
  causationId: null,
  dataOrigin: 'LIVE' as const,
};

const imported = {
  sourceId: `src_${ULID}`,
  snapshotId: `snp_${ULID}`,
  sourceVersion: 7,
  sourceType: 'CONFLUENCE_PAGE',
  contentHash: HASH,
  clauseCount: 24,
  normalizerVersion: 'norm@1.0.0',
  segmenterVersion: 'seg@1.0.0',
} as const;

/** Free-text field names that S04-DR-130 keeps out of events (beyond the S02 forbidden list). */
const FREE_TEXT = [
  'title',
  'text',
  'url',
  'webUrl',
  'headingPath',
  'heading',
  'name',
  'rationale',
  'note',
  'body',
  'content',
  'html',
  'summary',
  'displayName',
  'email',
  'detail',
  'message',
];

/** Every property name a JSON Schema can produce, at any depth. */
function propertyNames(node: unknown, out = new Set<string>()): Set<string> {
  if (typeof node !== 'object' || node === null) return out;
  const record = node as Record<string, unknown>;
  const properties = record['properties'];
  if (typeof properties === 'object' && properties !== null) {
    for (const [name, child] of Object.entries(properties)) {
      out.add(name);
      propertyNames(child, out);
    }
  }
  for (const key of ['items', 'additionalProperties', 'anyOf', 'oneOf', 'allOf', '$defs']) {
    const child = record[key];
    if (Array.isArray(child)) child.forEach((c) => propertyNames(c, out));
    else if (typeof child === 'object' && child !== null) {
      if (key === '$defs') Object.values(child).forEach((c) => propertyNames(c, out));
      else propertyNames(child, out);
    }
  }
  return out;
}

describe('source events', () => {
  it('are the catalogued S04 events', () => {
    expect([...buildEventRegistry(SOURCE_EVENTS).keys()]).toEqual([
      'SourceImported@1',
      'SourceVersionDetected@1',
      'SourceSyncFailed@1',
      'SourceSyncRecovered@1',
      'ClauseReviewRecorded@1',
    ]);
  });

  it('emit a JSON Schema per event payload, closed to unknown fields', () => {
    const schemas = sourceEventDataJsonSchemas();
    expect(Object.keys(schemas)).toEqual(SOURCE_EVENTS.map((e) => e.key));
    for (const definition of SOURCE_EVENTS) {
      const schema = schemas[definition.key];
      expect(schema).toMatchObject({ type: 'object', additionalProperties: false });
      const required = (schema?.['required'] ?? []) as string[];
      const shape: Record<string, z.ZodType> = definition.data.shape;
      const optional = Object.entries(shape)
        .filter(([, field]) => field.safeParse(undefined).success)
        .map(([name]) => name);
      expect([...required, ...optional].sort()).toEqual(Object.keys(definition.data.shape).sort());
    }
    expect(schemas['SourceImported@1']).toMatchObject({
      properties: { contentHash: { type: 'string', pattern: '^sha256:[0-9a-f]{64}$' } },
    });
  });

  it('carry no free-text title, URL, heading or body fields (S04-DR-130)', () => {
    for (const [key, schema] of Object.entries(sourceEventDataJsonSchemas())) {
      const leaked = [...propertyNames(schema)].filter((name) => FREE_TEXT.includes(name));
      expect({ key, leaked }).toEqual({ key, leaked: [] });
    }
  });

  it('build SourceImported and refuse a title riding along', () => {
    expect(SourceImported.build({ ...envelope, data: imported }).data).toEqual(imported);
    expect(() =>
      SourceImported.build({ ...envelope, data: { ...imported, title: 'SOP' } as never }),
    ).toThrow();
    expect(() =>
      SourceImported.build({ ...envelope, data: { ...imported, contentHash: 'abc' } }),
    ).toThrow();
  });

  it('parse additive fields from newer producers on the consumer side', () => {
    const built = SourceImported.build({ ...envelope, data: imported });
    const newer = { ...built, data: { ...built.data, futureField: 3 }, futureEnvelope: true };
    expect(SourceImported.parse(newer).data).toEqual(imported);
  });

  it('keep detection times apart and allow a never-imported source', () => {
    const data = {
      sourceId: `src_${ULID}`,
      sourceType: 'CONFLUENCE_PAGE',
      externalId: '98765',
      priorVersion: 3,
      newVersion: 6,
      skippedVersions: 2,
      lastImportedVersion: null,
      editedAt: AT,
      detectedAt: AT,
      observedVia: 'PRODUCT_EVENT',
      eventReceivedAt: AT,
    } as const;
    expect(() => SourceVersionDetected.build({ ...envelope, data })).not.toThrow();
    expect(() =>
      SourceVersionDetected.build({
        ...envelope,
        data: { ...data, observedVia: 'WEBHOOK' as never },
      }),
    ).toThrow();
  });

  it('describe sync failures, recoveries and clause reviews with enums only', () => {
    expect(() =>
      SourceSyncFailed.build({
        ...envelope,
        data: {
          sourceId: `src_${ULID}`,
          reason: 'APP_ACCESS_LOST',
          status: 'ACCESS_LOST',
          consecutiveFailures: 1,
        },
      }),
    ).not.toThrow();
    expect(() =>
      SourceSyncRecovered.build({
        ...envelope,
        data: { sourceId: `src_${ULID}`, previousStatus: 'FAILED', lastSuccessfulCheckAt: AT },
      }),
    ).not.toThrow();
    const review = {
      reviewId: `clr_${ULID}`,
      clauseId: `cls_${ULID}`,
      procedureId: `prc_${ULID}`,
      snapshotId: `snp_${ULID}`,
      status: 'MAPPED_RULE',
      previousStatus: 'UNREVIEWED',
      material: true,
      carryForward: false,
    } as const;
    expect(() => ClauseReviewRecorded.build({ ...envelope, data: review })).not.toThrow();
    expect(() =>
      ClauseReviewRecorded.build({
        ...envelope,
        data: { ...review, status: 'MAPPED' as never },
      }),
    ).toThrow();
  });
});
