import type {
  ApprovalOutcome,
  BlockReason,
  BlockReasonCode,
  CheckpointResult,
  Clock,
  ControlledActionClearance,
  ControlledActionRequest,
  ControlledStepOutcome,
  ExecutionPrincipalRef,
  HoldQuery,
  HumanActivationResult,
  HumanStepView,
  IdGenerator,
  PrefixedId,
  QualificationGateway,
  RuntimeCheckpointKind,
  RuntimeControlService,
  StepTransitionResult,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import {
  CONTEXT_BLOCK_CODES,
  isTerminalExecutionState,
  isTerminalObligationStatus,
  isTerminalStepState,
  missingPrerequisites,
} from '@procedureos/runtime-core';
import type { RuntimeDecisionRepository } from '../repo/decision-repository.js';
import type { LoadedRun, RuntimeStateRepository } from '../repo/state-repository.js';
import type { CheckpointService } from './checkpoint.js';
import type { RuntimeEngine } from './engine.js';
import { obligationsUnsatisfied } from './engine.js';
import type { PinnedIr, RuntimeIrCache } from './ir-cache.js';
import { findStep, humanStepView } from './views.js';

export type RuntimeControlDeps = {
  readonly repo: RuntimeStateRepository;
  readonly decisions: RuntimeDecisionRepository;
  readonly irs: RuntimeIrCache;
  readonly engine: RuntimeEngine;
  readonly checkpoints: CheckpointService;
  /** S16 (IF-55). */
  readonly holds: HoldQuery;
  /** S13 (IF-35); `null` until composed: qualification decisions are then unavailable. */
  readonly qualification: QualificationGateway | null;
  readonly ids: IdGenerator;
  readonly clock: Clock;
};

type Locked = { readonly loaded: LoadedRun; readonly pinned: PinnedIr };

const principalOf = (ctx: TrustedContext): ExecutionPrincipalRef => {
  if (ctx.principal.type !== 'USER') {
    throw new DomainRejection('FORBIDDEN', { reason: 'CONTROLLED_ACTION_USER_ONLY' });
  }
  return { type: 'USER', accountId: ctx.principal.accountId };
};

/**
 * The runtime operations S11 and S13 call (IF-29, T10-021, design §4.6). `assertControlledAction`
 * is the single runtime gate before an approval, a qualification decision or an external
 * application: a user, current revisions, no live hold, a fresh clear checkpoint on the current
 * decision, no run-level block and no unsatisfied gate obligation upstream of the step (all of
 * them for a run-level decision). It returns the clearance the follow-up call must present, in
 * the same transaction; the run stays locked until it commits.
 */
export class RuntimeControl implements RuntimeControlService {
  readonly #deps: RuntimeControlDeps;

  constructor(deps: RuntimeControlDeps) {
    this.#deps = deps;
  }

  async #lock(tx: Tx, runId: string): Promise<Locked> {
    const loaded = await this.#deps.repo.lockState(tx, runId as LoadedRun['state']['run']['runId']);
    if (loaded === null) throw new DomainRejection('NOT_FOUND', { reason: 'RUN_NOT_FOUND' });
    const { run } = loaded.state;
    const pinned = await this.#deps.irs.load(tx, run.procedureVersionId, run.artifactHash);
    return { loaded, pinned };
  }

  async #lockByStep(tx: Tx, stepId: string): Promise<Locked> {
    const runId = await this.#deps.repo.runOfStep(tx, stepId);
    if (runId === null) throw new DomainRejection('NOT_FOUND', { reason: 'STEP_NOT_FOUND' });
    return this.#lock(tx, runId);
  }

  async getStepView(
    tx: Tx,
    _ctx: TrustedContext,
    stepId: PrefixedId<'stp'>,
  ): Promise<HumanStepView> {
    const runId = await this.#deps.repo.runOfStep(tx, stepId);
    const loaded = runId === null ? null : await this.#deps.repo.findState(tx, runId);
    const step = loaded === null ? undefined : findStep(loaded, stepId);
    if (loaded === null || step === undefined) {
      throw new DomainRejection('NOT_FOUND', { reason: 'STEP_NOT_FOUND' });
    }
    const { run } = loaded.state;
    const pinned = await this.#deps.irs.load(tx, run.procedureVersionId, run.artifactHash);
    return humanStepView(loaded, pinned, step);
  }

  runCheckpoint(
    ctx: TrustedContext,
    req: {
      readonly runId: PrefixedId<'run'>;
      readonly kind: RuntimeCheckpointKind;
      readonly stepId?: PrefixedId<'stp'>;
      readonly causationId: string;
    },
  ): Promise<CheckpointResult> {
    return this.#deps.checkpoints.run(ctx, req.runId, {
      kind: req.kind,
      causationId: req.causationId,
      ...(req.stepId === undefined ? {} : { stepId: req.stepId }),
    });
  }

  async assertControlledAction(
    tx: Tx,
    ctx: TrustedContext,
    req: ControlledActionRequest,
  ): Promise<ControlledActionClearance> {
    principalOf(ctx);
    const { decisions, holds, ids, clock } = this.#deps;
    const { loaded, pinned } = await this.#lock(tx, req.runId);
    const { header, state } = loaded;
    const { run } = state;
    const now = clock.now();
    if (isTerminalExecutionState(run.state) || run.state === 'PAUSED') {
      throw new DomainRejection('EXECUTION_NOT_ACTIONABLE');
    }

    const { expected } = req;
    if (
      expected.decisionRevision < run.revisions.decision ||
      expected.obligationRevision < run.revisions.obligation
    ) {
      throw new DomainRejection('DECISION_SUPERSEDED');
    }
    if (
      expected.decisionRevision > run.revisions.decision ||
      expected.obligationRevision > run.revisions.obligation ||
      (expected.executionRevision !== undefined &&
        expected.executionRevision !== run.revisions.execution) ||
      (expected.scopeVersionId !== undefined &&
        expected.scopeVersionId !== header.qualificationScopeVersionId)
    ) {
      throw new DomainRejection('CONFLICT_STALE_REVISION');
    }
    const step = req.stepId === undefined ? undefined : findStep(loaded, req.stepId);
    if (req.stepId !== undefined) {
      if (step === undefined) throw new DomainRejection('NOT_FOUND', { reason: 'STEP_NOT_FOUND' });
      if (expected.stepRevision !== undefined && expected.stepRevision !== step.revision) {
        throw new DomainRejection('CONFLICT_STALE_REVISION');
      }
    }

    const active = await holds.activeHolds(
      tx,
      {
        runId: run.runId,
        ...(step === undefined ? {} : { nodeId: step.nodeId }),
        procedureId: run.procedureId,
        procedureVersionId: run.procedureVersionId,
        ...(header.qualificationScopeVersionId === null
          ? {}
          : {
              scope: {
                scopeVersionId: header.qualificationScopeVersionId,
                ...(header.scopeHash === null ? {} : { scopeHash: header.scopeHash }),
                dimensions: {},
                resolved: header.scopeHash !== null,
              },
            }),
      },
      req.action,
      now,
    );
    if (active.length > 0) {
      throw new DomainRejection('HOLD_ACTIVE', { reason: active.map((h) => h.holdId).join(',') });
    }

    if (run.currentDecisionId === null) {
      throw new DomainRejection('CONTEXT_STALE', { reason: 'NO_DECISION' });
    }
    const contextBlocks = run.blockReasons.filter((r) => CONTEXT_BLOCK_CODES.includes(r.code));
    if (contextBlocks.length > 0) {
      throw new DomainRejection('CONTEXT_STALE', { reason: codes(contextBlocks) });
    }
    const checkpoint = await decisions.latestCheckpoint(tx, header.tenantId, run.runId);
    const decision = await decisions.findDecision(tx, header.tenantId, run.currentDecisionId);
    if (checkpoint === null || decision === null) {
      throw new DomainRejection('CONTEXT_STALE', { reason: 'NO_CHECKPOINT' });
    }
    const age = (Date.parse(now) - Date.parse(checkpoint.checkedAt)) / 1000;
    if (checkpoint.blockCodes.length > 0) {
      throw new DomainRejection('CONTEXT_STALE', { reason: checkpoint.blockCodes.join(',') });
    }
    if (checkpoint.toleranceSeconds !== null && age > checkpoint.toleranceSeconds) {
      throw new DomainRejection('CONTEXT_STALE', { reason: 'CHECKPOINT_EXPIRED' });
    }

    const runBlocks = run.blockReasons.filter((r) => !CONTEXT_BLOCK_CODES.includes(r.code));
    if (runBlocks.length > 0) {
      throw new DomainRejection('OBLIGATION_UNSATISFIED', { reason: codes(runBlocks) });
    }
    // SEQ-07: the gates the action waits for; a run-level action waits for every gate.
    const node = step === undefined ? undefined : pinned.ir.nodes.find((n) => n.id === step.nodeId);
    const missing = missingPrerequisites(
      pinned.ir,
      state.obligations,
      node ?? { id: '', controlledAction: 'QUALIFICATION_DECISION' },
    );
    if (missing.length > 0) {
      throw obligationsUnsatisfied([...new Set(missing.map((o) => o.key))]);
    }
    // After the obligations: acting ahead of the graph reports what is missing (demo step 5).
    if (step !== undefined && (isTerminalStepState(step.state) || step.state === 'LOCKED')) {
      throw new DomainRejection('STEP_NOT_ACTIONABLE');
    }

    return {
      clearanceId: ids.next('clr'),
      runId: run.runId,
      ...(step === undefined ? {} : { stepId: step.stepId, stepRevision: step.revision }),
      action: req.action,
      executionRevision: run.revisions.execution,
      decisionId: run.currentDecisionId,
      decisionRevision: run.revisions.decision,
      obligationRevision: run.revisions.obligation,
      checkpointId: checkpoint.checkpointId,
      checkedAt: checkpoint.checkedAt,
      ...(checkpoint.toleranceSeconds === null
        ? {}
        : { toleranceSeconds: checkpoint.toleranceSeconds }),
      route: decision.route,
      permittedDispositions: decision.permittedDispositions,
      obligations: state.obligations
        .filter((o) => !isTerminalObligationStatus(o.status) || o.status === 'SATISFIED')
        .map((o) => ({
          obligationId: o.obligationId,
          key: o.key,
          status: o.status,
          lifecycle: o.lifecycle,
          compatibleSinceDecisionRevision: run.revisions.decision,
        })),
      ...(header.qualificationScopeVersionId === null || header.scopeHash === null
        ? {}
        : {
            scope: {
              scopeVersionId: header.qualificationScopeVersionId,
              scopeHash: header.scopeHash,
            },
          }),
      ...(header.authorityMode === null ? {} : { authorityMode: header.authorityMode }),
      evaluatedAt: now,
    };
  }

  async applyApprovalOutcome(
    tx: Tx,
    ctx: TrustedContext,
    req: {
      readonly clearance: ControlledActionClearance;
      readonly stepId: PrefixedId<'stp'>;
      readonly outcome: ApprovalOutcome;
      readonly approvalRecordIds: readonly string[];
    },
  ): Promise<StepTransitionResult> {
    const by = principalOf(ctx);
    const { loaded, pinned } = await this.#lock(tx, req.clearance.runId);
    const after = await this.#deps.engine.apply(
      tx,
      loaded,
      pinned,
      {
        kind: 'APPROVAL_OUTCOME',
        stepId: req.stepId,
        outcome: req.outcome,
        approvalRecordIds: req.approvalRecordIds,
        clearance: req.clearance,
        by,
      },
      this.#deps.clock.now(),
    );
    return transition(after, req.stepId);
  }

  async completeControlledStep(
    tx: Tx,
    ctx: TrustedContext,
    req: {
      readonly clearance: ControlledActionClearance;
      readonly stepId: PrefixedId<'stp'>;
      readonly outcome: ControlledStepOutcome;
    },
  ): Promise<StepTransitionResult> {
    const by = principalOf(ctx);
    const { clearance, outcome } = req;
    const now = this.#deps.clock.now();
    const { loaded, pinned } = await this.#lock(tx, clearance.runId);
    let check;
    if (outcome.kind === 'QUALIFICATION_DECISION') {
      const gateway = this.#deps.qualification;
      const scope = decisionScope(loaded, clearance, outcome);
      if (gateway === null || scope === undefined) {
        throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'QUALIFICATION_GATEWAY' });
      }
      check = await gateway.validateDispositionRequest(tx, {
        runId: clearance.runId,
        stepId: req.stepId,
        qualificationRecordId: outcome.qualificationRecordId,
        decisionId: clearance.decisionId,
        decisionRevision: clearance.decisionRevision,
        obligationRevision: clearance.obligationRevision,
        executionRevision: clearance.executionRevision,
        scopeVersionId: scope.scopeVersionId,
        scopeHash: scope.scopeHash,
        route: clearance.route,
        permittedDispositions: clearance.permittedDispositions,
        requestedDisposition: outcome.disposition,
        executionGateObligationIds: clearance.obligations
          .filter((o) => o.lifecycle === 'EXECUTION_GATE')
          .map((o) => o.obligationId),
        holdsChecked: { at: clearance.evaluatedAt, activeHoldIds: [] },
        principal: by,
        at: now,
      });
    } else {
      check = {
        allowed: true,
        reasons: [],
        authorityMode: clearance.authorityMode ?? 'INTERNAL_RECORD',
        externalApplication: { required: false, status: outcome.status },
        restrictionCount: 0,
        conditionHandoffs: [],
      } as const;
    }
    const after = await this.#deps.engine.apply(
      tx,
      loaded,
      pinned,
      { kind: 'CONTROLLED_STEP_COMPLETED', stepId: req.stepId, outcome, clearance, check, by },
      now,
    );
    return transition(after, req.stepId);
  }

  async markStepBlocked(tx: Tx, stepId: PrefixedId<'stp'>, reason: BlockReason): Promise<void> {
    const { loaded, pinned } = await this.#lockByStep(tx, stepId);
    await this.#deps.engine.apply(
      tx,
      loaded,
      pinned,
      { kind: 'STEP_BLOCKED', stepId, reason },
      this.#deps.clock.now(),
    );
  }

  async clearStepBlock(
    tx: Tx,
    stepId: PrefixedId<'stp'>,
    req: {
      readonly code: BlockReasonCode;
      readonly messageKey: string;
      readonly activation: HumanActivationResult;
    },
  ): Promise<void> {
    const { loaded, pinned } = await this.#lockByStep(tx, stepId);
    await this.#deps.engine.apply(
      tx,
      loaded,
      pinned,
      { kind: 'STEP_BLOCK_CLEARED', stepId, code: req.code, activation: req.activation },
      this.#deps.clock.now(),
    );
  }
}

