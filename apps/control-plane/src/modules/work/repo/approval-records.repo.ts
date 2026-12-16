import { formatInstant } from '@procedureos/contracts';
import type { DataOrigin, PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import type { ApprovalOutcome } from '@procedureos/contracts';
import type {
  AggregateState,
  ApprovalRecordKind,
  ApprovalRecordRecord,
  EvidenceRef,
} from '@procedureos/contracts/work';
import { moduleDb } from '@procedureos/kernel';
import type { WorkTables } from './schema.js';

export type NewApprovalRecord = {
  readonly id: PrefixedId<'apr'>;
  readonly runId: PrefixedId<'run'>;
  readonly stepId: PrefixedId<'stp'>;
  readonly nodeId: string;
  readonly attempt: number;
  readonly recordKind: ApprovalRecordKind;
  readonly withdrawsApprovalId?: PrefixedId<'apr'>;
  readonly decisionSeq: number;
  readonly slotKey: string;
  readonly stageIndex: number;
  readonly outcome?: ApprovalOutcome;
  readonly comment?: string;
  readonly evidenceRefs: readonly EvidenceRef[];
  readonly actorAccountId: string;
  readonly assignmentId?: PrefixedId<'asg'>;
  readonly authz: Readonly<Record<string, unknown>>;
  readonly sod: Readonly<Record<string, unknown>>;
  readonly approvalPolicyHash: string;
  readonly decisionId: PrefixedId<'dec'>;
  readonly decisionRevision: number;
  readonly obligationRevision: number;
  readonly executionRevision: number;
  readonly stepRevision: number;
  readonly checkpointId: PrefixedId<'chk'>;
  readonly clearanceId: string;
  readonly obligationKeys: readonly string[];
  readonly holdsCheckedAt: string;
  readonly aggregateAfter: AggregateState;
  readonly decidedAt: string;
  readonly correlationId: string;
  readonly dataOrigin: DataOrigin;
  readonly namespace?: string;
};

const db = (tx: Tx) => moduleDb<WorkTables>(tx);

type Row = {
  id: string;
  run_id: string;
  step_id: string;
  node_id: string;
  attempt: number;
  record_kind: string;
  withdraws_approval_id: string | null;
  decision_seq: number;
  slot_key: string;
  stage_index: number;
  outcome: string | null;
  comment: string | null;
  evidence_refs: unknown;
  actor_account_id: string;
  assignment_id: string | null;
  approval_policy_hash: string;
  decision_id: string;
  decision_revision: number;
  obligation_revision: number;
  execution_revision: string;
  step_revision: string;
  obligation_keys: string[];
  aggregate_after: unknown;
  decided_at: Date;
};

const COLUMNS = [
  'id',
  'run_id',
  'step_id',
  'node_id',
  'attempt',
  'record_kind',
  'withdraws_approval_id',
  'decision_seq',
  'slot_key',
  'stage_index',
  'outcome',
  'comment',
  'evidence_refs',
  'actor_account_id',
  'assignment_id',
  'approval_policy_hash',
  'decision_id',
  'decision_revision',
  'obligation_revision',
  'execution_revision',
  'step_revision',
  'obligation_keys',
  'aggregate_after',
  'decided_at',
] as const;

const toRecord = (row: Row): ApprovalRecordRecord => ({
  id: row.id as PrefixedId<'apr'>,
  runId: row.run_id as PrefixedId<'run'>,
  stepId: row.step_id as PrefixedId<'stp'>,
  nodeId: row.node_id,
  attempt: row.attempt,
  recordKind: row.record_kind as ApprovalRecordKind,
  ...(row.withdraws_approval_id === null
    ? {}
    : { withdrawsApprovalId: row.withdraws_approval_id as PrefixedId<'apr'> }),
  decisionSeq: row.decision_seq,
  slotKey: row.slot_key,
  stageIndex: row.stage_index,
  ...(row.outcome === null ? {} : { outcome: row.outcome as ApprovalOutcome }),
  ...(row.comment === null ? {} : { comment: row.comment }),
  evidenceRefs: row.evidence_refs as EvidenceRef[],
  actorAccountId: row.actor_account_id,
  principalType: 'USER',
  ...(row.assignment_id === null ? {} : { assignmentId: row.assignment_id as PrefixedId<'asg'> }),
  approvalPolicyHash: row.approval_policy_hash,
  decisionId: row.decision_id as PrefixedId<'dec'>,
  decisionRevision: row.decision_revision,
  obligationRevision: row.obligation_revision,
  executionRevision: Number(row.execution_revision),
  stepRevision: Number(row.step_revision),
  obligationKeys: row.obligation_keys,
  aggregateAfter: row.aggregate_after as AggregateState,
  decidedAt: formatInstant(row.decided_at),
});

/** The decision unique index refused a second decision by the same actor (S11-DR-028). */
export class DuplicateApprovalDecision extends Error {
  constructor() {
    super('the actor already decided this step at this decision revision');
    this.name = 'DuplicateApprovalDecision';
  }
}

const DECISION_KEY = 'approval_records_decision_key';

const isDuplicateDecision = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown }).code === '23505' &&
  (error as { constraint?: unknown }).constraint === DECISION_KEY;

