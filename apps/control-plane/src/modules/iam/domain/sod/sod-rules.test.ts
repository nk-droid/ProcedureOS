import { SOD_RULE_KEYS } from '@procedureos/contracts';
import type {
  AuthzFacts,
  ExecutionFacts,
  Instant,
  PermissionKey,
  PolicySnapshotSodPolicy,
  SodRuleKey,
} from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import type { MappingMembership } from '../evaluator/sod.js';
import { createSodEngine, effectiveSod } from './engine.js';
import type { SodRule } from './rule.js';
import { performerSoleApprover } from './rules/performer-sole-approver.rule.js';
import { requesterSelfApproval } from './rules/requester-self-approval.rule.js';

const LOADED = { loadedAt: '2026-12-11T10:00:00.000Z' as Instant, loadedBy: 'test' };
const REQUESTER = 'acc-requester';
const INITIATOR = 'acc-initiator';
const PERFORMER = 'acc-performer';
const OTHER = 'acc-other';

const execution = (overrides: Partial<ExecutionFacts> = {}): ExecutionFacts => ({
  runId: 'run_1',
  procedureId: 'prc_A',
  versionId: 'prv_1',
  requesterAccountId: REQUESTER,
  initiatorAccountId: INITIATOR,
  ownerAccountIds: [],
  participantAccountIds: [],
  procedureOwnerAccountIds: [],
  policies: {},
  ...overrides,
});

type ApprovalFacts = Extract<AuthzFacts, { kind: 'APPROVAL' }>;

const approval = (overrides: Partial<ApprovalFacts> = {}): ApprovalFacts => ({
  kind: 'APPROVAL',
  stepId: 'stp_1',
  nodeId: 'financeApproval',
  approvalRoleBinding: 'role-mapping:finance-approvers',
  requiredApprovals: 1,
  existingApprovals: [],
  coveredPerformerAccountIds: [PERFORMER],
  approversOfRelatedNodes: {},
  execution: execution(),
  ...LOADED,
  ...overrides,
});

const evidence = (submittedBy: string): AuthzFacts => ({
  kind: 'EVIDENCE',
  evidenceId: 'evd_1',
  submittedByAccountId: submittedBy,
  acceptance: 'PENDING',
  ...LOADED,
});

function judge(
  rule: SodRule,
  permission: PermissionKey,
  facts: AuthzFacts,
  subjects: readonly string[],
  options: { parameters?: Record<string, unknown>; membership?: MappingMembership | null } = {},
) {
  return rule.evaluate({
    permission,
    subjects,
    facts,
    membership: options.membership ?? null,
    parameters: options.parameters ?? {},
  });
}

const tenantRule = (
  ruleKey: SodRuleKey,
  mode: 'ENFORCE' | 'DISABLED',
  locked: boolean,
): PolicySnapshotSodPolicy => ({
  ruleKey,
  scope: { kind: 'TENANT' },
  mode,
  locked,
  parameters: {},
});

const procedureRule = (
  ruleKey: SodRuleKey,
  mode: 'ENFORCE' | 'DISABLED',
  procedureId = 'prc_A',
): PolicySnapshotSodPolicy => ({
  ruleKey,
  scope: { kind: 'PROCEDURE', id: procedureId },
  mode,
  locked: false,
  parameters: {},
});

describe('REQUESTER_SELF_APPROVAL (S03-DR-053)', () => {
  it('denies the requester and the initiator, both fields checked (S03-AC-016)', () => {
    const decide = (subject: string, parameters = {}) =>
      judge(requesterSelfApproval, 'approval.decide', approval(), [subject], { parameters });
    expect(decide(REQUESTER)).toBe('VIOLATION');
    expect(decide(INITIATOR)).toBe('VIOLATION');
    expect(decide(INITIATOR, { includeInitiator: false })).toBe('PASS');
    expect(decide(OTHER)).toBe('PASS');
  });

  it('covers waiver and qualification decisions and nothing else', () => {
    const waiver: AuthzFacts = {
      kind: 'WAIVER',
      waiverId: 'wvr_1',
      requestedByAccountId: OTHER,
      deviationRaisedByAccountId: OTHER,
      execution: execution(),
      ...LOADED,
    };
    expect(judge(requesterSelfApproval, 'waiver.decide', waiver, [REQUESTER])).toBe('VIOLATION');
    expect(judge(requesterSelfApproval, 'execution.read', approval(), [REQUESTER])).toBe(
      'NOT_APPLICABLE',
    );
    const noExecution: AuthzFacts = { kind: 'QUALIFICATION_RECORD', id: 'qrc_1', ...LOADED };
    expect(judge(requesterSelfApproval, 'qualification.decide', noExecution, [REQUESTER])).toBe(
      'NOT_APPLICABLE',
    );
  });
});

