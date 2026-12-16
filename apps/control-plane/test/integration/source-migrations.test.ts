import { copyFileSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TenantId } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { migrateUp } from '@procedureos/kernel/migrate';
import { createTestDatabase, crossTenantHarness, repoRoot } from '@procedureos/kernel/testing';
import type {
  CrossTenantParent,
  CrossTenantTable,
  TestDatabase,
  TestPostgres,
} from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * T04-003: the source core tables (0017). Forced RLS and composite references keep tenants and
 * sources apart (S04-AC-025, S04-DR-133, INV-01); snapshots and clauses are insert-only for pos_app
 * (S04-DR-013); the current-snapshot pointer is deferred so a first import writes the source and
 * its snapshot in one transaction; blob keys are tenant-prefixed and content-addressed; the
 * migration applies to a seeded database and re-runs without changing anything.
 */
const MIGRATIONS = join(repoRoot(), 'apps/control-plane/migrations');
const SOURCE_MIGRATION = '0017_source_core';
const TABLES = ['source_clauses', 'source_snapshots', 'source_sync_state', 'sources'] as const;
const HASH_A = `sha256:${'a'.repeat(64)}`;
const HASH_B = `sha256:${'b'.repeat(64)}`;
const ACCOUNT = '557058:author';

const ids = new UlidGenerator();
let tdb: TestDatabase;
let tenantA: TenantId;
let tenantB: TenantId;
let counter = 0;

async function provisionTenant(postgres: TestPostgres, cloudId: string): Promise<TenantId> {
  const [row] = await postgres.sql<{ tenant_id: TenantId }>(
    `SELECT tenant_id FROM tenancy.provision_tenant($1, $2, 'development', 'aws:us-west-2', NULL,
       $3, $4, $5, 'CONFLUENCE', 'ari:cloud:ecosystem::app/pos', 'env-1', '1.0.0', NULL,
       'FIRST_INVOCATION')`,
    [
      ids.next('tnt'),
      cloudId,
      ids.next('ins'),
      `installation-${cloudId}`,
      `ari:cloud:confluence::site/${cloudId}`,
    ],
    'pos_app',
  );
  if (row === undefined) throw new Error('provision_tenant returned no row');
  return row.tenant_id;
}

/** A SQL literal for the test's own values; multi-statement scripts cannot take parameters. */
function lit(value: unknown): string {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
  if (Array.isArray(value)) return `ARRAY[${value.map(lit).join(', ')}]::text[]`;
  if (value instanceof Date) return lit(value.toISOString());
  throw new TypeError('unsupported literal');
}

/** Runs SQL as pos_app bound to the tenant, in one implicit transaction. */
function asTenant(tenantId: string, text: string) {
  return tdb.postgres.sql(`SET app.tenant_id = ${lit(tenantId)}; ${text}`, [], 'pos_app');
}

/** An INSERT of `row` with literal values, for {@link asTenant}. */
function insertSql(table: string, row: Readonly<Record<string, unknown>>): string {
  return `INSERT INTO public.${table} (${Object.keys(row).join(', ')})
    VALUES (${Object.values(row).map(lit).join(', ')})`;
}

/** Inserts as the superuser (bypasses RLS; constraints still apply). */
function insert(table: string, row: Readonly<Record<string, unknown>>, postgres = tdb.postgres) {
  const columns = Object.keys(row);
  return postgres.sql(
    `INSERT INTO public.${table} (${columns.join(', ')})
     VALUES (${columns.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    Object.values(row),
  );
}

const source = (tenantId: string, overrides: Record<string, unknown> = {}) => {
  counter += 1;
  return {
    id: ids.next('src'),
    tenant_id: tenantId,
    source_type: 'CONFLUENCE_PAGE',
    external_id: String(100_000 + counter),
    confluence_space_key: 'NSQ',
    url: `https://example.invalid/wiki/spaces/NSQ/pages/${String(100_000 + counter)}`,
    title: 'SOP-SQ-001 Supplier Qualification (SYNTHETIC — Northstar demo)',
    data_origin: 'SYNTHETIC',
    namespace: 'demo:northstar',
    created_by_account_id: ACCOUNT,
    ...overrides,
  };
};

