import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TenantId } from '@procedureos/contracts';
import { migrateUp } from '@procedureos/kernel/migrate';
import { createTestDatabase, crossTenantHarness, repoRoot } from '@procedureos/kernel/testing';
import type { CrossTenantTable, TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  asTenant,
  draftRow,
  ids,
  insert as insertInto,
  lit,
  migrationsThrough,
  nextKey,
  procedureRow,
  provisionTenant,
  revisionRow,
  strip,
  tenantRow,
} from './support/procedure-db.js';

/**
 * T09-002: procedure core tables (0020). Forced RLS and composite references keep tenants apart
 * (S09-AC-041 part, INV-01); the key is immutable (S09-DR-001); drafts are bounded (S09-DR-010);
 * draft revisions are insert-only; pos_app never deletes; the migration re-runs unchanged.
 */
const MIGRATIONS = join(repoRoot(), 'apps/control-plane/migrations');
const TABLES = ['procedure_draft_revisions', 'procedure_drafts', 'procedures'] as const;

let tdb: TestDatabase;
let tenantA: TenantId;
let tenantB: TenantId;

const insert = (table: string, row: Readonly<Record<string, unknown>>) =>
  insertInto(tdb.postgres, table, row);
const as = (tenant: string, text: string) => asTenant(tdb, tenant, text);

const HARNESS: readonly CrossTenantTable[] = [
  {
    table: 'public.procedures',
    parents: (tenant) => [tenantRow(tenant)],
    row: (n, tenant) => strip(procedureRow(tenant, { key: `probe-${String(n)}` })),
  },
  {
    table: 'public.procedure_drafts',
    parents: (tenant) => [
      tenantRow(tenant),
      { table: 'public.procedures', row: procedureRow(tenant, { id: `prc_${tenant.slice(4)}` }) },
    ],
    row: (_n, tenant) => strip(draftRow(tenant, `prc_${tenant.slice(4)}`)),
  },
  {
    table: 'public.procedure_draft_revisions',
    parents: (tenant) => {
      const procedureId = `prc_${tenant.slice(4)}`;
      const draftId = `drf_${tenant.slice(4)}`;
      return [
        tenantRow(tenant),
        { table: 'public.procedures', row: procedureRow(tenant, { id: procedureId }) },
        { table: 'public.procedure_drafts', row: draftRow(tenant, procedureId, { id: draftId }) },
      ];
    },
    row: (n, tenant) => strip(revisionRow(tenant, `drf_${tenant.slice(4)}`, n)),
  },
];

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

describe('tenant isolation (S09-AC-041 part, database layer)', () => {
  it('enables and forces row level security on every procedure core table', async () => {
    const rows = await tdb.postgres.sql<{ relname: string; on: boolean; forced: boolean }>(
      `SELECT relname, relrowsecurity AS on, relforcerowsecurity AS forced FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1) ORDER BY relname`,
      [TABLES],
    );
    expect(rows.map((r) => r.relname)).toEqual([...TABLES]);
    for (const row of rows) expect(row).toMatchObject({ on: true, forced: true });
  });

  it.each(HARNESS.map((spec) => [spec.table, spec] as const))(
    '%s is isolated across tenants and without a tenant',
    async (_table, spec) => {
      await expect(crossTenantHarness(tdb.postgres, spec)).resolves.toBeUndefined();
    },
  );

  it("shows tenant B none of tenant A's procedures, drafts or revisions, even by ID", async () => {
    const procedure = procedureRow(tenantA);
    const draft = draftRow(tenantA, procedure.id);
    const revision = revisionRow(tenantA, draft.id, 1);
    await insert('procedures', procedure);
    await insert('procedure_drafts', draft);
    await insert('procedure_draft_revisions', revision);
    for (const [table, id] of [
      ['procedures', procedure.id],
      ['procedure_drafts', draft.id],
      ['procedure_draft_revisions', revision.id],
    ] as const) {
      expect(await as(tenantB, `SELECT id FROM public.${table} WHERE id = ${lit(id)}`)).toEqual([]);
      expect(await as(tenantA, `SELECT id FROM public.${table} WHERE id = ${lit(id)}`)).toEqual([
        { id },
      ]);
    }
  });

  it("refuses a draft or revision that points at another tenant's parent", async () => {
    const procedureOfB = procedureRow(tenantB);
    await insert('procedures', procedureOfB);
    await expect(
      insert('procedure_drafts', draftRow(tenantA, procedureOfB.id)),
    ).rejects.toMatchObject({ code: '23503', constraint: 'procedure_drafts_procedure_fk' });

    const draftOfB = draftRow(tenantB, procedureOfB.id);
    await insert('procedure_drafts', draftOfB);
    await expect(
      insert('procedure_draft_revisions', revisionRow(tenantA, draftOfB.id, 1)),
    ).rejects.toMatchObject({ code: '23503', constraint: 'procedure_draft_revisions_draft_fk' });
  });
});

