import { DispositionInput } from '@procedureos/contracts';
import type { QualificationCheckCode, QualificationReasonCode } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkDisposition } from '../../src/domain/disposition/check-disposition.js';
import {
  ACCOUNTS,
  AT,
  approval,
  currentRecord,
  id,
  plusDays,
  restrictedInput,
} from '../fixtures/qualification.js';

/**
 * T13-015 properties: whatever combination of failures an input carries, the code is the first
 * failing step's in the fixed order and every always-evaluated step's reason is listed; the
 * outcome does not depend on the order of input lists; extra fields such as a model score change
 * nothing and the schema refuses them (S13-DR-044).
 */
type Input = DispositionInput;
type Mutation = {
  readonly step: number;
  readonly code: QualificationCheckCode;
  readonly reason: QualificationReasonCode;
  readonly apply: (input: Input) => Input;
};
const setStatus = (input: Input, key: string, status: 'ACTIVE' | 'WAIVED'): Input => ({
  ...input,
  obligations: input.obligations.map((o) => (o.key === key ? { ...o, status } : o)),
});

/** One failure per step; applied in step order. Steps ≤ 9 always run. */
const MUTATIONS: readonly Mutation[] = [
  {
    step: 1,
    code: 'DISPOSITION_NOT_PERMITTED',
    reason: 'DISPOSITION_NOT_DECIDABLE',
    apply: (i) => ({ ...i, requestedDisposition: 'ON_HOLD' }),
  },
  {
    step: 2,
    code: 'SOD_VIOLATION',
    reason: 'DECIDER_NOT_INDEPENDENT',
    apply: (i) => ({
      ...i,
      approvals: i.approvals.map((a) =>
        a.roleKey === 'qualityReviewer' ? { ...a, approverAccountId: i.decider.accountId } : a,
      ),
    }),
  },
  {
    step: 3,
    code: 'DECISION_SUPERSEDED',
    reason: 'DECISION_REVISION_CHANGED',
    apply: (i) => ({ ...i, expectedDecisionRevision: i.expectedDecisionRevision + 1 }),
  },
  {
    step: 4,
    code: 'CONFLICT_STALE_REVISION',
    reason: 'SCOPE_CHANGED',
    apply: (i) => ({
      ...i,
      expectedScopeVersionId: id('qsc', 7) as Input['expectedScopeVersionId'],
    }),
  },
  {
    step: 5,
    code: 'SCOPE_AMBIGUOUS',
    reason: 'SCOPE_UNRESOLVED_DIMENSION',
    apply: (i) => ({ ...i, scope: i.scope && { ...i.scope, status: 'AMBIGUOUS' } }),
  },
  {
    step: 6,
    code: 'CONTEXT_STALE',
    reason: 'CONTEXT_STALE',
    apply: (i) => ({ ...i, contextState: 'STALE' }),
  },
  {
    step: 7,
    code: 'DISPOSITION_NOT_PERMITTED',
    reason: 'CONTEXT_REVIEW_ROUTE',
    apply: (i) => ({ ...i, decision: { ...i.decision, route: 'CONTEXT_REVIEW' } }),
  },
  {
    step: 8,
    code: 'HOLD_ACTIVE',
    reason: 'HOLD_ACTIVE',
    apply: (i) => ({ ...i, activeHoldIds: ['hld_01JF0000000000000000000001'] }),
  },
  {
    step: 9,
    code: 'OBLIGATION_UNSATISFIED',
    reason: 'EXECUTION_GATE_UNSATISFIED',
    apply: (i) => setStatus(i, 'supplierIdentity', 'ACTIVE'),
  },
  {
    step: 10,
    code: 'DISPOSITION_NOT_PERMITTED',
    reason: 'CONTAINMENT_WAIVED_NOT_ALLOWED',
    apply: (i) => setStatus(i, 'containment', 'WAIVED'),
  },
  {
    step: 10,
    code: 'DISPOSITION_NOT_PERMITTED',
    reason: 'QUALITY_OWNER_UNRESOLVED',
    apply: (i) => ({ ...i, namedQualityOwner: null }),
  },
  {
    step: 10,
    code: 'DISPOSITION_NOT_PERMITTED',
    reason: 'VALIDITY_EXCEEDS_POLICY',
    apply: (i) => ({ ...i, requestedValidUntil: plusDays(AT, 8) }),
  },
  {
    step: 12,
    code: 'CONFLICT_STALE_REVISION',
    reason: 'CONFLICTING_EFFECTIVE_DISPOSITION',
    apply: (i) => ({ ...i, current: currentRecord() as Input['current'] }),
  },
  {
    step: 13,
    code: 'ADAPTER_CAPABILITY_INSUFFICIENT',
    reason: 'EXTERNAL_AUTHORITY_NOT_SUPPORTED',
    apply: (i) => ({
      ...i,
      policy: { ...i.policy, authority: { ...i.policy.authority, mode: 'EXTERNAL_SYSTEM' } },
      current: i.current && { ...i.current, authorityMode: 'EXTERNAL_SYSTEM' },
    }),
  },
];

