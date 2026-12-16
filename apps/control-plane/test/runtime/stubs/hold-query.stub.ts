import type {
  ControlledActionKind,
  HoldMatchBasis,
  HoldQuery,
  HoldTargetRef,
  Instant,
  OperationalHoldView,
  PrefixedId,
  Tx,
} from '@procedureos/contracts';
import { testId } from '../contract/harness.js';
import type { HoldSeed } from '../contract/hold-query.contract.js';

type StoredHold = HoldSeed & { readonly holdId: PrefixedId<'hld'> };

/**
 * In-memory `HoldQuery` (IF-30) for S10 tests until S14 ships. Holds are active in the half-open
 * window `[effectiveFrom, effectiveUntil)`; `ALL_CONTROLLED` matches every action. Passes
 * `HOLD_QUERY_CASES`.
 */
export class InMemoryHoldQuery implements HoldQuery {
  private readonly holds: StoredHold[] = [];

  placeHold(seed: HoldSeed): Promise<PrefixedId<'hld'>> {
    const holdId = testId('hld', this.holds.length + 1);
    this.holds.push({ ...seed, holdId });
    return Promise.resolve(holdId);
  }

  activeHolds(
    _tx: Tx,
    target: HoldTargetRef,
    action: ControlledActionKind,
    at: Instant,
  ): Promise<readonly OperationalHoldView[]> {
    const views: OperationalHoldView[] = [];
    for (const hold of this.holds) {
      const basis = matchBasis(hold, target);
      if (basis === null || !matchesAction(hold, action) || !effective(hold, at)) continue;
      views.push({
        holdId: hold.holdId,
        revision: 1,
        targetKind: hold.targetKind,
        actionKinds: hold.actionKinds,
        reasonCode: hold.reasonCode,
        reasonMessageKey: `pos.hold.reason.${hold.reasonCode.toLowerCase()}`,
        waivable: false,
        allowsEvidenceCollection: hold.allowsEvidenceCollection,
        effectiveFrom: hold.effectiveFrom,
        effectiveUntil: hold.effectiveUntil,
        origin: 'MANUAL',
        changeReviewId: null,
        releaseRoleMappingKey: null,
        matchBasis: basis,
      });
    }
    return Promise.resolve(views);
  }
}

function matchesAction(hold: HoldSeed, action: ControlledActionKind): boolean {
  return hold.actionKinds.includes('ALL_CONTROLLED') || hold.actionKinds.includes(action);
}

/** Canonical instants compare as strings. */
function effective(hold: HoldSeed, at: Instant): boolean {
  return hold.effectiveFrom <= at && (hold.effectiveUntil === null || at < hold.effectiveUntil);
}

function matchBasis(hold: HoldSeed, target: HoldTargetRef): HoldMatchBasis | null {
  switch (hold.targetKind) {
    case 'EXECUTION_RUN':
      return hold.runId !== undefined && hold.runId === target.runId ? 'RUN' : null;
    case 'PROCEDURE_VERSIONS':
      return hold.procedureId === target.procedureId &&
        (hold.procedureVersionIds ?? []).includes(target.procedureVersionId)
        ? 'PROCEDURE_VERSION_SCOPE'
        : null;
    case 'QUALIFICATION_SCOPE':
      return hold.procedureId === target.procedureId && target.qualificationRecordId !== undefined
        ? 'QUALIFICATION_SCOPE'
        : null;
  }
}
