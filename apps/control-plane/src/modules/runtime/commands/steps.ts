import {
  CompleteStepPayload,
  RUNTIME_AGGREGATES,
  RUNTIME_COMMANDS,
  StartStepPayload,
  sha256Canonical,
} from '@procedureos/contracts';
import type {
  ActorCheck,
  CompleteStepResult,
  EvidenceGate,
  EvidenceGateResult,
  HoldQuery,
  HumanTaskGateway,
  StartStepResult,
  StepInputResult,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection, KernelInvariantError, defineCommand } from '@procedureos/kernel';
import type { HandlerContext, HandlerResult } from '@procedureos/kernel';
import { isTerminalObligationStatus } from '@procedureos/runtime-core';
import type { ExecStep } from '@procedureos/runtime-core';
import { z } from 'zod';
import { runResource } from '../queries/deps.js';
import type { RuntimeQueryRepository } from '../repo/query-repository.js';
import type { LoadedRun, RuntimeStateRepository } from '../repo/state-repository.js';
import type { RuntimeEngine } from '../services/engine.js';
import type { PinnedIr, RuntimeIrCache } from '../services/ir-cache.js';
import { findStep, humanStepView, obligationView } from '../services/views.js';

export type StepCommandDeps = {
  readonly repo: RuntimeStateRepository;
  readonly irs: RuntimeIrCache;
  readonly engine: RuntimeEngine;
  /** S11 (IF-31): actor checks and the step's input record. */
  readonly human: HumanTaskGateway;
  /** S16 (IF-55): `STEP_COMPLETION` holds. */
  readonly holds: HoldQuery;
  /** S12 (IF-32): evidence acceptance per linked obligation. */
  readonly evidence: EvidenceGate;
  /** S8: the run's `EXECUTION` facts. */
  readonly reads: RuntimeQueryRepository;
};

type Located = {
  readonly loaded: LoadedRun;
  readonly pinned: PinnedIr;
  readonly step: ExecStep;
  readonly revision: number;
};

/**
 * Locks the run (S10-DR-081) and finds the step of the payload. The step revision is the one the
 * pipeline locked from the envelope's `expected` (`step_execution`); a step of another run is
 * `NOT_FOUND`.
 */
async function locate(
  deps: StepCommandDeps,
  ctx: HandlerContext,
  payload: { readonly runId: string; readonly stepId: string },
): Promise<Located> {
  const revision = ctx.locked.get(`${RUNTIME_AGGREGATES.step}:${payload.stepId}`)?.revision;
  if (revision === undefined) {
    throw new KernelInvariantError('runtime.step_unlocked', 'the step revision was not locked');
  }
  const loaded = await deps.repo.lockState(
    ctx.tx,
    payload.runId as LoadedRun['state']['run']['runId'],
  );
  const step = loaded === null ? undefined : findStep(loaded, payload.stepId);
  if (loaded === null || step === undefined) {
    throw new DomainRejection('NOT_FOUND', { reason: 'STEP_NOT_FOUND' });
  }
  const pinned = await deps.irs.load(
    ctx.tx,
    loaded.state.run.procedureVersionId,
    loaded.state.run.artifactHash,
  );
  return { loaded, pinned, step, revision };
}

const byOf = (trusted: TrustedContext) => {
  if (trusted.principal.type !== 'USER') {
    throw new KernelInvariantError('runtime.not_a_user', 'a step command ran for a non-user');
  }
  return { type: 'USER', accountId: trusted.principal.accountId } as const;
};

/** S11's assignment reference, carried when it is an `asg_` id the result schema accepts. */
function assignmentOf(ref: string | null) {
  const parsed = RUNTIME_COMMANDS.startStep.result.shape.assignmentId.safeParse(ref);
  return parsed.success && parsed.data !== undefined ? { assignmentId: parsed.data } : {};
}

/** `startStep` (S6): S11 checks the actor; the core checks state, run and revision. */
export function startStepCommand(deps: StepCommandDeps) {
  return defineCommand({
    name: 'startStep',
    payload: StartStepPayload,
    result: RUNTIME_COMMANDS.startStep.result,
    permission: RUNTIME_COMMANDS.startStep.permission,
    requireExpected: true,
    resource: runResource(deps),
    auditRefs: (payload) => ({
      executionId: payload.runId,
      subjects: [{ type: 'step', id: payload.stepId }],
    }),

    async handler(ctx, payload): Promise<HandlerResult<StartStepResult>> {
      const by = byOf(ctx.trusted);
      const { loaded, pinned, step, revision } = await locate(deps, ctx, payload);
      const actor = await deps.human.checkActor(
        ctx.tx,
        ctx.trusted,
        humanStepView(loaded, pinned, step),
        'START',
      );
      const after = await deps.engine.apply(
        ctx.tx,
        loaded,
        pinned,
        { kind: 'START_STEP', stepId: step.stepId, expectedStepRevision: revision, actor, by },
        ctx.now,
      );
      const started = findStep(after, step.stepId) ?? step;
      ctx.transition({
        aggregate: { type: RUNTIME_AGGREGATES.step, id: step.stepId },
        before: { state: step.state, revision: step.revision },
        after: { state: started.state, revision: started.revision },
        action: 'execution.stepStarted',
        refs: { executionId: payload.runId },
      });
      return {
        result: {
          stepId: step.stepId,
          state: started.state,
          ...assignmentOf(started.assignmentRef),
        },
        revisions: stepRevisions(after, started),
      };
    },
  });
}

