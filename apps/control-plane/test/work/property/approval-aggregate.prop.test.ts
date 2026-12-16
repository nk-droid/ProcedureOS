import type { ApprovalOutcome } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  aggregate,
  byCommit,
  compatOf,
  countStateOf,
  pendingSlots,
  wouldResolveApprove,
} from '../../../src/modules/work/domain/approval-aggregate.js';
import type {
  AggregateRecord,
  Compat,
} from '../../../src/modules/work/domain/approval-aggregate.js';
import { HumanPolicyError } from '../../../src/modules/work/domain/policy-error.js';
import { STEP_ID, decision, recordId, singlePolicy } from '../approval-fixtures.js';

/*
 * T11-006: the SINGLE aggregate (S11-DR-030, S11-DR-046; S11-AC-026/028/030 logic). The property
 * suite checks determinism, one resolution per commit order, monotonic resolution and that
 * incompatible records never count.
 */

const policy = singlePolicy();
const OUTCOMES: readonly ApprovalOutcome[] = ['APPROVE', 'REJECT', 'REQUEST_CHANGES'];

/** Records with colliding `decidedAt`, actors and revisions; IDs are unique. */
const recordsArb = fc
  .array(
    fc.record({
      outcome: fc.constantFrom(...OUTCOMES),
      actor: fc.constantFrom('acct-a', 'acct-b', 'acct-c', 'acct-d'),
      atMs: fc.integer({ min: 0, max: 5 }),
      decisionRevision: fc.integer({ min: 1, max: 3 }),
    }),
    { minLength: 1, maxLength: 8 },
  )
  .map((rows) => rows.map((row, n) => decision({ n: n + 1, ...row })));
const compatArb = fc
  .integer({ min: 1, max: 3 })
  .map((sinceRevision): Compat => ({ sinceRevision }));
/** The records and a permutation of them: the order they reach the step lock. */
const interleavingArb = recordsArb.chain((records) =>
  fc.tuple(
    fc.constant(records),
    fc.shuffledSubarray(records, { minLength: records.length, maxLength: records.length }),
  ),
);

/** `decideApproval`'s loop under the step lock: refuse once resolved, else record and aggregate. */
function commitInOrder(records: readonly AggregateRecord[], compat: Compat) {
  const stored: AggregateRecord[] = [];
  const applied: { outcome: ApprovalOutcome | undefined; ids: readonly string[] }[] = [];
  const refused: string[] = [];
  for (const record of records) {
    if (aggregate(policy, stored, compat).resolved) {
      refused.push(record.id);
      continue;
    }
    stored.push(record);
    const after = aggregate(policy, stored, compat);
    if (after.resolved)
      applied.push({ outcome: after.outcome, ids: after.countedApprovalRecordIds });
  }
  return { stored, applied, refused };
}

