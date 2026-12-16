import type { HumanStepView, Instant } from '@procedureos/contracts';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { sodEngine } from '../../../src/modules/iam/index.js';
import type { SodOutcome } from '../../../src/modules/iam/index.js';
import {
  buildApprovalFacts,
  buildStepActorFacts,
  coveredPerformers,
} from '../../../src/modules/work/domain/sod-facts.js';
import type { EvidenceSubmitter } from '../../../src/modules/work/domain/sod-facts.js';
import { approvalStep, decision, runOf, singlePolicy } from '../approval-fixtures.js';

/*
 * T11-007: the facts S11 assembles make S03's own SoD engine deny every actor who requested,
 * initiated, performed covered work or submitted covered evidence, however the actor reaches the
 * approver mapping (S11-AC-021/022, IAM-005). The engine is S03's (`sodEngine`) with the tenant
 * defaults; S11 has no SoD rules of its own.
 */

const NOW = '2026-12-16T10:00:00.000Z' as Instant;
const policy = singlePolicy(); // covers independentQuality; forbidPerformersOf collectContainment
const OBLIGATIONS = approvalStep().obligations;
const oblOf = (key: string) => OBLIGATIONS.find((o) => o.key === key)?.obligationId ?? key;

type Membership = { via: 'DIRECT' | 'GROUP'; memberDecisionGrant: boolean };

function violations(
  step: HumanStepView,
  actor: string,
  submitters: readonly EvidenceSubmitter[],
  membership: Membership = { via: 'DIRECT', memberDecisionGrant: true },
): SodOutcome[] {
  const [slot] = policy.slots;
  if (slot === undefined) throw new Error('policy without a slot');
  const { facts } = buildApprovalFacts({
    step,
    policy,
    slot,
    actorAccountId: actor,
    records: [],
    submitters,
    now: NOW,
  });
  return sodEngine({
    permission: 'approval.decide',
    subjects: [actor],
    facts,
    policies: [],
    membership: { mappingKey: slot.mappingKey, ...membership },
  }).filter((o) => o.mode === 'ENFORCE' && o.result === 'VIOLATION');
}

const ACCOUNTS = ['acct-1', 'acct-2', 'acct-3', 'acct-4', 'acct-5', 'acct-6'] as const;
const account = fc.constantFrom(...ACCOUNTS);
const scenario = fc.record({
  requester: fc.option(account, { nil: undefined }),
  initiator: fc.option(account, { nil: undefined }),
  performers: fc.array(
    fc.record({
      nodeId: fc.constantFrom('collectContainment', 'inspectBatch', 'scopeIdentityReview'),
      accountId: account,
      obligationKeys: fc.subarray(['independentQuality', 'containment', 'supplierIdentity']),
    }),
    { maxLength: 4 },
  ),
  submitters: fc.array(
    fc.record({ key: fc.constantFrom('independentQuality', 'containment'), accountId: account }),
    { maxLength: 3 },
  ),
  actor: account,
  membership: fc.constantFrom<Membership>(
    { via: 'DIRECT', memberDecisionGrant: true },
    { via: 'DIRECT', memberDecisionGrant: false },
    { via: 'GROUP', memberDecisionGrant: true },
    { via: 'GROUP', memberDecisionGrant: false },
  ),
});

describe('SoD facts against the S03 engine (property)', () => {
  it('denies exactly the requester, initiator, covered performers and covered submitters', () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const step = approvalStep({
          run: runOf({
            ...(s.requester === undefined ? {} : { requester: s.requester }),
            ...(s.initiator === undefined ? {} : { initiator: s.initiator }),
          }),
          performerFacts: s.performers.map((p, i) => ({
            ...p,
            stepId: `stp_01JF00000000000000000000${String(10 + i)}` as HumanStepView['stepId'],
          })),
        });
        const submitters = s.submitters.map((x) => ({
          obligationId: oblOf(x.key),
          accountId: x.accountId,
        }));
        const barred = new Set<string>();
        if (s.requester !== undefined) barred.add(s.requester);
        if (s.initiator !== undefined) barred.add(s.initiator);
        for (const p of s.performers) {
          if (
            p.nodeId === 'collectContainment' ||
            p.obligationKeys.includes('independentQuality')
          ) {
            barred.add(p.accountId);
          }
        }
        for (const x of s.submitters) if (x.key === 'independentQuality') barred.add(x.accountId);

        const found = violations(step, s.actor, submitters, s.membership);
        const rules = found.map((v) => v.rule);
        // A barred account is refused however it reaches the mapping: groups count too.
        expect(
          rules.includes('REQUESTER_SELF_APPROVAL') || rules.includes('PERFORMER_SOLE_APPROVER'),
        ).toBe(barred.has(s.actor));
        expect(rules.includes('GROUP_PROXY_WITHOUT_GRANT')).toBe(
          s.membership.via === 'GROUP' && !s.membership.memberDecisionGrant,
        );
      }),
      { numRuns: 300 },
    );
  });
});

