import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TenantId } from '@procedureos/contracts';
import { UlidGenerator } from '@procedureos/kernel';
import { repoRoot } from '@procedureos/kernel/testing';

/** Row builders for the S12 evidence tables (migration 0025), shared by the evidence integration tests. */
export const HASH = `sha256:${'0'.repeat(64)}`;
export const HASH_B = `sha256:${'b'.repeat(64)}`;
export const ids = new UlidGenerator();

export const tenantRow = (tenant: TenantId) => ({
  id: tenant,
  cloud_id: `cloud-${tenant.slice(4).toLowerCase()}`,
  environment: 'development',
  status: 'ACTIVE',
  provisioned_via: 'FIRST_INVOCATION',
  data_region: 'aws:us-west-2',
});

export const contractRow = (tenant: TenantId, overrides: Record<string, unknown> = {}) => ({
  id: ids.next('evc'),
  tenant_id: tenant,
  contract_key: 'quality-review',
  contract_version: '1.0.0',
  contract_ref: 'evidence:quality-review@1.0.0',
  definition: JSON.stringify({ schemaVersion: '1' }),
  definition_hash: HASH,
  correlation_id: ids.next('cor'),
  ...overrides,
});

export const recordRow = (
  tenant: TenantId,
  contractId: string,
  overrides: Record<string, unknown> = {},
) => {
  const id = ids.next('evd');
  return {
    id,
    tenant_id: tenant,
    lineage_id: id,
    version_no: 1,
    record_kind: 'SUBMISSION',
    run_id: ids.next('run'),
    procedure_version_id: 'pv_01JF0000000000000000000001',
    obligation_id: ids.next('obl'),
    obligation_key: 'qualityReview',
    decision_id: 'dec_01JF0000000000000000000001',
    decision_revision: 1,
    obligation_revision: 1,
    contract_id: contractId,
    contract_ref: 'evidence:quality-review@1.0.0',
    evidence_type: 'STRUCTURED_VALUE',
    payload: JSON.stringify({ reviewed: true }),
    content_hash: HASH,
    run_scope: JSON.stringify({ scopeHash: HASH }),
    submitted_by: JSON.stringify({ type: 'USER', accountId: 'account-0001' }),
    submitted_at: '2026-12-16T12:00:00.000Z',
    correlation_id: ids.next('cor'),
    ...overrides,
  };
};

export const assessmentRow = (
  tenant: TenantId,
  evidence: { id: string; run_id: string; obligation_id: string; contract_id: string },
  overrides: Record<string, unknown> = {},
) => ({
  id: ids.next('eva'),
  tenant_id: tenant,
  evidence_id: evidence.id,
  contract_id: evidence.contract_id,
  run_id: evidence.run_id,
  obligation_id: evidence.obligation_id,
  decision_id: 'dec_01JF0000000000000000000001',
  decision_revision: 1,
  obligation_revision: 1,
  scope_hash: HASH,
  assessment_kind: 'AUTOMATED_INTAKE',
  schema_result: 'PASS',
  applicability_result: 'PASS',
  freshness_result: 'NOT_APPLICABLE',
  integrity_result: 'NOT_APPLICABLE',
  verification_method: 'SUBMITTED_UNVERIFIED',
  acceptance: 'PENDING',
  verifier: JSON.stringify({ kind: 'SYSTEM', verifierKey: 'intake', verifierVersion: '1' }),
  assessed_at: '2026-12-16T12:00:00.000Z',
  correlation_id: ids.next('cor'),
  ...overrides,
});

export const lit = (value: string): string => `'${value.replaceAll("'", "''")}'`;

export const migrationSql = (file: string): string =>
  readFileSync(join(repoRoot(), 'apps/control-plane/migrations', file), 'utf8');