const rawKey = (tenantId: string, sourceId: string, hash: string) =>
  `t/${tenantId}/sources/${sourceId}/${hash.slice(7)}.raw.json.gz`;
const normKey = (tenantId: string, sourceId: string, hash: string) =>
  `t/${tenantId}/sources/${sourceId}/${hash.slice(7)}.norm.json.gz`;

const snapshot = (tenantId: string, sourceId: string, overrides: Record<string, unknown> = {}) => {
  counter += 1;
  return {
    id: ids.next('snp'),
    tenant_id: tenantId,
    source_id: sourceId,
    source_version: counter,
    edited_at: new Date('2026-12-10T08:00:00Z'),
    edited_by_account_id: ACCOUNT,
    title: 'SOP-SQ-001 Supplier Qualification (SYNTHETIC — Northstar demo)',
    space_key: 'NSQ',
    retrieved_at: new Date('2026-12-11T08:00:00Z'),
    retrieved_by_account_id: ACCOUNT,
    body_format: 'ADF',
    storage_mode: 'FULL_SNAPSHOT',
    raw_object_key: rawKey(tenantId, sourceId, HASH_A),
    raw_hash: HASH_A,
    normalized_object_key: normKey(tenantId, sourceId, HASH_B),
    content_hash: HASH_B,
    normalizer_version: 'norm@1.0.0',
    segmenter_version: 'seg@1.0.0',
    matcher_version: 'match@1.0.0',
    size_bytes: 2048,
    block_count: 12,
    clause_count: 4,
    data_origin: 'SYNTHETIC',
    namespace: 'demo:northstar',
    ...overrides,
  };
};

const clause = (
  tenantId: string,
  sourceId: string,
  snapshotId: string,
  overrides: Record<string, unknown> = {},
) => {
  counter += 1;
  return {
    id: ids.next('cls'),
    tenant_id: tenantId,
    snapshot_id: snapshotId,
    source_id: sourceId,
    seq: counter % 2000 || 1,
    anchor: `id:SQ-${String(counter)}.1`,
    lineage_key: `id:SQ-${String(counter)}.1`,
    explicit_clause_id: `SQ-${String(counter)}.1`,
    heading_path: ['1 Scope'],
    ordinal: 1,
    structure_kind: 'PARAGRAPH',
    block_ids: ['b2'],
    spans: JSON.stringify([{ blockId: 'b2', charStart: 0, charEnd: 20, clauseOffset: 0 }]),
    text: '[SQ-1.1] Applies only',
    text_length: 21,
    content_hash: HASH_A,
    loose_hash: HASH_B,
    operative_hint: 'INFORMATIVE',
    ...overrides,
  };
};

const syncState = (
  tenantId: string,
  sourceId: string,
  overrides: Record<string, unknown> = {},
) => ({
  source_id: sourceId,
  tenant_id: tenantId,
  latest_known_version: 3,
  next_check_at: new Date('2026-12-11T08:15:00Z'),
  ...overrides,
});

/** Each harness tenant gets its tenants row, a source and, for clauses, a snapshot. */
const tenantRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.tenants',
  row: {
    id: tenant,
    cloud_id: `cloud-${tenant.slice(4).toLowerCase()}`,
    environment: 'development',
    status: 'ACTIVE',
    provisioned_via: 'FIRST_INVOCATION',
    data_region: 'aws:us-west-2',
  },
});
const sourceIdOf = (tenant: TenantId) => `src_${tenant.slice(4)}`;
const snapshotIdOf = (tenant: TenantId) => `snp_${tenant.slice(4)}`;
const sourceParent = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.sources',
  row: source(tenant, { id: sourceIdOf(tenant) }),
});
const snapshotParent = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.source_snapshots',
  row: snapshot(tenant, sourceIdOf(tenant), { id: snapshotIdOf(tenant) }),
});
const strip = ({ tenant_id: _, ...rest }: Record<string, unknown>) => rest;

