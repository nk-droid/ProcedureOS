import {
  ExternalValuesResult,
  ScopeResolution,
  SubjectResolutionResult,
} from '@procedureos/contracts';
import type { Instant, ResolveSubjectQuery, TenantId, Tx } from '@procedureos/contracts';
import { DomainRejection, UlidGenerator } from '@procedureos/kernel';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SubjectResolution } from '../../src/modules/context/index.js';
import { insertSubjectMapping } from '../../src/modules/context/infra/subject-mapping-repository.js';
import type { NewSubjectMapping } from '../../src/modules/context/infra/subject-mapping-repository.js';

/**
 * T05-008: the `SubjectResolution` contract for S13 (IF-17) against PostgreSQL. Every result
 * parses with the published schema; S05-AC-003, the resolution part of S05-AC-004 and S05-AC-006
 * hold; values resolve per kind and after ASCII trimming.
 */
const at = (iso: string) => iso as Instant;
const DEC_10 = at('2026-12-10T00:00:00.000Z');
const DEC_15 = at('2026-12-15T00:00:00.000Z');
const DEC_20 = at('2026-12-20T00:00:00.000Z');

const ids = new UlidGenerator();
const resolution = new SubjectResolution();
let tdb: TestDatabase;
let tenant: TenantId;

const inTenant = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(trustedContext({ tenantId: tenant, correlationId: ids.next('cor') }), {}, fn);

async function provisionTenant(cloudId: string): Promise<TenantId> {
  const [row] = await tdb.postgres.sql<{ tenant_id: TenantId }>(
    `SELECT tenant_id FROM tenancy.provision_tenant($1, $2, 'development', 'aws:us-west-2', NULL,
       $3, $4, $5, 'JIRA', 'ari:cloud:ecosystem::app/pos', 'env-1', '1.0.0', NULL,
       'FIRST_INVOCATION')`,
    [
      ids.next('tnt'),
      cloudId,
      ids.next('ins'),
      `installation-${cloudId}`,
      `ari:cloud:jira::site/${cloudId}`,
    ],
    'pos_app',
  );
  if (row === undefined) throw new Error('provision_tenant returned no row');
  return row.tenant_id;
}

const REVIEW = {
  mappingMethod: 'REVIEWED_MAPPING' as const,
  rationale: 'Confirmed against the supplier master record.',
  reviewedBy: 'user:557058:reviewer',
  reviewedAt: DEC_10,
};

const map = (overrides: Partial<NewSubjectMapping>) =>
  inTenant((tx) =>
    insertSubjectMapping(tx, tenant, {
      id: ids.next('smp'),
      canonicalKind: 'SUPPLIER_SITE',
      canonicalId: 'SUP-ACME-SITE-01',
      externalSystem: 'JIRA',
      externalRefType: 'JIRA_FIELD_VALUE',
      externalFieldKey: 'customfield_10042',
      externalValue: 'Acme Plant 1',
      mappingMethod: 'STABLE_ID_EXACT',
      proposedBy: 'user:557058:proposer',
      proposedAt: DEC_10,
      validFrom: DEC_10,
      createdAt: DEC_10,
      ...overrides,
    }),
  );

const query = (overrides: Partial<ResolveSubjectQuery> = {}): ResolveSubjectQuery => ({
  canonicalKind: 'SUPPLIER_SITE',
  externalSystem: 'JIRA',
  externalRefType: 'JIRA_FIELD_VALUE',
  externalFieldKey: 'customfield_10042',
  externalValue: 'Acme Plant 1',
  at: DEC_15,
  ...overrides,
});

const resolve = async (q: ResolveSubjectQuery, stableIdExact = false) => {
  const result = await inTenant((tx) =>
    resolution.resolveSubject(tx, tenant, q, { stableIdExact }),
  );
  return SubjectResolutionResult.parse(result);
};

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  tenant = await provisionTenant('cloud-a');
});

