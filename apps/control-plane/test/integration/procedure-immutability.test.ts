import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TenantId } from '@procedureos/contracts';
import { migrateUp } from '@procedureos/kernel/migrate';
import { createTestDatabase, crossTenantHarness, repoRoot } from '@procedureos/kernel/testing';
import type { CrossTenantTable, TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  HASH,
  approvalRow,
  approveSql,
  asTenant,
  draftRow,
  ids,
  insert as insertInto,
  lit,
  migrationsThrough,
  procedureRow,
  provisionTenant,
  publishSql,
  reviewRow,
  strip,
  tenantRow,
  versionRow,
} from './support/procedure-db.js';

/**
 * T09-003: procedure versions and release records (0021). The content of a version never changes
 * and nothing deletes it (S09-AC-014, INV-02): pos_app has no grant, and the guard trigger refuses
 * every other role with SQLSTATE P0901. Publication columns are set once, at publication. The
 * lifecycle follows design §5.1.
 */
const MIGRATIONS = join(repoRoot(), 'apps/control-plane/migrations');
const TABLES = [
  'procedure_approvals',
  'procedure_dependencies',
  'procedure_reviews',
  'procedure_sources',
  'procedure_versions',
] as const;
const IMMUTABLE = { code: 'P0901', message: 'VERSION_IMMUTABLE' };

let tdb: TestDatabase;
let tenantA: TenantId;
let tenantB: TenantId;

const insert = (table: string, row: Readonly<Record<string, unknown>>) =>
  insertInto(tdb.postgres, table, row);
const as = (tenant: string, text: string) => asTenant(tdb, tenant, text);

/** A procedure, draft and IN_REVIEW version of the tenant. */
async function seedVersion(tenant: string, overrides: Record<string, unknown> = {}) {
  const procedure = procedureRow(tenant);
  const draft = draftRow(tenant, procedure.id, { status: 'LOCKED_IN_REVIEW' });
  const version = versionRow(tenant, procedure.id, draft.id, overrides);
  await insert('procedures', procedure);
  await insert('procedure_drafts', draft);
  await insert('procedure_versions', version);
  return { procedure, draft, version };
}

const stateOf = async (tenant: string, id: string) =>
  (await as(tenant, `SELECT state FROM public.procedure_versions WHERE id = ${lit(id)}`))[0];

/** Parents of the tenant's rows, with IDs derived from the tenant so a harness can repeat them. */
const chain = (tenant: TenantId, upTo: 'version' | 'review') => {
  const suffix = tenant.slice(4);
  const procedure = procedureRow(tenant, { id: `prc_${suffix}` });
  const draft = draftRow(tenant, procedure.id, { id: `drf_${suffix}` });
  const version = versionRow(tenant, procedure.id, draft.id, { id: `pv_${suffix}` });
  const review = reviewRow(tenant, version.id, { id: `prv_${suffix}` });
  return [
    tenantRow(tenant),
    { table: 'public.procedures', row: procedure },
    { table: 'public.procedure_drafts', row: draft },
    { table: 'public.procedure_versions', row: version },
    ...(upTo === 'review' ? [{ table: 'public.procedure_reviews', row: review }] : []),
  ];
};

