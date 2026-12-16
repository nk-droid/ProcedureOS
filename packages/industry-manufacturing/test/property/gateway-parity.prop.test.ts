import type { DispositionInput } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { checkDisposition } from '../../src/domain/disposition/check-disposition.js';
import { conditionHandoffs, revalidate } from '../../src/domain/gateway/revalidate.js';
import {
  ACCOUNTS,
  AT,
  approval,
  id,
  plusDays,
  restrictedInput,
} from '../fixtures/qualification.js';
import { requestFor, storedFor } from '../fixtures/gateway.js';

/**
 * T13-016: the gateway and the command answer alike for the same input (S13-DR-033). For any
 * input without a competing current record (the gateway runs after the write, when the record
 * itself is current), the gateway allows exactly when the command's check permits, and a
 * permitted answer carries the command's validity, restriction count and conditions.
 */
type Input = DispositionInput;
const setStatus = (input: Input, key: string, status: 'ACTIVE' | 'WAIVED'): Input => ({
  ...input,
  obligations: input.obligations.map((o) => (o.key === key ? { ...o, status } : o)),
});
const CHANGES: readonly ((i: Input) => Input)[] = [
  (i) => ({ ...i, requestedDisposition: 'QUALIFIED' }),
  (i) => ({ ...i, approvals: [...i.approvals, approval(9, 'qualityReviewer', ACCOUNTS.decider)] }),
  (i) => ({ ...i, scope: i.scope && { ...i.scope, review: 'PROPOSED' } }),
  (i) => ({ ...i, contextState: 'CONFLICT' }),
  (i) => ({ ...i, decision: { ...i.decision, route: 'HOLD' } }),
  (i) => setStatus(i, 'containment', 'ACTIVE'),
  (i) => setStatus(i, 'containment', 'WAIVED'),
  (i) => ({ ...i, namedQualityOwner: null }),
  (i) => ({ ...i, conditionFollowUps: [] }),
  (i) => ({ ...i, requestedValidUntil: plusDays(AT, 3) }),
  (i) => ({ ...i, requestedValidUntil: plusDays(AT, 9) }),
  (i) => ({ ...i, evidenceExpiry: plusDays(AT, 2) }),
  (i) => ({ ...i, findingKeys: ['finding-c'] }),
  (i) => ({
    ...i,
    conditionFollowUps: [
      {
        obligationKey: 'effectivenessFollowUp',
        capaLinkId: null,
        jiraIssueId: '10088',
        dueAt: plusDays(AT, 4),
      },
    ],
  }),
];

describe('gateway parity (property)', () => {
  it('agrees with the command check on every input', () => {
    fc.assert(
      fc.property(
        fc.subarray([...CHANGES.keys()]),
        fc.integer({ min: 0, max: 30 }),
        (picked, minutes) => {
          const at = new Date(Date.parse(AT) + minutes * 60_000).toISOString();
          const input = picked
            .map((i) => CHANGES[i])
            .filter((c) => c !== undefined)
            .reduce((acc, change) => change(acc), restrictedInput({ at }));
          const command = checkDisposition(input);
          const stored = storedFor(input);
          const gateway = revalidate(stored, requestFor(stored));
          expect(gateway.allowed).toBe(command.permitted);
          expect(gateway.reasons.map((r) => r.code)).toEqual(
            command.permitted ? [] : command.reasons,
          );
          expect(gateway).toMatchObject(
            command.permitted
              ? {
                  validFrom: command.derived.effectiveFrom,
                  restrictionCount: command.derived.restrictions.length,
                  conditionHandoffs: conditionHandoffs(command.derived),
                  ...(command.derived.validUntil === null
                    ? {}
                    : { validUntil: command.derived.validUntil }),
                }
              : { restrictionCount: 0, conditionHandoffs: [] },
          );
        },
      ),
      { numRuns: 300 },
    );
  });

  it('never allows a record S10 asks about for another run or decision', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 50 }), (n) => {
        const stored = storedFor(restrictedInput());
        const other = requestFor(stored, {
          runId: id('run', n) as Input['decision']['runId'],
        });
        expect(revalidate(stored, other)).toMatchObject({
          allowed: false,
          code: 'CONFLICT_STALE_REVISION',
        });
      }),
    );
  });
});