describe('resolveSubject (S13 contract)', () => {
  it('resolves a stable-ID field value and a reviewed component mapping (S05-AC-003)', async () => {
    await expect(
      resolve(query({ externalValue: 'SUP-ACME-SITE-01 ' }), true),
    ).resolves.toMatchObject({ state: 'RESOLVED', canonicalIds: ['SUP-ACME-SITE-01'] });

    const component = await map({
      ...REVIEW,
      canonicalKind: 'COMPONENT_REVISION',
      canonicalId: 'BRK-17/C',
      externalFieldKey: 'customfield_10050',
      externalValue: 'Brake bracket 17 rev C',
    });
    await expect(
      resolve(
        query({
          canonicalKind: 'COMPONENT_REVISION',
          externalFieldKey: 'customfield_10050',
          externalValue: 'Brake bracket 17 rev C',
        }),
      ),
    ).resolves.toEqual({
      state: 'RESOLVED',
      canonicalIds: ['BRK-17/C'],
      mappings: [{ id: component.id, version: 1, method: 'REVIEWED_MAPPING', validFrom: DEC_10 }],
      candidates: [],
    });
  });

  it('gives only CANDIDATE_ONLY for an unreviewed candidate (S05-AC-003)', async () => {
    const fuzzy = await map({
      mappingMethod: 'UNREVIEWED_CANDIDATE',
      suggestedBy: 'FUZZY_MATCH',
      similarity: 0.91,
      canonicalKind: 'COMPONENT',
      canonicalId: 'BRK-17',
      externalValue: 'Brake bracket 17',
    });
    await expect(
      resolve(query({ canonicalKind: 'COMPONENT', externalValue: 'Brake bracket 17' })),
    ).resolves.toEqual({
      state: 'CANDIDATE_ONLY',
      canonicalIds: [],
      mappings: [],
      candidates: [{ id: fuzzy.id, canonicalId: 'BRK-17', suggestedBy: 'FUZZY_MATCH' }],
    });
  });

  it('is AMBIGUOUS for one value reviewed to two sites (S05-AC-004)', async () => {
    const a = await map({ ...REVIEW });
    const b = await map({ ...REVIEW, canonicalId: 'SUP-ACME-SITE-02' });
    const result = await resolve(query());
    expect(result.state).toBe('AMBIGUOUS');
    expect(result.canonicalIds).toEqual(['SUP-ACME-SITE-01', 'SUP-ACME-SITE-02']);
    expect(result.mappings.map((m) => m.id)).toEqual([a.id, b.id].sort());
  });

  it('is EXPIRED at the end of [10 Dec, 20 Dec) (S05-AC-006)', async () => {
    await map({ ...REVIEW, validUntil: DEC_20 });
    await expect(resolve(query({ at: DEC_20 }))).resolves.toMatchObject({
      state: 'EXPIRED',
      canonicalIds: [],
    });
    await expect(resolve(query({ at: at('2026-12-19T23:59:59.999Z') }))).resolves.toMatchObject({
      state: 'RESOLVED',
    });
  });

  it('resolves the same value per kind and after ASCII trimming', async () => {
    await map({ canonicalKind: 'SUPPLIER', canonicalId: 'SUP-ACME' });
    await map({ canonicalKind: 'SUPPLIER_SITE', canonicalId: 'SUP-ACME-SITE-01' });
    await expect(
      resolve(query({ canonicalKind: 'SUPPLIER', externalValue: 'Acme Plant 1\t ' })),
    ).resolves.toMatchObject({ state: 'RESOLVED', canonicalIds: ['SUP-ACME'] });
    await expect(resolve(query({ externalValue: ' Acme Plant 1' }))).resolves.toMatchObject({
      state: 'RESOLVED',
      canonicalIds: ['SUP-ACME-SITE-01'],
    });
    await expect(resolve(query({ externalValue: 'acme plant 1' }))).resolves.toMatchObject({
      state: 'UNMAPPED',
    });
  });

  it('refuses a malformed query with VALIDATION_FAILED', async () => {
    const error: unknown = await inTenant((tx) =>
      resolution.resolveSubject(tx, tenant, { ...query(), externalFieldKey: 'Supplier Site' }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DomainRejection);
    expect((error as DomainRejection).code).toBe('VALIDATION_FAILED');
  });
});

describe('resolveScopeDimensions and externalValuesFor', () => {
  it('resolves each dimension independently', async () => {
    const site = await map({ ...REVIEW });
    const result = await inTenant((tx) =>
      resolution.resolveScopeDimensions(tx, tenant, {
        dimensions: [
          { dimension: 'supplier', canonicalKind: 'SUPPLIER', canonicalId: 'SUP-ACME' },
          {
            dimension: 'supplierSite',
            canonicalKind: 'SUPPLIER_SITE',
            external: {
              system: 'JIRA',
              refType: 'JIRA_FIELD_VALUE',
              fieldKey: 'customfield_10042',
              value: 'Acme Plant 1',
            },
          },
          { dimension: 'receivingPlant', canonicalKind: 'RECEIVING_PLANT' },
        ],
        at: DEC_15,
      }),
    );
    expect(ScopeResolution.parse(result)).toEqual({
      dimensions: [
        {
          dimension: 'supplier',
          state: 'RESOLVED',
          canonicalId: 'SUP-ACME',
          mappingIds: [],
          mappingVersions: [],
        },
        {
          dimension: 'supplierSite',
          state: 'RESOLVED',
          canonicalId: 'SUP-ACME-SITE-01',
          mappingIds: [site.id],
          mappingVersions: [1],
        },
        {
          dimension: 'receivingPlant',
          state: 'UNMAPPED',
          canonicalId: null,
          mappingIds: [],
          mappingVersions: [],
        },
      ],
      resolved: false,
    });
  });

  it('lists the external values of a canonical subject at t', async () => {
    const current = await map({ ...REVIEW, externalValue: 'Acme Plant 1 ' });
    await map({ ...REVIEW, externalValue: 'Acme Old Plant', validUntil: DEC_15 });
    const result = await inTenant((tx) =>
      resolution.externalValuesFor(tx, tenant, {
        canonicalKind: 'SUPPLIER_SITE',
        canonicalId: 'SUP-ACME-SITE-01',
        externalSystem: 'JIRA',
        at: DEC_15,
      }),
    );
    expect(ExternalValuesResult.parse(result)).toEqual({
      values: ['Acme Plant 1'],
      mappingIds: [current.id],
      state: 'RESOLVED',
    });
  });
});
