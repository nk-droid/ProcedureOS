import type { TrustedContext } from '@procedureos/contracts';
import { GetApprovalHistoryParams, GetApprovalHistoryResult } from '@procedureos/contracts/work';
import type {
  ApprovalCountState,
  ApprovalRecordRecord,
  ApprovalRecordView,
} from '@procedureos/contracts/work';
import { defineQuery } from '@procedureos/kernel';
import { createWorkRepos } from '../../gateway/repos.js';
import { runtimeOf, stepResource } from './deps.js';
import type { WorkQueryDeps } from './deps.js';

/** The current count state of a record, from the newest aggregate of its step (S11-DR-053). */
function countStateOf(
  record: ApprovalRecordRecord,
  newest: ApprovalRecordRecord | undefined,
): ApprovalCountState {
  const notCounted = newest?.aggregateAfter.notCounted.find(
    (n) => n.approvalRecordId === record.id,
  );
  return notCounted?.state ?? 'COUNTED';
}

/**
 * `getApprovalHistory` (S11 design §4.2, T11-018): the decision records of one step or of a run,
 * oldest first, with their count state. `execution.read` on the run. A comment is shown to the
 * run's participants and to callers who may manage executions or read the audit trail; for others
 * `commentVisible` is false and the text is withheld (S11-DR-066).
 */
export function getApprovalHistoryQuery(deps: WorkQueryDeps) {
  const repos = createWorkRepos(deps.clock);
  return defineQuery({
    name: 'getApprovalHistory',
    params: GetApprovalHistoryParams,
    kind: 'GET',
    result: GetApprovalHistoryResult,
    permission: 'execution.read',
    readPermission: 'execution.read',

    async resource(tx, params, ctx) {
      if (params.stepId !== undefined) {
        const step = await runtimeOf(deps).getStepView(tx, ctx, params.stepId);
        return stepResource(deps, tx, ctx, step);
      }
      const runId = params.runId;
      if (runId === undefined) return null;
      const execution = await deps.runs?.executionFacts(tx, ctx.tenantId, runId);
      if (execution === undefined || execution === null) {
        // Without S10's run facts only a run with records can be shown, by those records.
        const [first] = await repos.approvals.forRun(tx, ctx.tenantId, runId);
        if (first === undefined) return null;
        const step = await runtimeOf(deps).getStepView(tx, ctx, first.stepId);
        return stepResource(deps, tx, ctx, step);
      }
      return {
        ref: { kind: 'EXECUTION', id: runId },
        facts: { kind: 'EXECUTION', execution, loadedAt: ctx.receivedAt, loadedBy: 'work' },
      };
    },

    async handler({ trusted, tx }, params) {
      const all =
        params.stepId !== undefined
          ? await repos.approvals.forStep(tx, trusted.tenantId, params.stepId)
          : await repos.approvals.forRun(tx, trusted.tenantId, params.runId ?? '');
      const runId = all[0]?.runId ?? params.runId;
      const decisions = all.filter((r) => r.recordKind === 'DECISION');
      const newestOf = new Map<string, ApprovalRecordRecord>();
      for (const record of all) newestOf.set(record.stepId, record);
      const sees = await commentViewer(deps, tx, trusted, runId);
      const items: ApprovalRecordView[] = decisions.map((r) => {
        const visible = sees(r.actorAccountId) && r.comment !== undefined;
        return {
          approvalRecordId: r.id,
          slotKey: r.slotKey,
          ...(r.outcome === undefined ? {} : { outcome: r.outcome }),
          actorDisplay: r.actorAccountId,
          decidedAt: r.decidedAt,
          countState: countStateOf(r, newestOf.get(r.stepId)),
          decisionRevision: r.decisionRevision,
          commentVisible: visible,
          ...(visible ? { comment: r.comment } : {}),
          evidenceRefs: [...r.evidenceRefs],
        };
      });
      return { items };
    },
  });
}

/** Who sees approval comments: the run's participants, managers and audit readers. */
async function commentViewer(
  deps: WorkQueryDeps,
  tx: Parameters<NonNullable<WorkQueryDeps['runs']>['executionFacts']>[0],
  trusted: TrustedContext,
  runId: string | undefined,
): Promise<(actorAccountId: string) => boolean> {
  const me = trusted.principal.type === 'USER' ? trusted.principal.accountId : undefined;
  if (runId === undefined || me === undefined) return () => false;
  const facts = await deps.runs?.executionFacts(tx, trusted.tenantId, runId);
  const participates =
    facts !== null &&
    facts !== undefined &&
    [
      facts.requesterAccountId,
      facts.initiatorAccountId,
      ...facts.ownerAccountIds,
      ...facts.participantAccountIds,
      ...facts.procedureOwnerAccountIds,
    ].includes(me);
  let privileged = false;
  try {
    const caps = await deps.capabilities.getMyCapabilities(
      trusted,
      [{ kind: 'EXECUTION', id: runId }],
      { tx },
    );
    const action = caps.resources.find((r) => r.ref.id === runId)?.actions;
    privileged = (['execution.manage', 'audit.read'] as const).some(
      (key) => (action?.[key]?.state ?? caps.tenant[key]) === 'ALLOWED',
    );
  } catch {
    privileged = false;
  }
  return (actor) => participates || privileged || actor === me;
}
