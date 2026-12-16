import type { ApprovalOutcome } from '@procedureos/contracts';
import type {
  AggregateReasonCode,
  AggregateState,
  ApprovalCountState,
  ApprovalPolicy,
  ApprovalRecordRecord,
} from '@procedureos/contracts/work';
import { HumanPolicyError } from './policy-error.js';

/*
 * The approval node aggregate (S11 design §5.2): derived from the immutable approval records each
 * time, never stored as a state machine. Pure and deterministic.
 */

/** The fields of an approval record the aggregate reads. */
export type AggregateRecord = Pick<
  ApprovalRecordRecord,
  | 'id'
  | 'stepId'
  | 'recordKind'
  | 'withdrawsApprovalId'
  | 'slotKey'
  | 'outcome'
  | 'actorAccountId'
  | 'decisionRevision'
  | 'decidedAt'
>;

/**
 * Which records can count (S11-DR-046). `sinceRevision` is the highest
 * `compatibleSinceDecisionRevision` of the obligations the node covers (1 when it covers none);
 * `performers` enables the performer-sole guard (S11-DR-037) when the policy forbids it.
 */
export type Compat = {
  readonly sinceRevision: number;
  readonly performers?: readonly string[];
};

type Obligation = { readonly key: string; readonly compatibleSinceDecisionRevision: number };

/** The compatibility of a policy's covered obligations, from a clearance or a step view. */
export function compatOf(
  policy: Pick<ApprovalPolicy, 'coversObligationKeys'>,
  obligations: readonly Obligation[],
  performers?: readonly string[],
): Compat {
  const covered = obligations.filter((o) => policy.coversObligationKeys.includes(o.key));
  const sinceRevision = Math.max(1, ...covered.map((o) => o.compatibleSinceDecisionRevision));
  return performers === undefined ? { sinceRevision } : { sinceRevision, performers };
}