describe('approval aggregate (SINGLE)', () => {
  it('is deterministic whatever order the records are read in', () => {
    fc.assert(
      fc.property(interleavingArb, compatArb, ([records, shuffled], compat) => {
        expect(aggregate(policy, shuffled, compat)).toEqual(aggregate(policy, records, compat));
      }),
      { numRuns: 200 },
    );
  });

  it('gives exactly one resolution per interleaving, matching the first committed decision', () => {
    fc.assert(
      fc.property(interleavingArb, compatArb, ([, committed], compat) => {
        const { applied, stored, refused } = commitInOrder(committed, compat);
        const first = committed.findIndex((r) => r.decisionRevision >= compat.sinceRevision);
        const resolving = first === -1 ? [] : [committed[first]!];
        // One applyApprovalOutcome, with the first committed compatible decision only.
        expect(applied).toEqual(resolving.map((r) => ({ outcome: r.outcome, ids: [r.id] })));
        // Every decision committed after it is refused (STEP_NOT_ACTIONABLE).
        expect(refused).toEqual(first === -1 ? [] : committed.slice(first + 1).map((r) => r.id));
        expect(aggregate(policy, stored, compat).countedApprovalRecordIds).toEqual(
          resolving.map((r) => r.id),
        );
      }),
      { numRuns: 200 },
    );
  });

  it('never un-resolves or changes its outcome as records arrive', () => {
    fc.assert(
      fc.property(recordsArb, compatArb, (records, compat) => {
        const ordered = [...records].sort(byCommit);
        const states = ordered.map((_, i) => aggregate(policy, ordered.slice(0, i + 1), compat));
        const firstResolved = states.findIndex((s) => s.resolved);
        const settled = firstResolved === -1 ? [] : states.slice(firstResolved);
        const fixed = settled.map((s) => ({
          resolved: s.resolved,
          outcome: s.outcome,
          ids: s.countedApprovalRecordIds,
        }));
        expect(new Set(fixed.map((f) => JSON.stringify(f))).size).toBeLessThanOrEqual(1);
        expect(fixed.every((f) => f.resolved)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('never counts a record older than the covered obligations allow', () => {
    fc.assert(
      fc.property(recordsArb, compatArb, (records, compat) => {
        const state = aggregate(policy, records, compat);
        const actual = records.map((r) => countStateOf(state, r.id));
        const expected = records.map((r) =>
          r.decisionRevision < compat.sinceRevision
            ? 'SUPERSEDED_REQUIRES_REVIEW'
            : state.countedApprovalRecordIds.includes(r.id)
              ? 'COUNTED'
              : 'AFTER_RESOLUTION',
        );
        expect(actual).toEqual(expected);
        expect(state.countedApprovalRecordIds.length).toBeLessThanOrEqual(1);
      }),
      { numRuns: 200 },
    );
  });
});

describe('approval aggregate cases', () => {
  it('resolves APPROVE on the first counted approval and closes the slot', () => {
    const state = aggregate(policy, [decision({ n: 1, outcome: 'APPROVE', actor: 'acct-a' })], {
      sinceRevision: 1,
    });
    expect(state).toMatchObject({
      mode: 'SINGLE',
      resolved: true,
      outcome: 'APPROVE',
      reasonCode: 'ALL_SLOTS_APPROVED',
      countedApprovalRecordIds: [recordId(1)],
    });
    expect(pendingSlots(state)).toEqual([]);
  });

  it('is pending with an open slot before any decision', () => {
    const state = aggregate(policy, [], { sinceRevision: 1 });
    expect(state.resolved).toBe(false);
    expect(pendingSlots(state)).toEqual(['main']);
  });

  it('resolves REJECT and REQUEST_CHANGES with their reason codes (S11-AC-026)', () => {
    const reject = aggregate(policy, [decision({ n: 1, outcome: 'REJECT', actor: 'acct-a' })], {
      sinceRevision: 1,
    });
    expect(reject).toMatchObject({ resolved: true, outcome: 'REJECT', reasonCode: 'VETO_REJECT' });
    const changes = aggregate(
      policy,
      [decision({ n: 1, outcome: 'REQUEST_CHANGES', actor: 'acct-a' })],
      { sinceRevision: 1 },
    );
    expect(changes).toMatchObject({ outcome: 'REQUEST_CHANGES', reasonCode: 'REQUEST_CHANGES' });
  });

  it('breaks equal decidedAt by record ID', () => {
    const records = [
      decision({ n: 2, outcome: 'REJECT', actor: 'acct-b', atMs: 0 }),
      decision({ n: 1, outcome: 'APPROVE', actor: 'acct-a', atMs: 0 }),
    ];
    const state = aggregate(policy, records, { sinceRevision: 1 });
    expect(state.outcome).toBe('APPROVE');
    expect(state.notCounted).toEqual([
      { approvalRecordId: recordId(2), state: 'AFTER_RESOLUTION' },
    ]);
  });

  it('shows superseded approvals and accepts a re-decision at the new revision (S11-AC-030)', () => {
    const old = decision({ n: 1, outcome: 'APPROVE', actor: 'acct-a', decisionRevision: 1 });
    const compat = compatOf(policy, [
      { key: 'independentQuality', compatibleSinceDecisionRevision: 2 },
      { key: 'unrelated', compatibleSinceDecisionRevision: 9 },
    ]);
    expect(compat.sinceRevision).toBe(2);
    const before = aggregate(policy, [old], compat);
    expect(before.resolved).toBe(false);
    expect(before.notCounted).toEqual([
      { approvalRecordId: recordId(1), state: 'SUPERSEDED_REQUIRES_REVIEW' },
    ]);
    const redo = decision({ n: 2, outcome: 'APPROVE', actor: 'acct-a', decisionRevision: 2 });
    const after = aggregate(policy, [old, redo], compat);
    expect(after).toMatchObject({ resolved: true, countedApprovalRecordIds: [recordId(2)] });
  });

  it('ignores records of another attempt and honours withdrawals before resolution', () => {
    const other = decision({ n: 1, outcome: 'REJECT', actor: 'acct-a', stepId: 'stp_other' });
    expect(aggregate(policy, [other], { sinceRevision: 1 }, STEP_ID).resolved).toBe(false);
    const withdrawn: AggregateRecord = {
      ...decision({ n: 3, outcome: 'APPROVE', actor: 'acct-a' }),
      recordKind: 'WITHDRAWAL',
      withdrawsApprovalId: recordId(1),
    };
    // SINGLE resolves on the first decision, so a later withdrawal cannot reopen it.
    const state = aggregate(
      policy,
      [decision({ n: 1, outcome: 'APPROVE', actor: 'acct-a' }), withdrawn],
      { sinceRevision: 1 },
    );
    expect(state.resolved).toBe(true);
  });

  it('withholds APPROVE when only a performer approved and the policy forbids it', () => {
    const state = aggregate(policy, [decision({ n: 1, outcome: 'APPROVE', actor: 'acct-p' })], {
      sinceRevision: 1,
      performers: ['acct-p'],
    });
    expect(state.resolved).toBe(false);
  });

  it('knows whether one more approval would resolve the node', () => {
    expect(
      wouldResolveApprove(
        policy,
        [],
        { sinceRevision: 1 },
        {
          slotKey: 'main',
          actor: 'acct-a',
          decisionRevision: 1,
        },
      ),
    ).toBe(true);
    const done = [decision({ n: 1, outcome: 'APPROVE', actor: 'acct-a' })];
    expect(
      wouldResolveApprove(
        policy,
        done,
        { sinceRevision: 1 },
        {
          slotKey: 'main',
          actor: 'acct-b',
          decisionRevision: 1,
        },
      ),
    ).toBe(false);
  });

  it('refuses modes R1 does not build', () => {
    expect(() => aggregate(singlePolicy({ mode: 'PARALLEL' }), [], { sinceRevision: 1 })).toThrow(
      HumanPolicyError,
    );
  });
});
