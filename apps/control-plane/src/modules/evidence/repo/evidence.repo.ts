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

  async findContract(tx: Tx, tenantId: TenantId, ref: string): Promise<StoredContract | null> {
    const row = await db(tx)
      .selectFrom('evidence_contracts')
      .select(['id', 'contract_ref', 'definition', 'definition_hash'])
      .where('tenant_id', '=', tenantId)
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
  async headsForObligation(tx: Tx, tenantId: TenantId, obligationId: string): Promise<RecordRow[]> {
    return db(tx)
      .selectFrom('evidence_records')
      .distinctOn('lineage_id')
      .selectAll()
      .where('tenant_id', '=', tenantId)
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

  // ---- assessments ----

  async insertAssessment(tx: Tx, row: NewAssessment): Promise<void> {
    await db(tx).insertInto('evidence_assessments').values(row).execute();
  }

  /** Query 2 of the gate: the latest assessment of each evidence version (by time, then ULID). */
  async latestAssessments(
    tx: Tx,
    tenantId: TenantId,
    evidenceIds: readonly string[],
  ): Promise<Map<string, AssessmentRow>> {
    if (evidenceIds.length === 0) return new Map();
    const rows = await db(tx)
      .selectFrom('evidence_assessments')
      .distinctOn('evidence_id')
      .selectAll()
      .where('tenant_id', '=', tenantId)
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
  async gateHeads(tx: Tx, tenantId: TenantId, obligationId: string): Promise<GateHead[]> {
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
