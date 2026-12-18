import { sha256Canonical } from '@procedureos/contracts';
import type { Sha256 } from '@procedureos/contracts';

/**
 * Tamper-evidence hash (S02-DR-073): `sha256(JCS(row))` over every `audit_events` column except
 * `seq`, `recorded_at` and `event_hash`, with absent values as `null`. Groundwork only; no
 * legal-immutability claim (AUD-010).
 */
export const HASHED_AUDIT_COLUMNS = [
  'id',
  'tenant_id',
  'occurred_at',
  'kind',
  'action',
  'result',
  'error_code',
  'rejection_stage',
  'principal_type',
  'principal_ref',
  'on_behalf_of',
  'agent',
  'tool_key',
  'surface',
  'controlled',
  'evaluated_principal',
  'authz_policy_version_id',
  'via_delegation_id',
  'authz_reasons',
  'command',
  'command_id',
  'aggregate_type',
  'aggregate_id',
  'aggregate_revision',
  'before_ref',
  'after_ref',
  'execution_id',
  'procedure_id',
  'procedure_version_id',
  'subject_refs',
  'correlation_id',
  'causation_id',
  'request_hash',
  'field_errors',
  'payload',
  'payload_schema',
  'data_origin',
  'namespace',
] as const;

/**
 * Columns added after rows were written: hashed only when set, so earlier rows keep verifying.
 * `operator_ref` is the real account operating a sample persona (sample tenants only).
 */
export const OPTIONAL_HASHED_AUDIT_COLUMNS = ['operator_ref'] as const;

export type HashedAuditColumn =
  (typeof HASHED_AUDIT_COLUMNS)[number] | (typeof OPTIONAL_HASHED_AUDIT_COLUMNS)[number];
export type AuditHashInput = Readonly<Partial<Record<HashedAuditColumn, unknown>>>;

/** Values as written: timestamps as `Instant` strings, revisions as numbers. */
export function auditEventHash(row: AuditHashInput): Sha256 {
  const canonical: Record<string, unknown> = {};
  for (const column of HASHED_AUDIT_COLUMNS) canonical[column] = row[column] ?? null;
  for (const column of OPTIONAL_HASHED_AUDIT_COLUMNS) {
    const value = row[column];
    if (value !== null && value !== undefined) canonical[column] = value;
  }
  return sha256Canonical(canonical);
}

/**
 * The hash of a row read back from PostgreSQL: `Date` → ISO instant, `bigint` text → number. A
 * stored row verifies when this equals its `event_hash`.
 */
export function storedAuditEventHash(row: Readonly<Record<string, unknown>>): Sha256 {
  const occurredAt = row['occurred_at'];
  const revision = row['aggregate_revision'];
  return auditEventHash({
    ...row,
    occurred_at: occurredAt instanceof Date ? occurredAt.toISOString() : occurredAt,
    aggregate_revision:
      typeof revision === 'string' || typeof revision === 'bigint' ? Number(revision) : revision,
  });
}
