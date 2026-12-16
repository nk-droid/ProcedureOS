import { EvidenceContractDefinitionV1Schema, evidenceContractHash } from '@procedureos/contracts';
import type {
  EvidenceContractDefinitionV1,
  PrefixedId,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { Insertable, Selectable } from 'kysely';
import type { GateAssessment, GateHead, GateRecord } from '../domain/gate.js';
import type { EvidenceAssessmentsTable, EvidenceRecordsTable, EvidenceTables } from './schema.js';

const db = (tx: Tx) => moduleDb<EvidenceTables>(tx);
const json = (value: unknown): string => JSON.stringify(value);

export type RecordRow = Selectable<EvidenceRecordsTable>;
export type AssessmentRow = Selectable<EvidenceAssessmentsTable>;
export type NewRecord = Insertable<EvidenceRecordsTable>;
export type NewAssessment = Insertable<EvidenceAssessmentsTable>;

export type StoredContract = {
  readonly id: PrefixedId<'evc'>;
  readonly ref: string;
  readonly definition: EvidenceContractDefinitionV1;
  readonly definitionHash: string;
};

/** A different definition under an already registered `key@version` (versions are immutable). */
export class ContractVersionConflictError extends Error {
  constructor(ref: string) {
    super(`evidence contract ${ref} is registered with a different definition`);
    this.name = 'ContractVersionConflictError';
  }
}

export const assessorOf = (verifier: unknown): string | null => {
  const v = verifier as { kind?: unknown; accountId?: unknown } | null;
  return v?.kind === 'HUMAN' && typeof v.accountId === 'string' ? v.accountId : null;
};

export function toGateRecord(row: RecordRow): GateRecord {
  return {
    id: row.id,
    lineageId: row.lineage_id,
    versionNo: row.version_no,
    recordKind: row.record_kind as GateRecord['recordKind'],
    contractRef: row.contract_ref,
  };
}

export function toGateAssessment(row: AssessmentRow): GateAssessment {
  return {
    id: row.id,
    acceptance: row.acceptance as GateAssessment['acceptance'],
    verificationMethod: row.verification_method as GateAssessment['verificationMethod'],
    scopeHash: row.scope_hash,
    freshnessValidUntilMs:
      row.freshness_valid_until === null ? null : row.freshness_valid_until.getTime(),
    decisionId: row.decision_id,
    obligationRevision: Number(row.obligation_revision),
    assessedAtMs: row.assessed_at.getTime(),
    assessorAccountId: assessorOf(row.verifier),
  };
}

/**
 * Evidence contracts, versions and assessments (S12 design §3, T12-005). All three tables are
 * insert-only; this repository has no update or delete. Every statement repeats the tenant
 * predicate RLS enforces. Reads run in the caller's transaction, so the gate sees what the same
 * command wrote a moment ago.
 */
export class EvidenceRepository {
  // ---- contracts ----

  /** `tenantId: null` leaves the tenant to RLS: the gate port receives a bare transaction. */
  async findContract(
    tx: Tx,
    tenantId: TenantId | null,
    ref: string,
  ): Promise<StoredContract | null> {
    const row = await db(tx)
      .selectFrom('evidence_contracts')
      .select(['id', 'contract_ref', 'definition', 'definition_hash'])
      .$if(tenantId !== null, (qb) => qb.where('tenant_id', '=', tenantId ?? ''))
      .where('contract_ref', '=', ref)
      .executeTakeFirst();
    if (row === undefined) return null;
    return {
      id: row.id as PrefixedId<'evc'>,
      ref: row.contract_ref,
      definition: EvidenceContractDefinitionV1Schema.parse(row.definition),
      definitionHash: row.definition_hash,
    };
  }

  async findContractById(tx: Tx, tenantId: TenantId, id: string): Promise<StoredContract | null> {
    const row = await db(tx)
      .selectFrom('evidence_contracts')
      .select(['contract_ref'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : this.findContract(tx, tenantId, row.contract_ref);
  }

  /**
   * Registers a definition, idempotently: the same definition under the same `key@version` is a
   * no-op; a different one throws {@link ContractVersionConflictError}.
   */
  async registerContract(
    tx: Tx,
    input: {
      readonly tenantId: TenantId;
      readonly id: PrefixedId<'evc'>;
      readonly definition: EvidenceContractDefinitionV1;
      readonly correlationId: string;
      readonly firstProcedureVersionId?: string;
      readonly sourcePackageRef?: string;
      readonly dataOrigin?: string;
      readonly namespace?: string;
    },
  ): Promise<StoredContract> {
    const { definition } = input;
    const hash = evidenceContractHash(definition);
    const match = /^evidence:(.+)@(.+)$/.exec(definition.ref);
    const [key, version] = [match?.[1] ?? '', match?.[2] ?? ''];
    await db(tx)
      .insertInto('evidence_contracts')
      .values({
        id: input.id,
        tenant_id: input.tenantId,
        contract_key: key,
        contract_version: version,
        contract_ref: definition.ref,
        definition: json(definition),
        definition_hash: hash,
        ...(input.firstProcedureVersionId === undefined
          ? {}
          : { first_procedure_version_id: input.firstProcedureVersionId }),
        ...(input.sourcePackageRef === undefined
          ? {}
          : { source_package_ref: input.sourcePackageRef }),
        ...(input.dataOrigin === undefined ? {} : { data_origin: input.dataOrigin }),
        ...(input.namespace === undefined ? {} : { namespace: input.namespace }),
        correlation_id: input.correlationId,
      })
      .onConflict((oc) => oc.columns(['tenant_id', 'contract_key', 'contract_version']).doNothing())
      .execute();
    const stored = await this.findContract(tx, input.tenantId, definition.ref);
    if (stored === null) throw new Error('evidence contract vanished after insert');
    if (stored.definitionHash !== hash) throw new ContractVersionConflictError(definition.ref);
    return stored;
  }

  // ---- records ----

  async insertRecord(tx: Tx, row: NewRecord): Promise<void> {
    await db(tx).insertInto('evidence_records').values(row).execute();
  }

  async findRecord(tx: Tx, tenantId: TenantId, id: string): Promise<RecordRow | null> {
    const row = await db(tx)
      .selectFrom('evidence_records')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirst();
    return row ?? null;
  }

  /** An earlier head on the same obligation with the same content hash (`duplicate_of`). */
  async findByContentHash(
    tx: Tx,
    tenantId: TenantId,
    obligationId: string,
    contentHash: string,
  ): Promise<string | null> {
    const row = await db(tx)
      .selectFrom('evidence_records')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('obligation_id', '=', obligationId)
      .where('content_hash', '=', contentHash)
      .orderBy('submitted_at')
      .limit(1)
      .executeTakeFirst();
    return row?.id ?? null;
  }

  /** The highest version number in a lineage; `0` when the lineage has no rows. */
  async latestVersionNo(tx: Tx, tenantId: TenantId, lineageId: string): Promise<number> {
    const row = await db(tx)
      .selectFrom('evidence_records')
      .select((eb) => eb.fn.max('version_no').as('max'))
      .where('tenant_id', '=', tenantId)
      .where('lineage_id', '=', lineageId)
      .executeTakeFirst();
    return row?.max ?? 0;
  }

  /** Query 1 of the gate: the latest version of every lineage on an obligation. */
  async headsForObligation(
    tx: Tx,
    tenantId: TenantId | null,
    obligationId: string,
  ): Promise<RecordRow[]> {
    return db(tx)
      .selectFrom('evidence_records')
      .distinctOn('lineage_id')
      .selectAll()
      .$if(tenantId !== null, (qb) => qb.where('tenant_id', '=', tenantId ?? ''))
      .where('obligation_id', '=', obligationId)
      .orderBy('lineage_id')
      .orderBy('version_no', 'desc')
      .execute();
  }

  /** Every version of the lineages that include `evidenceId`'s lineage, oldest first. */
  async lineageVersions(tx: Tx, tenantId: TenantId, lineageId: string): Promise<RecordRow[]> {
    return db(tx)
      .selectFrom('evidence_records')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('lineage_id', '=', lineageId)
      .orderBy('version_no')
      .execute();
  }

  async listForRun(
    tx: Tx,
    tenantId: TenantId,
    runId: string,
    filter: { readonly obligationKey?: string; readonly type?: string } = {},
  ): Promise<RecordRow[]> {
    let query = db(tx)
      .selectFrom('evidence_records')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('run_id', '=', runId);
    if (filter.obligationKey !== undefined)
      query = query.where('obligation_key', '=', filter.obligationKey);
    if (filter.type !== undefined) query = query.where('evidence_type', '=', filter.type);
    return query.orderBy('submitted_at').orderBy('id').execute();
  }

  /**
   * Evidence versions of a run by ID, or on the given obligations; `tenantId: null` leaves the
   * tenant to RLS (S11's and S13's ports hold only the caller's transaction).
   */
  async recordsOfRun(
    tx: Tx,
    tenantId: TenantId | null,
    runId: string,
    filter: { readonly ids?: readonly string[]; readonly obligationIds?: readonly string[] },
  ): Promise<RecordRow[]> {
    if (filter.ids?.length === 0 || filter.obligationIds?.length === 0) return [];
    return db(tx)
      .selectFrom('evidence_records')
      .selectAll()
      .$if(tenantId !== null, (qb) => qb.where('tenant_id', '=', tenantId ?? ''))
      .where('run_id', '=', runId)
      .$if(filter.ids !== undefined, (qb) => qb.where('id', 'in', [...(filter.ids ?? [])]))
      .$if(filter.obligationIds !== undefined, (qb) =>
        qb.where('obligation_id', 'in', [...(filter.obligationIds ?? [])]),
      )
      .orderBy('submitted_at')
      .orderBy('id')
      .execute();
  }

  /**
   * Evidence versions of a run with their latest assessment, oldest first, keyset-paged on
   * `(submitted_at, id)`. Acceptance and method filter on that latest assessment.
   */
  async listViews(
    tx: Tx,
    tenantId: TenantId,
    runId: string,
    filter: {
      readonly obligationKey?: string | undefined;
      readonly type?: string | undefined;
      readonly acceptance?: string | undefined;
      readonly method?: string | undefined;
    },
    after: readonly [submittedAt: string, id: string] | null,
    limit: number,
  ): Promise<{ record: RecordRow; assessment: AssessmentRow }[]> {
    const rows = await db(tx)
      .selectFrom('evidence_records as r')
      .innerJoin('evidence_assessments as a', (join) =>
        join.onRef('a.tenant_id', '=', 'r.tenant_id').onRef('a.evidence_id', '=', 'r.id'),
      )
      .selectAll('r')
      .select([
        'a.id as a_id',
        'a.evidence_id as a_evidence_id',
        'a.contract_id as a_contract_id',
        'a.run_id as a_run_id',
        'a.obligation_id as a_obligation_id',
        'a.decision_id as a_decision_id',
        'a.decision_revision as a_decision_revision',
        'a.obligation_revision as a_obligation_revision',
        'a.scope_hash as a_scope_hash',
        'a.assessment_kind as a_assessment_kind',
        'a.schema_result as a_schema_result',
        'a.applicability_result as a_applicability_result',
        'a.freshness_result as a_freshness_result',
        'a.integrity_result as a_integrity_result',
        'a.verification_method as a_verification_method',
        'a.acceptance as a_acceptance',
        'a.verifier as a_verifier',
        'a.reason_codes as a_reason_codes',
        'a.freshness_valid_until as a_freshness_valid_until',
        'a.assessed_at as a_assessed_at',
      ])
      .where('r.tenant_id', '=', tenantId)
      .where('r.run_id', '=', runId)
      .where('a.id', '=', (eb) =>
        eb
          .selectFrom('evidence_assessments as a2')
          .select('a2.id')
          .whereRef('a2.tenant_id', '=', 'r.tenant_id')
          .whereRef('a2.evidence_id', '=', 'r.id')
          .orderBy('a2.assessed_at', 'desc')
          .orderBy('a2.id', 'desc')
          .limit(1),
      )
      .$if(filter.obligationKey !== undefined, (qb) =>
        qb.where('r.obligation_key', '=', filter.obligationKey ?? ''),
      )
      .$if(filter.type !== undefined, (qb) => qb.where('r.evidence_type', '=', filter.type ?? ''))
      .$if(filter.acceptance !== undefined, (qb) =>
        qb.where('a.acceptance', '=', filter.acceptance ?? ''),
      )
      .$if(filter.method !== undefined, (qb) =>
        qb.where('a.verification_method', '=', filter.method ?? ''),
      )
      .$if(after !== null, (qb) =>
        qb.where((eb) =>
          eb.or([
            eb('r.submitted_at', '>', new Date(after?.[0] ?? 0)),
            eb.and([
              eb('r.submitted_at', '=', new Date(after?.[0] ?? 0)),
              eb('r.id', '>', after?.[1] ?? ''),
            ]),
          ]),
        ),
      )
      .orderBy('r.submitted_at')
      .orderBy('r.id')
      .limit(limit)
      .execute();
    return rows.map((row) => {
      const record = {} as Record<string, unknown>;
      const assessment = {} as Record<string, unknown>;
      for (const [key, value] of Object.entries(row)) {
        if (key.startsWith('a_')) assessment[key.slice(2)] = value;
        else record[key] = value;
      }
      return { record: record as RecordRow, assessment: assessment as AssessmentRow };
    });
  }

  // ---- assessments ----

  async insertAssessment(tx: Tx, row: NewAssessment): Promise<void> {
    await db(tx).insertInto('evidence_assessments').values(row).execute();
  }

  /** Query 2 of the gate: the latest assessment of each evidence version (by time, then ULID). */
  async latestAssessments(
    tx: Tx,
    tenantId: TenantId | null,
    evidenceIds: readonly string[],
  ): Promise<Map<string, AssessmentRow>> {
    if (evidenceIds.length === 0) return new Map();
    const rows = await db(tx)
      .selectFrom('evidence_assessments')
      .distinctOn('evidence_id')
      .selectAll()
      .$if(tenantId !== null, (qb) => qb.where('tenant_id', '=', tenantId ?? ''))
      .where('evidence_id', 'in', [...evidenceIds])
      .orderBy('evidence_id')
      .orderBy('assessed_at', 'desc')
      .orderBy('id', 'desc')
      .execute();
    return new Map(rows.map((row) => [row.evidence_id, row]));
  }

  async assessmentsForEvidence(
    tx: Tx,
    tenantId: TenantId,
    evidenceIds: readonly string[],
  ): Promise<AssessmentRow[]> {
    if (evidenceIds.length === 0) return [];
    return db(tx)
      .selectFrom('evidence_assessments')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('evidence_id', 'in', [...evidenceIds])
      .orderBy('id')
      .execute();
  }

  /** Heads and their latest assessments, in the shape the pure gate takes. */
  async gateHeads(tx: Tx, tenantId: TenantId | null, obligationId: string): Promise<GateHead[]> {
    const heads = await this.headsForObligation(tx, tenantId, obligationId);
    const latest = await this.latestAssessments(
      tx,
      tenantId,
      heads.map((h) => h.id),
    );
    return heads.map((row) => {
      const assessment = latest.get(row.id);
      return {
        record: toGateRecord(row),
        assessment: assessment === undefined ? null : toGateAssessment(assessment),
      };
    });
  }
}
