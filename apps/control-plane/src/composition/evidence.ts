import type { ExecutionFacts, ExecutionObligationView, PrefixedId } from '@procedureos/contracts';
import type { RuntimeQueryRepository, RuntimeStateRepository } from '../modules/runtime/index.js';
import type { EvidenceRunReader, EvidenceRunView } from '../modules/evidence/index.js';
import type { ExecObligation } from '@procedureos/runtime-core';

type LoadedRun = NonNullable<Awaited<ReturnType<RuntimeStateRepository['findState']>>>;

const isOpen = (o: ExecObligation): boolean =>
  (o.status === 'ACTIVE' || o.status === 'REQUIRES_REVIEW') &&
  o.activationState === 'ACTIVATED_BY_CURRENT_DECISION' &&
  o.evidenceContractRef !== null;

/** The scope dimensions a run has resolved: its non-restricted string variables, by key. */
function scopeDimensions(loaded: LoadedRun): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, variable] of Object.entries(loaded.state.variables)) {
    const v = variable.value;
    if (
      variable.sensitivity !== 'RESTRICTED' &&
      v !== null &&
      (v.t === 'string' || v.t === 'enum')
    ) {
      out[key] = v.v;
    }
  }
  return out;
}

function executionFacts(loaded: LoadedRun): ExecutionFacts {
  const { header, state } = loaded;
  const initiator =
    'accountId' in header.initiatedBy && header.initiatedBy.accountId !== undefined
      ? header.initiatedBy.accountId
      : '';
  const requester = header.requesterAccountId ?? initiator;
  return {
    runId: state.run.runId,
    procedureId: state.run.procedureId,
    versionId: state.run.procedureVersionId,
    requesterAccountId: requester,
    initiatorAccountId: initiator,
    ownerAccountIds: [],
    participantAccountIds: [...new Set([requester, initiator].filter((id) => id !== ''))],
    procedureOwnerAccountIds: [],
    policies: {},
  };
}

function view(loaded: LoadedRun, obligation: ExecObligation): EvidenceRunView {
  const { run } = loaded.state;
  const stepIds = loaded.state.steps
    .filter((s) => obligation.nodeId !== null && s.nodeId === obligation.nodeId)
    .map((s) => s.stepId);
  const obligationView: ExecutionObligationView = {
    obligationId: obligation.obligationId,
    runId: run.runId,
    obligationKey: obligation.key,
    instanceSeq: obligation.instanceSeq,
    lifecycle: obligation.lifecycle,
    status: obligation.status,
    ...(obligation.evidenceContractRef === null
      ? {}
      : { evidenceContractRef: obligation.evidenceContractRef }),
    ...(obligation.approvalRoleKey === null ? {} : { approvalRoleKey: obligation.approvalRoleKey }),
    ...(obligation.nodeId === null ? {} : { nodeId: obligation.nodeId }),
    stepIds,
    decisionId: obligation.currentDecisionId,
    decisionRevision: run.revisions.decision,
    obligationRevision: run.revisions.obligation,
    supportingFactsHash: obligation.activatingFacts.valuesHash,
    procedureVersionId: run.procedureVersionId,
    ...(loaded.header.qualificationScopeVersionId === null || loaded.header.scopeHash === null
      ? {}
      : {
          scope: {
            scopeVersionId: loaded.header.qualificationScopeVersionId,
            scopeHash: loaded.header.scopeHash,
          },
        }),
    dataOrigin: run.dataOrigin,
  };
  return {
    runId: run.runId,
    procedureId: run.procedureId,
    procedureVersionId: run.procedureVersionId,
    state: run.state,
    dataOrigin: run.dataOrigin,
    namespace: loaded.header.namespace,
    decisionRevision: run.revisions.decision,
    obligationRevision: run.revisions.obligation,
    requesterAccountId: loaded.header.requesterAccountId,
    scopeDimensions: scopeDimensions(loaded),
    obligation: obligationView,
  };
}

/**
 * The evidence module's view of a run, built on S10's repositories (IF-28). The only place the
 * two modules meet; the evidence module imports no runtime internals (R-DEP-01).
 */
export function composeEvidenceRunReader(deps: {
  readonly state: RuntimeStateRepository;
  readonly reads: RuntimeQueryRepository;
}): EvidenceRunReader {
  return {
    async authzFacts(tx, ctx, target) {
      if (!(await deps.reads.runExists(tx, ctx.tenantId, target.runId))) return null;
      const loaded = await deps.state.findState(tx, target.runId);
      if (loaded === null) return null;
      const execution = executionFacts(loaded);
      const meta = { loadedAt: ctx.receivedAt, loadedBy: 'evidence' };
      if (target.kind === 'EXECUTION') return { ...meta, kind: 'EXECUTION', execution };
      const step = loaded.state.steps.find((s) => s.stepId === target.stepId);
      if (step === undefined) return null;
      const performer = step.completedBy;
      return {
        ...meta,
        kind: 'STEP',
        stepId: step.stepId,
        nodeId: step.nodeId,
        // Assignment resolution is S10/S11's; until their STEP loader lands nobody is an assignee.
        assigneeAccountIds: [],
        performerAccountIds:
          performer !== null && 'accountId' in performer && performer.accountId !== undefined
            ? [performer.accountId]
            : [],
        execution,
      };
    },
    async listObligations(tx, _tenantId, runId) {
      const loaded = await deps.state.findState(tx, runId);
      if (loaded === null) return null;
      const { revisions } = loaded.state.run;
      return {
        executionRevision: revisions.execution,
        decisionRevision: revisions.decision,
        obligationRevision: revisions.obligation,
        open: loaded.state.obligations.filter(isOpen).map((o) => view(loaded, o)),
        resolved: loaded.state.obligations
          .filter((o) => !isOpen(o) && o.activationState === 'ACTIVATED_BY_CURRENT_DECISION')
          .map((o) => ({ obligationId: o.obligationId, obligationKey: o.key, status: o.status })),
      };
    },
    async getObligation(tx, _tenantId, runId, obligationId: PrefixedId<'obl'>) {
      const loaded = await deps.state.findState(tx, runId);
      const obligation = loaded?.state.obligations.find((o) => o.obligationId === obligationId);
      return loaded === null || obligation === undefined ? null : view(loaded, obligation);
    },
  };
}
