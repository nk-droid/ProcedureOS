import { DispositionInput, formatInstant } from '@procedureos/contracts';
import type {
  AuthorityBindingV1,
  CurrentRecordView,
  DecisionAuthorityMode,
  DecisionBasisV1,
  DerivedRestriction,
  ExternalApplicationStatus,
  Instant,
  QualificationDisposition,
  QualificationPrincipalRef,
  ScopeIdentity,
  StoredDecision,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection, moduleDb } from '@procedureos/kernel';
import type { QualificationTables } from './schema.js';

/*
 * Qualification scopes, records and restrictions (migration 0029, T13-017). Every statement names
 * the tenant; RLS repeats the predicate. Records change only through the lifecycle columns the
 * guard trigger allows; supersession ends the prior record before the successor is inserted, so
 * the exclusion constraint never sees an overlap, then links the two (S13-DR-039, -051).
 */

const db = (tx: Tx) => moduleDb<QualificationTables>(tx);
const instant = (d: Date) => formatInstant(d);
const json = (value: unknown) => JSON.stringify(value);

const PG_UNIQUE = '23505';
const PG_EXCLUSION = '23P01';
const PG_IMMUTABLE = 'P0901';

type PgError = { readonly code?: unknown; readonly constraint?: unknown };
const pgError = (error: unknown): PgError =>
  typeof error === 'object' && error !== null ? error : {};

/**
 * Translates the database's last-line guards into domain rejections: a second record for one
 * decision revision, a second current or overlapping record, or a write to an immutable column.
 * Without this the kernel would answer `INTERNAL_ERROR`.
 */
