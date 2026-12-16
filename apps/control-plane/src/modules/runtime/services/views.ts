import type {
  ExecutionObligationView,
  HumanStepNodeType,
  HumanStepView,
  RuntimeLabelRef,
} from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import type { ExecObligation, ExecStep } from '@procedureos/runtime-core';
import type { LoadedRun } from '../repo/state-repository.js';
import type { PinnedIr } from './ir-cache.js';

/*
 * What S10 hands its ports (IF-31, IF-32): a human step and an obligation as S11 and S12 see them,
 * built from the locked run and the pinned IR. IDs and label keys only; no restricted titles.
 */

const HUMAN: readonly string[] = ['human_task', 'approval', 'evidence_collection'];

const labelOf = (value: unknown, fallback: string): RuntimeLabelRef =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { key?: unknown }).key === 'string'
    ? { key: (value as { key: string }).key }
    : { key: fallback };

export function findStep(loaded: LoadedRun, stepId: string): ExecStep | undefined {
  return loaded.state.steps.find((s) => s.stepId === stepId);
}

export function humanStepView(loaded: LoadedRun, pinned: PinnedIr, step: ExecStep): HumanStepView {
  if (!HUMAN.includes(step.nodeType)) {
    throw new KernelInvariantError('runtime.step_not_human', `step ${step.stepId} is not human`);
  }
  const { header, state } = loaded;
  const { run } = state;
  const raw = pinned.rawNodes.get(step.nodeId) ?? { id: step.nodeId };
  const node = pinned.ir.nodes.find((n) => n.id === step.nodeId);
  const config = (raw['config'] ?? null) as Record<string, unknown> | null;
  const performers = state.steps.filter(
    (s) => s.state === 'COMPLETED' && s.completedBy?.accountId !== undefined,
  );
  return {
    tenantId: header.tenantId,
    runId: run.runId,
    stepId: step.stepId,
    stepRevision: step.revision,
    nodeId: step.nodeId,
    nodeType: step.nodeType as HumanStepNodeType,
    attempt: step.attempt,
    iteration: step.iteration,
    state: step.state,
    activationKind: step.activationKind,
    procedure: {
      procedureId: run.procedureId,
      procedureKey: run.procedureKey,
      versionId: run.procedureVersionId,
      versionLabel: run.versionLabel,
      displayName: pinned.displayName,
    },
    run: {
      state: run.state,
      initiatedBy: header.initiatedBy,
      ...(header.requesterAccountId === null
        ? {}
        : { requesterAccountId: header.requesterAccountId }),
      dataOrigin: run.dataOrigin,
      ...(header.namespace === null ? {} : { namespace: header.namespace }),
      executionRevision: run.revisions.execution,
      decisionRevision: run.revisions.decision,
      obligationRevision: run.revisions.obligation,
      ...(run.currentDecisionId === null ? {} : { currentDecisionId: run.currentDecisionId }),
    },
    node: {
      title: labelOf(raw['name'], `nodes.${step.nodeId}.name`),
      assignment: raw['assignment'] ?? null,
      ...(step.nodeType === 'approval' ? { approval: config } : {}),
      completion: config?.['completion'] ?? null,
      outputs: [],
      ...(node?.controlledAction === null || node === undefined
        ? {}
        : { controlledAction: node.controlledAction }),
    },
    obligations: state.obligations
      .filter((o) => o.nodeId === step.nodeId)
      .map((o) => ({
        obligationId: o.obligationId,
        key: o.key,
        status: o.status,
        lifecycle: o.lifecycle,
        ...(o.evidenceContractRef === null ? {} : { evidenceContractRef: o.evidenceContractRef }),
        ...(o.approvalRoleKey === null ? {} : { approvalRoleKey: o.approvalRoleKey }),
        compatibleSinceDecisionRevision: o.activatedObligationRevision,
      })),
    performerFacts: performers.map((s) => ({
      nodeId: s.nodeId,
      stepId: s.stepId,
      accountId: s.completedBy?.accountId ?? '',
      obligationKeys: state.obligations.filter((o) => o.nodeId === s.nodeId).map((o) => o.key),
    })),
    visibleVariables: {},
  };
}

export function obligationView(loaded: LoadedRun, o: ExecObligation): ExecutionObligationView {
  const { header, state } = loaded;
  const { run } = state;
  return {
    obligationId: o.obligationId,
    runId: run.runId,
    obligationKey: o.key,
    instanceSeq: o.instanceSeq,
    lifecycle: o.lifecycle,
    status: o.status,
    ...(o.evidenceContractRef === null ? {} : { evidenceContractRef: o.evidenceContractRef }),
    ...(o.approvalRoleKey === null ? {} : { approvalRoleKey: o.approvalRoleKey }),
    ...(o.nodeId === null ? {} : { nodeId: o.nodeId }),
    stepIds: state.steps.filter((s) => s.nodeId === o.nodeId).map((s) => s.stepId),
    decisionId: o.currentDecisionId,
    decisionRevision: run.revisions.decision,
    obligationRevision: run.revisions.obligation,
    supportingFactsHash: o.activatingFacts.valuesHash,
    procedureVersionId: run.procedureVersionId,
    ...(header.qualificationScopeVersionId === null || header.scopeHash === null
      ? {}
      : {
          scope: {
            scopeVersionId: header.qualificationScopeVersionId,
            scopeHash: header.scopeHash,
          },
        }),
    dataOrigin: run.dataOrigin,
  };
}
