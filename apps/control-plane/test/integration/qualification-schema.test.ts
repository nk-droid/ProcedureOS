import type { TenantId } from '@procedureos/contracts';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  HASH,
  asTenant,
  ids,
  insert as insertInto,
  lit,
  migrationsThrough,
  provisionTenant,
} from './support/procedure-db.js';

/**
 * T13-003: the qualification core tables (0029). Scopes are insert-only; records and restrictions
 * change only their lifecycle columns (VERSION_IMMUTABLE, SQLSTATE P0901) and are never deleted.
 * Two effective live records never overlap for one scope identity and authority mode (S13-DR-039,
 * S13-AC-047); one record per decision revision (S13-DR-045).
 */
const TABLES = ['qualification_records', 'qualification_restrictions', 'qualification_scopes'];
const IMMUTABLE = { code: 'P0901', message: 'VERSION_IMMUTABLE' };
const T0 = '2026-12-16T10:00:00.000Z';
const T1 = '2026-12-20T10:00:00.000Z';
const UNTIL = '2027-06-14T10:00:00.000Z';
const sha = (n: number) => `sha256:${n.toString(16).padStart(64, '0')}`;
const USER = JSON.stringify({ type: 'USER', accountId: '557058:decider' });

let tdb: TestDatabase;
let tenantA: TenantId;
let tenantB: TenantId;

const insert = (table: string, row: Readonly<Record<string, unknown>>) =>
  insertInto(tdb.postgres, table, row);
const as = (tenant: string, text: string) => asTenant(tdb, tenant, text);

function scopeRow(tenant: string, overrides: Record<string, unknown> = {}) {
  return {
    id: ids.next('qsc'),
    tenant_id: tenant,
    scope_identity_key: sha(1),
    scope_hash: sha(1),
    supplier_legal_entity_id: 'supplier-1',
    supplier_site_id: 'site-1',
    receiving_plant_id: 'plant-1',
    subject_kind: 'COMPONENT_REVISION',
    subject_id: 'component-1',
    subject_revision: 'C',
    resolution_status: 'RESOLVED',
    resolution: '{}',
    review_status: 'AUTO_RESOLVED',
    created_by: USER,
    data_origin: 'SYNTHETIC',
    ...overrides,
  };
}

function recordRow(tenant: string, scopeId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: ids.next('qlr'),
    tenant_id: tenant,
    scope_id: scopeId,
    scope_hash: sha(1),
    scope_identity_key: sha(1),
    procedure_version_id: ids.next('pv'),
    run_id: ids.next('run'),
    decision_id: ids.next('dec'),
    decision_revision: 1,
    obligation_revision: 1,
    decision_step_id: ids.next('stp'),
    route: 'ENHANCED',
    disposition: 'QUALIFIED_WITH_RESTRICTIONS',
    issued_at: T0,
    effective_from: T0,
    valid_until: UNTIL,
    authority_mode: 'INTERNAL_RECORD',
    authority: '{}',
    external_status: 'NOT_APPLICABLE',
    evidence_bundle_hash: HASH,
    decision_basis: '{}',
    decision_basis_hash: HASH,
    disposition_input: '{}',
    decided_by: USER,
    data_origin: 'SYNTHETIC',
    ...overrides,
  };
}

function restrictionRow(tenant: string, recordId: string, overrides: Record<string, unknown> = {}) {
  return {
    id: ids.next('qrs'),
    tenant_id: tenant,
    record_id: recordId,
    ordinal: 0,
    kind: 'EFFECTIVENESS_FOLLOW_UP',
    parameters: JSON.stringify({ kind: 'EFFECTIVENESS_FOLLOW_UP' }),
    policy_rule_ref: 'restrictionPolicy.effectivenessFollowUp',
    is_condition: true,
    condition_obligation_id: ids.next('obl'),
    owner: USER,
    due_at: '2027-03-16T10:00:00.000Z',
    breach_policy: 'ON_HOLD_AND_REQUALIFY',
    follow_up: JSON.stringify({ capaLinkId: ids.next('cap') }),
    valid_until: UNTIL,
    data_origin: 'SYNTHETIC',
    ...overrides,
  };
}

