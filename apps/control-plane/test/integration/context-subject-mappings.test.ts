import type { Instant, TenantId, Tx } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  closeSubjectMapping,
  findSubjectMapping,
  insertSubjectMapping,
  listByCanonical,
  lookupByExternalValue,
  setConflictStatus,
  setSubjectMappingStatus,
} from '../../src/modules/context/infra/subject-mapping-repository.js';
import type { NewSubjectMapping } from '../../src/modules/context/infra/subject-mapping-repository.js';

/**
 * T05-007: the subject mapping repository (S05 design §3.4). Versions chain in a lineage, an
 * interval closes once, conflicts are flagged on every row involved, and lookups at time t see
 * only rows that had begun by t, across tenants never.
 */
const at = (iso: string) => iso as Instant;
const DEC_10 = at('2026-12-10T00:00:00.000Z');
const DEC_15 = at('2026-12-15T00:00:00.000Z');
const DEC_20 = at('2026-12-20T00:00:00.000Z');

const ids = new UlidGenerator();
let tdb: TestDatabase;
let tenant: TenantId;
let other: TenantId;

const inTenant = <T>(tenantId: TenantId, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  tdb.db.withTenantTx(trustedContext({ tenantId, correlationId: ids.next('cor') }), {}, fn);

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

const site = (overrides: Partial<NewSubjectMapping> = {}): NewSubjectMapping => ({
  id: ids.next('smp'),
  canonicalKind: 'SUPPLIER_SITE',
  canonicalId: 'SUP-ACME-SITE-01',
  externalSystem: 'JIRA',
  externalRefType: 'JIRA_FIELD_VALUE',
  externalFieldKey: 'customfield_10042',
  externalValue: 'SUP-ACME-SITE-01',
  mappingMethod: 'STABLE_ID_EXACT',
  proposedBy: 'user:557058:proposer',
  proposedAt: DEC_10,
  validFrom: DEC_10,
  createdAt: DEC_10,
  ...overrides,
});

const lookup = {
  canonicalKind: 'SUPPLIER_SITE' as const,
  externalSystem: 'JIRA' as const,
  externalRefType: 'JIRA_FIELD_VALUE' as const,
  externalFieldKey: 'customfield_10042',
  externalValue: 'SUP-ACME-SITE-01',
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
  other = await provisionTenant('cloud-b');
});

describe('subject mapping repository', () => {
  it('inserts a lineage and its next version, normalizing the value', async () => {
    const first = await inTenant(tenant, (tx) =>
      insertSubjectMapping(tx, tenant, site({ externalValue: ' SUP-ACME-SITE-01\t' })),
    );
    expect(first).toMatchObject({
      lineageId: first.id,
      version: 1,
      supersedesId: null,
      externalValue: ' SUP-ACME-SITE-01\t',
      externalValueNorm: 'SUP-ACME-SITE-01',
      status: 'ACTIVE',
      conflictStatus: 'NONE',
      validUntil: null,
    });
    const second = await inTenant(tenant, async (tx) => {
      await closeSubjectMapping(tx, tenant, first.id, {
        validUntil: DEC_15,
        status: 'SUPERSEDED',
        at: DEC_15,
      });
      return insertSubjectMapping(
        tx,
        tenant,
        site({
          supersedes: first,
          mappingMethod: 'REVIEWED_MAPPING',
          rationale: 'Confirmed against the supplier master record.',
          reviewedBy: 'user:557058:reviewer',
          reviewedAt: DEC_15,
          validFrom: DEC_15,
          createdAt: DEC_15,
        }),
      );
    });
    expect(second).toMatchObject({
      lineageId: first.id,
      version: 2,
      supersedesId: first.id,
      validFrom: DEC_15,
    });
    expect(await inTenant(tenant, (tx) => findSubjectMapping(tx, tenant, first.id))).toMatchObject({
      status: 'SUPERSEDED',
      validUntil: DEC_15,
      updatedAt: DEC_15,
    });
  });

  it('closes an interval once', async () => {
    const row = await inTenant(tenant, (tx) => insertSubjectMapping(tx, tenant, site()));
    const close = { validUntil: DEC_20, at: DEC_15 };
    await expect(
      inTenant(tenant, (tx) => closeSubjectMapping(tx, tenant, row.id, close)),
    ).resolves.toMatchObject({ validUntil: DEC_20, status: 'ACTIVE' });
    await expect(
      inTenant(tenant, (tx) => closeSubjectMapping(tx, tenant, row.id, close)),
    ).resolves.toBeNull();
  });

  it('flags a conflict on every row involved and sets status', async () => {
    const a = await inTenant(tenant, (tx) => insertSubjectMapping(tx, tenant, site()));
    const b = await inTenant(tenant, (tx) =>
      insertSubjectMapping(tx, tenant, site({ canonicalId: 'SUP-ACME-SITE-02' })),
    );
    const flagged = await inTenant(tenant, (tx) =>
      setConflictStatus(tx, tenant, [a.id, b.id], 'CONFLICT_DETECTED', DEC_15),
    );
    expect(flagged.map((r) => [r.id, r.conflictStatus])).toEqual(
      [a.id, b.id].sort().map((id) => [id, 'CONFLICT_DETECTED']),
    );
    await expect(
      inTenant(tenant, (tx) => setSubjectMappingStatus(tx, tenant, b.id, 'RETIRED', DEC_15)),
    ).resolves.toMatchObject({ status: 'RETIRED' });
  });

  it('looks up the rows begun by t, by kind, ref type and field', async () => {
    const valid = await inTenant(tenant, (tx) => insertSubjectMapping(tx, tenant, site()));
    await inTenant(tenant, async (tx) => {
      await insertSubjectMapping(tx, tenant, site({ validFrom: DEC_20, canonicalId: 'SUP-LATER' }));
      await insertSubjectMapping(
        tx,
        tenant,
        site({ canonicalKind: 'SUPPLIER', canonicalId: 'SUP-ACME' }),
      );
      await insertSubjectMapping(tx, tenant, site({ externalFieldKey: 'customfield_10043' }));
      await insertSubjectMapping(
        tx,
        tenant,
        site({ status: 'PENDING_REVIEW', canonicalId: 'SUP-X' }),
      );
    });
    await inTenant(other, (tx) => insertSubjectMapping(tx, other, site()));
    const rows = await inTenant(tenant, (tx) =>
      lookupByExternalValue(tx, tenant, { ...lookup, externalValue: 'SUP-ACME-SITE-01 ' }, DEC_15),
    );
    expect(rows.map((r) => r.id)).toEqual([valid.id]);
  });

  it('lists the rows of a canonical subject and never another tenant’s', async () => {
    const mine = await inTenant(tenant, (tx) => insertSubjectMapping(tx, tenant, site()));
    await inTenant(other, (tx) => insertSubjectMapping(tx, other, site()));
    const canonical = {
      canonicalKind: 'SUPPLIER_SITE' as const,
      canonicalId: 'SUP-ACME-SITE-01',
      externalSystem: 'JIRA' as const,
    };
    const listed = await inTenant(tenant, (tx) => listByCanonical(tx, tenant, canonical, DEC_15));
    expect(listed.map((r) => r.id)).toEqual([mine.id]);
    expect(await inTenant(tenant, (tx) => findSubjectMapping(tx, other, mine.id))).toBeNull();
  });
});
