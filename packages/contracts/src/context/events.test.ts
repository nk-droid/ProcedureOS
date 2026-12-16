import { describe, expect, it } from 'vitest';
import { buildEventRegistry } from '../event-registry.js';
import type { CorrelationId, PrefixedId, TenantId } from '../ids.js';
import type { Instant } from '../time.js';
import {
  CONTEXT_EVENTS,
  ContextSnapshotRecorded,
  ContextStaleDetected,
  SubjectMappingChanged,
} from './events.js';
import { contextEventJsonSchemas, contextModelJsonSchemas } from './json-schemas.js';

/** T05-004: event payload schemas and their JSON Schemas (design §4.5, S05-DR-171). */

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const TENANT = `tnt_${ULID}` as TenantId;
const HASH = `sha256:${'a'.repeat(64)}`;

const envelope = {
  eventId: `obx_${ULID}` as PrefixedId<'obx'>,
  tenantId: TENANT,
  aggregate: { type: 'context_snapshot', id: `css_${ULID}`, revision: 0 },
  occurredAt: '2026-12-16T09:30:00.000Z' as Instant,
  correlationId: `cor_${ULID}` as CorrelationId,
  causationId: null,
  dataOrigin: 'LIVE' as const,
};

const recorded = {
  snapshotId: `css_${ULID}`,
  runId: `run_${ULID}`,
  contractVersion: '1.0.0',
  contractId: `cct_${ULID}`,
  purpose: 'CHECKPOINT' as const,
  checkpoint: 'RUN_START' as const,
  state: 'unknown' as const,
  coverageSummary: { qualityFindingRegister: 'ACCESS_LIMITED' as const },
  hash: HASH,
  live: true,
  dataOrigin: 'LIVE' as const,
  changedFields: ['qualityContext.applicableUnresolvedFinding'],
};

/** Every property name of a JSON Schema document, at any depth. */
function propertyNames(node: unknown, out: string[] = []): string[] {
  if (node === null || typeof node !== 'object') return out;
  for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'properties' && child !== null && typeof child === 'object') {
      out.push(...Object.keys(child));
    }
    propertyNames(child, out);
  }
  return out;
}

/** String schemas without a bound (`maxLength`, `const` or `enum`). */
function unboundedStrings(node: unknown, path = '$'): string[] {
  if (node === null || typeof node !== 'object') return [];
  const record = node as Record<string, unknown>;
  const own =
    record['type'] === 'string' &&
    record['maxLength'] === undefined &&
    record['const'] === undefined &&
    record['enum'] === undefined
      ? [path]
      : [];
  return [
    ...own,
    ...Object.entries(record).flatMap(([key, child]) => unboundedStrings(child, `${path}.${key}`)),
  ];
}

describe('context events', () => {
  it('are the catalogued S05 events', () => {
    expect([...buildEventRegistry(CONTEXT_EVENTS).keys()]).toEqual([
      'ContextSnapshotRecorded@1',
      'ContextStaleDetected@1',
      'SubjectMappingChanged@1',
    ]);
  });

  it('build with IDs, enums, hashes and counts', () => {
    expect(() => ContextSnapshotRecorded.build({ ...envelope, data: recorded })).not.toThrow();
    expect(() =>
      ContextStaleDetected.build({
        ...envelope,
        data: {
          runId: `run_${ULID}`,
          contractId: `cct_${ULID}`,
          snapshotId: `css_${ULID}`,
          reason: 'SOURCE_VERSION_CHANGED',
          objectKeys: ['confluence:page:98304'],
          objectKeyCount: 1,
          changedFields: [],
          detectedAt: '2026-12-16T09:31:00.000Z',
          sourceEventId: `obx_${ULID}`,
        },
      }),
    ).not.toThrow();
    expect(() =>
      SubjectMappingChanged.build({
        ...envelope,
        data: {
          mappingId: `smp_${ULID}`,
          lineageId: `smp_${ULID}`,
          version: 1,
          canonicalKind: 'SUPPLIER_SITE',
          change: 'CONFLICT_DETECTED',
        },
      }),
    ).not.toThrow();
  });

  it('are never recorded for SANDBOX or DISCOVERY snapshots', () => {
    for (const purpose of ['SANDBOX', 'DISCOVERY']) {
      expect(() =>
        ContextSnapshotRecorded.build({ ...envelope, data: { ...recorded, purpose } as never }),
      ).toThrow();
    }
  });

  it('reject titles, values and more than 50 object keys', () => {
    expect(() =>
      ContextSnapshotRecorded.build({
        ...envelope,
        data: { ...recorded, title: 'NCR-204' } as never,
      }),
    ).toThrow();
    expect(() =>
      ContextStaleDetected.build({
        ...envelope,
        data: {
          runId: `run_${ULID}`,
          contractId: `cct_${ULID}`,
          snapshotId: `css_${ULID}`,
          reason: 'OBJECT_CHANGED',
          objectKeys: Array.from({ length: 51 }, (_, i) => `jira:issue:${String(i + 1)}`),
          objectKeyCount: 51,
          changedFields: [],
          detectedAt: '2026-12-16T09:31:00.000Z',
        },
      }),
    ).toThrow();
  });

  it('pass additive fields through on consumers', () => {
    const built = ContextSnapshotRecorded.build({ ...envelope, data: recorded });
    const newer = { ...built, data: { ...built.data, coverageVersion: 2 } };
    expect(ContextSnapshotRecorded.parse(newer).data).toEqual(built.data);
  });
});

describe('JSON Schemas', () => {
  it('describe every event payload without free-text title or value fields', () => {
    const schemas = contextEventJsonSchemas();
    expect(Object.keys(schemas)).toEqual([
      'ContextSnapshotRecorded@1',
      'ContextStaleDetected@1',
      'SubjectMappingChanged@1',
    ]);
    for (const schema of Object.values(schemas)) {
      const names = propertyNames(schema);
      for (const forbidden of [
        'title',
        'value',
        'values',
        'summary',
        'description',
        'body',
        'jql',
      ]) {
        expect(names).not.toContain(forbidden);
      }
      expect(unboundedStrings(schema)).toEqual([]);
      expect(schema['additionalProperties']).toBe(false);
    }
  });

  it('publish the context models', () => {
    const models = contextModelJsonSchemas();
    expect(Object.keys(models).sort()).toEqual([
      'ContextContractV1',
      'ContextDeclarationV1',
      'ContextRegistrySnapshotV1',
      'FactSchemaV1',
    ]);
    const contract = models['ContextContractV1'] as {
      properties: Record<string, Record<string, unknown>>;
    };
    expect(contract.properties['noResultsMeansClear']).toMatchObject({ const: false });
    expect(contract.properties['negativeFactRule']).toMatchObject({
      const: 'approved_coverage_and_source_verification',
    });
  });
});
