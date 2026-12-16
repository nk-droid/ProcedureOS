import { sha256Canonical } from '@procedureos/contracts';
import type {
  EvidenceAcceptance,
  EvidenceVerificationMethod,
  ExecutionFacts,
  ExecutionObligationView,
  Instant,
  PrefixedId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { EvidenceLookup } from '@procedureos/contracts/work';
import type { RuntimeQueryRepository, RuntimeStateRepository } from '../modules/runtime/index.js';
import type {
  EvidenceRepository,
  EvidenceRunReader,
  EvidenceRunView,
} from '../modules/evidence/index.js';
import type { QualificationEvidenceSource } from '../modules/qualification/index.js';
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

/** Who may act on a step as its assignee: S11's open assignments (IF-31), pools expanded. */
export type StepAssignees = {
  assigneesOf(
    tx: Tx,
    ctx: TrustedContext,
    step: { readonly stepId: PrefixedId<'stp'>; readonly runId: PrefixedId<'run'> },
  ): Promise<readonly string[]>;
};

/**
 * The evidence module's view of a run, built on S10's repositories (IF-28). The only place the
 * two modules meet; the evidence module imports no runtime internals (R-DEP-01). A step's
 * assignees come from S11 (`assignees`); without it nobody is an assignee.
 */
export function composeEvidenceRunReader(deps: {
  readonly state: RuntimeStateRepository;
  readonly reads: RuntimeQueryRepository;
  readonly assignees?: StepAssignees;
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
      const assignees =
        deps.assignees === undefined
          ? []
          : await deps.assignees.assigneesOf(tx, ctx, { stepId: step.stepId, runId: target.runId });
      return {
        ...meta,
        kind: 'STEP',
        stepId: step.stepId,
        nodeId: step.nodeId,
        assigneeAccountIds: [...assignees],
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

const submitterOf = (submittedBy: unknown): string | null => {
  const by = submittedBy as { accountId?: unknown } | null;
  return typeof by?.accountId === 'string' ? by.accountId : null;
};

/**
 * S12's side of S11's `EvidenceLookup` (IF-32): the refs an approval cites that exist on the run
 * at that version (and assessment, when named), with their latest assessment; and who submitted
 * the evidence on the covered obligations, for the SoD performer facts. Reads stay in the
 * caller's transaction, scoped to its tenant by RLS. Every run viewer may see run evidence in R1.
 */
export function evidenceLookup(repo: EvidenceRepository): EvidenceLookup {
  return {
    async resolveRefs(tx, req) {
      const ids = [...new Set(req.refs.map((r) => r.evidenceRecordId))];
      const records = new Map(
        (await repo.recordsOfRun(tx, null, req.runId, { ids })).map((r) => [r.id, r]),
      );
      const assessments = await repo.latestAssessments(tx, null, [...records.keys()]);
      const valid: Awaited<ReturnType<EvidenceLookup['resolveRefs']>>['valid'][number][] = [];
      const invalidIndexes: number[] = [];
      for (const [index, ref] of req.refs.entries()) {
        const record = records.get(ref.evidenceRecordId);
        const latest = assessments.get(ref.evidenceRecordId);
        if (
          record?.version_no !== ref.version ||
          (ref.assessmentId !== undefined && latest?.id !== ref.assessmentId)
        ) {
          invalidIndexes.push(index);
          continue;
        }
        valid.push({
          ...ref,
          contractRef: record.contract_ref,
          acceptance: (latest?.acceptance ?? 'PENDING') as EvidenceAcceptance,
          verificationMethod: (latest?.verification_method ??
            'SUBMITTED_UNVERIFIED') as EvidenceVerificationMethod,
        });
      }
      return { valid, invalidIndexes };
    },
    async listSubmitters(tx, req) {
      const records = await repo.recordsOfRun(tx, null, req.runId, {
        obligationIds: req.obligationIds,
      });
      return records.flatMap((r) => {
        const accountId = submitterOf(r.submitted_by);
        return accountId === null
          ? []
          : [{ obligationId: r.obligation_id as PrefixedId<'obl'>, accountId }];
      });
    },
  };
}

/**
 * S12's evidence bundle for a qualification decision (S13 `QualificationEvidenceSource`): the
 * latest accepted assessment of each evidence version on the run, hashed with the decision it
 * rests on, and the earliest expiry among them. `null` when nothing on the run is accepted.
 */
export function qualificationEvidenceBundle(repo: EvidenceRepository): QualificationEvidenceSource {
  return {
    async bundleOf(tx, req) {
      const records = await repo.recordsOfRun(tx, null, req.runId, {});
      const latest = await repo.latestAssessments(
        tx,
        null,
        records.map((r) => r.id),
      );
      const accepted = records.flatMap((record) => {
        const assessment = latest.get(record.id);
        return assessment?.acceptance === 'ACCEPTED' ? [{ record, assessment }] : [];
      });
      if (accepted.length === 0) return null;
      const entries = accepted
        .map(({ record, assessment }) => ({
          evidenceId: record.id,
          version: record.version_no,
          obligationId: record.obligation_id,
          assessmentId: assessment.id,
        }))
        .sort((a, b) => (a.assessmentId < b.assessmentId ? -1 : 1));
      const expiries = accepted.flatMap(({ record, assessment }) =>
        [assessment.freshness_valid_until, record.expires_at].flatMap((d) =>
          d === null ? [] : [d.getTime()],
        ),
      );
      return {
        bundleHash: sha256Canonical({
          schema: 'qualification-evidence-bundle@1',
          runId: req.runId,
          decisionId: req.decisionId,
          entries,
        }),
        assessmentIds: entries.map((e) => e.assessmentId),
        earliestExpiry:
          expiries.length === 0 ? null : (new Date(Math.min(...expiries)).toISOString() as Instant),
      };
    },
  };
}