const HARNESS: readonly CrossTenantTable[] = [
  {
    table: 'public.sources',
    parents: (tenant) => [tenantRow(tenant)],
    row: (_n, tenant) => strip(source(tenant)),
  },
  {
    // Insert-only (class I): the update probes are refused by grants and the trigger.
    table: 'public.source_snapshots',
    parents: (tenant) => [tenantRow(tenant), sourceParent(tenant)],
    row: (_n, tenant) => strip(snapshot(tenant, sourceIdOf(tenant))),
  },
  {
    table: 'public.source_clauses',
    parents: (tenant) => [tenantRow(tenant), sourceParent(tenant), snapshotParent(tenant)],
    row: (_n, tenant) => strip(clause(tenant, sourceIdOf(tenant), snapshotIdOf(tenant))),
  },
  {
    // One row per source: the insert probes are refused before the primary key matters.
    table: 'public.source_sync_state',
    parents: (tenant) => [tenantRow(tenant), sourceParent(tenant)],
    row: (_n, tenant) => strip(syncState(tenant, sourceIdOf(tenant))),
  },
];

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  tenantA = await provisionTenant(tdb.postgres, 'cloud-a');
  tenantB = await provisionTenant(tdb.postgres, 'cloud-b');
});

/** The error code a statement fails with, or `ok`. */
const outcome = (run: Promise<unknown>) =>
  run.then(
    () => 'ok',
    (error: unknown) => (error as { code?: string }).code ?? 'unknown',
  );

