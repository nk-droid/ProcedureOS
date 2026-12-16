import { describe, expect, it } from 'vitest';
import { checkDisposition } from '../../src/domain/disposition/check-disposition.js';
import { AT, plusDays, restrictedInput } from '../fixtures/qualification.js';

/** T13-014/T13-015: the restrictions a permitted restricted disposition carries (S13-DR-046/047). */
describe('reference restrictions (synthetic F-ADVERSE data)', () => {
  it('yields four restrictions with a seven-day validity', () => {
    const outcome = checkDisposition(restrictedInput());
    expect(outcome.permitted).toBe(true);
    if (!outcome.permitted) return;
    const { derived } = outcome;
    expect(derived.effectiveFrom).toBe(AT);
    expect(derived.validUntil).toBe(plusDays(AT, 7));
    expect(derived.restrictions.map((r) => r.kind)).toEqual([
      'PERMITTED_USE',
      'RECEIVING_INSPECTION_REQUIRED',
      'NAMED_QUALITY_OWNER',
      'EFFECTIVENESS_FOLLOW_UP',
    ]);
    for (const restriction of derived.restrictions) {
      expect(restriction.validUntil).toBe(plusDays(AT, 7));
    }
    expect(derived.restrictions.map((r) => r.parameters)).toEqual([
      { kind: 'PERMITTED_USE', use: 'PILOT_SUPPLY_ONLY' },
      {
        kind: 'RECEIVING_INSPECTION_REQUIRED',
        inspectionPlanRef: 'inspection-plan:receiving-enhanced',
      },
      {
        kind: 'NAMED_QUALITY_OWNER',
        roleKey: 'qualityReviewer',
        accountId: '557058:quality-owner',
      },
      {
        kind: 'EFFECTIVENESS_FOLLOW_UP',
        findingKeys: ['finding-a', 'finding-b'],
        capaRefs: ['cap_01JF0000000000000000000001'],
        verificationContractRef: 'evidence:capa-effectiveness@1.0.0',
      },
    ]);
  });

  it('makes the follow-up an ongoing condition with owner, due date and breach policy', () => {
    const outcome = checkDisposition(restrictedInput());
    if (!outcome.permitted) throw new Error('expected a permitted outcome');
    const conditions = outcome.derived.restrictions.filter((r) => r.condition !== null);
    expect(conditions).toHaveLength(1);
    expect(conditions[0]).toMatchObject({
      owner: { type: 'USER', accountId: '557058:control-owner' },
      condition: {
        obligationId: 'obl_01JF0000000000000000000003',
        obligationKey: 'effectivenessFollowUp',
        // P7D from the decision, capped at the record's end.
        dueAt: plusDays(AT, 7),
        breachPolicy: 'ON_HOLD',
        followUp: { capaLinkId: 'cap_01JF0000000000000000000001' },
      },
    });
  });

  it('keeps a due date the decider set within the validity window', () => {
    const input = restrictedInput({
      conditionFollowUps: [
        {
          obligationKey: 'effectivenessFollowUp',
          capaLinkId: null,
          jiraIssueId: '10088',
          dueAt: plusDays(AT, 5),
        },
      ],
    });
    const outcome = checkDisposition(input);
    if (!outcome.permitted) throw new Error('expected a permitted outcome');
    const condition = outcome.derived.restrictions.at(-1);
    expect(condition?.condition).toMatchObject({
      dueAt: plusDays(AT, 5),
      followUp: { jiraIssueId: '10088' },
    });
    expect(condition?.parameters).toMatchObject({ capaRefs: ['jira-issue:10088'] });
  });

  it('omits the optional restrictions the policy does not require', () => {
    const base = restrictedInput();
    const policy = base.policy.restrictionPolicy;
    if (policy === null) throw new Error('reference policy expected');
    const input = restrictedInput({
      policy: {
        ...base.policy,
        restrictionPolicy: {
          ...policy,
          requireReceivingInspection: false,
          requireNamedQualityOwner: false,
        },
      },
    });
    const outcome = checkDisposition(input);
    expect(outcome.permitted && outcome.derived.restrictions.map((r) => r.kind)).toEqual([
      'PERMITTED_USE',
      'EFFECTIVENESS_FOLLOW_UP',
    ]);
  });
});