describe('PERFORMER_SOLE_APPROVER (S03-DR-054)', () => {
  const decide = (facts: ApprovalFacts, subject = PERFORMER) =>
    judge(performerSoleApprover, 'approval.decide', facts, [subject]);

  it('denies a performer when one approval is required (S03-AC-017)', () => {
    expect(decide(approval())).toBe('VIOLATION');
    expect(decide(approval(), OTHER)).toBe('PASS');
  });

  it('allows a performer when a non-performer already approved (S03-AC-017)', () => {
    const one = (accountId: string) =>
      approval({ requiredApprovals: 2, existingApprovals: [{ accountId, outcome: 'APPROVE' }] });
    expect(decide(one(OTHER))).toBe('PASS');
    expect(decide(one('acc-performer-2'))).toBe('PASS');
    const twoPerformers = approval({
      requiredApprovals: 2,
      coveredPerformerAccountIds: [PERFORMER, 'acc-performer-2'],
      existingApprovals: [{ accountId: 'acc-performer-2', outcome: 'APPROVE' }],
    });
    expect(decide(twoPerformers)).toBe('VIOLATION');
    expect(decide(approval({ requiredApprovals: 2 }))).toBe('PASS');
  });

  it('ignores rejections when counting the approvals so far', () => {
    const rejected = approval({
      requiredApprovals: 2,
      existingApprovals: [{ accountId: OTHER, outcome: 'REJECT' }],
    });
    expect(decide(rejected)).toBe('PASS');
  });

  it('denies an evidence submitter assessing it', () => {
    expect(judge(performerSoleApprover, 'evidence.assess', evidence(PERFORMER), [PERFORMER])).toBe(
      'VIOLATION',
    );
    expect(judge(performerSoleApprover, 'evidence.assess', evidence(OTHER), [PERFORMER])).toBe(
      'PASS',
    );
    expect(judge(performerSoleApprover, 'execution.read', approval(), [PERFORMER])).toBe(
      'NOT_APPLICABLE',
    );
  });
});

describe('effective mode (S03-DR-060)', () => {
  const facts = approval();

  it('takes the tenant rule, or the seeded default, or enforces a rule it cannot find', () => {
    const disabled = [tenantRule('REQUESTER_SELF_APPROVAL', 'DISABLED', false)];
    expect(effectiveSod(requesterSelfApproval, disabled, facts).mode).toBe('DISABLED');
    expect(effectiveSod(requesterSelfApproval, [], facts)).toEqual({
      mode: 'ENFORCE',
      parameters: { includeInitiator: true },
    });
  });

  it('lets a procedure relax only an unlocked rule, and always tighten one', () => {
    const relaxed = (locked: boolean) => [
      tenantRule('REQUESTER_SELF_APPROVAL', 'ENFORCE', locked),
      procedureRule('REQUESTER_SELF_APPROVAL', 'DISABLED'),
    ];
    expect(effectiveSod(requesterSelfApproval, relaxed(false), facts).mode).toBe('DISABLED');
    expect(effectiveSod(requesterSelfApproval, relaxed(true), facts).mode).toBe('ENFORCE');
    const otherProcedure = [
      tenantRule('REQUESTER_SELF_APPROVAL', 'ENFORCE', false),
      procedureRule('REQUESTER_SELF_APPROVAL', 'DISABLED', 'prc_B'),
    ];
    expect(effectiveSod(requesterSelfApproval, otherProcedure, facts).mode).toBe('ENFORCE');
    const tightened = [
      tenantRule('REQUESTER_SELF_APPROVAL', 'DISABLED', false),
      procedureRule('REQUESTER_SELF_APPROVAL', 'ENFORCE'),
    ];
    expect(effectiveSod(requesterSelfApproval, tightened, facts).mode).toBe('ENFORCE');
  });

  it('enforces a rule the procedure policy forbids', () => {
    const disabled = [tenantRule('REQUESTER_SELF_APPROVAL', 'DISABLED', false)];
    const forbidding = approval({
      execution: execution({ policies: { requesterSelfApproval: 'forbidden' } }),
    });
    expect(effectiveSod(requesterSelfApproval, disabled, forbidding).mode).toBe('ENFORCE');
    const performerPolicy = approval({
      execution: execution({ policies: { evidencePerformerSoleApproval: 'forbidden' } }),
    });
    expect(
      effectiveSod(
        performerSoleApprover,
        [tenantRule('PERFORMER_SOLE_APPROVER', 'DISABLED', false)],
        performerPolicy,
      ).mode,
    ).toBe('ENFORCE');
  });
});

describe('createSodEngine', () => {
  const inert = (key: SodRuleKey): SodRule => ({
    key,
    procedureForbids: () => false,
    evaluate: () => 'NOT_APPLICABLE',
  });
  const rules = Object.fromEntries(SOD_RULE_KEYS.map((key) => [key, inert(key)])) as Record<
    SodRuleKey,
    SodRule
  >;
  const engine = createSodEngine({
    ...rules,
    REQUESTER_SELF_APPROVAL: requesterSelfApproval,
    PERFORMER_SOLE_APPROVER: performerSoleApprover,
  });

  it('evaluates every rule in order and records each mode and result', () => {
    const outcomes = engine({
      permission: 'approval.decide',
      subjects: [REQUESTER],
      facts: approval(),
      policies: [],
      membership: null,
    });
    expect(outcomes.map((o) => o.rule)).toEqual(SOD_RULE_KEYS);
    expect(outcomes.slice(0, 2)).toEqual([
      { rule: 'REQUESTER_SELF_APPROVAL', mode: 'ENFORCE', result: 'VIOLATION' },
      { rule: 'PERFORMER_SOLE_APPROVER', mode: 'ENFORCE', result: 'PASS' },
    ]);
    expect(outcomes.find((o) => o.rule === 'ADMIN_SELF_GRANT_CONTROLLED')?.mode).toBe('DISABLED');
  });
});