/** The audit keeps the ids, the outcome and the input names; values stay with S11. */
const CompleteStepAudit = z.object({
  runId: CompleteStepPayload.shape.runId,
  stepId: CompleteStepPayload.shape.stepId,
  outcome: CompleteStepPayload.shape.outcome,
  evidenceRefs: CompleteStepPayload.shape.evidenceRefs,
  inputs: z
    .record(z.string(), z.unknown())
    .optional()
    .transform((inputs) => (inputs === undefined ? undefined : Object.keys(inputs).sort())),
});

/**
 * `completeStep` (S7–S9, E16): S11 checks the actor and records the inputs; live
 * `STEP_COMPLETION` holds block it (an evidence step may complete under a hold that allows
 * evidence collection); S12 judges each active obligation with an evidence contract linked to the
 * node. The core then checks state, revision, decision binding, inputs, holds and evidence,
 * satisfies the linked obligations and advances. Decision-bound steps complete through S11/S13.
 */
export function completeStepCommand(deps: StepCommandDeps) {
  return defineCommand({
    name: 'completeStep',
    payload: CompleteStepPayload,
    result: RUNTIME_COMMANDS.completeStep.result,
    permission: RUNTIME_COMMANDS.completeStep.permission,
    requireExpected: true,
    resource: runResource(deps),
    auditPayload: CompleteStepAudit,
    auditRefs: (payload) => ({
      executionId: payload.runId,
      subjects: [{ type: 'step', id: payload.stepId }],
    }),

    async handler(ctx, payload): Promise<HandlerResult<CompleteStepResult>> {
      const by = byOf(ctx.trusted);
      const { loaded, pinned, step, revision } = await locate(deps, ctx, payload);
      const { run } = loaded.state;
      if (payload.expectedRevisions !== undefined) {
        const { decisionRevision, obligationRevision } = payload.expectedRevisions;
        if (
          decisionRevision < run.revisions.decision ||
          obligationRevision < run.revisions.obligation
        ) {
          throw new DomainRejection('DECISION_SUPERSEDED');
        }
      }
      const view = humanStepView(loaded, pinned, step);
      const actor: ActorCheck = await deps.human.checkActor(ctx.tx, ctx.trusted, view, 'COMPLETE');
      const inputs: StepInputResult | null =
        actor.allowed && (payload.inputs !== undefined || payload.prefill !== undefined)
          ? await deps.human.recordStepInputs(ctx.tx, ctx.trusted, view, {
              values: payload.inputs ?? {},
              ...(payload.prefill === undefined ? {} : { prefill: payload.prefill }),
            })
          : null;
      const holds = await deps.holds.activeHolds(
        ctx.tx,
        {
          runId: run.runId,
          nodeId: step.nodeId,
          procedureId: run.procedureId,
          procedureVersionId: run.procedureVersionId,
        },
        'STEP_COMPLETION',
        ctx.now,
      );
      const evidence = await evaluateEvidence(deps.evidence, ctx.tx, loaded, step, ctx.now);
      const after = await deps.engine.apply(
        ctx.tx,
        loaded,
        pinned,
        {
          kind: 'COMPLETE_STEP',
          stepId: step.stepId,
          expectedStepRevision: revision,
          outcome: payload.outcome ?? null,
          by,
          outputs: inputs?.ok === true ? inputs.outputs : {},
          inputHash: sha256Canonical(payload.inputs ?? {}),
          guards: {
            actor,
            inputs,
            activeHoldCount: holds.length,
            holdsPermitEvidenceCollection: holds.every((h) => h.allowsEvidenceCollection),
            evidence,
            scopeVersionId: loaded.header.qualificationScopeVersionId,
          },
        },
        ctx.now,
      );
      const done = findStep(after, step.stepId) ?? step;
      ctx.transition({
        aggregate: { type: RUNTIME_AGGREGATES.step, id: step.stepId },
        before: { state: step.state, revision: step.revision },
        after: { state: done.state, revision: done.revision },
        action: 'execution.stepCompleted',
        refs: { executionId: payload.runId },
      });
      return {
        result: {
          stepId: done.stepId,
          state: done.state,
          ...(done.outcome === null ? {} : { outcome: done.outcome }),
          runState: after.state.run.state,
          revisions: after.state.run.revisions,
        },
        revisions: stepRevisions(after, done),
      };
    },
  });
}

async function evaluateEvidence(
  gate: EvidenceGate,
  tx: Tx,
  loaded: LoadedRun,
  step: ExecStep,
  now: HandlerContext['now'],
): Promise<EvidenceGateResult[]> {
  const results: EvidenceGateResult[] = [];
  for (const o of loaded.state.obligations) {
    if (o.nodeId !== step.nodeId || o.evidenceContractRef === null) continue;
    if (o.status !== 'ACTIVE' || isTerminalObligationStatus(o.status)) continue;
    results.push(await gate.evaluate(tx, obligationView(loaded, o), now));
  }
  return results;
}

function stepRevisions(after: LoadedRun, step: ExecStep): Record<string, number> {
  return {
    [`${RUNTIME_AGGREGATES.run}:${after.state.run.runId}`]: after.state.run.revisions.execution,
    [`${RUNTIME_AGGREGATES.step}:${step.stepId}`]: step.revision,
  };
}