export async function guardQualificationWrite<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write();
  } catch (error) {
    const { code, constraint } = pgError(error);
    if (code === PG_UNIQUE && constraint === 'qualification_records_decision_uq') {
      throw new DomainRejection('CONFLICT_STALE_REVISION', { reason: 'DECISION_ALREADY_RECORDED' });
    }
    if (code === PG_UNIQUE || code === PG_EXCLUSION) {
      throw new DomainRejection('CONFLICT_STALE_REVISION', {
        reason: 'CONFLICTING_EFFECTIVE_DISPOSITION',
      });
    }
    if (code === PG_IMMUTABLE) {
      throw new DomainRejection('VERSION_IMMUTABLE', { reason: 'VERSION_IMMUTABLE' });
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// Scopes

export type ScopeVersionWrite = {
  readonly id: string;
  readonly identity: ScopeIdentity;
  readonly scopeHash: string;
  readonly resolution: unknown;
  readonly sourceSnapshotId: string | null;
  readonly runId: string;
  readonly createdBy: QualificationPrincipalRef;
  readonly dataOrigin: string;
  readonly namespace: string | null;
};

/**
 * Records the resolved scope version the decision rests on, once (insert-only). A version already
 * stored with another hash or identity means the scope moved under the decision.
 */
export async function ensureScopeVersion(
  tx: Tx,
  tenantId: string,
  scope: ScopeVersionWrite,
): Promise<'OK' | 'SCOPE_CHANGED'> {
  const i = scope.identity;
  await db(tx)
    .insertInto('qualification_scopes')
    .values({
      id: scope.id,
      tenant_id: tenantId,
      scope_identity_key: i.identityKey,
      scope_hash: scope.scopeHash,
      supersedes_scope_id: null,
      supplier_legal_entity_id: i.supplierLegalEntityId,
      supplier_site_id: i.supplierSiteId,
      receiving_plant_id: i.receivingPlantId,
      subject_kind: i.subjectKind,
      subject_id: i.subjectId,
      subject_revision: i.subjectRevision,
      controlled_revision: null,
      membership_revision: null,
      membership_rules: null,
      membership_rules_hash: null,
      resolution_status: 'RESOLVED',
      resolution: json(scope.resolution),
      review_status: 'AUTO_RESOLVED',
      proposed_by: null,
      reviewed_by: null,
      review_reason: null,
      source_snapshot_id: scope.sourceSnapshotId,
      run_id: scope.runId,
      created_by: json(scope.createdBy),
      data_origin: scope.dataOrigin,
      namespace: scope.namespace,
    })
    .onConflict((oc) => oc.column('id').doNothing())
    .execute();
  const row = await db(tx)
    .selectFrom('qualification_scopes')
    .select(['scope_hash', 'scope_identity_key'])
    .where('tenant_id', '=', tenantId)
    .where('id', '=', scope.id)
    .executeTakeFirst();
  return row?.scope_hash === scope.scopeHash && row.scope_identity_key === i.identityKey
    ? 'OK'
    : 'SCOPE_CHANGED';
}

/**
 * The stored version of a resolved scope with this identity and hash, the newest first; `null`
 * when none is stored. A decision on a run that pins no scope version rests on it, so deciding the
 * same scope again names the same `qsc_` (PRG-DEC-02).
 */
export async function scopeVersionOf(
  tx: Tx,
  tenantId: string,
  req: { readonly identityKey: string; readonly scopeHash: string; readonly dataOrigin: string },
): Promise<string | null> {
  const row = await db(tx)
    .selectFrom('qualification_scopes')
    .select('id')
    .where('tenant_id', '=', tenantId)
    .where('scope_identity_key', '=', req.identityKey)
    .where('scope_hash', '=', req.scopeHash)
    .where('data_origin', '=', req.dataOrigin)
    .where('namespace', 'is', null)
    .where('resolution_status', '=', 'RESOLVED')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();
  return row?.id ?? null;
}

// ---------------------------------------------------------------------------------------------
// Records

const RECORD_VIEW = [
  'id',
  'revision',
  'run_id',
  'decision_id',
  'decision_revision',
  'disposition',
  'authority_mode',
  'effective_from',
  'effective_until',
  'valid_until',
  'sandbox',
] as const;

/**
 * The current record for a scope identity and authority mode, locked for the decision's
 * transaction. Sandbox decisions see sandbox records only (S13-DR-052).
 */
export async function currentForUpdate(
  tx: Tx,
  tenantId: string,
  key: { identityKey: string; mode: DecisionAuthorityMode; sandbox: boolean },
): Promise<CurrentRecordView | null> {
  const row = await db(tx)
    .selectFrom('qualification_records')
    .select(RECORD_VIEW)
    .where('tenant_id', '=', tenantId)
    .where('scope_identity_key', '=', key.identityKey)
    .where('authority_mode', '=', key.mode)
    .where('sandbox', '=', key.sandbox)
    .where('is_current', '=', true)
    .orderBy('effective_from', 'desc')
    .limit(1)
    .forUpdate()
    .executeTakeFirst();
  if (row === undefined) return null;
  return {
    recordId: row.id as CurrentRecordView['recordId'],
    revision: row.revision,
    runId: row.run_id as CurrentRecordView['runId'],
    decisionId: row.decision_id as CurrentRecordView['decisionId'],
    decisionRevision: row.decision_revision,
    disposition: row.disposition as QualificationDisposition,
    authorityMode: row.authority_mode,
    effectiveFrom: instant(row.effective_from),
    effectiveUntil: row.effective_until === null ? null : instant(row.effective_until),
    validUntil: row.valid_until === null ? null : instant(row.valid_until),
    sandbox: row.sandbox,
  };
}

/** Ends the record being superseded; another writer moving it first is a stale request. */
export async function endRecord(
  tx: Tx,
  tenantId: string,
  end: { recordId: string; expectedRevision: number; effectiveUntil: Instant; at: Instant },
): Promise<void> {
  const result = await guardQualificationWrite(() =>
    db(tx)
      .updateTable('qualification_records')
      .set((eb) => ({
        effective_until: eb.fn.coalesce('effective_until', eb.val(new Date(end.effectiveUntil))),
        is_current: false,
        revision: eb('revision', '+', 1),
        updated_at: new Date(end.at),
      }))
      .where('tenant_id', '=', tenantId)
      .where('id', '=', end.recordId)
      .where('revision', '=', end.expectedRevision)
      .where('is_current', '=', true)
      .executeTakeFirst(),
  );
  if (result.numUpdatedRows !== 1n) {
    throw new DomainRejection('CONFLICT_STALE_REVISION', { reason: 'RECORD_NOT_CURRENT' });
  }
}

/** Links the ended record to its successor (set once; the guard refuses a second link). */
export async function linkSuccessor(
  tx: Tx,
  tenantId: string,
  link: { recordId: string; successorId: string; at: Instant },
): Promise<void> {
  await guardQualificationWrite(() =>
    db(tx)
      .updateTable('qualification_records')
      .set((eb) => ({
        superseded_by_record_id: link.successorId,
        revision: eb('revision', '+', 1),
        updated_at: new Date(link.at),
      }))
      .where('tenant_id', '=', tenantId)
      .where('id', '=', link.recordId)
      .execute(),
  );
}

export type RecordWrite = {
  readonly id: string;
  readonly scopeId: string;
  readonly scopeHash: string;
  readonly identityKey: string;
  readonly procedureVersionId: string;
  readonly runId: string;
  readonly decisionId: string;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly stepId: string;
  readonly route: string;
  readonly disposition: 'QUALIFIED' | 'QUALIFIED_WITH_RESTRICTIONS';
  readonly reason: string;
  readonly issuedAt: Instant;
  readonly effectiveFrom: Instant;
  readonly validUntil: Instant | null;
  readonly supersedesRecordId: string | null;
  readonly restrictionPolicyRef: string | null;
  readonly authority: AuthorityBindingV1;
  readonly externalStatus: ExternalApplicationStatus;
  readonly evidenceBundleHash: string;
  readonly evidenceAssessmentIds: readonly string[];
  readonly approvalIds: readonly string[];
  readonly findingRefs: readonly unknown[];
  readonly decisionBasis: DecisionBasisV1;
  readonly decisionBasisHash: string;
  readonly dispositionInput: DispositionInput;
  readonly decidedBy: QualificationPrincipalRef;
  readonly sandbox: boolean;
  readonly dataOrigin: string;
  readonly namespace: string | null;
};

export async function insertRecord(tx: Tx, tenantId: string, r: RecordWrite): Promise<void> {
  await guardQualificationWrite(() =>
    db(tx)
      .insertInto('qualification_records')
      .values({
        id: r.id,
        tenant_id: tenantId,
        scope_id: r.scopeId,
        scope_hash: r.scopeHash,
        scope_identity_key: r.identityKey,
        procedure_version_id: r.procedureVersionId,
        run_id: r.runId,
        decision_id: r.decisionId,
        decision_revision: r.decisionRevision,
        obligation_revision: r.obligationRevision,
        decision_step_id: r.stepId,
        route: r.route,
        disposition: r.disposition,
        prior_disposition: null,
        disposition_reason: r.reason,
        issued_at: new Date(r.issuedAt),
        effective_from: new Date(r.effectiveFrom),
        valid_until: r.validUntil === null ? null : new Date(r.validUntil),
        effective_until: null,
        supersedes_record_id: r.supersedesRecordId,
        superseded_by_record_id: null,
        restriction_policy_ref: r.restrictionPolicyRef,
        authority_mode: r.authority.mode,
        authority: json(r.authority),
        external_status: r.externalStatus,
        external_last_confirmed_at: null,
        current_application_id: null,
        evidence_bundle_hash: r.evidenceBundleHash,
        evidence_assessment_ids: [...r.evidenceAssessmentIds],
        approval_ids: [...r.approvalIds],
        finding_refs: json(r.findingRefs),
        decision_basis: json(r.decisionBasis),
        decision_basis_hash: r.decisionBasisHash,
        disposition_input: json(r.dispositionInput),
        decided_by: json(r.decidedBy),
        requalification_case_id: null,
        sandbox: r.sandbox,
        data_origin: r.dataOrigin,
        namespace: r.namespace,
        updated_at: new Date(r.issuedAt),
      })
      .execute(),
  );
}

// ---------------------------------------------------------------------------------------------
// Restrictions

/** Inserts the decision's restrictions in derivation order; `ids` mints `qrs_` IDs. */
export async function insertRestrictions(
  tx: Tx,
  tenantId: string,
  write: {
    recordId: string;
    restrictions: readonly DerivedRestriction[];
    ids: readonly string[];
    dataOrigin: string;
    namespace: string | null;
  },
): Promise<void> {
  if (write.restrictions.length === 0) return;
  await guardQualificationWrite(() =>
    db(tx)
      .insertInto('qualification_restrictions')
      .values(
        write.restrictions.map((r, ordinal) => ({
          id: write.ids[ordinal] ?? '',
          tenant_id: tenantId,
          record_id: write.recordId,
          ordinal,
          kind: r.kind,
          parameters: json(r.parameters),
          policy_rule_ref: r.policyRuleRef,
          is_condition: r.condition !== null,
          condition_obligation_id: r.condition?.obligationId ?? null,
          owner: json(r.owner),
          due_at: r.condition === null ? null : new Date(r.condition.dueAt),
          breach_policy: r.condition?.breachPolicy ?? null,
          follow_up: json(r.condition?.followUp ?? {}),
          valid_until: new Date(r.validUntil),
          status_basis: null,
          data_origin: write.dataOrigin,
          namespace: write.namespace,
        })),
      )
      .execute(),
  );
}

export type RestrictionRow = {
  readonly id: string;
  readonly kind: string;
  readonly parameters: unknown;
  readonly isCondition: boolean;
  readonly conditionObligationId: string | null;
  readonly dueAt: Instant | null;
  readonly breachPolicy: string | null;
  readonly followUp: unknown;
  readonly status: string;
  readonly validUntil: Instant;
};

export async function restrictionsOf(
  tx: Tx,
  tenantId: string,
  recordId: string,
): Promise<RestrictionRow[]> {
  const rows = await db(tx)
    .selectFrom('qualification_restrictions')
    .select([
      'id',
      'kind',
      'parameters',
      'is_condition',
      'condition_obligation_id',
      'due_at',
      'breach_policy',
      'follow_up',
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
    parameters: r.parameters,
    isCondition: r.is_condition,
    conditionObligationId: r.condition_obligation_id,
    dueAt: r.due_at === null ? null : instant(r.due_at),
    breachPolicy: r.breach_policy,
    followUp: r.follow_up,
    status: r.status,
    validUntil: instant(r.valid_until),
  }));
}

// ---------------------------------------------------------------------------------------------
// Gateway read

/**
 * A record and the input it was checked on, for `QualificationGateway` in the caller's
 * transaction. The transaction's tenant scopes the read (RLS); a stored input that no longer
 * parses answers `null`, so the gateway fails closed.
 */
export async function readStoredDecision(tx: Tx, recordId: string): Promise<StoredDecision | null> {
  const row = await db(tx)
    .selectFrom('qualification_records as r')
    .select([
      'r.id',
      'r.run_id',
      'r.decision_id',
      'r.decision_revision',
      'r.obligation_revision',
      'r.scope_id',
      'r.scope_hash',
      'r.disposition',
      'r.is_current',
      'r.effective_from',
      'r.valid_until',
      'r.authority_mode',
      'r.disposition_input',
    ])
    .select((eb) =>
      eb
        .selectFrom('qualification_restrictions as q')
        .select(eb.fn.countAll<string>().as('n'))
        .whereRef('q.tenant_id', '=', 'r.tenant_id')
        .whereRef('q.record_id', '=', 'r.id')
        .as('restriction_count'),
    )
    .where('r.id', '=', recordId)
    .executeTakeFirst();
  if (row === undefined) return null;
  const input = DispositionInput.safeParse(row.disposition_input);
  if (!input.success) return null;
  return {
    input: input.data,
    record: {
      recordId: row.id,
      runId: row.run_id,
      decisionId: row.decision_id,
      decisionRevision: row.decision_revision,
      obligationRevision: row.obligation_revision,
      scopeVersionId: row.scope_id,
      scopeHash: row.scope_hash,
      disposition: row.disposition as QualificationDisposition,
      isCurrent: row.is_current,
      effectiveFrom: instant(row.effective_from),
      validUntil: row.valid_until === null ? null : instant(row.valid_until),
      restrictionCount: Number(row.restriction_count ?? 0),
      authorityMode: row.authority_mode,
    },
  };
}