/**
 * `approval_records` (design §3.4, insert-only). The unique index on
 * `(step, actor, decision revision, kind, seq)` turns a double decision into a constraint
 * violation the command maps to `ALREADY_DECIDED`.
 */
export class ApprovalRecordsRepository {
  /** Throws {@link DuplicateApprovalDecision} when the decision unique index refuses the row. */
  async insert(tx: Tx, tenantId: TenantId, record: NewApprovalRecord): Promise<void> {
    try {
      await this.#insert(tx, tenantId, record);
    } catch (error) {
      if (isDuplicateDecision(error)) throw new DuplicateApprovalDecision();
      throw error;
    }
  }

  async #insert(tx: Tx, tenantId: TenantId, record: NewApprovalRecord): Promise<void> {
    await db(tx)
      .insertInto('approval_records')
      .values({
        id: record.id,
        tenant_id: tenantId,
        run_id: record.runId,
        step_id: record.stepId,
        node_id: record.nodeId,
        attempt: record.attempt,
        record_kind: record.recordKind,
        withdraws_approval_id: record.withdrawsApprovalId ?? null,
        decision_seq: record.decisionSeq,
        slot_key: record.slotKey,
        stage_index: record.stageIndex,
        outcome: record.outcome ?? null,
        comment: record.comment ?? null,
        evidence_refs: JSON.stringify(record.evidenceRefs),
        actor_account_id: record.actorAccountId,
        principal_type: 'USER',
        assignment_id: record.assignmentId ?? null,
        authz: JSON.stringify(record.authz),
        sod: JSON.stringify(record.sod),
        approval_policy_hash: record.approvalPolicyHash,
        decision_id: record.decisionId,
        decision_revision: record.decisionRevision,
        obligation_revision: record.obligationRevision,
        execution_revision: record.executionRevision,
        step_revision: record.stepRevision,
        checkpoint_id: record.checkpointId,
        clearance_id: record.clearanceId,
        obligation_keys: [...record.obligationKeys],
        holds_checked_at: new Date(record.holdsCheckedAt),
        aggregate_after: JSON.stringify(record.aggregateAfter),
        decided_at: new Date(record.decidedAt),
        correlation_id: record.correlationId,
        data_origin: record.dataOrigin,
        namespace: record.namespace ?? null,
      })
      .execute();
  }

  async get(tx: Tx, tenantId: TenantId, id: string): Promise<ApprovalRecordRecord | null> {
    const row = await db(tx)
      .selectFrom('approval_records')
      .select(COLUMNS)
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirst();
    return row === undefined ? null : toRecord(row);
  }

  /** Every record of a step attempt in commit order (decided-at, then id). */
  async forStep(tx: Tx, tenantId: TenantId, stepId: string): Promise<ApprovalRecordRecord[]> {
    const rows = await db(tx)
      .selectFrom('approval_records')
      .select(COLUMNS)
      .where('tenant_id', '=', tenantId)
      .where('step_id', '=', stepId)
      .orderBy('decided_at')
      .orderBy('id')
      .execute();
    return rows.map(toRecord);
  }

  async forRun(tx: Tx, tenantId: TenantId, runId: string): Promise<ApprovalRecordRecord[]> {
    const rows = await db(tx)
      .selectFrom('approval_records')
      .select(COLUMNS)
      .where('tenant_id', '=', tenantId)
      .where('run_id', '=', runId)
      .orderBy('decided_at')
      .orderBy('id')
      .execute();
    return rows.map(toRecord);
  }
}