const base = restrictedInput();
const subsets = fc.subarray([...MUTATIONS.keys()]);

describe('checkDisposition (property)', () => {
  it('answers with the first failing step and lists every always-run reason', () => {
    fc.assert(
      fc.property(subsets, (indexes) => {
        const applied = indexes.map((i) => MUTATIONS[i]).filter((m) => m !== undefined);
        const input = applied.reduce((acc, m) => m.apply(acc), base);
        const outcome = checkDisposition(input);
        const [first] = applied;
        expect(outcome).toMatchObject(
          first === undefined ? { permitted: true } : { permitted: false, code: first.code },
        );
        const expected = applied.filter((m) => m === first || m.step <= 9).map((m) => m.reason);
        expect(outcome.permitted ? [] : outcome.reasons).toEqual(expect.arrayContaining(expected));
      }),
      { numRuns: 400 },
    );
  });

  it('does not depend on the order of the input lists', () => {
    const variants = fc.constantFrom(
      base,
      setStatus(base, 'containment', 'ACTIVE'),
      { ...base, namedQualityOwner: null },
      {
        ...base,
        approvals: [...base.approvals, approval(8, 'qualityReviewer', ACCOUNTS.decider)],
      },
    );
    fc.assert(
      fc.property(variants, fc.integer(), (input, seed) => {
        const shuffle = <T>(list: readonly T[]) =>
          [...list]
            .map((value, i) => ({
              value,
              key: (Math.imul(seed ^ (i + 1), 2654435761) >>> 0) % 997,
            }))
            .sort((a, b) => a.key - b.key)
            .map((e) => e.value);
        const shuffled: Input = {
          ...input,
          obligations: shuffle(input.obligations),
          approvals: shuffle(input.approvals),
          findingKeys: shuffle(input.findingKeys),
          prerequisites: {
            ...input.prerequisites,
            missingObligationKeys: shuffle(input.prerequisites.missingObligationKeys),
          },
        };
        expect(checkDisposition(shuffled)).toEqual(checkDisposition(input));
      }),
    );
  });

  it('ignores a model score or agent output and the schema refuses them', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('riskScore', 'agentOutput', 'modelConfidence', 'jiraStatus'),
        fc.oneof(fc.double(), fc.string(), fc.boolean()),
        fc.subarray([...MUTATIONS.keys()], { maxLength: 3 }),
        (field, value, indexes) => {
          const input = indexes
            .map((i) => MUTATIONS[i])
            .filter((m) => m !== undefined)
            .reduce((acc, m) => m.apply(acc), base);
          const tainted = { ...input, [field]: value } as Input;
          expect(checkDisposition(tainted)).toEqual(checkDisposition(input));
          expect(DispositionInput.safeParse(tainted).success).toBe(false);
        },
      ),
    );
  });

  it('is deterministic', () => {
    fc.assert(
      fc.property(subsets, (indexes) => {
        const input = indexes
          .map((i) => MUTATIONS[i])
          .filter((m) => m !== undefined)
          .reduce((acc, m) => m.apply(acc), base);
        expect(checkDisposition(structuredClone(input))).toEqual(checkDisposition(input));
      }),
    );
  });
});
