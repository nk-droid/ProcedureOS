import type {
  AuthzDecision,
  ControlledActionClearance,
  HumanStepView,
  PrefixedId,
  ResourceRef,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import {
  ApprovalDecided,
  DecideApprovalPayload,
  DecideApprovalResult,
  WORK_AGGREGATES,
  WORK_COMMANDS,
} from '@procedureos/contracts/work';
import type {
  ApprovalPolicy,
  DecideApprovalResult as Result,
  EvidenceRef,
} from '@procedureos/contracts/work';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerContext, HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { denialRejection, shapeDenialFor } from '../../../iam/index.js';
import { aggregate, compatOf, pendingSlots } from '../../domain/approval-aggregate.js';
import type { AggregateRecord } from '../../domain/approval-aggregate.js';
import { adaptApprovalPolicy, approvalConfigOf } from '../../domain/approval-policy.js';
import {
  controlledApprovalCheckpoint,
  notActionable,
  outcomeErrors,
} from '../../domain/decision-rules.js';
import type { HumanIrContext } from '../../domain/ir-types.js';
import { HumanPolicyError } from '../../domain/policy-error.js';
import { buildApprovalFacts, coveredObligationIds } from '../../domain/sod-facts.js';
import type { ApprovalFacts, EvidenceSubmitter } from '../../domain/sod-facts.js';
import { userAccountOf } from '../../gateway/actor.js';
import type { WorkRepos } from '../../gateway/repos.js';
import type { ApprovalRuntime, DecideApprovalDeps } from '../../ports/index.js';
import { DuplicateApprovalDecision } from '../../repo/approval-records.repo.js';

const PERMISSION = WORK_COMMANDS.decideApproval.permission;

/** The audited payload: never the comment (S11-DR-022, S11-DR-066). */
const DecideApprovalAudit = z.object({
  stepId: DecideApprovalPayload.shape.stepId,
  outcome: DecideApprovalPayload.shape.outcome,
  expected: DecideApprovalPayload.shape.expected,
});

export type LoadedApproval = {
  readonly view: HumanStepView;
  readonly ir: HumanIrContext;
  readonly policy: ApprovalPolicy;
};

const unavailable = (reason: string) => new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason });

function runtimeOf(deps: DecideApprovalDeps): ApprovalRuntime {
  if (deps.runtime === undefined) throw unavailable('RUNTIME_NOT_WIRED');
  return deps.runtime;
}

const notActionableRejection = (reason: string) =>
  new DomainRejection('STEP_NOT_ACTIONABLE', {
    fieldErrors: [fieldError(['payload', 'stepId'], `CUSTOM:${reason}`)],
    reason,
  });

/** The step's view, IR slice and approval policy; a non-approval step is not actionable. */
export async function loadApproval(
  deps: DecideApprovalDeps,
  tx: Tx,
  ctx: TrustedContext,
  stepId: PrefixedId<'stp'>,
): Promise<LoadedApproval> {
  const view = await runtimeOf(deps).getStepView(tx, ctx, stepId);
  if (view.nodeType !== 'approval') throw notActionableRejection('NOT_AN_APPROVAL');
  if (deps.ir === undefined) throw unavailable('IR_SOURCE_NOT_WIRED');
  const ir = await deps.ir.load(tx, view);
  try {
    const config = approvalConfigOf(view.node.approval, ir.node);
    return { view, ir, policy: adaptApprovalPolicy(view.nodeId, config, ir) };
  } catch (error) {
    if (error instanceof HumanPolicyError) throw unavailable(`HUMAN_POLICY_${error.reason}`);
    throw error;
  }
}

/** Submitters of evidence for the covered obligations (S11-DR-036); fails closed without S12. */
async function submittersOf(
  deps: DecideApprovalDeps,
  tx: Tx,
  { view, policy }: LoadedApproval,
): Promise<readonly EvidenceSubmitter[]> {
  const obligationIds = coveredObligationIds(view, policy);
  if (obligationIds.length === 0) return [];
  if (deps.evidence === undefined) throw unavailable('EVIDENCE_LOOKUP_NOT_WIRED');
  return deps.evidence.listSubmitters(tx, { runId: view.runId, obligationIds });
}