const codes = (reasons: readonly BlockReason[]) => reasons.map((r) => r.code).join(',');

type DecisionScope = { readonly scopeVersionId: string; readonly scopeHash: string };

/**
 * The scope a qualification decision rests on: the run's pinned scope when it has one, else the
 * version S13 derived from the run's context snapshot (PRG-DEC-02). A decision naming another
 * scope than the run pins is stale.
 */
function decisionScope(
  loaded: LoadedRun,
  clearance: ControlledActionClearance,
  outcome: Extract<ControlledStepOutcome, { kind: 'QUALIFICATION_DECISION' }>,
): DecisionScope | undefined {
  const pinned = clearance.scope;
  const derived = outcome.scope;
  const stale = () => new DomainRejection('CONFLICT_STALE_REVISION', { reason: 'SCOPE_CHANGED' });
  if (pinned !== undefined) {
    if (
      derived !== undefined &&
      (derived.scopeVersionId !== pinned.scopeVersionId || derived.scopeHash !== pinned.scopeHash)
    ) {
      throw stale();
    }
    return pinned;
  }
  if (derived === undefined) return undefined;
  const pinnedId = loaded.header.qualificationScopeVersionId;
  if (pinnedId !== null && pinnedId !== derived.scopeVersionId) throw stale();
  return derived;
}

function transition(after: LoadedRun, stepId: string): StepTransitionResult {
  const step = findStep(after, stepId);
  if (step === undefined) throw new DomainRejection('NOT_FOUND', { reason: 'STEP_NOT_FOUND' });
  return {
    stepId: step.stepId,
    state: step.state,
    ...(step.outcome === null ? {} : { outcome: step.outcome }),
    runState: after.state.run.state,
    revisions: after.state.run.revisions,
  };
}
