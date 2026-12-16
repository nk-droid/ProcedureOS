import type {
  ActivatedObligation,
  BlockReasonCode,
  ControlledActionKind,
  DecisionEvaluationRecord,
  Instant,
  PrefixedId,
  QualificationDisposition,
  RuntimeCheckpointKind,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { RuntimeTables } from './schema.js';

const db = (tx: Tx) => moduleDb<RuntimeTables>(tx);
const json = (value: unknown) => JSON.stringify(value);

/** What a checkpoint recorded (S10-DR-061); the columns of one `execution_checkpoints` row. */
export type CheckpointRow = {
  readonly checkpointId: PrefixedId<'chk'>;
  readonly runId: PrefixedId<'run'>;
  readonly kind: RuntimeCheckpointKind;
  readonly stepId: PrefixedId<'stp'> | null;
  readonly controlledAction: ControlledActionKind | null;
  readonly causationId: string;
  readonly snapshotId: string | null;
  readonly snapshotHash: string | null;
  readonly contractRef: string | null;
  readonly sources: readonly unknown[];
  readonly checkedAt: Instant;
  readonly toleranceSeconds: number | null;
  readonly oldestSourceCheckedAt: Instant | null;
  readonly freshnessOk: boolean;
  readonly coverageOk: boolean;
  readonly blockCodes: readonly BlockReasonCode[];
  readonly outcome: 'REAFFIRMED' | 'NEW_DECISION' | 'RESOLUTION_FAILED' | 'NOT_APPLICABLE';
  readonly priorDecisionId: string | null;
  readonly resultingDecisionId: string | null;
  readonly resultingDecisionRevision: number | null;
  readonly resultingObligationRevision: number | null;
  readonly principal: unknown;
  readonly dataOrigin: 'LIVE' | 'SYNTHETIC';
};

/** The current decision as controlled actions need it. */
export type DecisionSummary = {
  readonly decisionId: PrefixedId<'dec'>;
  readonly route: string;
  readonly permittedDispositions: readonly QualificationDisposition[];
  readonly evaluationHash: string;
  readonly materialInputsHash: string;
  /** With the material hash, what a checkpoint compares to reaffirm (S10-DR-025). */
  readonly rulesHash: string;
  readonly artifactHash: string;
};

/** What a qualification decision records of the runtime decision it rests on (IF-18, S13). */
export type DecisionFacts = {
  readonly decisionId: PrefixedId<'dec'>;
  readonly runId: PrefixedId<'run'>;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly procedureVersionId: PrefixedId<'pv'>;
  readonly snapshotId: PrefixedId<'css'> | null;
  readonly matchedRuleIds: readonly string[];
  readonly evaluationTime: Instant;
  readonly dataOrigin: 'LIVE' | 'SYNTHETIC';
};

/** What a decision explanation needs of one decision (IF-18, S05 explanations). */
export type DecisionTrace = {
  readonly decisionId: PrefixedId<'dec'>;
  readonly runId: PrefixedId<'run'>;
  readonly snapshotId: PrefixedId<'css'> | null;
  readonly obligationRevision: number;
  readonly activatedObligations: readonly ActivatedObligation[];
  readonly ruleVersions: Readonly<Record<string, string>>;
  /** The checkpoint that made it; `null` for a decision outside a checkpoint. */
  readonly checkpointKind: RuntimeCheckpointKind | null;
  readonly evaluationTime: Instant;
};

/** The latest checkpoint of a run, for clearance freshness (design §5.5.6). */
export type CheckpointSummary = {
  readonly checkpointId: PrefixedId<'chk'>;
  readonly kind: string;
  readonly checkedAt: Instant;
  readonly toleranceSeconds: number | null;
  readonly blockCodes: readonly BlockReasonCode[];
};

/**
 * `decision_evaluations` and `execution_checkpoints` (T10-019): immutable rows the checkpoint
 * service writes in the transaction that applies them. Every statement repeats the tenant
 * predicate RLS enforces.
 */
export class RuntimeDecisionRepository {
  async insertDecision(
    tx: Tx,
    tenantId: TenantId,
    record: DecisionEvaluationRecord,
  ): Promise<void> {
    await db(tx)
      .insertInto('decision_evaluations')
      .values({
        id: record.decisionId,
        tenant_id: tenantId,
        run_id: record.runId,
        evaluation_kind: record.evaluationKind,
        checkpoint_id: record.checkpointId,
        checkpoint_attempt_key: record.checkpointAttemptKey,
        node_id: record.nodeId,
        execution_revision: record.executionRevision,
        decision_revision: record.decisionRevision,
        obligation_revision: record.obligationRevision,
        supersedes_decision_id: record.supersedesDecisionId,
        procedure_version_id: record.procedureVersionId,
        artifact_hash: record.artifactHash,
        rules_hash: record.rulesHash,
        rule_set_provenance: json(record.ruleSetProvenance),
        context_contract_ref: record.contextContractRef,
        snapshot_id: record.snapshotId,
        snapshot_hash: record.snapshotHash,
        inputs: json(record.inputs),
        material_inputs_hash: record.materialInputsHash,
        evaluation_time: new Date(record.evaluationTime),
        principal: json(record.principal),
        rule_results: json(record.ruleResults),
        matched_rule_ids: [...record.matchedRuleIds],
        route: record.route,
        reason_codes: [...record.reasonCodes],
        permitted_dispositions: [...record.permittedDispositions],
        activated_obligations: json(record.activatedObligations),
        runtime_core_version: record.runtimeCoreVersion,
        evaluation_hash: record.evaluationHash,
        data_origin: record.dataOrigin,
      })
      .execute();
  }

  async insertCheckpoint(tx: Tx, tenantId: TenantId, row: CheckpointRow): Promise<void> {
    await db(tx)
      .insertInto('execution_checkpoints')
      .values({
        id: row.checkpointId,
        tenant_id: tenantId,
        run_id: row.runId,
        kind: row.kind,
        step_id: row.stepId,
        controlled_action: row.controlledAction,
        causation_id: row.causationId,
        snapshot_id: row.snapshotId,
        snapshot_hash: row.snapshotHash,
        contract_ref: row.contractRef,
        sources: json(row.sources),
        checked_at: new Date(row.checkedAt),
        freshness_tolerance_seconds: row.toleranceSeconds,
        oldest_source_checked_at:
          row.oldestSourceCheckedAt === null ? null : new Date(row.oldestSourceCheckedAt),
        freshness_ok: row.freshnessOk,
        coverage_ok: row.coverageOk,
        block_codes: [...row.blockCodes],
        outcome: row.outcome,
        prior_decision_id: row.priorDecisionId,
        resulting_decision_id: row.resultingDecisionId,
        resulting_decision_revision: row.resultingDecisionRevision,
        resulting_obligation_revision: row.resultingObligationRevision,
        holds_evaluated: '[]',
        principal: json(row.principal),
        consistency: json({ externalLock: 'NONE', adapterLimits: [] }),
        data_origin: row.dataOrigin,
      })
      .execute();
  }

  async findDecision(
    tx: Tx,
    tenantId: TenantId,
    decisionId: string,
  ): Promise<DecisionSummary | null> {
    const row = await db(tx)
      .selectFrom('decision_evaluations')
      .select([
        'id',
        'route',
        'permitted_dispositions',
        'evaluation_hash',
        'material_inputs_hash',
        'rules_hash',
        'artifact_hash',
      ])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', decisionId)
      .executeTakeFirst();
    if (row === undefined) return null;
    return {
      decisionId: row.id as PrefixedId<'dec'>,
      route: row.route,
      permittedDispositions: row.permitted_dispositions as QualificationDisposition[],
      evaluationHash: row.evaluation_hash,
      materialInputsHash: row.material_inputs_hash,
      rulesHash: row.rules_hash,
      artifactHash: row.artifact_hash,
    };
  }

  /** A decision's trace, or every decision of a run in evaluation order; tenant by RLS. */
  async traces(
    tx: Tx,
    by: { readonly decisionId: string } | { readonly runId: string },
  ): Promise<DecisionTrace[]> {
    const rows = await db(tx)
      .selectFrom('decision_evaluations as d')
      .leftJoin('execution_checkpoints as c', (join) =>
        join.onRef('c.id', '=', 'd.checkpoint_id').onRef('c.tenant_id', '=', 'd.tenant_id'),
      )
      .select([
        'd.id',
        'd.run_id',
        'd.snapshot_id',
        'd.obligation_revision',
        'd.activated_obligations',
        'd.rule_set_provenance',
        'd.evaluation_time',
        'c.kind',
      ])
      .$if('decisionId' in by, (qb) =>
        qb.where('d.id', '=', 'decisionId' in by ? by.decisionId : ''),
      )
      .$if('runId' in by, (qb) => qb.where('d.run_id', '=', 'runId' in by ? by.runId : ''))
      .orderBy('d.evaluation_time')
      .orderBy('d.decision_revision')
      .execute();
    return rows.map((row) => ({
      decisionId: row.id as PrefixedId<'dec'>,
      runId: row.run_id as PrefixedId<'run'>,
      snapshotId: row.snapshot_id as PrefixedId<'css'> | null,
      obligationRevision: Number(row.obligation_revision),
      activatedObligations: row.activated_obligations as ActivatedObligation[],
      ruleVersions:
        (row.rule_set_provenance as { ruleVersions?: Record<string, string> } | null)
          ?.ruleVersions ?? {},
      checkpointKind: row.kind as RuntimeCheckpointKind | null,
      evaluationTime: row.evaluation_time.toISOString() as Instant,
    }));
  }

  /**
   * A decision's recorded facts. `tenantId: null` leaves the tenant to RLS, for ports that hold
   * only the caller's transaction.
   */
  async decisionFacts(
    tx: Tx,
    tenantId: TenantId | null,
    decisionId: string,
  ): Promise<DecisionFacts | null> {
    const row = await db(tx)
      .selectFrom('decision_evaluations')
      .select([
        'id',
        'run_id',
        'decision_revision',
        'obligation_revision',
        'procedure_version_id',
        'snapshot_id',
        'matched_rule_ids',
        'evaluation_time',
        'data_origin',
      ])
      .$if(tenantId !== null, (qb) => qb.where('tenant_id', '=', tenantId ?? ''))
      .where('id', '=', decisionId)
      .executeTakeFirst();
    if (row === undefined) return null;
    return {
      decisionId: row.id as PrefixedId<'dec'>,
      runId: row.run_id as PrefixedId<'run'>,
      decisionRevision: Number(row.decision_revision),
      obligationRevision: Number(row.obligation_revision),
      procedureVersionId: row.procedure_version_id as PrefixedId<'pv'>,
      snapshotId: row.snapshot_id as PrefixedId<'css'> | null,
      matchedRuleIds: row.matched_rule_ids,
      evaluationTime: row.evaluation_time.toISOString() as Instant,
      dataOrigin: row.data_origin === 'SYNTHETIC' ? 'SYNTHETIC' : 'LIVE',
    };
  }

  /** The newest checkpoint that resolved context (`RESOLUTION_FAILED` rows carry no snapshot). */
  async latestCheckpoint(
    tx: Tx,
    tenantId: TenantId,
    runId: string,
  ): Promise<CheckpointSummary | null> {
    const row = await db(tx)
      .selectFrom('execution_checkpoints')
      .select(['id', 'kind', 'checked_at', 'freshness_tolerance_seconds', 'block_codes'])
      .where('tenant_id', '=', tenantId)
      .where('run_id', '=', runId)
      .where('outcome', 'in', ['REAFFIRMED', 'NEW_DECISION'])
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (row === undefined) return null;
    return {
      checkpointId: row.id as PrefixedId<'chk'>,
      kind: row.kind,
      checkedAt: row.checked_at.toISOString() as Instant,
      toleranceSeconds: row.freshness_tolerance_seconds,
      blockCodes: row.block_codes as BlockReasonCode[],
    };
  }
}