/** Counted approvers of the run's other approval nodes, for `DISTINCT_APPROVERS` sets. */
function approversByNode(
  records: readonly { nodeId: string; stepId: string; outcome?: string; actorAccountId: string }[],
  stepId: string,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const r of records) {
    if (r.stepId === stepId || r.outcome !== 'APPROVE') continue;
    out[r.nodeId] = [...new Set([...(out[r.nodeId] ?? []), r.actorAccountId])].sort();
  }
  return out;
}

/** S03 `APPROVAL` facts for the actor, from what is committed now. */
export async function decisionFacts(
  deps: DecideApprovalDeps,
  repos: Pick<WorkRepos, 'approvals'>,
  tx: Tx,
  loaded: LoadedApproval,
  actor: string,
  now: HandlerContext['now'],
  obligations?: ControlledActionClearance['obligations'],
): Promise<ApprovalFacts & { readonly records: readonly AggregateRecord[] }> {
  const { view, policy } = loaded;
  const [slot] = policy.slots;
  if (slot === undefined) throw unavailable('HUMAN_POLICY_NO_SLOTS');
  const runRecords = await repos.approvals.forRun(tx, view.tenantId, view.runId);
  const records = runRecords.filter((r) => r.stepId === view.stepId);
  // A participant who may not decide is refused, not hidden (S03-DR-050, S03-AC-023).
  const run = await deps.runs?.executionFacts(tx, view.tenantId, view.runId);
  const facts = buildApprovalFacts({
    step: view,
    policy,
    slot,
    actorAccountId: actor,
    records,
    submitters: await submittersOf(deps, tx, loaded),
    approversOfRelatedNodes: approversByNode(runRecords, view.stepId),
    ...(obligations === undefined ? {} : { obligations }),
    ...(run === null || run === undefined
      ? {}
      : { participantAccountIds: run.participantAccountIds }),
    now,
  });
  return { ...facts, records };
}

/** The client's revisions, passed unchanged to S10 (S11-DR-044). */
const expectedOf = ({ executionRevision, ...rest }: DecideApprovalPayload['expected']) => ({
  ...rest,
  ...(executionRevision === undefined ? {} : { executionRevision }),
});

const resourceOf = (stepId: string): ResourceRef => ({ kind: 'APPROVAL', id: stepId });

function assertOutcome(policy: ApprovalPolicy, payload: DecideApprovalPayload): void {
  const errors = outcomeErrors(policy, payload);
  if (errors.length === 0) return;
  throw new DomainRejection('VALIDATION_FAILED', {
    fieldErrors: errors.map((e) => fieldError(['payload', e.field], `CUSTOM:${e.code}`)),
    reason: errors.map((e) => e.code).join(','),
  });
}

/** Evidence refs must exist in the run and be visible to the approver (S11-DR-027). */
async function validRefs(
  deps: DecideApprovalDeps,
  tx: Tx,
  view: HumanStepView,
  actor: string,
  refs: readonly EvidenceRef[],
): Promise<EvidenceRef[]> {
  if (refs.length === 0) return [];
  if (deps.evidence === undefined) throw unavailable('EVIDENCE_LOOKUP_NOT_WIRED');
  const resolved = await deps.evidence.resolveRefs(tx, {
    runId: view.runId,
    viewer: { type: 'USER', accountId: actor },
    refs,
  });
  if (resolved.invalidIndexes.length > 0) {
    throw new DomainRejection('VALIDATION_FAILED', {
      fieldErrors: [...resolved.invalidIndexes]
        .sort((a, b) => a - b)
        .map((i) => fieldError(['payload', 'evidenceRefs', i], 'CUSTOM:EVIDENCE_REF_INVALID')),
      reason: 'EVIDENCE_REF_INVALID',
    });
  }
  return resolved.valid.map((r) => ({
    evidenceRecordId: r.evidenceRecordId,
    version: r.version,
    ...(r.assessmentId === undefined ? {} : { assessmentId: r.assessmentId }),
  }));
}

