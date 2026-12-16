import type { TenantId } from '@procedureos/contracts';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  assessmentRow,
  contractRow,
  ids,
  lit,
  migrationSql,
  recordRow,
  tenantRow,
} from './evidence-fixtures.js';
import { contiguousMigrations } from './runtime-migrations-dir.js';

/**
 * T12-005: the evidence core tables (S12 design §3). Forced RLS keeps tenants apart; every table
 * is insert-only for `pos_app` (D-04); acceptance needs passing checks and a real method
 * (S12-DR-030); versions start a lineage and then follow it without gaps.
 */
let tdb: TestDatabase;
let tenantA: TenantId;
let tenantB: TenantId;

async function insert(table: string, row: Readonly<Record<string, unknown>>): Promise<void> {
  const columns = Object.keys(row);
  await tdb.postgres.sql(
    `INSERT INTO public.${table} (${columns.join(', ')})
     VALUES (${columns.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    Object.values(row),
  );
}
const asTenant = (tenantId: string, text: string) =>
  tdb.postgres.sql(`SET app.tenant_id = ${lit(tenantId)}; ${text}`, [], 'pos_app');

async function seed() {
  const contract = contractRow(tenantA);
  await insert('evidence_contracts', contract);
  const record = recordRow(tenantA, contract.id);
  await insert('evidence_records', record);
  return { contract, record };
}

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: contiguousMigrations() });
});
afterAll(async () => {
  await tdb.stop();
});
beforeEach(async () => {
  await tdb.reset();
  tenantA = ids.next('tnt');
  tenantB = ids.next('tnt');
  for (const tenant of [tenantA, tenantB]) await insert('tenants', tenantRow(tenant));
});

describe('migration', () => {
  it('applies a second time without error', async () => {
    await expect(
      tdb.postgres.sql(migrationSql('0025_evidence_core.sql'), [], 'pos_migrator'),
    ).resolves.toBeDefined();
  });
});

describe('tenant isolation', () => {
  it("returns none of tenant A's evidence to tenant B, even by ID", async () => {
    const { contract, record } = await seed();
    await insert('evidence_assessments', assessmentRow(tenantA, { ...record, id: record.id }));
    for (const [table, id] of [
      ['evidence_contracts', contract.id],
      ['evidence_records', record.id],
    ] as const) {
      expect(
        await asTenant(tenantB, `SELECT id FROM public.${table} WHERE id = ${lit(id)}`),
      ).toEqual([]);
      expect(
        await asTenant(tenantA, `SELECT id FROM public.${table} WHERE id = ${lit(id)}`),
      ).toEqual([{ id }]);
    }
    expect(await asTenant(tenantB, `SELECT id FROM public.evidence_assessments`)).toEqual([]);
  });

  it("refuses evidence that points at another tenant's contract", async () => {
    const { contract } = await seed();
    await expect(insert('evidence_records', recordRow(tenantB, contract.id))).rejects.toThrow(
      /evidence_records_contract_fk/,
    );
  });
});

describe('grants (D-04)', () => {
  it('denies UPDATE and DELETE on every evidence table to pos_app', async () => {
    const { record } = await seed();
    await insert('evidence_assessments', assessmentRow(tenantA, record));
    const updates: Record<string, string> = {
      evidence_contracts: `UPDATE public.evidence_contracts SET schema_version = '2'`,
      evidence_records: `UPDATE public.evidence_records SET reason = 'x'`,
      evidence_assessments: `UPDATE public.evidence_assessments SET acceptance = 'ACCEPTED'`,
    };
    for (const [table, update] of Object.entries(updates)) {
      await expect(asTenant(tenantA, update)).rejects.toThrow(/permission denied/);
      await expect(asTenant(tenantA, `DELETE FROM public.${table}`)).rejects.toThrow(
        /permission denied/,
      );
    }
  });
});

describe('acceptance rule (S12-DR-030)', () => {
  const accepted = (overrides: Record<string, unknown> = {}) => ({
    acceptance: 'ACCEPTED',
    applicability_result: 'PASS',
    verification_method: 'HUMAN_ATTESTED',
    ...overrides,
  });

  it('stores an ACCEPTED assessment whose checks pass and whose method is real', async () => {
    const { record } = await seed();
    await expect(
      insert('evidence_assessments', assessmentRow(tenantA, record, accepted())),
    ).resolves.toBeUndefined();
  });

  it.each([
    ['a failed schema check', { schema_result: 'FAIL' }],
    ['a failed applicability check', { applicability_result: 'FAIL' }],
    ['an unevaluated applicability check', { applicability_result: 'NOT_EVALUATED' }],
    ['a failed freshness check', { freshness_result: 'FAIL' }],
    ['a failed integrity check', { integrity_result: 'FAIL' }],
    ['a non-verifiable method', { verification_method: 'NOT_VERIFIABLE_BY_CONFIGURED_METHOD' }],
  ])('refuses an ACCEPTED assessment with %s', async (_name, patch) => {
    const { record } = await seed();
    await expect(
      insert('evidence_assessments', assessmentRow(tenantA, record, accepted(patch))),
    ).rejects.toThrow(/evidence_assessments_acceptance_rule_ck/);
  });

  it('lets a FAIL result sit in a REJECTED or PENDING assessment', async () => {
    const { record } = await seed();
    await expect(
      insert(
        'evidence_assessments',
        assessmentRow(tenantA, record, { acceptance: 'REJECTED', freshness_result: 'FAIL' }),
      ),
    ).resolves.toBeUndefined();
  });
});

describe('versions', () => {
  it('starts a lineage at version 1 with no predecessor', async () => {
    const { contract } = await seed();
    const orphan = recordRow(tenantA, contract.id, { version_no: 2 });
    await expect(insert('evidence_records', orphan)).rejects.toThrow(
      /evidence_records_first_version_ck/,
    );
    const stray = recordRow(tenantA, contract.id, { supersedes_id: ids.next('evd') });
    await expect(insert('evidence_records', stray)).rejects.toThrow(
      /evidence_records_first_version_ck/,
    );
  });

  it('refuses a duplicate (lineage, version) and a lineage that is not its first id', async () => {
    const { contract, record } = await seed();
    const again = recordRow(tenantA, contract.id, {
      lineage_id: record.lineage_id,
      supersedes_id: record.id,
      version_no: 1,
    });
    await expect(insert('evidence_records', again)).rejects.toThrow();
    const wrongLineage = recordRow(tenantA, contract.id, { lineage_id: ids.next('evd') });
    await expect(insert('evidence_records', wrongLineage)).rejects.toThrow(
      /evidence_records_first_version_ck/,
    );
  });

  it('stores version 2 naming its predecessor, and refuses a repeat of version 2', async () => {
    const { contract, record } = await seed();
    const next = recordRow(tenantA, contract.id, {
      lineage_id: record.lineage_id,
      supersedes_id: record.id,
      version_no: 2,
      record_kind: 'REPLACEMENT',
      reason: 'corrected the certificate',
      run_id: record.run_id,
      obligation_id: record.obligation_id,
    });
    await insert('evidence_records', next);
    await expect(insert('evidence_records', { ...next, id: ids.next('evd') })).rejects.toThrow(
      /evidence_records_lineage_version_key/,
    );
  });

  it('requires a reason for a replacement and a withdrawal record for a withdrawal', async () => {
    const { contract, record } = await seed();
    const base = {
      lineage_id: record.lineage_id,
      supersedes_id: record.id,
      version_no: 2,
    };
    await expect(
      insert(
        'evidence_records',
        recordRow(tenantA, contract.id, { ...base, record_kind: 'REPLACEMENT' }),
      ),
    ).rejects.toThrow(/evidence_records_reason_required_ck/);
    await expect(
      insert(
        'evidence_records',
        recordRow(tenantA, contract.id, {
          ...base,
          record_kind: 'WITHDRAWAL',
          reason: 'wrong run',
        }),
      ),
    ).rejects.toThrow(/evidence_records_withdrawal_kind_ck/);
  });

  it('keeps ATTESTATION and its statement together', async () => {
    const { contract } = await seed();
    await expect(
      insert('evidence_records', recordRow(tenantA, contract.id, { evidence_type: 'ATTESTATION' })),
    ).rejects.toThrow(/evidence_records_attestation_type_ck/);
    await insert(
      'evidence_records',
      recordRow(tenantA, contract.id, {
        evidence_type: 'ATTESTATION',
        payload: null,
        attestation: JSON.stringify({ statement: 'Reviewed.' }),
      }),
    );
  });

  it('refuses a malformed content hash and contract reference', async () => {
    const { contract } = await seed();
    await expect(
      insert('evidence_records', recordRow(tenantA, contract.id, { content_hash: 'md5:abc' })),
    ).rejects.toThrow(/evidence_records_content_hash_ck/);
    await expect(
      insert(
        'evidence_contracts',
        contractRow(tenantA, { contract_ref: 'evidence:other@1.0.0', contract_version: '2.0.0' }),
      ),
    ).rejects.toThrow(/evidence_contracts_ref_ck/);
  });
});