async function seedRecord(tenant: string, overrides: Record<string, unknown> = {}) {
  const scope = scopeRow(tenant);
  await insert('qualification_scopes', scope);
  const record = recordRow(tenant, scope.id, overrides);
  await insert('qualification_records', record);
  return { scope, record };
}

beforeAll(async () => {
  tdb = await createTestDatabase({ migrationsDir: migrationsThrough() });
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  tenantA = await provisionTenant(tdb.postgres, 'cloud-a');
  tenantB = await provisionTenant(tdb.postgres, 'cloud-b');
});

describe('grants and row level security', () => {
  it('forces row level security on every qualification table', async () => {
    const rows = await tdb.postgres.sql<{ relname: string; on: boolean; forced: boolean }>(
      `SELECT relname, relrowsecurity AS on, relforcerowsecurity AS forced FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1) ORDER BY relname`,
      [TABLES],
    );
    expect(rows.map((r) => r.relname)).toEqual(TABLES);
    for (const row of rows) expect(row).toMatchObject({ on: true, forced: true });
  });

  it('keeps scopes insert-only and never lets pos_app delete a record or restriction', async () => {
    const { scope, record } = await seedRecord(tenantA);
    await insert('qualification_restrictions', restrictionRow(tenantA, record.id));
    await expect(
      as(
        tenantA,
        `UPDATE public.qualification_scopes SET version_no = 2 WHERE id = ${lit(scope.id)}`,
      ),
    ).rejects.toMatchObject({ code: '42501' });
    for (const table of ['qualification_records', 'qualification_restrictions']) {
      await expect(as(tenantA, `DELETE FROM public.${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });

  it('hides another tenant and refuses references to its rows', async () => {
    const other = await seedRecord(tenantB);
    expect(await as(tenantA, 'SELECT id FROM public.qualification_records')).toEqual([]);
    await expect(
      insert('qualification_records', recordRow(tenantA, other.scope.id)),
    ).rejects.toMatchObject({ code: '23503', constraint: 'qualification_records_scope_fk' });
    await expect(
      insert('qualification_restrictions', restrictionRow(tenantA, other.record.id)),
    ).rejects.toMatchObject({ code: '23503', constraint: 'qualification_restrictions_record_fk' });
  });
});

describe('scope checks', () => {
  it('requires the identity dimensions of a resolved scope', async () => {
    await expect(
      insert('qualification_scopes', scopeRow(tenantA, { supplier_site_id: null })),
    ).rejects.toMatchObject({ code: '23514', constraint: 'qualification_scopes_resolved_ck' });
    await expect(
      insert('qualification_scopes', scopeRow(tenantA, { subject_revision: null })),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'qualification_scopes_component_revision_ck',
    });
    await expect(
      insert(
        'qualification_scopes',
        scopeRow(tenantA, { resolution_status: 'AMBIGUOUS', supplier_site_id: null }),
      ),
    ).resolves.toBeDefined();
  });
});

describe('record conflicts', () => {
  it('refuses a second effective record for the same scope identity and authority mode', async () => {
    const { scope, record } = await seedRecord(tenantA);
    // Not current, so only the exclusion constraint can catch the overlap.
    await tdb.postgres.sql(
      `UPDATE public.qualification_records SET is_current = false WHERE id = $1`,
      [record.id],
    );
    await expect(
      insert('qualification_records', recordRow(tenantA, scope.id, { effective_from: T1 })),
    ).rejects.toMatchObject({ code: '23P01', constraint: 'qualification_records_overlap_ex' });
  });

  it('refuses a second current record for the same scope identity and authority mode', async () => {
    const { scope } = await seedRecord(tenantA, { effective_from: T0, valid_until: T1 });
    await expect(
      insert(
        'qualification_records',
        recordRow(tenantA, scope.id, { effective_from: T1, issued_at: T1 }),
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'qualification_records_current_uq' });
  });

  it('accepts a successor once the prior record is ended and superseded', async () => {
    const { scope, record } = await seedRecord(tenantA);
    const next = recordRow(tenantA, scope.id, {
      effective_from: T1,
      issued_at: T1,
      supersedes_record_id: record.id,
    });
    const columns = Object.keys(next);
    await as(
      tenantA,
      `UPDATE public.qualification_records
          SET effective_until = ${lit(T1)}, is_current = false, revision = revision + 1
        WHERE id = ${lit(record.id)};
       INSERT INTO public.qualification_records (${columns.join(', ')})
       VALUES (${Object.values(next).map(lit).join(', ')});
       UPDATE public.qualification_records SET superseded_by_record_id = ${lit(next.id)}
        WHERE id = ${lit(record.id)};`,
    );
    const rows = await as(
      tenantA,
      `SELECT id, is_current, superseded_by_record_id FROM public.qualification_records
        ORDER BY effective_from`,
    );
    expect(rows).toEqual([
      { id: record.id, is_current: false, superseded_by_record_id: next.id },
      { id: next.id, is_current: true, superseded_by_record_id: null },
    ]);
  });

  it('lets sandbox records and another authority mode coexist with a live record', async () => {
    const { scope } = await seedRecord(tenantA);
    await expect(
      insert(
        'qualification_records',
        recordRow(tenantA, scope.id, { sandbox: true, data_origin: 'SANDBOX' }),
      ),
    ).resolves.toBeDefined();
    await expect(
      insert(
        'qualification_records',
        recordRow(tenantA, scope.id, {
          authority_mode: 'EXTERNAL_SYSTEM',
          external_status: 'PENDING',
        }),
      ),
    ).resolves.toBeDefined();
  });

  it('keeps one record per decision revision', async () => {
    const { record } = await seedRecord(tenantA);
    const scope = scopeRow(tenantA, { scope_identity_key: sha(2), scope_hash: sha(2) });
    await insert('qualification_scopes', scope);
    await expect(
      insert(
        'qualification_records',
        recordRow(tenantA, scope.id, {
          scope_identity_key: sha(2),
          scope_hash: sha(2),
          decision_id: record.decision_id,
        }),
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'qualification_records_decision_uq' });
  });

  it('requires an expiry on a restricted record and a valid interval', async () => {
    const scope = scopeRow(tenantA);
    await insert('qualification_scopes', scope);
    await expect(
      insert('qualification_records', recordRow(tenantA, scope.id, { valid_until: null })),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'qualification_records_restricted_expires_ck',
    });
    await expect(
      insert('qualification_records', recordRow(tenantA, scope.id, { valid_until: T0 })),
    ).rejects.toMatchObject({ code: '23514', constraint: 'qualification_records_validity_ck' });
  });
});

describe('record immutability', () => {
  it.each([
    ['scope_hash', lit(sha(9))],
    ['decision_basis', `'{"changed":true}'`],
    ['disposition_input', `'{"changed":true}'`],
    ['valid_until', lit('2027-12-01T00:00:00.000Z')],
    ['decided_by', `'{"type":"USER","accountId":"557058:other"}'`],
  ])('refuses a change to %s', async (column, value) => {
    const { record } = await seedRecord(tenantA);
    await expect(
      as(
        tenantA,
        `UPDATE public.qualification_records SET ${column} = ${value} WHERE id = ${lit(record.id)}`,
      ),
    ).rejects.toMatchObject(IMMUTABLE);
  });

  it('refuses a delete, even by the superuser', async () => {
    const { record } = await seedRecord(tenantA);
    await expect(
      tdb.postgres.sql('DELETE FROM public.qualification_records WHERE id = $1', [record.id]),
    ).rejects.toMatchObject(IMMUTABLE);
  });

  it('sets the end and the supersession link once and never restores currency', async () => {
    const { scope, record } = await seedRecord(tenantA);
    const next = recordRow(tenantA, scope.id, {
      effective_from: T1,
      supersedes_record_id: record.id,
    });
    await tdb.postgres.sql(
      `UPDATE public.qualification_records SET effective_until = $2, is_current = false
        WHERE id = $1`,
      [record.id, T1],
    );
    await insert('qualification_records', next);
    await tdb.postgres.sql(
      'UPDATE public.qualification_records SET superseded_by_record_id = $2 WHERE id = $1',
      [record.id, next.id],
    );
    const update = (set: string) =>
      as(tenantA, `UPDATE public.qualification_records SET ${set} WHERE id = ${lit(record.id)}`);
    await expect(update('superseded_by_record_id = NULL')).rejects.toMatchObject(IMMUTABLE);
    await expect(update(`effective_until = ${lit(UNTIL)}`)).rejects.toMatchObject(IMMUTABLE);
    await expect(update('is_current = true')).rejects.toMatchObject(IMMUTABLE);
  });

  it('never upgrades a restricted record to unrestricted in place', async () => {
    const { record } = await seedRecord(tenantA);
    await expect(
      as(
        tenantA,
        `UPDATE public.qualification_records SET disposition = 'QUALIFIED'
          WHERE id = ${lit(record.id)}`,
      ),
    ).rejects.toMatchObject(IMMUTABLE);
    await expect(
      as(
        tenantA,
        `UPDATE public.qualification_records
            SET disposition = 'ON_HOLD', prior_disposition = 'QUALIFIED_WITH_RESTRICTIONS',
                revision = revision + 1
          WHERE id = ${lit(record.id)}`,
      ),
    ).resolves.toBeDefined();
    // Nor by way of a hold.
    await expect(
      as(
        tenantA,
        `UPDATE public.qualification_records SET disposition = 'QUALIFIED', prior_disposition = NULL
          WHERE id = ${lit(record.id)}`,
      ),
    ).rejects.toMatchObject(IMMUTABLE);
  });
});

describe('restrictions', () => {
  it('changes only the status, once, from ACTIVE', async () => {
    const { record } = await seedRecord(tenantA);
    const restriction = restrictionRow(tenantA, record.id);
    await insert('qualification_restrictions', restriction);
    const update = (set: string) =>
      as(
        tenantA,
        `UPDATE public.qualification_restrictions SET ${set} WHERE id = ${lit(restriction.id)}`,
      );
    await expect(update(`due_at = ${lit(T1)}`)).rejects.toMatchObject(IMMUTABLE);
    await expect(update(`kind = 'PERMITTED_USE'`)).rejects.toMatchObject(IMMUTABLE);
    await expect(
      update(`status = 'SATISFIED', status_basis = '{"source":"USER"}', revision = 2`),
    ).resolves.toBeDefined();
    await expect(update(`status = 'BREACHED'`)).rejects.toMatchObject(IMMUTABLE);
    await expect(
      tdb.postgres.sql('DELETE FROM public.qualification_restrictions WHERE id = $1', [
        restriction.id,
      ]),
    ).rejects.toMatchObject(IMMUTABLE);
  });

  it('never outlives its record', async () => {
    const { record } = await seedRecord(tenantA);
    await expect(
      insert(
        'qualification_restrictions',
        restrictionRow(tenantA, record.id, { valid_until: '2027-12-01T00:00:00.000Z' }),
      ),
    ).rejects.toMatchObject(IMMUTABLE);
  });

  it('requires the obligation, due date and breach policy of a condition', async () => {
    const { record } = await seedRecord(tenantA);
    await expect(
      insert('qualification_restrictions', restrictionRow(tenantA, record.id, { due_at: null })),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'qualification_restrictions_condition_ck',
    });
    await expect(
      insert(
        'qualification_restrictions',
        restrictionRow(tenantA, record.id, { due_at: '2027-12-01T00:00:00.000Z' }),
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'qualification_restrictions_due_ck' });
  });

  it('requires a linked case on an effectiveness follow-up', async () => {
    const { record } = await seedRecord(tenantA);
    await expect(
      insert('qualification_restrictions', restrictionRow(tenantA, record.id, { follow_up: '{}' })),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'qualification_restrictions_follow_up_case_ck',
    });
    await expect(
      insert(
        'qualification_restrictions',
        restrictionRow(tenantA, record.id, { parameters: JSON.stringify({ kind: 'LOT_LIMIT' }) }),
      ),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'qualification_restrictions_parameters_ck',
    });
  });
});