describe('procedures', () => {
  it('keeps the key unique per tenant and in the S09-DR-001 form', async () => {
    const first = procedureRow(tenantA, { key: 'supplier.qualification' });
    await insert('procedures', first);
    await insert('procedures', procedureRow(tenantB, { key: 'supplier.qualification' }));
    await expect(
      insert('procedures', procedureRow(tenantA, { key: 'supplier.qualification' })),
    ).rejects.toMatchObject({ code: '23505', constraint: 'procedures_key_key' });
    for (const key of ['Supplier.Qual', '1abc', 'a..b', 'a_b', `a${'b'.repeat(128)}`]) {
      await expect(insert('procedures', procedureRow(tenantA, { key }))).rejects.toMatchObject({
        code: '23514',
        constraint: 'procedures_key_ck',
      });
    }
  });

  it('never changes the key: pos_app has no UPDATE on it and the trigger refuses anyone else', async () => {
    const procedure = procedureRow(tenantA);
    await insert('procedures', procedure);
    await expect(
      as(tenantA, `UPDATE public.procedures SET key = 'other' WHERE id = ${lit(procedure.id)}`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      tdb.postgres.sql(`UPDATE public.procedures SET key = 'other' WHERE id = $1`, [procedure.id]),
    ).rejects.toMatchObject({ code: 'P0001', message: 'POS_PROCEDURE_KEY_IMMUTABLE' });
    const renamed = await as(
      tenantA,
      `UPDATE public.procedures SET name = 'Renamed', revision = 2 WHERE id = ${lit(procedure.id)}
       RETURNING name`,
    );
    expect(renamed).toEqual([{ name: 'Renamed' }]);
  });

  it('bounds enums, the pointer pair and policy overrides', async () => {
    for (const [overrides, constraint] of [
      [{ criticality: 'EXTREME' }, 'procedures_criticality_ck'],
      [{ status: 'DELETED' }, 'procedures_status_ck'],
      [{ data_origin: 'PROD' }, 'procedures_data_origin_ck'],
      [{ policy_overrides: '[]' }, 'procedures_policy_overrides_ck'],
      [{ latest_published_semver: '1.0.0' }, 'procedures_latest_pair_ck'],
      [{ name: '' }, 'procedures_name_ck'],
      [{ created_by: 'someone' }, 'procedures_created_by_ck'],
    ] as const) {
      await expect(
        insert('procedures', procedureRow(tenantA, { ...overrides })),
      ).rejects.toMatchObject({ code: '23514', constraint });
    }
  });

  it('searches names by trigram', async () => {
    await insert('procedures', procedureRow(tenantA, { name: 'Supplier qualification' }));
    await insert('procedures', procedureRow(tenantA, { name: 'Incoming inspection' }));
    const hits = await as(
      tenantA,
      `SELECT name FROM public.procedures WHERE name ILIKE '%qualif%'`,
    );
    expect(hits).toEqual([{ name: 'Supplier qualification' }]);
    const similar = await as(
      tenantA,
      `SELECT name FROM public.procedures WHERE name % 'Supplier qualificaton'`,
    );
    expect(similar).toEqual([{ name: 'Supplier qualification' }]);
  });

  it('is never deleted by pos_app', async () => {
    const procedure = procedureRow(tenantA);
    await insert('procedures', procedure);
    await expect(
      as(tenantA, `DELETE FROM public.procedures WHERE id = ${lit(procedure.id)}`),
    ).rejects.toMatchObject({ code: '42501' });
  });
});

describe('procedure_drafts', () => {
  let procedureId: string;

  beforeEach(async () => {
    const procedure = procedureRow(tenantA);
    await insert('procedures', procedure);
    procedureId = procedure.id;
  });

  it('stores a document verbatim, unknown fields included', async () => {
    const document = { pdlVersion: '1.0', futureField: { a: [1, 'x', null] }, 'x-vendor': true };
    const draft = draftRow(tenantA, procedureId, { document: JSON.stringify(document) });
    await insert('procedure_drafts', draft);
    const [row] = await as(
      tenantA,
      `SELECT document FROM public.procedure_drafts WHERE id = ${lit(draft.id)}`,
    );
    expect(row).toEqual({ document });
  });

  it('bounds the document, node count, contributors and enums', async () => {
    const big = JSON.stringify({ filler: 'x'.repeat(2_100_000) });
    for (const [overrides, constraint] of [
      [{ document: big }, 'procedure_drafts_document_ck'],
      [{ document: '[]' }, 'procedure_drafts_document_ck'],
      [{ node_count: 1001 }, 'procedure_drafts_node_count_ck'],
      [{ contributors: '{}' }, 'procedure_drafts_contributors_ck'],
      [{ origin: 'MAGIC' }, 'procedure_drafts_origin_ck'],
      [{ status: 'DONE' }, 'procedure_drafts_status_ck'],
      [{ last_save_kind: 'NEVER' }, 'procedure_drafts_save_kind_ck'],
      [{ document_hash: 'sha256:abc' }, 'procedure_drafts_document_hash_ck'],
    ] as const) {
      await expect(
        insert('procedure_drafts', draftRow(tenantA, procedureId, { ...overrides })),
      ).rejects.toMatchObject({ code: '23514', constraint });
    }
  });

  it('counts open drafts per procedure through the partial index', async () => {
    for (let i = 0; i < 3; i += 1) await insert('procedure_drafts', draftRow(tenantA, procedureId));
    await insert('procedure_drafts', draftRow(tenantA, procedureId, { status: 'ABANDONED' }));
    const [row] = await as(
      tenantA,
      `SELECT count(*)::int AS open FROM public.procedure_drafts
        WHERE procedure_id = ${lit(procedureId)} AND status = 'OPEN'`,
    );
    expect(row).toEqual({ open: 3 });
  });
});

describe('procedure_draft_revisions', () => {
  it('is insert-only and keeps one row per draft revision', async () => {
    const procedure = procedureRow(tenantA);
    const draft = draftRow(tenantA, procedure.id);
    await insert('procedures', procedure);
    await insert('procedure_drafts', draft);
    const revision = revisionRow(tenantA, draft.id, 1);
    await insert('procedure_draft_revisions', revision);

    await expect(
      insert('procedure_draft_revisions', revisionRow(tenantA, draft.id, 1)),
    ).rejects.toMatchObject({
      code: '23505',
      constraint: 'procedure_draft_revisions_draft_revision_key',
    });
    await expect(
      as(
        tenantA,
        `UPDATE public.procedure_draft_revisions SET kind = 'SYSTEM' WHERE id = ${lit(revision.id)}`,
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      as(tenantA, `DELETE FROM public.procedure_draft_revisions WHERE id = ${lit(revision.id)}`),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      tdb.postgres.sql(`UPDATE public.procedure_draft_revisions SET kind = 'SYSTEM'`),
    ).rejects.toMatchObject({ message: 'POS_IMMUTABLE_ROW' });
  });
});

describe('migration', () => {
  const catalog = () =>
    tdb.postgres.sql<{ relname: string; mutability: string }>(
      `SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
              obj_description(c.oid, 'pg_class') AS mutability, c.relacl::text AS acl,
              (SELECT array_agg(a.attname || '=' || a.attacl::text ORDER BY a.attname)
                 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attacl IS NOT NULL) AS column_acl,
              (SELECT array_agg(pg_get_indexdef(i.indexrelid) ORDER BY pg_get_indexdef(i.indexrelid))
                 FROM pg_index i WHERE i.indrelid = c.oid) AS indexes,
              (SELECT array_agg(k.conname || ' ' || pg_get_constraintdef(k.oid) ORDER BY k.conname)
                 FROM pg_constraint k WHERE k.conrelid = c.oid) AS constraints,
              (SELECT array_agg(t.tgname ORDER BY t.tgname)
                 FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal) AS triggers
         FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1)
        ORDER BY c.relname`,
      [TABLES],
    );

  it('classifies the tables M, M and I', async () => {
    const rows = await catalog();
    expect(rows.map((r) => [r.relname, r.mutability])).toEqual([
      ['procedure_draft_revisions', 'pos:mutability=I'],
      ['procedure_drafts', 'pos:mutability=M'],
      ['procedures', 'pos:mutability=M'],
    ]);
  });

  it('applies to a database seeded through 0016 and re-runs without changes', async () => {
    const seeded = await createTestDatabase({ migrationsDir: migrationsThrough('0016') });
    try {
      const tenant = await provisionTenant(seeded.postgres, 'cloud-seeded');
      const applied = await migrateUp({
        connectionString: seeded.postgres.url('pos_migrator'),
        dir: migrationsThrough('0020'),
        appliedBy: 'vitest',
        buildVersion: '0.0.0-test',
      });
      expect(applied.at(-1)).toBe('0020_procedure_core');
      await insertInto(seeded.postgres, 'procedures', procedureRow(tenant, { key: nextKey() }));
    } finally {
      await seeded.stop();
    }

    const before = await catalog();
    expect(before).toHaveLength(TABLES.length);
    const sql = readFileSync(join(MIGRATIONS, '0020_procedure_core.sql'), 'utf8');
    await tdb.postgres.sql(`BEGIN;\n${sql}\nCOMMIT;`, [], 'pos_migrator');
    expect(await catalog()).toEqual(before);
    const procedure = procedureRow(tenantA);
    await insert('procedures', procedure);
    await tdb.postgres.sql(`BEGIN;\n${sql}\nCOMMIT;`, [], 'pos_migrator');
    expect(await as(tenantA, `SELECT id FROM public.procedures`)).toEqual([{ id: procedure.id }]);
    expect(ids.next('prc')).toMatch(/^prc_/);
  });
});
