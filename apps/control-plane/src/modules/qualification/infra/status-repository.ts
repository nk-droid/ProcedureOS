import { formatInstant } from '@procedureos/contracts';
import type { Instant, QualificationPrincipalRef, Tx } from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { QualificationTables } from './schema.js';

const db = (tx: Tx) => moduleDb<QualificationTables>(tx);
const instant = (d: Date | null): Instant | null => (d === null ? null : formatInstant(d));

export type StatusScope = {
  readonly id: string;
  readonly scopeHash: string;
  readonly supplierLegalEntityId: string | null;
  readonly supplierSiteId: string | null;
  readonly receivingPlantId: string | null;
  readonly subjectKind: string;
  readonly subjectId: string | null;
  readonly subjectRevision: string | null;
  readonly dataOrigin: string;
};

export type StatusRecord = {
  readonly id: string;
  readonly scopeId: string;
  readonly procedureVersionId: string;
  readonly runId: string;
  readonly decisionId: string;
  readonly disposition: string;
  readonly isCurrent: boolean;
  readonly issuedAt: Instant;
  readonly effectiveFrom: Instant;
  readonly validUntil: Instant | null;
  readonly effectiveUntil: Instant | null;
  readonly authorityMode: 'INTERNAL_RECORD' | 'EXTERNAL_SYSTEM';
  readonly authority: { readonly boundaryLabel?: unknown };
  readonly externalStatus: string;
  readonly externalLastConfirmedAt: Instant | null;
  readonly decidedBy: QualificationPrincipalRef;
};

export type StatusRestriction = {
  readonly id: string;
  readonly kind: string;
  readonly parameters: Record<string, unknown>;
  readonly isCondition: boolean;
  readonly conditionObligationId: string | null;
  readonly owner: QualificationPrincipalRef;
  readonly dueAt: Instant | null;
  readonly breachPolicy: string | null;
  readonly status: string;
  readonly validUntil: Instant;
};

/** The newest record the run decided; tenant-scoped (RLS repeats the predicate). */
export async function recordOfRun(
  tx: Tx,
  tenantId: string,
  runId: string,
): Promise<StatusRecord | null> {
  const r = await db(tx)
    .selectFrom('qualification_records')
    .select([
      'id',
      'scope_id',
      'procedure_version_id',
      'run_id',
      'decision_id',
      'disposition',
      'is_current',
      'issued_at',
      'effective_from',
      'valid_until',
      'effective_until',
      'authority_mode',
      'authority',
      'external_status',
      'external_last_confirmed_at',
      'decided_by',
    ])
    .where('tenant_id', '=', tenantId)
    .where('run_id', '=', runId)
    .orderBy('issued_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (r === undefined) return null;
  return {
    id: r.id,
    scopeId: r.scope_id,
    procedureVersionId: r.procedure_version_id,
    runId: r.run_id,
    decisionId: r.decision_id,
    disposition: r.disposition,
    isCurrent: r.is_current,
    issuedAt: formatInstant(r.issued_at),
    effectiveFrom: formatInstant(r.effective_from),
    validUntil: instant(r.valid_until),
    effectiveUntil: instant(r.effective_until),
    authorityMode: r.authority_mode,
    authority: r.authority as StatusRecord['authority'],
    externalStatus: r.external_status,
    externalLastConfirmedAt: instant(r.external_last_confirmed_at),
    decidedBy: r.decided_by as QualificationPrincipalRef,
  };
}

const SCOPE_COLUMNS = [
  'id',
  'scope_hash',
  'supplier_legal_entity_id',
  'supplier_site_id',
  'receiving_plant_id',
  'subject_kind',
  'subject_id',
  'subject_revision',
  'data_origin',
] as const;

/** The scope version of a record, or the newest the run resolved when it has no record yet. */
export async function scopeFor(
  tx: Tx,
  tenantId: string,
  by: { readonly scopeId: string } | { readonly runId: string },
): Promise<StatusScope | null> {
  const query = db(tx)
    .selectFrom('qualification_scopes')
    .select(SCOPE_COLUMNS)
    .where('tenant_id', '=', tenantId);
  const row =
    'scopeId' in by
      ? await query.where('id', '=', by.scopeId).executeTakeFirst()
      : await query
          .where('run_id', '=', by.runId)
          .orderBy('created_at', 'desc')
          .limit(1)
          .executeTakeFirst();
  if (row === undefined) return null;
  return {
    id: row.id,
    scopeHash: row.scope_hash,
    supplierLegalEntityId: row.supplier_legal_entity_id,
    supplierSiteId: row.supplier_site_id,
    receivingPlantId: row.receiving_plant_id,
    subjectKind: row.subject_kind,
    subjectId: row.subject_id,
    subjectRevision: row.subject_revision,
    dataOrigin: row.data_origin,
  };
}

export async function restrictionsFor(
  tx: Tx,
  tenantId: string,
  recordId: string,
): Promise<StatusRestriction[]> {
  const rows = await db(tx)
    .selectFrom('qualification_restrictions')
    .select([
      'id',
      'kind',
      'parameters',
      'is_condition',
      'condition_obligation_id',
      'owner',
      'due_at',
      'breach_policy',
      'status',
      'valid_until',
    ])
    .where('tenant_id', '=', tenantId)
    .where('record_id', '=', recordId)
    .orderBy('ordinal')
    .execute();
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    parameters: r.parameters as Record<string, unknown>,
    isCondition: r.is_condition,
    conditionObligationId: r.condition_obligation_id,
    owner: r.owner as QualificationPrincipalRef,
    dueAt: instant(r.due_at),
    breachPolicy: r.breach_policy,
    status: r.status,
    validUntil: formatInstant(r.valid_until),
  }));
}