describe('SoD facts cases', () => {
  it('denies the requester who is also a mapped approver (S11-AC-021)', () => {
    const step = approvalStep();
    expect(violations(step, 'acct-requester', []).map((v) => v.rule)).toEqual([
      'REQUESTER_SELF_APPROVAL',
    ]);
    expect(violations(step, 'acct-initiator', []).map((v) => v.rule)).toEqual([
      'REQUESTER_SELF_APPROVAL',
    ]);
    expect(violations(step, 'acct-q', [])).toEqual([]);
  });

  it('denies the performer of covered work as sole approver (S11-AC-022, single slot)', () => {
    const step = approvalStep({
      performerFacts: [
        {
          nodeId: 'collectContainment',
          stepId: 'stp_01JF0000000000000000000010',
          accountId: 'acct-p',
          obligationKeys: ['containment'],
        },
      ],
    });
    expect(violations(step, 'acct-p', []).map((v) => v.rule)).toEqual(['PERFORMER_SOLE_APPROVER']);
  });

  it('denies whoever submitted evidence for a covered obligation, not for another one', () => {
    const step = approvalStep();
    const submitters = [
      { obligationId: oblOf('independentQuality'), accountId: 'acct-author' },
      { obligationId: oblOf('containment'), accountId: 'acct-other' },
    ];
    expect(coveredPerformers(step, policy, submitters)).toEqual(['acct-author']);
    expect(violations(step, 'acct-author', submitters).map((v) => v.rule)).toEqual([
      'PERFORMER_SOLE_APPROVER',
    ]);
    expect(violations(step, 'acct-other', submitters)).toEqual([]);
  });

  it('carries prior counted approvers and the sole-approver reading (S11-DR-031/037)', () => {
    const [slot] = policy.slots;
    if (slot === undefined) throw new Error('policy without a slot');
    const prior = decision({ n: 1, outcome: 'APPROVE', actor: 'acct-u' });
    const { facts, sod } = buildApprovalFacts({
      step: approvalStep({
        performerFacts: [
          {
            nodeId: 'collectContainment',
            stepId: 'stp_01JF0000000000000000000010',
            accountId: 'acct-u',
            obligationKeys: [],
          },
        ],
      }),
      policy,
      slot,
      actorAccountId: 'acct-u',
      records: [prior],
      submitters: [],
      now: NOW,
    });
    expect(facts).toMatchObject({
      kind: 'APPROVAL',
      approvalRoleBinding: 'role-mapping:supplier-quality',
      requiredApprovals: 1,
      existingApprovals: [{ accountId: 'acct-u', outcome: 'APPROVE' }],
      coveredPerformerAccountIds: ['acct-u'],
      execution: {
        requesterAccountId: 'acct-requester',
        initiatorAccountId: 'acct-initiator',
        policies: {
          requesterSelfApproval: 'forbidden',
          evidencePerformerSoleApproval: 'forbidden',
        },
      },
    });
    expect(sod).toMatchObject({ priorApproverAccountIds: ['acct-u'], wouldBeSoleApprover: true });
  });

  it('falls back to the initiator without a requester, and skips the rule without either', () => {
    const noRequester = approvalStep({ run: runOf({ initiator: 'acct-initiator' }) });
    expect(violations(noRequester, 'acct-initiator', []).map((v) => v.rule)).toEqual([
      'REQUESTER_SELF_APPROVAL',
    ]);
    expect(violations(approvalStep({ run: runOf({}) }), 'acct-initiator', [])).toEqual([]);
  });

  it('builds STEP facts with the performers and the procedure policy', () => {
    const facts = buildStepActorFacts({
      step: approvalStep(),
      actorAccountId: 'acct-a',
      roleBinding: 'inspectors',
      policies: { requesterSelfApproval: 'forbidden' },
      now: NOW,
    });
    expect(facts).toMatchObject({
      kind: 'STEP',
      assigneeAccountIds: ['acct-a'],
      taskRoleBinding: 'inspectors',
      execution: { policies: { requesterSelfApproval: 'forbidden' } },
    });
  });
});