/** The decision-time `approval.decide` check, with S03's safe denial on refusal. */
async function authorizeDecision(
  deps: DecideApprovalDeps,
  ctx: HandlerContext,
  stepId: string,
  facts: ApprovalFacts['facts'],
): Promise<AuthzDecision> {
  const resource = resourceOf(stepId);
  const scope = { tx: ctx.tx, controlled: true };
  const decision = await deps.iam.authorize(ctx.trusted, PERMISSION, resource, facts, scope);
  if (decision.allowed) return decision;
  const denial = await shapeDenialFor(
    deps.iam,
    ctx.trusted,
    { decision, permission: PERMISSION, resource, facts },
    scope,
  );
  throw denialRejection(denial, decision);
}

/**
 * S10's controlled-action assertion, which locks the run. `STEP_NOT_ACTIONABLE` outranks S10's
 * rejections (S11-DR-025): when S10 refuses, the step is re-read (a concurrent decision that held
 * the lock has committed by now) and a decided actor or resolved node is reported as such.
 */
async function clearanceFor(
  deps: DecideApprovalDeps,
  repos: Pick<WorkRepos, 'approvals'>,
  ctx: HandlerContext,
  payload: DecideApprovalPayload,
  actor: string,
  view: HumanStepView,
): Promise<ControlledActionClearance> {
  try {
    return await runtimeOf(deps).assertControlledAction(ctx.tx, ctx.trusted, {
      runId: view.runId,
      stepId: view.stepId,
      action: 'APPROVAL_DECISION',
      expected: expectedOf(payload.expected),
    });
  } catch (error) {
    if (!(error instanceof DomainRejection)) throw error;
    const now = await loadApproval(deps, ctx.tx, ctx.trusted, view.stepId);
    const blocked = notActionable({
      step: now.view,
      policy: now.policy,
      records: await repos.approvals.forStep(ctx.tx, ctx.trusted.tenantId, view.stepId),
      compat: compatOf(now.policy, now.view.obligations),
      actor,
      decisionRevision: payload.expected.decisionRevision,
    });
    if (blocked !== null) throw notActionableRejection(blocked);
    throw error;
  }
}

/**
 * `decideApproval` (T11-013; S11 design §5.4; HUM-003/004/005, IAM-005/007, CDR-011): one actor's
 * decision on an approval step. Only `USER` principals reach it (controlled permission, S5).
 *
 * 1. S8 loads the step (`NOT_FOUND` when invisible), checks the outcome and comment against the
 *    node's policy, and builds the SoD facts; S9 authorizes `approval.decide` with the slot's
 *    role binding at `now` and S03's SoD rules (`FORBIDDEN`/`SOD_VIOLATION`), so a refused user
 *    never triggers the checkpoint.
 * 2. The handler refuses a closed step, a second decision (`ALREADY_DECIDED`) or a resolved node
 *    (`STEP_NOT_ACTIONABLE`), then runs the `CONTROLLED_APPROVAL` checkpoint when the IR declares
 *    it (S10 commits it in its own transaction), and asserts the controlled action, which locks
 *    the run and applies S10's precedence (`DECISION_SUPERSEDED`, `CONFLICT_STALE_REVISION`,
 *    `HOLD_ACTIVE`, ...).
 * 3. Under the run lock it re-reads the records, re-checks actionability and re-authorizes with
 *    fresh facts (S11-DR-024), validates the evidence refs, inserts the immutable record (the
 *    unique index maps a race to `ALREADY_DECIDED`), completes the decider's slot assignment and,
 *    when the aggregate resolves, calls `applyApprovalOutcome` exactly once. `ApprovalDecided`
 *    carries IDs and codes only.
 *
 * The kernel has no pre-transaction phase yet, so the checkpoint runs from the handler while the
 * command's transaction is open but holds no lock the checkpoint needs.
 */
