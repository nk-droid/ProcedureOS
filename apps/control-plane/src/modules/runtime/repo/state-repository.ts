import { RUNTIME_AGGREGATES, formatInstant } from '@procedureos/contracts';
import type {
  AggregateLock,
  Clock,
  ExecutionPrincipalRef,
  Instant,
  PrefixedId,
  Sha256,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { KernelError, KernelInvariantError, TenantRepository, moduleDb } from '@procedureos/kernel';
import type {
  ExecObligation,
  ExecRun,
  ExecState,
  ExecStep,
  ExecVariable,
  RunId,
} from '@procedureos/runtime-core';
import type { Selectable } from 'kysely';
import type {
  ExecutionObligationsTable,
  ExecutionRunsTable,
  ExecutionVariablesTable,
  RuntimeTables,
  StepExecutionsTable,
} from './schema.js';

type RunRow = Selectable<ExecutionRunsTable>;
type StepRow = Selectable<StepExecutionsTable>;
type ObligationRow = Selectable<ExecutionObligationsTable>;
type VariableRow = Selectable<ExecutionVariablesTable>;

/** The run's start facts: written once, never part of the reducer's state (S10-DR-003). */
export type RunHeader = {
  readonly tenantId: TenantId;
  readonly initiatedBy: ExecutionPrincipalRef;
  readonly requesterAccountId: string | null;
  readonly initiatingSurface: string;
  readonly inputsHash: Sha256;
  readonly namespace: string | null;
  readonly correlationId: PrefixedId<'cor'>;
  /** Pinned with the version; `null` when the IR has no context contract or scope. */
  readonly contextContractRef: string | null;
  readonly rulesHash: Sha256 | null;
  readonly authorityMode: 'INTERNAL_RECORD' | 'EXTERNAL_SYSTEM' | null;
  readonly qualificationScopeVersionId: string | null;
  readonly scopeHash: Sha256 | null;
  /** The Jira issue the run was started from (`linked_issue_ref.issueId`), if any. */
  readonly linkedIssueId?: string;
};

export type LoadedRun = { readonly header: RunHeader; readonly state: ExecState };

const RUN_COLUMNS = [
  'id',
  'procedure_id',
  'procedure_key',
  'procedure_version_id',
  'version_label',
  'artifact_hash',
  'context_contract_ref',
  'rules_hash',
  'authority_mode',
  'qualification_scope_version_id',
  'scope_hash',
  'linked_issue_ref',
  'state',
  'block_reasons',
  'pause',
  'terminal',
  'context_revision',
  'decision_revision',
  'obligation_revision',
  'current_decision_id',
  'current_snapshot_id',
  'taken_routes',
  'final_decision_ack',
  'needs_advance',
  'initiated_by',
  'requester_account_id',
  'initiating_surface',
  'inputs_hash',
  'data_origin',
  'namespace',
  'correlation_id',
  'started_at',
  'completed_at',
  'updated_at',
  'revision',
] as const satisfies readonly (keyof RunRow)[];

const STEP_LOCK_COLUMNS = ['id', 'run_id', 'state', 'updated_at', 'revision'] as const;

type Values = Record<string, unknown>;

const db = (tx: Tx) => moduleDb<RuntimeTables>(tx);
const json = (value: unknown): string => JSON.stringify(value);
const jsonOrNull = (value: unknown): string | null =>
  value === null ? null : JSON.stringify(value);
const stamp = (value: Date): Instant => formatInstant(value);
const stampOrNull = (value: Date | null): Instant | null => (value === null ? null : stamp(value));
const big = (value: string): number => Number(value);

/**
 * `execution_runs`, `step_executions`, `execution_obligations` and `execution_variables` as the
 * runtime core's {@link ExecState} (S10 design §3, T10-016). Every statement repeats the tenant
 * predicate that RLS enforces. {@link lockState} takes the locks in the S10-DR-081 order (run, then
 * steps, then obligations); updates check the row revision they were computed from.
 */
export class RuntimeStateRepository {
  readonly #clock: Clock;
  readonly #runs: TenantRepository<Values>;
  readonly #steps: TenantRepository<Values>;

  constructor(clock: Clock) {
    this.#clock = clock;
    this.#runs = new TenantRepository<Values>(
      { aggregate: RUNTIME_AGGREGATES.run, table: 'public.execution_runs', columns: RUN_COLUMNS },
      clock,
    );
    this.#steps = new TenantRepository<Values>(
      {
        aggregate: RUNTIME_AGGREGATES.step,
        table: 'public.step_executions',
        columns: STEP_LOCK_COLUMNS,
      },
      clock,
    );
  }

  /** Expected-revision locks for the command pipeline (`execution_run`, `step_execution`). */
  get aggregateLocks(): readonly AggregateLock[] {
    return [this.#runs.aggregateLock, this.#steps.aggregateLock];
  }

  /** Locks the run, its steps and its obligations, in that order; `null` when not found. */
  async lockState(tx: Tx, runId: RunId): Promise<LoadedRun | null> {
    const run = await this.#runs.lockById(tx, runId);
    if (run === null) return null;
    return this.#load(tx, run as RunRow, true);
  }

  /** The run's state without locks, for queries. */
  async findState(tx: Tx, runId: RunId): Promise<LoadedRun | null> {
    const run = await this.#runs.findById(tx, runId);
    return run === null ? null : this.#load(tx, run as RunRow, false);
  }

  async #load(tx: Tx, runRow: RunRow, lock: boolean): Promise<LoadedRun> {
    const tenantId = runRow.tenant_id;
    const steps = db(tx)
      .selectFrom('step_executions')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('run_id', '=', runRow.id)
      .orderBy('created_at')
      .orderBy('id');
    const stepRows = await (lock ? steps.forUpdate() : steps).execute();
    const obligations = db(tx)
      .selectFrom('execution_obligations')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('run_id', '=', runRow.id)
      .orderBy('obligation_key')
      .orderBy('instance_seq');
    const obligationRows = await (lock ? obligations.forUpdate() : obligations).execute();
    const variableRows = await db(tx)
      .selectFrom('execution_variables')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('run_id', '=', runRow.id)
      .where('is_current', '=', true)
      .orderBy('key')
      .execute();
    return {
      header: toHeader(runRow),
      state: {
        run: toRun(runRow),
        steps: stepRows.map(toStep),
        obligations: obligationRows.map(toObligation),
        variables: Object.fromEntries(variableRows.map((row) => [row.key, toVariable(row)])),
      },
    };
  }

  /** The run a step belongs to (RLS scopes it to the tenant); `null` when there is none. */
  async runOfStep(tx: Tx, stepId: string): Promise<RunId | null> {
    const row = await db(tx)
      .selectFrom('step_executions')
      .select('run_id')
      .where('id', '=', stepId)
      .executeTakeFirst();
    return row === undefined ? null : (row.run_id as RunId);
  }

  /**
   * Runs flagged `needs_advance` that an advance can move (not paused, terminal or draft), oldest
   * update first; the recovery sweep re-enqueues them (S10-DR-083).
   */
  async listNeedingAdvance(tx: Tx, tenantId: TenantId, limit: number): Promise<RunId[]> {
    const rows = await db(tx)
      .selectFrom('execution_runs')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('needs_advance', '=', true)
      .where('state', 'in', ['READY', 'RUNNING', 'WAITING', 'BLOCKED'])
      .orderBy('updated_at')
      .orderBy('id')
      .limit(limit)
      .execute();
    return rows.map((row) => row.id as RunId);
  }

  async insertRun(tx: Tx, header: RunHeader, run: ExecRun): Promise<void> {
    await this.#runs.insert(tx, {
      id: run.runId,
      procedure_id: run.procedureId,
      procedure_key: run.procedureKey,
      procedure_version_id: run.procedureVersionId,
      version_label: run.versionLabel,
      artifact_hash: run.artifactHash,
      context_contract_ref: header.contextContractRef,
      rules_hash: header.rulesHash,
      authority_mode: header.authorityMode,
      qualification_scope_version_id: header.qualificationScopeVersionId,
      scope_hash: header.scopeHash,
      linked_issue_ref:
        header.linkedIssueId === undefined ? null : json({ issueId: header.linkedIssueId }),
      initiated_by: json(header.initiatedBy),
      requester_account_id: header.requesterAccountId,
      initiating_surface: header.initiatingSurface,
      inputs_hash: header.inputsHash,
      data_origin: run.dataOrigin,
      namespace: header.namespace,
      correlation_id: header.correlationId,
      ...runPatch(run),
    });
  }

  /** Writes `after` over the locked run computed from `before`; returns the new revision. */
  async updateRun(tx: Tx, before: ExecRun, after: ExecRun): Promise<number> {
    if (after.runId !== before.runId || after.procedureVersionId !== before.procedureVersionId) {
      throw new KernelInvariantError('runtime.run_identity', 'the reducer changed a pinned column');
    }
    const row = await this.#runs.updateWithRevision(
      tx,
      before.runId,
      before.revisions.execution,
      runPatch(after),
    );
    return Number(row['revision']);
  }

  async insertStep(tx: Tx, header: RunHeader, run: ExecRun, step: ExecStep): Promise<void> {
    await db(tx)
      .insertInto('step_executions')
      .values({
        id: step.stepId,
        tenant_id: header.tenantId,
        run_id: run.runId,
        node_id: step.nodeId,
        node_type: step.nodeType,
        token_key: step.tokenKey,
        attempt: step.attempt,
        iteration: step.iteration,
        data_origin: run.dataOrigin,
        ...stepPatch(step),
      })
      .execute();
  }

  /** Optimistic on the step's revision; the run lock already serializes writers. */
  async updateStep(
    tx: Tx,
    header: RunHeader,
    run: ExecRun,
    before: ExecStep,
    after: ExecStep,
  ): Promise<void> {
    const result = await db(tx)
      .updateTable('step_executions')
      .set((eb) => ({
        ...stepPatch(after),
        updated_at: new Date(this.#clock.now()),
        revision: eb('revision', '+', eb.lit(1).$castTo<string>()),
      }))
      .where('tenant_id', '=', header.tenantId)
      .where('id', '=', before.stepId)
      .where('revision', '=', String(before.revision))
      .executeTakeFirst();
    if (result.numUpdatedRows !== 1n) {
      throw new KernelError(
        'CONFLICT_STALE_REVISION',
        `step_execution ${before.stepId} moved past revision ${String(before.revision)}`,
      );
    }
  }

  async insertObligation(
    tx: Tx,
    header: RunHeader,
    run: ExecRun,
    obligation: ExecObligation,
  ): Promise<void> {
    await db(tx)
      .insertInto('execution_obligations')
      .values({
        id: obligation.obligationId,
        tenant_id: header.tenantId,
        run_id: run.runId,
        obligation_key: obligation.key,
        instance_seq: obligation.instanceSeq,
        lifecycle: obligation.lifecycle,
        applicability: obligation.applicability,
        activated_by_decision_id: obligation.activatedByDecisionId,
        activated_at: obligation.activatedAt,
        activated_obligation_revision: obligation.activatedObligationRevision,
        activating_rule_id: obligation.activatingRuleId,
        activating_facts: json(obligation.activatingFacts),
        governing_source: json(obligation.governingSource),
        waivable: obligation.waivable,
        reuse_policy: obligation.reusePolicy,
        ...obligationPatch(obligation),
      })
      .execute();
  }

  async updateObligation(
    tx: Tx,
    header: RunHeader,
    run: ExecRun,
    after: ExecObligation,
  ): Promise<void> {
    await db(tx)
      .updateTable('execution_obligations')
      .set((eb) => ({
        ...obligationPatch(after),
        updated_at: new Date(this.#clock.now()),
        revision: eb('revision', '+', eb.lit(1).$castTo<string>()),
      }))
      .where('tenant_id', '=', header.tenantId)
      .where('id', '=', after.obligationId)
      .execute();
  }

  /** Versioned write: the previous version stops being current, then `next` is inserted. */
  async writeVariable(
    tx: Tx,
    header: RunHeader,
    run: ExecRun,
    previous: ExecVariable | undefined,
    next: ExecVariable,
  ): Promise<void> {
    const tenantId = header.tenantId;
    if (next.version !== (previous?.version ?? 0) + 1) {
      throw new KernelInvariantError(
        'runtime.variable_version',
        `variable ${next.key} jumped from ${String(previous?.version ?? 0)} to ${String(next.version)}`,
      );
    }
    if (previous !== undefined) {
      await db(tx)
        .updateTable('execution_variables')
        .set({ is_current: false })
        .where('tenant_id', '=', tenantId)
        .where('run_id', '=', run.runId)
        .where('key', '=', next.key)
        .where('version', '=', previous.version)
        .execute();
    }
    await db(tx)
      .insertInto('execution_variables')
      .values({
        tenant_id: tenantId,
        run_id: run.runId,
        key: next.key,
        version: next.version,
        is_current: true,
        value: jsonOrNull(next.value),
        value_hash: next.valueHash,
        sensitivity: next.sensitivity,
        source: next.source,
        written_by_step_id: next.writtenByStepId,
        decision_id: next.decisionId,
      })
      .execute();
  }
}

function runPatch(run: ExecRun): Values {
  return {
    state: run.state,
    block_reasons: json(run.blockReasons),
    pause: jsonOrNull(run.pause),
    terminal: jsonOrNull(run.terminal),
    context_revision: run.revisions.context,
    decision_revision: run.revisions.decision,
    obligation_revision: run.revisions.obligation,
    current_decision_id: run.currentDecisionId,
    current_snapshot_id: run.currentSnapshotId,
    taken_routes: json(run.takenRoutes),
    final_decision_ack: jsonOrNull(run.finalDecisionAck),
    needs_advance: run.needsAdvance,
    started_at: run.startedAt,
    completed_at: run.completedAt,
  };
}

function stepPatch(step: ExecStep) {
  return {
    state: step.state,
    outcome: step.outcome,
    block_reasons: json(step.blockReasons),
    activation_kind: step.activationKind,
    activated_by_decision_id: step.activatedByDecisionId,
    assignment_ref: step.assignmentRef,
    due_at: step.dueAt,
    ready_at: step.readyAt,
    started_at: step.startedAt,
    completed_at: step.completedAt,
    completed_by: jsonOrNull(step.completedBy),
    completion_basis: jsonOrNull(step.completionBasis),
    skip_reason: jsonOrNull(step.skipReason),
    waiver_id: step.waiverId,
    superseded_by_step_id: step.supersededByStepId,
    exception_path: step.exceptionPath,
  };
}

function obligationPatch(obligation: ExecObligation) {
  return {
    status: obligation.status,
    activation_state: obligation.activationState,
    evidence_contract_ref: obligation.evidenceContractRef,
    approval_role_key: obligation.approvalRoleKey,
    node_id: obligation.nodeId,
    current_decision_id: obligation.currentDecisionId,
    satisfied: jsonOrNull(obligation.satisfied),
    review_required: jsonOrNull(obligation.reviewRequired),
    waiver_id: obligation.waiverId,
    tracked_on_qualification: obligation.trackedOnQualification,
    status_changed_at: obligation.statusChangedAt,
  };
}

function toHeader(row: RunRow): RunHeader {
  return {
    tenantId: row.tenant_id as TenantId,
    initiatedBy: row.initiated_by as ExecutionPrincipalRef,
    requesterAccountId: row.requester_account_id,
    initiatingSurface: row.initiating_surface,
    inputsHash: row.inputs_hash as Sha256,
    namespace: row.namespace,
    correlationId: row.correlation_id as PrefixedId<'cor'>,
    contextContractRef: row.context_contract_ref,
    rulesHash: row.rules_hash as Sha256 | null,
    authorityMode: row.authority_mode as RunHeader['authorityMode'],
    qualificationScopeVersionId: row.qualification_scope_version_id,
    scopeHash: row.scope_hash as Sha256 | null,
    ...issueOf(row.linked_issue_ref),
  };
}

function toRun(row: RunRow): ExecRun {
  return {
    runId: row.id as RunId,
    procedureId: row.procedure_id as ExecRun['procedureId'],
    procedureKey: row.procedure_key,
    procedureVersionId: row.procedure_version_id as ExecRun['procedureVersionId'],
    versionLabel: row.version_label,
    artifactHash: row.artifact_hash as Sha256,
    state: row.state as ExecRun['state'],
    revisions: {
      execution: big(row.revision),
      context: big(row.context_revision),
      decision: big(row.decision_revision),
      obligation: big(row.obligation_revision),
    },
    blockReasons: row.block_reasons as ExecRun['blockReasons'],
    pause: row.pause as ExecRun['pause'],
    terminal: row.terminal as ExecRun['terminal'],
    currentDecisionId: row.current_decision_id as ExecRun['currentDecisionId'],
    currentSnapshotId: row.current_snapshot_id as ExecRun['currentSnapshotId'],
    takenRoutes: row.taken_routes as ExecRun['takenRoutes'],
    finalDecisionAck: row.final_decision_ack as ExecRun['finalDecisionAck'],
    needsAdvance: row.needs_advance,
    dataOrigin: row.data_origin as ExecRun['dataOrigin'],
    startedAt: stampOrNull(row.started_at),
    completedAt: stampOrNull(row.completed_at),
  };
}

function toStep(row: StepRow): ExecStep {
  return {
    stepId: row.id as ExecStep['stepId'],
    nodeId: row.node_id,
    nodeType: row.node_type as ExecStep['nodeType'],
    tokenKey: row.token_key,
    attempt: row.attempt,
    iteration: row.iteration,
    state: row.state as ExecStep['state'],
    revision: big(row.revision),
    outcome: row.outcome,
    blockReasons: row.block_reasons as ExecStep['blockReasons'],
    activationKind: row.activation_kind as ExecStep['activationKind'],
    activatedByDecisionId: row.activated_by_decision_id as ExecStep['activatedByDecisionId'],
    assignmentRef: row.assignment_ref as ExecStep['assignmentRef'],
    dueAt: stampOrNull(row.due_at),
    readyAt: stampOrNull(row.ready_at),
    startedAt: stampOrNull(row.started_at),
    completedAt: stampOrNull(row.completed_at),
    completedBy: row.completed_by as ExecStep['completedBy'],
    completionBasis: row.completion_basis as ExecStep['completionBasis'],
    skipReason: row.skip_reason as ExecStep['skipReason'],
    waiverId: row.waiver_id as ExecStep['waiverId'],
    supersededByStepId: row.superseded_by_step_id as ExecStep['supersededByStepId'],
    exceptionPath: row.exception_path,
  };
}

function toObligation(row: ObligationRow): ExecObligation {
  return {
    obligationId: row.id as ExecObligation['obligationId'],
    key: row.obligation_key,
    instanceSeq: row.instance_seq,
    lifecycle: row.lifecycle as ExecObligation['lifecycle'],
    applicability: row.applicability as ExecObligation['applicability'],
    status: row.status as ExecObligation['status'],
    activationState: row.activation_state as ExecObligation['activationState'],
    activatedByDecisionId: row.activated_by_decision_id as ExecObligation['activatedByDecisionId'],
    activatedAt: stamp(row.activated_at),
    activatedObligationRevision: big(row.activated_obligation_revision),
    activatingRuleId: row.activating_rule_id,
    activatingFacts: row.activating_facts as ExecObligation['activatingFacts'],
    governingSource: row.governing_source as ExecObligation['governingSource'],
    evidenceContractRef: row.evidence_contract_ref,
    approvalRoleKey: row.approval_role_key,
    nodeId: row.node_id,
    waivable: row.waivable,
    reusePolicy: row.reuse_policy as ExecObligation['reusePolicy'],
    currentDecisionId: row.current_decision_id as ExecObligation['currentDecisionId'],
    satisfied: row.satisfied as ExecObligation['satisfied'],
    reviewRequired: row.review_required as ExecObligation['reviewRequired'],
    waiverId: row.waiver_id as ExecObligation['waiverId'],
    trackedOnQualification: row.tracked_on_qualification,
    statusChangedAt: stamp(row.status_changed_at),
  };
}

function toVariable(row: VariableRow): ExecVariable {
  return {
    key: row.key,
    version: row.version,
    value: row.value as ExecVariable['value'],
    valueHash: row.value_hash as Sha256,
    sensitivity: row.sensitivity as ExecVariable['sensitivity'],
    source: row.source as ExecVariable['source'],
    writtenByStepId: row.written_by_step_id as ExecVariable['writtenByStepId'],
    decisionId: row.decision_id as ExecVariable['decisionId'],
  };
}

function issueOf(ref: unknown): { linkedIssueId?: string } {
  const issueId =
    typeof ref === 'object' && ref !== null ? (ref as { issueId?: unknown }).issueId : undefined;
  return typeof issueId === 'string' ? { linkedIssueId: issueId } : {};
}
