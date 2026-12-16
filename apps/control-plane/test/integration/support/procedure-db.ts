import { copyFileSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TenantId } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import type { CrossTenantParent } from '@procedureos/kernel/testing';
import { repoRoot } from '@procedureos/kernel/testing';
import type { TestDatabase, TestPostgres } from '@procedureos/kernel/testing';

/*
 * Shared helpers of the S09 database tests: tenant provisioning, tenant-bound SQL as pos_app,
 * superuser inserts and row builders for the procedure tables.
 */
export const HASH = `sha256:${'0'.repeat(64)}`;
export const ACTOR = 'user:557058:author-0001';
export const ids = new UlidGenerator();

export async function provisionTenant(postgres: TestPostgres, cloudId: string): Promise<TenantId> {
  const [row] = await postgres.sql<{ tenant_id: TenantId }>(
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

/** A SQL literal for the test's own values; multi-statement scripts cannot take parameters. */
export function lit(value: unknown): string {
  if (value === null) return 'NULL';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'string') return `'${value.replaceAll("'", "''")}'`;
  throw new TypeError('unsupported literal');
}

/** Runs SQL as pos_app bound to the tenant, in one implicit transaction. */
export function asTenant(tdb: TestDatabase, tenantId: string, text: string) {
  return tdb.postgres.sql(`SET app.tenant_id = ${lit(tenantId)}; ${text}`, [], 'pos_app');
}

/** Inserts as the superuser (bypasses RLS; constraints and triggers still apply). */
export function insert(
  postgres: TestPostgres,
  table: string,
  row: Readonly<Record<string, unknown>>,
) {
  const columns = Object.keys(row);
  return postgres.sql(
    `INSERT INTO public.${table} (${columns.join(', ')})
     VALUES (${columns.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    Object.values(row),
  );
}

let counter = 0;
export const nextKey = (prefix = 'proc') => `${prefix}-${String((counter += 1))}`;

export const procedureRow = (tenantId: string, overrides: Record<string, unknown> = {}) => ({
  id: ids.next('prc'),
  tenant_id: tenantId,
  key: nextKey(),
  name: 'Supplier qualification',
  owner_account_id: '557058:owner-0001',
  created_by: ACTOR,
  ...overrides,
});

export const draftRow = (
  tenantId: string,
  procedureId: string,
  overrides: Record<string, unknown> = {},
) => ({
  id: ids.next('drf'),
  tenant_id: tenantId,
  procedure_id: procedureId,
  origin: 'MANUAL',
  document: JSON.stringify({ pdlVersion: '1.0', key: 'k' }),
  document_hash: HASH,
  schema_version: '1.0',
  last_saved_by: ACTOR,
  last_save_kind: 'EXPLICIT',
  ...overrides,
});

export const revisionRow = (
  tenantId: string,
  draftId: string,
  revision: number,
  overrides: Record<string, unknown> = {},
) => ({
  id: ids.next('drv'),
  tenant_id: tenantId,
  draft_id: draftId,
  draft_revision: revision,
  kind: 'EXPLICIT',
  document: JSON.stringify({ pdlVersion: '1.0' }),
  document_hash: HASH,
  saved_by: ACTOR,
  ...overrides,
});

export const tenantRow = (tenant: TenantId): CrossTenantParent => ({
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

export const strip = ({ tenant_id: _, ...rest }: Record<string, unknown>) => rest;

/**
 * A directory with the repository's migrations up to and including `last`, with a no-op file for
 * every number a parallel branch has not landed yet: the runner rejects gaps, and the S09 files are
 * numbered ahead of the integrator's renumbering. Once the sequence is complete nothing is added.
 */
export function migrationsThrough(last = '9999'): string {
  const source = join(repoRoot(), 'apps/control-plane/migrations');
  const dir = mkdtempSync(join(tmpdir(), 'pos-s09-migrations-'));
  const present = new Set<number>();
  for (const file of readdirSync(source)) {
    if (!file.endsWith('.sql') || file.slice(0, 4) > last) continue;
    copyFileSync(join(source, file), join(dir, file));
    present.add(Number(file.slice(0, 4)));
  }
  for (let n = 1; n <= Math.max(...present); n += 1) {
    if (!present.has(n)) {
      const name = `${String(n).padStart(4, '0')}_placeholder.sql`;
      writeFileSync(join(dir, name), 'SELECT 1;\n');
    }
  }
  return dir;
}

export const versionRow = (
  tenantId: string,
  procedureId: string,
  draftId: string,
  overrides: Record<string, unknown> = {},
) => {
  const semver = typeof overrides['semver'] === 'string' ? overrides['semver'] : '1.0.0';
  const [major, minor, patch] = semver.split('.').map(Number);
  return {
    id: ids.next('pv'),
    tenant_id: tenantId,
    procedure_id: procedureId,
    procedure_key: 'supplier.qualification',
    semver,
    semver_sort: `{${String(major)},${String(minor)},${String(patch)}}`,
    draft_id: draftId,
    draft_revision: 3,
    pdl_document: JSON.stringify({ pdlVersion: '1.0', key: 'supplier.qualification' }),
    pdl_hash: HASH,
    pdl_schema_version: '1.0',
    compilation_id: ids.next('cmp'),
    ir: JSON.stringify({ irSchemaVersion: '1' }),
    ir_hash: HASH,
    ir_schema_version: '1',
    compiler_version: '1.0.0',
    compiler_options_hash: HASH,
    candidate_hash: HASH,
    release_notes: 'First release',
    effective_from_mode: 'AT_PUBLICATION',
    applicability_hash: HASH,
    review_policy: JSON.stringify({ minApprovals: 1 }),
    gate_policy: JSON.stringify({ tests: {} }),
    contributors: JSON.stringify([]),
    submitted_by: ACTOR,
    submitted_at: '2026-12-16T10:00:00.000Z',
    ...overrides,
  };
};

export const reviewRow = (
  tenantId: string,
  versionId: string,
  overrides: Record<string, unknown> = {},
) => ({
  id: ids.next('prv'),
  tenant_id: tenantId,
  version_id: versionId,
  reviewer_account_id: '557058:reviewer-0002',
  candidate_hash: HASH,
  ...overrides,
});

export const approvalRow = (
  tenantId: string,
  versionId: string,
  reviewId: string,
  overrides: Record<string, unknown> = {},
) => ({
  id: ids.next('pap'),
  tenant_id: tenantId,
  version_id: versionId,
  review_id: reviewId,
  reviewer_account_id: '557058:reviewer-0002',
  outcome: 'APPROVE',
  candidate_hash: HASH,
  independence: 'INDEPENDENT',
  counted: true,
  authz_decision_id: 'aud_1',
  authz_policy_version: 'apv_1',
  decided_at: '2026-12-16T11:00:00.000Z',
  ...overrides,
});

/** SQL moving a version IN_REVIEW → APPROVED, as the command does. */
export const approveSql = (id: string) =>
  `UPDATE public.procedure_versions SET state = 'APPROVED', approved_at = now(), revision = 2
    WHERE id = ${lit(id)}`;

/** SQL publishing an APPROVED version: every publication column in one statement. */
export const publishSql = (id: string, extra = '') =>
  `UPDATE public.procedure_versions SET state = 'PUBLISHED', effective_from = now(),
     published_at = now(), published_by = ${lit(ACTOR)}, approvals_digest = ${lit(HASH)},
     test_evidence = '{}', coverage_ledger_digest = ${lit(HASH)}, gate_results = '[]',
     artifact_manifest = '{}', artifact_hash = ${lit(HASH)}, signature_status = 'UNSIGNED_NO_KEY',
     revision = 3 ${extra} WHERE id = ${lit(id)}`;