/** Commit order: `decidedAt`, then record ID (ULIDs sort by time); ties never stay equal. */
export function byCommit(a: AggregateRecord, b: AggregateRecord): number {
  const at = Date.parse(a.decidedAt) - Date.parse(b.decidedAt);
  if (at !== 0) return at;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Approvals counted toward resolution: total `required` over every slot. */
export const requiredApprovals = (policy: Pick<ApprovalPolicy, 'slots'>): number =>
  policy.slots.reduce((sum, slot) => sum + slot.required, 0);

type Resolution = { readonly outcome: ApprovalOutcome; readonly reasonCode: AggregateReasonCode };

/** Distinct actors approving a slot; one account never counts twice (`distinctApprovers`). */
function approvalsOf(slotKey: string, counted: readonly AggregateRecord[]): number {
  return new Set(
    counted
      .filter((r) => r.slotKey === slotKey && r.outcome === 'APPROVE')
      .map((r) => r.actorAccountId),
  ).size;
}

/** The node's resolution given the counted records so far, or none while it is pending. */
function resolve(
  policy: ApprovalPolicy,
  counted: readonly AggregateRecord[],
  compat: Compat,
): Resolution | undefined {
  // SINGLE resolves on its first counted decision, whatever its outcome (design §5.2).
  const single = policy.mode === 'SINGLE';
  if ((single || policy.vetoOnReject) && counted.some((r) => r.outcome === 'REJECT')) {
    return { outcome: 'REJECT', reasonCode: 'VETO_REJECT' };
  }
  if (
    (single || policy.requestChangesResolves) &&
    counted.some((r) => r.outcome === 'REQUEST_CHANGES')
  ) {
    return { outcome: 'REQUEST_CHANGES', reasonCode: 'REQUEST_CHANGES' };
  }
  if (!policy.slots.every((slot) => approvalsOf(slot.slotKey, counted) >= slot.required)) {
    return undefined;
  }
  // Performer-sole guard: the node never resolves APPROVE on performers alone (S11-DR-037).
  const performers = compat.performers;
  if (policy.sod.evidencePerformerSoleApproval === 'forbidden' && performers !== undefined) {
    const independent = counted.some(
      (r) => r.outcome === 'APPROVE' && !performers.includes(r.actorAccountId),
    );
    if (!independent) return undefined;
  }
  return { outcome: 'APPROVE', reasonCode: 'ALL_SLOTS_APPROVED' };
}

/**
 * The aggregate of one step attempt's records (S11-DR-030, S11-DR-046), scanned in commit order:
 * a withdrawal removes the decision it names while the node is open; a decision older than
 * `compat.sinceRevision`, or on a slot the policy does not have, is `SUPERSEDED_REQUIRES_REVIEW`;
 * the first prefix that resolves fixes the outcome, and every later decision is
 * `AFTER_RESOLUTION`. Records of other attempts (`stepId`) are ignored. R1 aggregates `SINGLE`
 * only; another mode throws, as the IR adapter does.
 */
export function aggregate(
  policy: ApprovalPolicy,
  records: readonly AggregateRecord[],
  compat: Compat,
  stepId?: string,
): AggregateState {
  if (policy.mode !== 'SINGLE') {
    throw new HumanPolicyError('APPROVAL_MODE_UNSUPPORTED', policy.mode);
  }
  const slotKeys = new Set(policy.slots.map((s) => s.slotKey));
  const ordered = records.filter((r) => stepId === undefined || r.stepId === stepId).sort(byCommit);
  const states = new Map<string, ApprovalCountState>();
  let counted: AggregateRecord[] = [];
  let resolution: Resolution | undefined;

  for (const record of ordered) {
    if (record.recordKind === 'WITHDRAWAL') {
      const withdrawn = record.withdrawsApprovalId;
      if (
        resolution === undefined &&
        withdrawn !== undefined &&
        states.get(withdrawn) === 'COUNTED'
      ) {
        states.set(withdrawn, 'WITHDRAWN');
        counted = counted.filter((r) => r.id !== withdrawn);
      }
      continue;
    }
    const compatible =
      record.decisionRevision >= compat.sinceRevision && slotKeys.has(record.slotKey);
    if (!compatible || record.outcome === undefined) {
      states.set(record.id, 'SUPERSEDED_REQUIRES_REVIEW');
    } else if (resolution !== undefined) {
      states.set(record.id, 'AFTER_RESOLUTION');
    } else {
      states.set(record.id, 'COUNTED');
      counted.push(record);
      resolution = resolve(policy, counted, compat);
    }
  }

  const slots = policy.slots.map((slot) => {
    const approvals = approvalsOf(slot.slotKey, counted);
    return {
      slotKey: slot.slotKey,
      stageIndex: 0,
      required: slot.required,
      approvals,
      open: resolution === undefined && approvals < slot.required,
    };
  });
  return {
    mode: policy.mode,
    resolved: resolution !== undefined,
    ...(resolution ?? {}),
    slots,
    countedApprovalRecordIds: counted.map((r) => r.id),
    notCounted: ordered
      .filter((r) => r.recordKind === 'DECISION' && states.get(r.id) !== 'COUNTED')
      .map((r) => ({
        approvalRecordId: r.id,
        state: states.get(r.id) ?? 'SUPERSEDED_REQUIRES_REVIEW',
      })),
  };
}

/** The count state of one record in an aggregate. */
export function countStateOf(state: AggregateState, recordId: string): ApprovalCountState | null {
  if (state.countedApprovalRecordIds.includes(recordId as ApprovalRecordRecord['id'])) {
    return 'COUNTED';
  }
  return state.notCounted.find((n) => n.approvalRecordId === recordId)?.state ?? null;
}

/** Slots still waiting for approvals. */
export const pendingSlots = (state: AggregateState): string[] =>
  state.slots.filter((s) => s.open).map((s) => s.slotKey);

/**
 * Whether one more `APPROVE` by `actor` on `slotKey`, committed now, would resolve the node
 * `APPROVE` (S11-DR-037). The performer-sole guard is left out: this is the question it asks.
 */
export function wouldResolveApprove(
  policy: ApprovalPolicy,
  records: readonly AggregateRecord[],
  compat: Compat,
  next: { readonly slotKey: string; readonly actor: string; readonly decisionRevision: number },
): boolean {
  const before = aggregate(policy, records, { sinceRevision: compat.sinceRevision });
  if (before.resolved) return false;
  const last = records.reduce(
    (latest, r) => (Date.parse(r.decidedAt) > latest ? Date.parse(r.decidedAt) : latest),
    0,
  );
  const probe: AggregateRecord = {
    id: 'apr_~probe',
    stepId: records[0]?.stepId ?? 'stp_probe',
    recordKind: 'DECISION',
    slotKey: next.slotKey,
    outcome: 'APPROVE',
    actorAccountId: next.actor,
    decisionRevision: next.decisionRevision,
    decidedAt: new Date(last + 1).toISOString() as AggregateRecord['decidedAt'],
  };
  const after = aggregate(policy, [...records, probe], { sinceRevision: compat.sinceRevision });
  return after.resolved && after.outcome === 'APPROVE';
}