const HARNESS: readonly CrossTenantTable[] = [
  {
    table: 'public.procedure_versions',
    parents: (tenant) => chain(tenant, 'version').slice(0, 3),
    row: (_n, tenant) =>
      strip(versionRow(tenant, `prc_${tenant.slice(4)}`, `drf_${tenant.slice(4)}`)),
  },
  {
    table: 'public.procedure_dependencies',
    parents: (tenant) => chain(tenant, 'version'),
    row: (_n, tenant) =>
      strip({
        tenant_id: tenant,
        version_id: `pv_${tenant.slice(4)}`,
        kind: 'POLICY',
        dep_key: 'k',
      }),
  },
  {
    table: 'public.procedure_sources',
    parents: (tenant) => chain(tenant, 'version'),
    row: (_n, tenant) =>
      strip({
        tenant_id: tenant,
        version_id: `pv_${tenant.slice(4)}`,
        source_id: ids.next('src'),
        snapshot_id: ids.next('snp'),
        clause_mappings: '[]',
        ledger_counts: '{}',
        mapping_hash: HASH,
      }),
  },
  {
    table: 'public.procedure_reviews',
    parents: (tenant) => chain(tenant, 'version'),
    row: (_n, tenant) => strip(reviewRow(tenant, `pv_${tenant.slice(4)}`)),
  },
  {
    table: 'public.procedure_approvals',
    parents: (tenant) => chain(tenant, 'review'),
    row: (_n, tenant) =>
      strip(approvalRow(tenant, `pv_${tenant.slice(4)}`, `prv_${tenant.slice(4)}`)),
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

describe('tenant isolation (database layer)', () => {
  it('enables and forces row level security on every version table', async () => {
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

  it("refuses references to another tenant's rows", async () => {
    const other = await seedVersion(tenantB);
    const own = await seedVersion(tenantA);
    const spare = draftRow(tenantA, own.procedure.id);
    await insert('procedure_drafts', spare);
    const otherSpare = draftRow(tenantB, other.procedure.id);
    await insert('procedure_drafts', otherSpare);
    await expect(
      insert(
        'procedure_versions',
        versionRow(tenantA, other.procedure.id, spare.id, { semver: '2.0.0' }),
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'procedure_versions_procedure_fk' });
    await expect(
      insert(
        'procedure_versions',
        versionRow(tenantA, own.procedure.id, otherSpare.id, { semver: '2.0.0' }),
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'procedure_versions_draft_fk' });
    await expect(
      insert('procedure_reviews', reviewRow(tenantA, other.version.id)),
    ).rejects.toMatchObject({ code: '23503', constraint: 'procedure_reviews_version_fk' });
    // The deferred pointers close at commit: tenant B's version is no target for tenant A's row.
    await expect(
      tdb.postgres.sql(
        `UPDATE public.procedures SET latest_published_version_id = $1, latest_published_semver = '1.0.0'
          WHERE id = $2`,
        [other.version.id, own.procedure.id],
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'procedures_latest_version_fk' });
    await expect(
      tdb.postgres.sql(`UPDATE public.procedure_drafts SET base_version_id = $1 WHERE id = $2`, [
        other.version.id,
        own.draft.id,
      ]),
    ).rejects.toMatchObject({ code: '23503', constraint: 'procedure_drafts_base_version_fk' });
  });
});

describe('immutability guard (S09-AC-014)', () => {
  it('lets pos_app change no content column and delete nothing', async () => {
    const { version } = await seedVersion(tenantA);
    for (const set of [
      `pdl_hash = ${lit(`sha256:${'1'.repeat(64)}`)}`,
      `release_notes = 'rewritten'`,
      `ir = '{}'`,
      `semver = '9.9.9'`,
      `candidate_hash = ${lit(`sha256:${'2'.repeat(64)}`)}`,
    ]) {
      await expect(
        as(tenantA, `UPDATE public.procedure_versions SET ${set} WHERE id = ${lit(version.id)}`),
      ).rejects.toMatchObject({ code: '42501' });
    }
    await expect(
      as(tenantA, `DELETE FROM public.procedure_versions WHERE id = ${lit(version.id)}`),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('refuses content changes, deletes and truncates from any other role with P0901', async () => {
    const { version } = await seedVersion(tenantA);
    await expect(
      tdb.postgres.sql(`UPDATE public.procedure_versions SET release_notes = 'x' WHERE id = $1`, [
        version.id,
      ]),
    ).rejects.toMatchObject(IMMUTABLE);
    await expect(
      tdb.postgres.sql(`DELETE FROM public.procedure_versions WHERE id = $1`, [version.id]),
    ).rejects.toMatchObject(IMMUTABLE);
    await expect(
      tdb.postgres.sql(`TRUNCATE public.procedure_versions CASCADE`),
    ).rejects.toMatchObject(IMMUTABLE);
    // The guard also stands when the content is changed in the same statement as a legal move.
    await expect(
      tdb.postgres.sql(
        `UPDATE public.procedure_versions SET state = 'APPROVED', approved_at = now(), ir = '{}'
          WHERE id = $1`,
        [version.id],
      ),
    ).rejects.toMatchObject(IMMUTABLE);
  });

  it('inserts a version IN_REVIEW and unpublished only', async () => {
    const { procedure } = await seedVersion(tenantA);
    const overrides = [
      { state: 'APPROVED', semver: '1.1.0', draft_id: draftRow(tenantA, procedure.id).id },
      { semver: '1.2.0', artifact_hash: HASH },
      { semver: '1.3.0', published_at: '2026-12-16T10:00:00.000Z' },
    ];
    for (const extra of overrides) {
      const anotherDraft = draftRow(tenantA, procedure.id);
      await insert('procedure_drafts', anotherDraft);
      await expect(
        insert(
          'procedure_versions',
          versionRow(tenantA, procedure.id, anotherDraft.id, {
            ...extra,
            draft_id: anotherDraft.id,
          }),
        ),
      ).rejects.toMatchObject(IMMUTABLE);
    }
  });

  it('sets the publication columns at publication and never again (P0901)', async () => {
    const { version } = await seedVersion(tenantA);
    await as(tenantA, approveSql(version.id));
    await as(tenantA, publishSql(version.id));
    expect(await stateOf(tenantA, version.id)).toEqual({ state: 'PUBLISHED' });

    for (const set of [
      `artifact_hash = ${lit(`sha256:${'3'.repeat(64)}`)}`,
      `artifact_manifest = '{"tampered":true}'`,
      `published_at = now() + interval '1 day'`,
      `effective_from = now() + interval '1 day'`,
      `signature_status = 'SIGNED'`,
      `test_evidence = '{"x":1}'`,
      `gate_results = '[]'::jsonb || '[1]'::jsonb`,
    ]) {
      await expect(
        as(tenantA, `UPDATE public.procedure_versions SET ${set} WHERE id = ${lit(version.id)}`),
      ).rejects.toMatchObject(IMMUTABLE);
    }
    // Writing the same value again is no change and passes.
    await as(
      tenantA,
      `UPDATE public.procedure_versions SET artifact_hash = ${lit(HASH)}, revision = 4
        WHERE id = ${lit(version.id)}`,
    );
  });

  it('sets a publication column only on the APPROVED → PUBLISHED transition', async () => {
    const { version } = await seedVersion(tenantA);
    await expect(
      as(
        tenantA,
        `UPDATE public.procedure_versions SET signature = 'x', signing_key_id = 'k'
          WHERE id = ${lit(version.id)}`,
      ),
    ).rejects.toMatchObject(IMMUTABLE);
    await as(tenantA, approveSql(version.id));
    await expect(
      as(
        tenantA,
        `UPDATE public.procedure_versions SET artifact_hash = ${lit(HASH)}
          WHERE id = ${lit(version.id)}`,
      ),
    ).rejects.toMatchObject(IMMUTABLE);
  });

  it('refuses a PUBLISHED version without its publication record', async () => {
    const { version } = await seedVersion(tenantA);
    await as(tenantA, approveSql(version.id));
    await expect(
      as(
        tenantA,
        `UPDATE public.procedure_versions SET state = 'PUBLISHED', published_at = now()
          WHERE id = ${lit(version.id)}`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: 'procedure_versions_published_ck' });
  });
});

describe('lifecycle (design §5.1)', () => {
  const move = (tenant: string, id: string, to: string, extra = '') =>
    as(
      tenant,
      `UPDATE public.procedure_versions SET state = ${lit(to)} ${extra} WHERE id = ${lit(id)}`,
    );

  it('follows IN_REVIEW → APPROVED → PUBLISHED → SUSPENDED → PUBLISHED → SUPERSEDED → RETIRED', async () => {
    const { version } = await seedVersion(tenantA);
    await as(tenantA, approveSql(version.id));
    await as(tenantA, publishSql(version.id));
    await move(
      tenantA,
      version.id,
      'SUSPENDED',
      `, suspended_at = now(), suspended_by = ${lit('user:x')}, suspension_reason = 'drift', suspension_severity = 'STANDARD'`,
    );
    await move(
      tenantA,
      version.id,
      'PUBLISHED',
      `, reinstated_at = now(), reinstated_by = ${lit('user:y')}`,
    );
    await move(tenantA, version.id, 'SUPERSEDED', ', superseded_at = now()');
    await move(
      tenantA,
      version.id,
      'RETIRED',
      `, retired_at = now(), retired_by = ${lit('user:x')}, retirement_reason = 'old'`,
    );
    expect(await stateOf(tenantA, version.id)).toEqual({ state: 'RETIRED' });
  });

  it('returns a candidate to DRAFT from IN_REVIEW or APPROVED, and no further', async () => {
    const first = await seedVersion(tenantA);
    await move(tenantA, first.version.id, 'DRAFT', `, returned_reason = 'CHANGES_REQUESTED'`);
    const second = await seedVersion(tenantA);
    await as(tenantA, approveSql(second.version.id));
    await move(tenantA, second.version.id, 'DRAFT', `, returned_reason = 'WITHDRAWN'`);
    for (const to of ['IN_REVIEW', 'APPROVED', 'PUBLISHED']) {
      await expect(move(tenantA, first.version.id, to)).rejects.toMatchObject(IMMUTABLE);
    }
  });

  it.each([
    ['IN_REVIEW', 'PUBLISHED'],
    ['IN_REVIEW', 'RETIRED'],
    ['IN_REVIEW', 'SUSPENDED'],
    ['APPROVED', 'IN_REVIEW'],
    ['APPROVED', 'SUSPENDED'],
  ])('refuses %s → %s', async (from, to) => {
    const { version } = await seedVersion(tenantA);
    if (from === 'APPROVED') await as(tenantA, approveSql(version.id));
    await expect(move(tenantA, version.id, to)).rejects.toMatchObject(IMMUTABLE);
  });

  it('keeps RETIRED and the published states from moving back', async () => {
    const { version } = await seedVersion(tenantA);
    await as(tenantA, approveSql(version.id));
    await as(tenantA, publishSql(version.id));
    for (const to of ['IN_REVIEW', 'APPROVED', 'DRAFT']) {
      await expect(move(tenantA, version.id, to)).rejects.toMatchObject(IMMUTABLE);
    }
    await move(
      tenantA,
      version.id,
      'RETIRED',
      `, retired_at = now(), retired_by = ${lit('user:x')}, retirement_reason = 'done'`,
    );
    for (const to of ['PUBLISHED', 'SUPERSEDED', 'SUSPENDED', 'IN_REVIEW']) {
      await expect(move(tenantA, version.id, to)).rejects.toMatchObject(IMMUTABLE);
    }
  });
});

describe('version constraints', () => {
  it('allows one candidate in review or approved per draft', async () => {
    const { procedure, draft, version } = await seedVersion(tenantA);
    await expect(
      insert(
        'procedure_versions',
        versionRow(tenantA, procedure.id, draft.id, { semver: '1.1.0' }),
      ),
    ).rejects.toMatchObject({ code: '23505', constraint: 'procedure_versions_open_candidate_key' });
    await as(
      tenantA,
      `UPDATE public.procedure_versions SET state = 'DRAFT', returned_reason = 'REJECTED'
        WHERE id = ${lit(version.id)}`,
    );
    await insert(
      'procedure_versions',
      versionRow(tenantA, procedure.id, draft.id, { semver: '1.1.0' }),
    );
  });

  it('keeps the semver unique per procedure and its sort key consistent', async () => {
    const { procedure } = await seedVersion(tenantA);
    const draft = draftRow(tenantA, procedure.id);
    await insert('procedure_drafts', draft);
    await expect(
      insert('procedure_versions', versionRow(tenantA, procedure.id, draft.id)),
    ).rejects.toMatchObject({ code: '23505', constraint: 'procedure_versions_semver_key' });
    await expect(
      insert('procedure_versions', {
        ...versionRow(tenantA, procedure.id, draft.id, { semver: '1.10.0' }),
        semver_sort: '{1,2,0}',
      }),
    ).rejects.toMatchObject({ code: '23514', constraint: 'procedure_versions_semver_sort_ck' });
    for (const semver of ['1.0', '01.0.0', '1.0.0-rc1']) {
      await expect(
        insert('procedure_versions', { ...versionRow(tenantA, procedure.id, draft.id), semver }),
      ).rejects.toMatchObject({ code: '23514', constraint: 'procedure_versions_semver_ck' });
    }
  });

  it('ties a fixed effectivity to its requested time and bounds the window', async () => {
    const { procedure } = await seedVersion(tenantA);
    const draft = draftRow(tenantA, procedure.id);
    await insert('procedure_drafts', draft);
    await expect(
      insert(
        'procedure_versions',
        versionRow(tenantA, procedure.id, draft.id, {
          semver: '2.0.0',
          effective_from_mode: 'FIXED',
        }),
      ),
    ).rejects.toMatchObject({ constraint: 'procedure_versions_fixed_ck' });
    await insert(
      'procedure_versions',
      versionRow(tenantA, procedure.id, draft.id, {
        semver: '2.0.0',
        effective_from_mode: 'FIXED',
        requested_effective_from: '2027-01-01T00:00:00.000Z',
      }),
    );
  });
});

describe('release records', () => {
  it('keeps dependencies, sources and approvals insert-only', async () => {
    const { version } = await seedVersion(tenantA);
    const review = reviewRow(tenantA, version.id);
    await insert('procedure_reviews', review);
    const approval = approvalRow(tenantA, version.id, review.id);
    await insert('procedure_approvals', approval);
    await insert('procedure_dependencies', {
      tenant_id: tenantA,
      version_id: version.id,
      kind: 'CONTEXT_CONTRACT',
      dep_key: 'scoped-quality-context',
      dep_version: '1.0.0',
    });
    for (const [table, set] of [
      ['procedure_approvals', `outcome = 'REJECT'`],
      ['procedure_dependencies', `dep_version = '2.0.0'`],
    ] as const) {
      await expect(as(tenantA, `UPDATE public.${table} SET ${set}`)).rejects.toMatchObject({
        code: '42501',
      });
      await expect(as(tenantA, `DELETE FROM public.${table}`)).rejects.toMatchObject({
        code: '42501',
      });
    }
    await expect(
      tdb.postgres.sql(`UPDATE public.procedure_approvals SET counted = false`),
    ).rejects.toMatchObject({ message: 'POS_IMMUTABLE_ROW' });
  });

  it('records one approval per reviewer and version, with a rationale for a rejection', async () => {
    const { version } = await seedVersion(tenantA);
    const review = reviewRow(tenantA, version.id);
    await insert('procedure_reviews', review);
    await insert('procedure_approvals', approvalRow(tenantA, version.id, review.id));
    await expect(
      insert('procedure_approvals', approvalRow(tenantA, version.id, review.id)),
    ).rejects.toMatchObject({ code: '23505', constraint: 'procedure_approvals_reviewer_key' });
    const other = reviewRow(tenantA, version.id, { reviewer_account_id: '557058:reviewer-0003' });
    await insert('procedure_reviews', other);
    await expect(
      insert(
        'procedure_approvals',
        approvalRow(tenantA, version.id, other.id, {
          reviewer_account_id: '557058:reviewer-0003',
          outcome: 'REJECT',
          counted: false,
        }),
      ),
    ).rejects.toMatchObject({ constraint: 'procedure_approvals_rationale_required_ck' });
    await expect(
      insert(
        'procedure_approvals',
        approvalRow(tenantA, version.id, other.id, {
          reviewer_account_id: '557058:reviewer-0003',
          outcome: 'REJECT',
          rationale: 'Needs a containment step.',
          counted: true,
        }),
      ),
    ).rejects.toMatchObject({ constraint: 'procedure_approvals_counted_ck' });
  });

  it('updates a review only in its mutable columns, one review per reviewer', async () => {
    const { version } = await seedVersion(tenantA);
    const review = reviewRow(tenantA, version.id);
    await insert('procedure_reviews', review);
    await expect(insert('procedure_reviews', reviewRow(tenantA, version.id))).rejects.toMatchObject(
      {
        code: '23505',
        constraint: 'procedure_reviews_reviewer_key',
      },
    );
    await expect(
      as(
        tenantA,
        `UPDATE public.procedure_reviews SET candidate_hash = ${lit(`sha256:${'4'.repeat(64)}`)}`,
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const approval = approvalRow(tenantA, version.id, review.id);
    await insert('procedure_approvals', approval);
    expect(
      await as(
        tenantA,
        `UPDATE public.procedure_reviews SET status = 'DECIDED', decision_approval_id = ${lit(approval.id)},
           revision = 2 WHERE id = ${lit(review.id)} RETURNING status`,
      ),
    ).toEqual([{ status: 'DECIDED' }]);
    await expect(
      as(tenantA, `UPDATE public.procedure_reviews SET status = 'PENDING', revision = 3`),
    ).rejects.toMatchObject({ constraint: 'procedure_reviews_decided_ck' });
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
        WHERE c.relnamespace = 'public'::regnamespace
          AND c.relname = ANY($1)
        ORDER BY c.relname`,
      [[...TABLES, 'procedures', 'procedure_drafts']],
    );

  it('classifies the version tables as the data catalog does', async () => {
    const rows = await catalog();
    const classes = Object.fromEntries(rows.map((r) => [r.relname, r.mutability]));
    expect(classes).toMatchObject({
      procedure_versions: 'pos:mutability=I',
      procedure_dependencies: 'pos:mutability=I',
      procedure_sources: 'pos:mutability=I',
      procedure_approvals: 'pos:mutability=I',
      procedure_reviews: 'pos:mutability=M',
    });
  });

  it('applies to a database seeded through 0020 and re-runs without changes', async () => {
    const seeded = await createTestDatabase({ migrationsDir: migrationsThrough('0020') });
    try {
      const tenant = await provisionTenant(seeded.postgres, 'cloud-seeded');
      const procedure = procedureRow(tenant);
      await insertInto(seeded.postgres, 'procedures', procedure);
      await insertInto(seeded.postgres, 'procedure_drafts', draftRow(tenant, procedure.id));
      const applied = await migrateUp({
        connectionString: seeded.postgres.url('pos_migrator'),
        dir: migrationsThrough('0021'),
        appliedBy: 'vitest',
        buildVersion: '0.0.0-test',
      });
      expect(applied).toEqual(['0021_procedure_versions']);
    } finally {
      await seeded.stop();
    }

    const before = await catalog();
    const sql = readFileSync(join(MIGRATIONS, '0021_procedure_versions.sql'), 'utf8');
    await tdb.postgres.sql(`BEGIN;\n${sql}\nCOMMIT;`, [], 'pos_migrator');
    expect(await catalog()).toEqual(before);
    const { version } = await seedVersion(tenantA);
    await tdb.postgres.sql(`BEGIN;\n${sql}\nCOMMIT;`, [], 'pos_migrator');
    expect(await stateOf(tenantA, version.id)).toEqual({ state: 'IN_REVIEW' });
  });
});