export function decideApprovalCommand(deps: DecideApprovalDeps, repos: WorkRepos) {
  return defineCommand({
    name: 'decideApproval',
    payload: DecideApprovalPayload,
    result: DecideApprovalResult,
    permission: PERMISSION,
    readPermission: 'execution.read',
    auditPayload: DecideApprovalAudit,
    auditRefs: (payload) => ({ subjects: [{ type: 'step', id: payload.stepId }] }),

    async resource(tx, payload, ctx) {
      const actor = userAccountOf(ctx);
      if (actor === undefined) return null;
      const loaded = await loadApproval(deps, tx, ctx, payload.stepId);
      assertOutcome(loaded.policy, payload);
      const { facts } = await decisionFacts(deps, repos, tx, loaded, actor, ctx.receivedAt);
      return { ref: resourceOf(payload.stepId), facts };
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const actor = userAccountOf(ctx.trusted);
      if (actor === undefined) throw new DomainRejection('FORBIDDEN', { reason: 'NOT_A_USER' });
      const runtime = runtimeOf(deps);
      const { tx, trusted } = ctx;
      const tenantId = trusted.tenantId;

      // Before the checkpoint: refuse what cannot be decided, without touching the run.
      const first = await loadApproval(deps, tx, trusted, payload.stepId);
      const before = await repos.approvals.forStep(tx, tenantId, payload.stepId);
      const early = notActionable({
        step: first.view,
        policy: first.policy,
        records: before,
        compat: compatOf(first.policy, first.view.obligations),
        actor,
        decisionRevision: payload.expected.decisionRevision,
      });
      if (early !== null) throw notActionableRejection(early);

      if (controlledApprovalCheckpoint(first.ir, first.view.nodeId)) {
        await runtime.runCheckpoint(trusted, {
          runId: first.view.runId,
          kind: 'CONTROLLED_APPROVAL',
          stepId: first.view.stepId,
          causationId: trusted.correlationId,
        });
      }
      const clearance = await clearanceFor(deps, repos, ctx, payload, actor, first.view);

      // Under the run lock: decision-time facts, actionability and authorization.
      const loaded = await loadApproval(deps, tx, trusted, payload.stepId);
      const { view, policy } = loaded;
      const { facts, sod, records } = await decisionFacts(
        deps,
        repos,
        tx,
        loaded,
        actor,
        ctx.now,
        clearance.obligations,
      );
      const compat = compatOf(policy, clearance.obligations, sod.performerAccountIds);
      const blocked = notActionable({
        step: view,
        policy,
        records,
        compat,
        actor,
        decisionRevision: clearance.decisionRevision,
      });
      if (blocked !== null) throw notActionableRejection(blocked);
      const decision = await authorizeDecision(deps, ctx, view.stepId, facts);
      const evidenceRefs = await validRefs(deps, tx, view, actor, payload.evidenceRefs ?? []);

      const [slot] = policy.slots;
      if (slot === undefined) throw unavailable('HUMAN_POLICY_NO_SLOTS');
      const id = ctx.ids.next('apr');
      const probe: AggregateRecord = {
        id,
        stepId: view.stepId,
        recordKind: 'DECISION',
        slotKey: slot.slotKey,
        outcome: payload.outcome,
        actorAccountId: actor,
        decisionRevision: clearance.decisionRevision,
        decidedAt: ctx.now,
      };
      const after = aggregate(policy, [...records, probe], compat, view.stepId);
      const assignmentId = await repos.assignments.completeSlot(
        tx,
        tenantId,
        view.stepId,
        slot.slotKey,
        actor,
      );
      try {
        await repos.approvals.insert(tx, tenantId, {
          id,
          runId: view.runId,
          stepId: view.stepId,
          nodeId: view.nodeId,
          attempt: view.attempt,
          recordKind: 'DECISION',
          decisionSeq: 0,
          slotKey: slot.slotKey,
          stageIndex: 0,
          outcome: payload.outcome,
          ...(payload.comment === undefined ? {} : { comment: payload.comment }),
          evidenceRefs,
          actorAccountId: actor,
          ...(assignmentId === null ? {} : { assignmentId }),
          authz: {
            policyVersionId: decision.policyVersionId,
            evaluatedPrincipal: decision.evaluatedPrincipal,
            reasons: [...decision.reasons],
            ...(decision.viaDelegationId === undefined
              ? {}
              : { viaDelegationId: decision.viaDelegationId }),
          },
          sod,
          approvalPolicyHash: policy.policyHash,
          decisionId: clearance.decisionId,
          decisionRevision: clearance.decisionRevision,
          obligationRevision: clearance.obligationRevision,
          executionRevision: clearance.executionRevision,
          stepRevision: clearance.stepRevision ?? view.stepRevision,
          checkpointId: clearance.checkpointId,
          clearanceId: clearance.clearanceId,
          obligationKeys: policy.coversObligationKeys,
          holdsCheckedAt: clearance.checkedAt,
          aggregateAfter: after,
          decidedAt: ctx.now,
          correlationId: trusted.correlationId,
          dataOrigin: view.run.dataOrigin,
          ...(view.run.namespace === undefined ? {} : { namespace: view.run.namespace }),
        });
      } catch (error) {
        if (error instanceof DuplicateApprovalDecision) {
          throw notActionableRejection('ALREADY_DECIDED');
        }
        throw error;
      }

      let revisions = {
        step: clearance.stepRevision ?? view.stepRevision,
        execution: clearance.executionRevision,
        decision: clearance.decisionRevision,
        obligation: clearance.obligationRevision,
      };
      let stepState: string = view.state;
      if (after.resolved && after.outcome !== undefined) {
        const applied = await runtime.applyApprovalOutcome(tx, trusted, {
          clearance,
          stepId: view.stepId,
          outcome: after.outcome,
          approvalRecordIds: after.countedApprovalRecordIds,
        });
        const closed = await runtime.getStepView(tx, trusted, view.stepId);
        stepState = closed.state;
        revisions = {
          step: closed.stepRevision,
          execution: applied.revisions.execution,
          decision: applied.revisions.decision,
          obligation: applied.revisions.obligation,
        };
      }

      ctx.transition({
        aggregate: { type: WORK_AGGREGATES.step, id: view.stepId },
        before: { state: view.state, revision: view.stepRevision },
        after: { state: stepState, revision: revisions.step },
        action: 'approval.decided',
        refs: { executionId: view.runId },
      });
      ctx.emit({
        eventType: ApprovalDecided.type,
        schemaVersion: ApprovalDecided.schemaVersion,
        aggregate: { type: WORK_AGGREGATES.step, id: view.stepId, revision: revisions.step },
        data: {
          runId: view.runId,
          stepId: view.stepId,
          nodeId: view.nodeId,
          approvalRecordId: id,
          slotKey: slot.slotKey,
          stageIndex: 0,
          outcome: payload.outcome,
          actorAccountId: actor,
          ...(decision.viaDelegationId === undefined
            ? {}
            : { viaDelegationId: decision.viaDelegationId }),
          decisionId: clearance.decisionId,
          decisionRevision: clearance.decisionRevision,
          obligationRevision: clearance.obligationRevision,
          nodeResolved: after.resolved,
          ...(after.outcome === undefined ? {} : { nodeOutcome: after.outcome }),
          ...(after.resolved ? { countedApprovalRecordIds: after.countedApprovalRecordIds } : {}),
        },
        dataOrigin: view.run.dataOrigin,
        ...(view.run.namespace === undefined ? {} : { namespace: view.run.namespace }),
      });

      return {
        result: {
          approvalRecordId: id,
          nodeResolved: after.resolved,
          ...(after.outcome === undefined ? {} : { nodeOutcome: after.outcome }),
          pendingSlots: pendingSlots(after),
          revisions,
        },
        revisions: { [`${WORK_AGGREGATES.step}:${view.stepId}`]: revisions.step },
      };
    },
  });
}