describe('tenant isolation (S04-AC-025, S04-DR-133, database layer)', () => {
  it('enables and forces row level security on every source table', async () => {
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

  it("shows tenant B none of tenant A's snapshot or clauses, even by ID", async () => {
    const src = source(tenantA);
    const snp = snapshot(tenantA, src.id);
    const cls = clause(tenantA, src.id, snp.id);
    await insert('sources', src);
    await insert('source_snapshots', snp);
    await insert('source_clauses', cls);
    await insert('source_sync_state', syncState(tenantA, src.id));

    for (const [table, id] of [
      ['sources', src.id],
      ['source_snapshots', snp.id],
      ['source_clauses', cls.id],
    ] as const) {
      expect(
        await asTenant(tenantB, `SELECT id FROM public.${table} WHERE id = ${lit(id)}`),
      ).toEqual([]);
      expect(
        await asTenant(tenantA, `SELECT id FROM public.${table} WHERE id = ${lit(id)}`),
      ).toEqual([{ id }]);
    }
    expect(
      await asTenant(
        tenantB,
        `SELECT source_id FROM public.source_sync_state WHERE source_id = ${lit(src.id)}`,
      ),
    ).toEqual([]);
  });

  it("refuses references to another tenant's or another source's rows", async () => {
    const srcOfB = source(tenantB);
    const snpOfB = snapshot(tenantB, srcOfB.id);
    await insert('sources', srcOfB);
    await insert('source_snapshots', snpOfB);
    const srcOfA = source(tenantA);
    const otherOfA = source(tenantA);
    await insert('sources', srcOfA);
    await insert('sources', otherOfA);
    const snpOfA = snapshot(tenantA, srcOfA.id);
    await insert('source_snapshots', snpOfA);

    await expect(insert('source_snapshots', snapshot(tenantA, srcOfB.id))).rejects.toMatchObject({
      code: '23503',
      constraint: 'source_snapshots_source_fk',
    });
    await expect(
      insert('source_clauses', clause(tenantA, srcOfB.id, snpOfB.id)),
    ).rejects.toMatchObject({ code: '23503', constraint: 'source_clauses_snapshot_fk' });
    // A clause names its snapshot's own source.
    await expect(
      insert('source_clauses', clause(tenantA, otherOfA.id, snpOfA.id)),
    ).rejects.toMatchObject({ code: '23503', constraint: 'source_clauses_snapshot_fk' });
    await expect(insert('source_sync_state', syncState(tenantA, srcOfB.id))).rejects.toMatchObject({
      code: '23503',
      constraint: 'source_sync_state_source_fk',
    });
  });
});

describe('sources and the current snapshot (deferred reference)', () => {
  it('writes a new source pointing at its first snapshot in one transaction', async () => {
    const src = source(tenantA);
    const snp = snapshot(tenantA, src.id, { source_version: 7 });
    await asTenant(
      tenantA,
      `${insertSql('sources', { ...src, current_snapshot_id: snp.id, latest_imported_version: 7 })};
       ${insertSql('source_snapshots', snp)};
       ${insertSql('source_sync_state', syncState(tenantA, src.id, { latest_known_version: 7 }))}`,
    );
    expect(
      await asTenant(
        tenantA,
        `SELECT current_snapshot_id FROM public.sources WHERE id = ${lit(src.id)}`,
      ),
    ).toEqual([{ current_snapshot_id: snp.id }]);
  });

  it('refuses at commit a current snapshot that was never written or belongs to another source', async () => {
    const src = source(tenantA);
    const dangling = ids.next('snp');
    await expect(
      asTenant(
        tenantA,
        insertSql('sources', { ...src, current_snapshot_id: dangling, latest_imported_version: 1 }),
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'sources_current_snapshot_fk' });

    const other = source(tenantA);
    const snpOfOther = snapshot(tenantA, other.id);
    await insert('sources', other);
    await insert('source_snapshots', snpOfOther);
    await insert('sources', src);
    await expect(
      asTenant(
        tenantA,
        `UPDATE public.sources SET current_snapshot_id = ${lit(snpOfOther.id)},
           latest_imported_version = 1 WHERE id = ${lit(src.id)}`,
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'sources_current_snapshot_fk' });
  });

  it('keeps one source per page and one snapshot per version and normalizer (S04-DR-004/005)', async () => {
    const src = source(tenantA);
    await insert('sources', src);
    await expect(
      insert('sources', source(tenantA, { external_id: src.external_id })),
    ).rejects.toMatchObject({ code: '23505', constraint: 'sources_external_key' });
    // The same page ID in another tenant is another source.
    await insert('sources', source(tenantB, { external_id: src.external_id }));

    const first = snapshot(tenantA, src.id, { source_version: 4 });
    await insert('source_snapshots', first);
    await expect(
      insert('source_snapshots', snapshot(tenantA, src.id, { source_version: 4 })),
    ).rejects.toMatchObject({ code: '23505', constraint: 'source_snapshots_version_key' });
    await insert(
      'source_snapshots',
      snapshot(tenantA, src.id, {
        source_version: 4,
        normalizer_version: 'norm@1.1.0',
        renormalized_from_snapshot_id: first.id,
      }),
    );
  });

  it.each([
    ['a non-numeric Confluence page ID', { external_id: 'abc' }, 'sources_external_id_ck'],
    ['a connector key on a page', { connector_key: 'acme' }, 'sources_connector_key_ck'],
    ['a plain-http URL', { url: 'http://example.invalid/x' }, 'sources_url_ck'],
    ['an unknown status', { status: 'DELETED' }, 'sources_status_ck'],
    ['a 201-character pattern', { clause_id_pattern: 'a'.repeat(201) }, 'sources_pattern_ck'],
    ['a malformed namespace', { namespace: 'northstar' }, 'sources_namespace_ck'],
    [
      'an imported version without a current snapshot',
      { latest_imported_version: 2 },
      'sources_current_version_ck',
    ],
  ])('refuses %s', async (_name, overrides, constraint) => {
    await expect(insert('sources', source(tenantA, overrides))).rejects.toMatchObject({
      code: '23514',
      constraint,
    });
  });
});

describe('source_snapshots', () => {
  it.each([
    [
      'a raw key under another tenant',
      (_t: string, s: string) => ({ raw_object_key: rawKey(tenantB, s, HASH_A) }),
      'source_snapshots_raw_key_ck',
    ],
    [
      'a raw key that is not the raw hash',
      (_t: string, s: string) => ({ raw_object_key: rawKey(tenantA, s, HASH_B) }),
      'source_snapshots_raw_key_ck',
    ],
    [
      'a normalized key under another source',
      (t: string) => ({ normalized_object_key: normKey(t, ids.next('src'), HASH_B) }),
      'source_snapshots_normalized_key_ck',
    ],
    [
      'blob keys in REFERENCE_ONLY mode',
      () => ({ storage_mode: 'REFERENCE_ONLY' }),
      'source_snapshots_reference_only_ck',
    ],
    [
      'a malformed content hash',
      () => ({ content_hash: 'sha256:xyz' }),
      'source_snapshots_content_hash_ck',
    ],
    ['an unknown body format', () => ({ body_format: 'HTML' }), 'source_snapshots_body_format_ck'],
    ['a body over 5 MiB', () => ({ size_bytes: 5_242_881 }), 'source_snapshots_size_ck'],
    ['2,001 clauses', () => ({ clause_count: 2001 }), 'source_snapshots_clauses_ck'],
    ['warnings that are not a list', () => ({ warnings: '{}' }), 'source_snapshots_warnings_ck'],
    [
      'a malformed normalizer version',
      () => ({ normalizer_version: 'v1' }),
      'source_snapshots_normalizer_ck',
    ],
  ])('refuses %s', async (_name, overrides, constraint) => {
    const src = source(tenantA);
    await insert('sources', src);
    await expect(
      insert('source_snapshots', snapshot(tenantA, src.id, overrides(tenantA, src.id))),
    ).rejects.toMatchObject({ code: '23514', constraint });
  });

  it('accepts a REFERENCE_ONLY snapshot without blob keys', async () => {
    const src = source(tenantA);
    await insert('sources', src);
    await expect(
      insert(
        'source_snapshots',
        snapshot(tenantA, src.id, {
          storage_mode: 'REFERENCE_ONLY',
          raw_object_key: null,
          normalized_object_key: null,
        }),
      ),
    ).resolves.toEqual([]);
  });
});

describe('source_clauses', () => {
  let src: ReturnType<typeof source>;
  let snp: ReturnType<typeof snapshot>;

  beforeEach(async () => {
    src = source(tenantA);
    snp = snapshot(tenantA, src.id);
    await insert('sources', src);
    await insert('source_snapshots', snp);
  });

  it('keeps anchors, sequence numbers and lineage keys unique per snapshot', async () => {
    const first = clause(tenantA, src.id, snp.id, {
      seq: 1,
      anchor: 'id:SQ-1.1',
      lineage_key: 'id:SQ-1.1',
    });
    await insert('source_clauses', first);
    for (const [overrides, constraint] of [
      [{ seq: 2, anchor: 'id:SQ-1.1', lineage_key: 'id:SQ-9' }, 'source_clauses_anchor_key'],
      [{ seq: 1, anchor: 'id:SQ-1.2', lineage_key: 'id:SQ-1.2' }, 'source_clauses_seq_key'],
      [{ seq: 3, anchor: 'id:SQ-1.3', lineage_key: 'id:SQ-1.1' }, 'source_clauses_lineage_key'],
    ] as const) {
      await expect(
        insert('source_clauses', clause(tenantA, src.id, snp.id, overrides)),
      ).rejects.toMatchObject({ code: '23505', constraint });
    }
  });

  it('records lineage against a clause of the same source only', async () => {
    const prev = clause(tenantA, src.id, snp.id, { seq: 1 });
    await insert('source_clauses', prev);
    const next = snapshot(tenantA, src.id, { predecessor_snapshot_id: snp.id });
    await insert('source_snapshots', next);
    await insert(
      'source_clauses',
      clause(tenantA, src.id, next.id, {
        seq: 1,
        lineage_key: prev.lineage_key,
        predecessor_clause_id: prev.id,
        match_kind: 'EDITORIAL',
        match_similarity: 0.982,
        text_change: 'FORMAT_ONLY',
      }),
    );

    const other = source(tenantA);
    const otherSnp = snapshot(tenantA, other.id);
    await insert('sources', other);
    await insert('source_snapshots', otherSnp);
    await expect(
      insert(
        'source_clauses',
        clause(tenantA, other.id, otherSnp.id, {
          predecessor_clause_id: prev.id,
          match_kind: 'MOVED',
          text_change: 'NONE',
        }),
      ),
    ).rejects.toMatchObject({ code: '23503', constraint: 'source_clauses_predecessor_fk' });
  });

  it.each([
    ['an anchor without a known prefix', { anchor: 'x:1' }, 'source_clauses_anchor_ck'],
    ['a lineage key without a known prefix', { lineage_key: 'SQ-1' }, 'source_clauses_lineage_ck'],
    ['an unknown structure kind', { structure_kind: 'TABLE_CELL' }, 'source_clauses_structure_ck'],
    ['no blocks', { block_ids: [] }, 'source_clauses_block_ids_ck'],
    ['no spans', { spans: '[]' }, 'source_clauses_spans_ck'],
    [
      'seven heading levels',
      { heading_path: ['1', '2', '3', '4', '5', '6', '7'] },
      'source_clauses_heading_path_ck',
    ],
    ['text over 20,000 characters', { text: 'x'.repeat(20_001) }, 'source_clauses_text_ck'],
    [
      'a REMOVED clause (diffs only)',
      { predecessor_clause_id: ids.next('cls'), match_kind: 'REMOVED', text_change: 'NONE' },
      'source_clauses_match_kind_ck',
    ],
    ['a matched kind without a predecessor', { match_kind: 'MOVED' }, 'source_clauses_match_ck'],
    [
      'a predecessor without a text change',
      { predecessor_clause_id: ids.next('cls'), match_kind: 'MODIFIED' },
      'source_clauses_match_ck',
    ],
    [
      'a similarity without a predecessor',
      { match_kind: 'ADDED', match_similarity: 0.5 },
      'source_clauses_similarity_match_ck',
    ],
    [
      'an unknown operative hint',
      { operative_hint: 'MANDATORY' },
      'source_clauses_operative_hint_ck',
    ],
  ])('refuses %s', async (_name, overrides, constraint) => {
    await expect(
      insert('source_clauses', clause(tenantA, src.id, snp.id, overrides)),
    ).rejects.toMatchObject({ code: '23514', constraint });
  });

  it('accepts an ADDED clause and a clause without text (REFERENCE_ONLY)', async () => {
    await insert(
      'source_clauses',
      clause(tenantA, src.id, snp.id, { seq: 1, match_kind: 'ADDED' }),
    );
    await insert('source_clauses', clause(tenantA, src.id, snp.id, { seq: 2, text: null }));
    expect(
      await asTenant(
        tenantA,
        `SELECT seq, match_kind, text IS NULL AS no_text FROM public.source_clauses ORDER BY seq`,
      ),
    ).toEqual([
      { seq: 1, match_kind: 'ADDED', no_text: false },
      { seq: 2, match_kind: null, no_text: true },
    ]);
  });
});

describe('source_sync_state', () => {
  it.each([
    ['an interval under 300 s', { check_interval_seconds: 299 }, 'source_sync_state_interval_ck'],
    ['an interval over a day', { check_interval_seconds: 86_401 }, 'source_sync_state_interval_ck'],
    ['an unknown status', { status: 'STALE' }, 'source_sync_state_status_ck'],
    [
      'a failure without its time',
      { last_failure_reason: 'SOURCE_UNAVAILABLE' },
      'source_sync_state_failure_ck',
    ],
    ['an unknown check route', { last_check_via: 'WEBHOOK' }, 'source_sync_state_check_via_ck'],
    ['version 0', { latest_known_version: 0 }, 'source_sync_state_known_version_ck'],
  ])('refuses %s', async (_name, overrides, constraint) => {
    const src = source(tenantA);
    await insert('sources', src);
    await expect(
      insert('source_sync_state', syncState(tenantA, src.id, overrides)),
    ).rejects.toMatchObject({
      code: '23514',
      constraint,
    });
  });

  it('defaults to HEALTHY with a 900 s interval and no failures', async () => {
    const src = source(tenantA);
    await insert('sources', src);
    await insert('source_sync_state', syncState(tenantA, src.id));
    expect(
      await asTenant(
        tenantA,
        `SELECT status, check_interval_seconds, consecutive_failures, revision
           FROM public.source_sync_state WHERE source_id = ${lit(src.id)}`,
      ),
    ).toEqual([
      { status: 'HEALTHY', check_interval_seconds: 900, consecutive_failures: 0, revision: '1' },
    ]);
  });
});

describe('pos_app privileges (S04-DR-013, INV-02)', () => {
  it('may only insert and read snapshots and clauses: UPDATE and DELETE are denied', async () => {
    const src = source(tenantA);
    const snp = snapshot(tenantA, src.id);
    await insert('sources', src);
    await insert('source_snapshots', snp);
    await insert('source_clauses', clause(tenantA, src.id, snp.id));

    const refused = [
      `UPDATE public.source_snapshots SET title = 'Changed'`,
      `UPDATE public.source_snapshots SET raw_object_key = NULL, normalized_object_key = NULL`,
      `UPDATE public.source_clauses SET text = 'Changed'`,
      `UPDATE public.source_clauses SET text = NULL`,
      `DELETE FROM public.source_snapshots`,
      `DELETE FROM public.source_clauses`,
      `TRUNCATE public.source_clauses`,
    ];
    const codes = await Promise.all(refused.map((s) => outcome(asTenant(tenantA, s))));
    expect(codes).toEqual(refused.map(() => '42501'));
  });

  it('rejects mutation of snapshots and clauses even for the table owner (immutability trigger)', async () => {
    const src = source(tenantA);
    const snp = snapshot(tenantA, src.id);
    await insert('sources', src);
    await insert('source_snapshots', snp);
    await expect(
      tdb.postgres.sql(`UPDATE public.source_snapshots SET title = 'x' WHERE id = $1`, [snp.id]),
    ).rejects.toMatchObject({ code: 'P0001', message: 'POS_IMMUTABLE_ROW' });
    await expect(
      tdb.postgres.sql(`DELETE FROM public.source_snapshots WHERE id = $1`, [snp.id]),
    ).rejects.toMatchObject({ code: 'P0001', message: 'POS_IMMUTABLE_ROW' });
  });

  it('updates only the mutable columns of sources and sync state and never deletes', async () => {
    const src = source(tenantA);
    await insert('sources', src);
    await insert('source_sync_state', syncState(tenantA, src.id));

    const refused = [
      `UPDATE public.sources SET external_id = '999'`,
      `UPDATE public.sources SET source_type = 'UPLOAD_PDF'`,
      `UPDATE public.sources SET created_by_account_id = 'someone'`,
      `UPDATE public.sources SET tenant_id = ${lit(tenantB)}`,
      `UPDATE public.source_sync_state SET source_id = ${lit(ids.next('src'))}`,
      `DELETE FROM public.sources`,
      `DELETE FROM public.source_sync_state`,
    ];
    const codes = await Promise.all(refused.map((s) => outcome(asTenant(tenantA, s))));
    expect(codes).toEqual(refused.map(() => '42501'));

    const allowed = [
      `UPDATE public.sources SET status = 'ARCHIVED', title = 'Renamed', revision = revision + 1
         RETURNING id`,
      `UPDATE public.source_sync_state SET status = 'RETRYING', consecutive_failures = 1,
         last_failure_reason = 'SOURCE_UNAVAILABLE', last_failure_at = now(),
         revision = revision + 1 RETURNING source_id`,
    ];
    const updated: number[] = [];
    for (const statement of allowed) updated.push((await asTenant(tenantA, statement)).length);
    expect(updated).toEqual([1, 1]);
  });

  it('detects a new version once with a monotonic conditional update (S04-DR-074)', async () => {
    const src = source(tenantA);
    await insert('sources', src);
    await insert('source_sync_state', syncState(tenantA, src.id, { latest_known_version: 3 }));
    const detect = (version: number) =>
      asTenant(
        tenantA,
        `UPDATE public.source_sync_state SET latest_known_version = ${String(version)},
           revision = revision + 1
         WHERE source_id = ${lit(src.id)} AND latest_known_version < ${String(version)}
         RETURNING source_id`,
      );
    const results = await Promise.all([detect(5), detect(5), detect(5)]);
    expect(results.map((r) => r.length).sort()).toEqual([0, 0, 1]);
    expect(await detect(4)).toEqual([]);
  });
});

describe('migrations', () => {
  /** A directory with the repository's migrations up to and including `last`. */
  function migrationsThrough(last: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'pos-source-migrations-'));
    for (const file of readdirSync(MIGRATIONS)) {
      if (file.endsWith('.sql') && file.slice(0, 4) <= last) {
        copyFileSync(join(MIGRATIONS, file), join(dir, file));
      }
    }
    return dir;
  }

  /** Grants, policies, indexes, constraints, triggers and comments of the source tables. */
  const catalog = () =>
    tdb.postgres.sql(
      `SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
              obj_description(c.oid, 'pg_class') AS mutability, c.relacl::text AS acl,
              (SELECT array_agg(a.attname || '=' || a.attacl::text ORDER BY a.attname)
                 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attacl IS NOT NULL) AS column_acl,
              (SELECT array_agg(p.polname || ' ' || pg_get_expr(p.polqual, p.polrelid)
                                ORDER BY p.polname)
                 FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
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

  const rows = async () =>
    Promise.all(
      TABLES.map((table) =>
        tdb.postgres.sql(`SELECT to_jsonb(t) AS row FROM public.${table} t ORDER BY 1`),
      ),
    );

  async function reapply() {
    const sql = readFileSync(join(MIGRATIONS, `${SOURCE_MIGRATION}.sql`), 'utf8');
    await tdb.postgres.sql(`BEGIN;\n${sql}\nCOMMIT;`, [], 'pos_migrator');
  }

  it('apply to a database seeded through 0016 and leave its rows in place', async () => {
    const seeded = await createTestDatabase({ migrationsDir: migrationsThrough('0016') });
    try {
      const tenant = await provisionTenant(seeded.postgres, 'cloud-seeded');
      const before = await seeded.postgres.sql('SELECT id, revision FROM public.tenants');

      const applied = await migrateUp({
        connectionString: seeded.postgres.url('pos_migrator'),
        dir: migrationsThrough('0017'),
        appliedBy: 'vitest',
        buildVersion: '0.0.0-test',
      });
      expect(applied).toEqual([SOURCE_MIGRATION]);
      expect(await seeded.postgres.sql('SELECT id, revision FROM public.tenants')).toEqual(before);

      const src = source(tenant);
      await insert('sources', src, seeded.postgres);
      await insert('source_snapshots', snapshot(tenant, src.id), seeded.postgres);
    } finally {
      await seeded.stop();
    }
  });

  it('re-runs without changes on an empty and on a seeded database', async () => {
    const empty = await catalog();
    expect(empty).toHaveLength(TABLES.length);
    await reapply();
    expect(await catalog()).toEqual(empty);

    const src = source(tenantA);
    const snp = snapshot(tenantA, src.id);
    await insert('sources', src);
    await insert('source_snapshots', snp);
    await insert('source_clauses', clause(tenantA, src.id, snp.id));
    await insert('source_sync_state', syncState(tenantA, src.id));
    const seeded = await rows();
    await reapply();
    expect(await catalog()).toEqual(empty);
    expect(await rows()).toEqual(seeded);
  });
});
