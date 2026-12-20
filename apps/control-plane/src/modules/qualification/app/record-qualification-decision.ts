import {
  DecisionBasisV1,
  DispositionInput,
  QUALIFICATION_RECORD_AGGREGATE,
  QualificationDecisionRecorded,
  RecordQualificationDecisionPayload,
  RecordQualificationDecisionResult,
  sha256Canonical,
  zId,
} from '@procedureos/contracts';
import type {
  ConditionHandoff,
  TrustedContext,
  ControlledActionClearance,
  DerivedRestriction,
  DispositionOutcome,
  FieldError,
  ProcedurePolicyRead,
  QualificationPolicyEngine,
  QualificationProcedurePolicy,
  RecordQualificationDecisionResult as Result,
  ScopeIdentity,
  ScopeResolutionStatus,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { decisionBasis, findingsBasis } from '../domain/decision-basis.js';
import { currentForUpdate, scopeVersionOf } from '../infra/record-repository.js';
import type {
  ExecutionQualificationScope,
  QualificationModuleDeps,
  RecordedApproval,
} from '../ports/index.js';
import { persistDecision } from './persist-decision.js';

/*
 * `recordQualificationDecision` (design §4.1/§5.6, T13-018/T13-019/T13-023): the control owner
 * records a scoped QUALIFIED or QUALIFIED_WITH_RESTRICTIONS decision on the decision step of a run.
 *
 * Order (S10-DR-064 precedence): the decider's independence (SOD_VIOLATION) is checked before S10's
 * clearance, which raises NOT_FOUND, STEP_NOT_ACTIONABLE, DECISION_SUPERSEDED, CONFLICT_STALE_REVISION,
 * CONTEXT_* and HOLD_ACTIVE; then the pure engine check orders the rest, ending with
 * OBLIGATION_UNSATISFIED and the keys of the missing obligations. Every fact is an input read in
 * this transaction (S10 obligations, S11 approvals, S12 evidence, the snapshot's scope, the pinned
 * IR); a Jira status is never one. A permitted decision is written with its restrictions, pinned to
 * its decision basis and labelled with its authority boundary, then S10 completes the step.
 *
 * The scope version is the server's (PRG-DEC-02): the run's pinned `qsc_` when it has one, else the
 * stored version of the snapshot's identity and hash, else a new one written with the record. A
 * client may name the version it holds; one that differs from the run's is stale.
 */

export const QUALIFICATION_DECISION_AUDIT_ACTION = 'qualification.decisionRecorded';

const zHash = z
  .string()
  .max(71)
  .regex(/^sha256:[0-9a-f]{64}$/);

/** The `COMMAND` row's payload: IDs and enum values; the rationale stays on the record. */
const DecisionCommandAudit = z.object({
  runId: RecordQualificationDecisionPayload.shape.runId,
  stepId: RecordQualificationDecisionPayload.shape.stepId,
  scopeVersionId: RecordQualificationDecisionPayload.shape.scopeVersionId,
  requestedDisposition: RecordQualificationDecisionPayload.shape.requestedDisposition,
  expectedDecisionRevision: RecordQualificationDecisionPayload.shape.expectedDecisionRevision,
  expectedObligationRevision: RecordQualificationDecisionPayload.shape.expectedObligationRevision,
});

/** The decision's `TRANSITION` row: the NFR-AUD-007 basis the record is pinned to. */
export const DecisionRecordedAudit = z.strictObject({
  recordId: zId('qlr'),
  disposition: z.enum(['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS']),
  decisionBasisHash: zHash,
  boundaryLabel: z.string().min(1).max(200),
  restrictionCount: z.int().min(0).max(32),
  supersededRecordId: zId('qlr').optional(),
  basis: DecisionBasisV1,
});

function registerPayloadOnce(payloads: AuditPayloadRegistry): void {
  const known = payloads
    .entries()
    .some(([key]) => key.startsWith(`${QUALIFICATION_DECISION_AUDIT_ACTION}@`));
  if (!known) payloads.register(QUALIFICATION_DECISION_AUDIT_ACTION, DecisionRecordedAudit);
}

const MAX_FIELD_ERRORS = 50;

/**
 * A refused check as the kernel rejects it: the first failing step's code; every missing
 * obligation key as `obligations.<key>`, then every reason, as field errors (codes only).
 */
export function rejectionOf(outcome: Extract<DispositionOutcome, { permitted: false }>) {
  const fieldErrors: FieldError[] = [
    ...outcome.missingObligationKeys.map((key) =>
      fieldError(['obligations', key], 'CUSTOM:OBLIGATION_UNSATISFIED'),
    ),
    ...outcome.reasons.map((reason, i) => fieldError(['reasons', i], `CUSTOM:${reason}`)),
  ];
  return new DomainRejection(outcome.code, {
    fieldErrors: fieldErrors.slice(0, MAX_FIELD_ERRORS),
    ...(outcome.reasons[0] === undefined ? {} : { reason: outcome.reasons[0] }),
  });
}

/** S13-DR-030: the decider gave none of the run's independent-review approvals. */
function deciderReviewed(
  policy: QualificationProcedurePolicy,
  approvals: readonly RecordedApproval[],
  decider: string,
): boolean {
  const independent = new Set(policy.independentReviewerRoleKeys);
  return approvals.some((a) => independent.has(a.roleKey) && a.approverAccountId === decider);
}

/**
 * Whether `accountId` could still be the run's decider (S13-DR-030), for the run view: the same
 * check the command makes first. A version whose policy cannot be read says nothing against them;
 * the command refuses for its own reason.
 */
export function deciderIndependence(
  deps: Pick<QualificationModuleDeps, 'approvals' | 'engine' | 'procedures'>,
) {
  return async (
    tx: Tx,
    run: { readonly runId: string; readonly procedureVersionId: string },
    accountId: string,
  ): Promise<boolean> => {
    const ir = await deps.procedures.canonicalIr(tx, run.procedureVersionId);
    if (ir === null || ir === undefined) return true;
    const read = deps.engine.readProcedure(ir, run.procedureVersionId);
    if (!read.ok) return true;
    const approvals = await deps.approvals.approvalsOf(tx, run.runId);
    return !deciderReviewed(read.policy, approvals, accountId);
  };
}

/** The resolution of the scope identity: complete dimensions or it needs review (S13-DR-002). */
function resolutionOf(
  engine: QualificationPolicyEngine,
  scope: ExecutionQualificationScope,
  identity: ScopeIdentity,
): ScopeResolutionStatus {
  if (scope.resolution !== 'RESOLVED') return scope.resolution;
  return engine.identityComplete(identity) ? 'RESOLVED' : 'UNRESOLVED';
}

/** The basis hash of S10's cleared gates, until the S12 bundle is wired. */
function runtimeGatesHash(clearance: ControlledActionClearance): string {
  return sha256Canonical({
    schema: 'qualification-runtime-gates@1',
    runId: clearance.runId,
    decisionId: clearance.decisionId,
    obligationRevision: clearance.obligationRevision,
    obligations: [...clearance.obligations]
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((o) => ({ obligationId: o.obligationId, key: o.key, status: o.status })),
  });
}

/** The hand-off S10 keeps on a `QUALIFICATION_CONDITION` obligation (S10-DR-049). */
function handoffOf(restriction: DerivedRestriction): {
  obligationId: NonNullable<DerivedRestriction['condition']>['obligationId'];
  handoff: ConditionHandoff;
} | null {
  const c = restriction.condition;
  if (c === null) return null;
  const linkedCaseRef =
    c.followUp.capaLinkId ??
    (c.followUp.jiraIssueId === undefined ? undefined : `jira-issue:${c.followUp.jiraIssueId}`);
  if (linkedCaseRef === undefined) return null;
  const owner = restriction.owner;
  return {
    obligationId: c.obligationId,
    handoff: {
      obligationKey: c.obligationKey,
      linkedCaseRef,
      ownerRef: owner.type === 'USER' ? `user:${owner.accountId}` : `job:${owner.jobKey}`,
      dueAt: c.dueAt,
      breachPolicyRef: c.breachPolicy,
    },
  };
}

/** Whether the canonical IR declares the `QUALIFICATION_DECISION` revalidation checkpoint. */
const IrCheckpoints = z
  .object({ checkpoints: z.array(z.object({ kind: z.string().max(64) }).loose()).max(64) })
  .loose();
function declaresDecisionCheckpoint(ir: unknown): boolean {
  const parsed = IrCheckpoints.safeParse(ir);
  return parsed.success && parsed.data.checkpoints.some((c) => c.kind === 'QUALIFICATION_DECISION');
}

export function recordQualificationDecisionCommand(
  deps: QualificationModuleDeps & { readonly payloads: AuditPayloadRegistry },
) {
  registerPayloadOnce(deps.payloads);
  const { engine, runs } = deps;

  const irCache = new WeakMap<Tx, Map<string, Promise<ProcedurePolicyRead & { ir?: unknown }>>>();
  /** The pinned IR and its policy, read once per transaction. */
  function procedureOf(tx: Tx, procedureVersionId: string) {
    const cache =
      irCache.get(tx) ?? new Map<string, Promise<ProcedurePolicyRead & { ir?: unknown }>>();
    irCache.set(tx, cache);
    let read = cache.get(procedureVersionId);
    if (read === undefined) {
      read = deps.procedures
        .canonicalIr(tx, procedureVersionId)
        .then((ir) =>
          ir === null || ir === undefined
            ? { ok: false as const, reasons: ['POLICY_MISSING' as const], paths: ['/'] }
            : { ...engine.readProcedure(ir, procedureVersionId), ir },
        );
      cache.set(procedureVersionId, read);
    }
    return read;
  }

  return defineCommand({
    name: 'recordQualificationDecision',
    payload: RecordQualificationDecisionPayload,
    result: RecordQualificationDecisionResult,
    permission: 'qualification.decide',
    auditPayload: DecisionCommandAudit,
    auditRefs: (payload) => ({
      executionId: payload.runId,
      subjects: [{ type: 'step', id: payload.stepId }],
    }),

    // `qualification.decide` is granted on the run the decision step belongs to.
    ...(runs === undefined
      ? {}
      : {
          async resource(tx: Tx, payload: RecordQualificationDecisionPayload, ctx: TrustedContext) {
            const { runId } = payload;
            const facts = await runs.authzFacts(tx, ctx, { kind: 'EXECUTION', runId });
            return facts === null
              ? null
              : { ref: { kind: 'EXECUTION' as const, id: runId }, facts };
          },
        }),

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const { trusted, tx, now } = ctx;
      const tenantId = trusted.tenantId;
      const principal = trusted.principal;
      if (principal.type !== 'USER') {
        throw new DomainRejection('FORBIDDEN', { reason: 'USER_PRINCIPAL_REQUIRED' });
      }
      const decider = principal.accountId;

      // 1. The decider's independence, ahead of the runtime's actionability (S10-DR-064).
      const approvals = await deps.approvals.approvalsOf(tx, payload.runId);
      const pinned = await deps.decisions.pinnedVersion(tx, payload.runId);
      if (pinned !== null) {
        const early = await procedureOf(tx, pinned);
        if (early.ok && deciderReviewed(early.policy, approvals, decider)) {
          throw new DomainRejection('SOD_VIOLATION', {
            fieldErrors: [fieldError(['reasons', 0], 'CUSTOM:DECIDER_NOT_INDEPENDENT')],
            reason: 'DECIDER_NOT_INDEPENDENT',
          });
        }
        // The `qualification_decision` checkpoint, when the procedure declares it: the context is
        // resolved again now, as the decider, and the clearance below reads that checkpoint
        // (as `decideApproval` runs `CONTROLLED_APPROVAL`). It commits in its own transaction.
        if (declaresDecisionCheckpoint(early.ir)) {
          await deps.runtime.control.runCheckpoint(trusted, {
            runId: payload.runId,
            kind: 'QUALIFICATION_DECISION',
            stepId: payload.stepId,
            causationId: trusted.correlationId,
          });
        }
      }

      // 2. S10's clearance of the decision step: its errors propagate unchanged.
      const clearance = await deps.runtime.control.assertControlledAction(tx, trusted, {
        runId: payload.runId,
        stepId: payload.stepId,
        action: 'QUALIFICATION_DECISION',
        expected: {
          decisionRevision: payload.expectedDecisionRevision,
          obligationRevision: payload.expectedObligationRevision,
          ...(payload.scopeVersionId === undefined
            ? {}
            : { scopeVersionId: payload.scopeVersionId }),
        },
      });

      // 3. The facts the check runs on.
      const decision = await deps.decisions.decision(tx, clearance.decisionId);
      if (decision === null) {
        throw new DomainRejection('NOT_FOUND', { reason: 'DECISION_NOT_FOUND' });
      }
      const procedure = await procedureOf(tx, decision.procedureVersionId);
      if (!procedure.ok) {
        throw new DomainRejection('DISPOSITION_NOT_PERMITTED', {
          fieldErrors: procedure.reasons.map((r, i) => fieldError(['reasons', i], `CUSTOM:${r}`)),
          reason: procedure.reasons[0] ?? 'POLICY_UNSUPPORTED',
        });
      }
      const policy = procedure.policy;
      const view = engine.decisionView(procedure.ir, {
        matchedRuleIds: decision.matchedRuleIds,
        route: clearance.route,
      });
      const scope = await deps.scopes.scopeOf(tx, {
        runId: payload.runId,
        snapshotId: decision.snapshotId,
      });
      const identity =
        scope === null
          ? null
          : engine.scopeIdentity(tenantId, scope.dimensions, view?.subjectKind ?? null);
      const scopeVersionId =
        scope?.scopeVersionId ??
        (scope === null || identity === null
          ? null
          : await scopeVersionOf(tx, tenantId, {
              identityKey: identity.identityKey,
              scopeHash: scope.scopeHash,
              dataOrigin: decision.dataOrigin,
            })) ??
        ctx.ids.nextAt('qsc', now);
      const prerequisites = await deps.prerequisites.prerequisites(tx, {
        runId: payload.runId,
        stepId: payload.stepId,
        decisionId: clearance.decisionId,
        decisionRevision: clearance.decisionRevision,
        obligationRevision: clearance.obligationRevision,
      });
      const evidence =
        deps.evidence === undefined
          ? null
          : await deps.evidence.bundleOf(tx, {
              runId: payload.runId,
              decisionId: clearance.decisionId,
            });
      const ownerId = payload.restrictionInputs?.namedQualityOwnerAccountId;
      const ownerRole = policy.namedQualityOwnerRole;
      let ownerHoldsRole = false;
      if (ownerId !== undefined && ownerRole !== null) {
        try {
          ownerHoldsRole = await deps.roles.hasRoleMapping(
            trusted,
            ownerId,
            ownerRole.mappingKey,
            now,
            tx,
          );
        } catch {
          throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'ROLE_LOOKUP_FAILED' });
        }
      }
      // R1 runs are LIVE or SYNTHETIC; sandbox decisions arrive with sandbox runs (S13-DR-052).
      const sandbox = false;
      const current =
        identity === null
          ? null
          : await currentForUpdate(tx, tenantId, {
              identityKey: identity.identityKey,
              mode: policy.authority.mode,
              sandbox,
            });

      const parsed = DispositionInput.safeParse({
        schema: 'qualification-disposition-input@1',
        policy,
        requestedDisposition: payload.requestedDisposition,
        requestedValidUntil: payload.requestedValidUntil ?? null,
        expectedDecisionRevision: payload.expectedDecisionRevision,
        expectedObligationRevision: payload.expectedObligationRevision,
        expectedScopeVersionId: payload.scopeVersionId ?? scopeVersionId,
        decision: {
          runId: payload.runId,
          decisionId: clearance.decisionId,
          decisionRevision: clearance.decisionRevision,
          obligationRevision: clearance.obligationRevision,
          route: clearance.route,
          // Read from the pinned IR; a route its matched rules do not produce permits nothing.
          permittedDispositions: view?.permittedDispositions ?? [],
          matchedRuleIds: decision.matchedRuleIds,
        },
        contextState: scope?.contextState ?? 'INCOMPLETE',
        scope:
          scope === null || identity === null
            ? null
            : {
                scopeVersionId,
                scopeHash: scope.scopeHash,
                identityKey: identity.identityKey,
                status: resolutionOf(engine, scope, identity),
                review: 'AUTO_RESOLVED',
              },
        activeHoldIds: [],
        prerequisites: {
          satisfied: prerequisites.satisfied,
          missingObligationKeys: prerequisites.missingObligationKeys,
        },
        obligations: clearance.obligations.map((o) => ({
          obligationId: o.obligationId,
          key: o.key,
          lifecycle: o.lifecycle,
          status: o.status,
        })),
        approvals: approvals.map((a) => ({
          approvalId: a.approvalId,
          roleKey: a.roleKey,
          approverAccountId: a.approverAccountId,
          decidedAt: a.decidedAt,
        })),
        namedQualityOwner:
          ownerId === undefined ? null : { accountId: ownerId, holdsRole: ownerHoldsRole },
        restrictionInputs: {
          receivingInspectionPlanRef: payload.restrictionInputs?.receivingInspectionPlanRef ?? null,
        },
        conditionFollowUps: (payload.conditionFollowUps ?? []).map((f) => ({
          obligationKey: f.obligationKey,
          capaLinkId: f.capaLinkId ?? null,
          jiraIssueId: f.jiraIssueId ?? null,
          dueAt: f.dueAt ?? null,
        })),
        findingKeys: scope?.findingKeys ?? [],
        evidenceExpiry: evidence?.earliestExpiry ?? null,
        supersedesRecordId: payload.supersedesRecordId ?? null,
        current,
        decider: { accountId: decider },
        sandbox,
        at: now,
      });
      if (!parsed.success) {
        throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'DECISION_FACTS_INVALID' });
      }
      const input = parsed.data;

      // 4. The ordered check (design §5.6); its first failing step answers.
      const outcome = engine.checkDisposition(input);
      if (!outcome.permitted) throw rejectionOf(outcome);
      const derived = outcome.derived;
      if (input.scope === null || identity === null || scope === null) {
        throw new DomainRejection('SCOPE_AMBIGUOUS', { reason: 'SCOPE_MISSING' });
      }

      // 5. The record, pinned to its basis and labelled with its authority boundary (T13-023).
      const recordId = ctx.ids.nextAt('qlr', now);
      const restrictionIds = derived.restrictions.map(() => ctx.ids.nextAt('qrs', now));
      const authority = policy.authority;
      const externalStatus = authority.mode === 'EXTERNAL_SYSTEM' ? 'PENDING' : 'NOT_APPLICABLE';
      const deciderRef = { type: 'USER' as const, accountId: decider };
      const { basis, hash } = decisionBasis({
        scope: {
          scopeVersionId: input.scope.scopeVersionId,
          scopeHash: input.scope.scopeHash,
          resolution: 'RESOLVED',
        },
        decision: {
          decisionId: clearance.decisionId,
          decisionRevision: clearance.decisionRevision,
          obligationRevision: clearance.obligationRevision,
          route: clearance.route,
          matchedRuleIds: [...decision.matchedRuleIds],
          contextSnapshotId: decision.snapshotId,
          evaluationTime: decision.evaluationTime,
          checkpoint: 'qualification_decision',
          checkpointId: clearance.checkpointId,
        },
        evidence:
          evidence === null
            ? {
                bundleHash: runtimeGatesHash(clearance),
                assessmentIds: [],
                source: 'RUNTIME_GATES',
              }
            : {
                bundleHash: evidence.bundleHash,
                assessmentIds: [...evidence.assessmentIds],
                source: 'EVIDENCE_BUNDLE',
              },
        approvals: input.approvals.map((a) => ({
          approvalId: a.approvalId,
          roleKey: a.roleKey,
          decidedAt: a.decidedAt,
        })),
        findings: findingsBasis(input.findingKeys),
        holds: {
          evaluatedAt: clearance.checkedAt,
          actionKind: 'QUALIFICATION_DECISION',
          activeHoldIds: [],
          result: 'CLEAR',
        },
        authority: {
          mode: authority.mode,
          actionRef: authority.actionRef,
          externalStatus,
          boundaryLabel: authority.boundaryLabel,
        },
        policy: {
          procedureVersionId: policy.procedureVersionId,
          restrictionPolicyRef: policy.restrictionPolicyRef,
        },
        action: { kind: 'DECIDE', at: now, principal: deciderRef },
      });
      await persistDecision(tx, {
        tenantId,
        scope: {
          id: input.scope.scopeVersionId,
          identity,
          scopeHash: input.scope.scopeHash,
          resolution: {
            source: 'CONTEXT_SNAPSHOT',
            snapshotId: decision.snapshotId,
            dimensions: scope.dimensions.map((d) => d.canonicalKind).sort(),
          },
          sourceSnapshotId: decision.snapshotId,
          runId: payload.runId,
          createdBy: deciderRef,
          dataOrigin: decision.dataOrigin,
          namespace: null,
        },
        record: {
          id: recordId,
          scopeId: input.scope.scopeVersionId,
          scopeHash: input.scope.scopeHash,
          identityKey: identity.identityKey,
          procedureVersionId: policy.procedureVersionId,
          runId: payload.runId,
          decisionId: clearance.decisionId,
          decisionRevision: clearance.decisionRevision,
          obligationRevision: clearance.obligationRevision,
          stepId: payload.stepId,
          route: clearance.route,
          disposition: derived.disposition,
          reason: payload.rationale,
          issuedAt: now,
          effectiveFrom: derived.effectiveFrom,
          validUntil: derived.validUntil,
          supersedesRecordId: derived.supersede?.recordId ?? null,
          restrictionPolicyRef: policy.restrictionPolicyRef,
          authority,
          externalStatus,
          evidenceBundleHash: basis.evidence.bundleHash,
          evidenceAssessmentIds: basis.evidence.assessmentIds,
          approvalIds: input.approvals.map((a) => a.approvalId),
          findingRefs: basis.findings,
          decisionBasis: basis,
          decisionBasisHash: hash,
          dispositionInput: input,
          decidedBy: deciderRef,
          sandbox,
          dataOrigin: decision.dataOrigin,
          namespace: null,
        },
        derived,
        restrictionIds,
        at: now,
      });

      // 6. S10 completes the decision step (it asks QualificationGateway in this transaction),
      // then keeps each ongoing condition on its obligation.
      await deps.runtime.control.completeControlledStep(tx, trusted, {
        clearance,
        stepId: payload.stepId,
        outcome: {
          kind: 'QUALIFICATION_DECISION',
          qualificationRecordId: recordId,
          disposition: derived.disposition,
          scope: { scopeVersionId: input.scope.scopeVersionId, scopeHash: input.scope.scopeHash },
        },
      });
      for (const restriction of derived.restrictions) {
        const handoff = handoffOf(restriction);
        if (handoff === null) continue;
        await deps.runtime.conditions.recordConditionHandoff(tx, {
          obligationId: handoff.obligationId,
          handoff: handoff.handoff,
        });
      }

      // 7. Audit, event and result.
      const superseded = derived.supersede;
      const refs = {
        executionId: payload.runId,
        procedureVersionId: policy.procedureVersionId,
      };
      ctx.audit({
        kind: 'TRANSITION',
        action: QUALIFICATION_DECISION_AUDIT_ACTION,
        aggregate: { type: QUALIFICATION_RECORD_AGGREGATE, id: recordId, revision: 1 },
        before: null,
        after: { state: derived.disposition, revision: 1, hash },
        refs,
        payload: {
          recordId,
          disposition: derived.disposition,
          decisionBasisHash: hash,
          boundaryLabel: authority.boundaryLabel,
          restrictionCount: derived.restrictions.length,
          ...(superseded === null ? {} : { supersededRecordId: superseded.recordId }),
          basis,
        },
      });
      const revisions: Record<string, number> = {
        [`${QUALIFICATION_RECORD_AGGREGATE}:${recordId}`]: 1,
      };
      if (superseded !== null && current !== null) {
        // Ended, then linked to its successor: two revisions.
        const revision = superseded.expectedRevision + 2;
        revisions[`${QUALIFICATION_RECORD_AGGREGATE}:${superseded.recordId}`] = revision;
        ctx.transition({
          aggregate: { type: QUALIFICATION_RECORD_AGGREGATE, id: superseded.recordId },
          before: { state: current.disposition, revision: superseded.expectedRevision },
          after: { state: 'SUPERSEDED', revision },
          action: 'qualification.recordSuperseded',
          refs,
        });
      }
      ctx.emit({
        eventType: QualificationDecisionRecorded.type,
        schemaVersion: QualificationDecisionRecorded.schemaVersion,
        aggregate: { type: QUALIFICATION_RECORD_AGGREGATE, id: recordId, revision: 1 },
        data: {
          qualificationRecordId: recordId,
          runId: payload.runId,
          scopeVersionId: input.scope.scopeVersionId,
          disposition: derived.disposition,
          validFrom: derived.effectiveFrom,
          validUntil: derived.validUntil,
          authorityMode: authority.mode,
          ...(superseded === null ? {} : { supersededRecordId: superseded.recordId }),
        },
        dataOrigin: decision.dataOrigin,
      });

      return {
        result: {
          recordId,
          disposition: derived.disposition,
          effectiveFrom: derived.effectiveFrom,
          validUntil: derived.validUntil,
          restrictions: derived.restrictions.flatMap((r, i) => {
            const id = restrictionIds[i];
            if (id === undefined) return [];
            const condition = r.condition;
            return [
              {
                id,
                kind: r.kind,
                isCondition: condition !== null,
                owner: r.owner,
                validUntil: r.validUntil,
                ...(condition === null
                  ? {}
                  : { dueAt: condition.dueAt, conditionObligationId: condition.obligationId }),
              },
            ];
          }),
          authorityMode: authority.mode,
          externalStatus,
          boundaryLabel: authority.boundaryLabel,
          decisionBasisHash: hash,
          ...(superseded === null ? {} : { supersededRecordId: superseded.recordId }),
        },
        revisions,
      };
    },
  });
}
