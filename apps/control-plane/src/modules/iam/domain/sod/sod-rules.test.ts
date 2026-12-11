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
import { adminSelfGrantControlled } from './rules/admin-self-grant-controlled.rule.js';
import { authorSelfPublish } from './rules/author-self-publish.rule.js';
import { changeDispositionSelfReview } from './rules/change-disposition-self-review.rule.js';
import { distinctApprovers } from './rules/distinct-approvers.rule.js';
import { groupProxyWithoutGrant } from './rules/group-proxy-without-grant.rule.js';
import { SOD_RULES, sodEngine } from './rules/index.js';
import { migrationSelfApproval } from './rules/migration-self-approval.rule.js';
import { performerSoleApprover } from './rules/performer-sole-approver.rule.js';
import { requesterSelfApproval } from './rules/requester-self-approval.rule.js';
import { waiverSelfDecision } from './rules/waiver-self-decision.rule.js';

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

describe('AUTHOR_SELF_PUBLISH (S03-DR-055, S03-AC-018)', () => {
  const AUTHOR = 'acc-author';
  const version = (reviews: { reviewerAccountId: string; outcome: 'APPROVE' | 'REJECT' }[] = []) =>
    ({
      kind: 'PROCEDURE_VERSION',
      procedureId: 'prc_A',
      versionId: 'prv_1',
      ownerAccountIds: [],
      draftAuthorAccountIds: [AUTHOR],
      reviews,
      policies: { requireIndependentReview: true },
      ...LOADED,
    }) satisfies AuthzFacts;

  it('denies an author reviewing their own draft', () => {
    expect(judge(authorSelfPublish, 'procedure.review', version(), [AUTHOR])).toBe('VIOLATION');
    expect(judge(authorSelfPublish, 'procedure.review', version(), [OTHER])).toBe('PASS');
  });

  it('lets an author publish once enough non-authors approved', () => {
    const publish = (facts: AuthzFacts, parameters = {}) =>
      judge(authorSelfPublish, 'procedure.publish', facts, [AUTHOR], { parameters });
    expect(publish(version())).toBe('VIOLATION');
    expect(publish(version([{ reviewerAccountId: AUTHOR, outcome: 'APPROVE' }]))).toBe('VIOLATION');
    expect(publish(version([{ reviewerAccountId: OTHER, outcome: 'REJECT' }]))).toBe('VIOLATION');
    const approved = version([{ reviewerAccountId: OTHER, outcome: 'APPROVE' }]);
    expect(publish(approved)).toBe('PASS');
    expect(publish(approved, { minIndependentApprovals: 2 })).toBe('VIOLATION');
    expect(judge(authorSelfPublish, 'procedure.read', approved, [AUTHOR])).toBe('NOT_APPLICABLE');
  });

  it('is enforced by the procedure policy', () => {
    expect(authorSelfPublish.procedureForbids(version())).toBe(true);
    expect(authorSelfPublish.procedureForbids({ ...version(), policies: {} })).toBe(false);
  });
});

describe('GROUP_PROXY_WITHOUT_GRANT (S03-DR-039, S03-AC-019)', () => {
  const viaGroup = (memberDecisionGrant: boolean): MappingMembership => ({
    mappingKey: 'finance-approvers',
    via: 'GROUP',
    groupId: 'grp-finance',
    memberDecisionGrant,
  });
  const direct: MappingMembership = {
    mappingKey: 'finance-approvers',
    via: 'DIRECT',
    memberDecisionGrant: false,
  };
  const decide = (
    membership: MappingMembership | null,
    permission: PermissionKey = 'approval.decide',
  ) => judge(groupProxyWithoutGrant, permission, approval(), [OTHER], { membership });

  it('denies a decision through a group without a decision grant', () => {
    expect(decide(viaGroup(false))).toBe('VIOLATION');
    expect(decide(viaGroup(true))).toBe('PASS');
    expect(decide(direct)).toBe('PASS');
  });

  it('leaves task work and unbound permissions alone', () => {
    expect(decide(viaGroup(false), 'evidence.submit')).toBe('NOT_APPLICABLE');
    expect(decide(null)).toBe('NOT_APPLICABLE');
  });
});

describe('DISTINCT_APPROVERS (S03-DR-057)', () => {
  const sets: ExecutionFacts['policies'] = {
    distinctApproverSets: [['qualityReview', 'complianceReview']],
  };
  const node = (
    nodeId: string,
    related: Record<string, string[]>,
    policies: ExecutionFacts['policies'] = sets,
  ) =>
    approval({
      nodeId,
      approversOfRelatedNodes: related,
      execution: execution({ policies }),
    });

  it('denies a second decision within an independent set', () => {
    const facts = node('complianceReview', { qualityReview: [OTHER] });
    expect(judge(distinctApprovers, 'approval.decide', facts, [OTHER])).toBe('VIOLATION');
    expect(judge(distinctApprovers, 'approval.decide', facts, [REQUESTER])).toBe('PASS');
  });

  it('does not apply outside declared sets or to unknown nodes', () => {
    expect(judge(distinctApprovers, 'approval.decide', node('financeApproval', {}), [OTHER])).toBe(
      'NOT_APPLICABLE',
    );
    expect(
      judge(distinctApprovers, 'approval.decide', node('qualityReview', {}, {}), [OTHER]),
    ).toBe('NOT_APPLICABLE');
    expect(judge(distinctApprovers, 'approval.decide', node('qualityReview', {}), [OTHER])).toBe(
      'PASS',
    );
    expect(distinctApprovers.procedureForbids(node('qualityReview', {}))).toBe(true);
  });
});

describe('WAIVER_SELF_DECISION, MIGRATION_SELF_APPROVAL, CHANGE_DISPOSITION_SELF_REVIEW (S03-DR-058)', () => {
  it('denies the waiver requester and the deviation raiser', () => {
    const waiver: AuthzFacts = {
      kind: 'WAIVER',
      waiverId: 'wvr_1',
      requestedByAccountId: 'acc-asker',
      deviationRaisedByAccountId: 'acc-raiser',
      ...LOADED,
    };
    expect(judge(waiverSelfDecision, 'waiver.decide', waiver, ['acc-asker'])).toBe('VIOLATION');
    expect(judge(waiverSelfDecision, 'waiver.decide', waiver, ['acc-raiser'])).toBe('VIOLATION');
    expect(judge(waiverSelfDecision, 'waiver.decide', waiver, [OTHER])).toBe('PASS');
    expect(judge(waiverSelfDecision, 'waiver.request', waiver, ['acc-asker'])).toBe(
      'NOT_APPLICABLE',
    );
  });

  it('denies the plan author when a second review is required', () => {
    const plan = (secondReviewRequired: boolean): AuthzFacts => ({
      kind: 'MIGRATION_PLAN',
      planId: 'mpl_1',
      plannedByAccountId: 'acc-planner',
      secondReviewRequired,
      execution: execution({ policies: { secondReviewFor: ['MIGRATION'] } }),
      ...LOADED,
    });
    expect(judge(migrationSelfApproval, 'migration.approve', plan(true), ['acc-planner'])).toBe(
      'VIOLATION',
    );
    expect(judge(migrationSelfApproval, 'migration.approve', plan(true), [OTHER])).toBe('PASS');
    expect(judge(migrationSelfApproval, 'migration.approve', plan(false), ['acc-planner'])).toBe(
      'NOT_APPLICABLE',
    );
    expect(migrationSelfApproval.procedureForbids(plan(true))).toBe(true);
  });

  it('denies the classifier disposing a change that needs a second review', () => {
    const impact = (secondReviewRequired: boolean): AuthzFacts => ({
      kind: 'CHANGE_IMPACT',
      id: 'chi_1',
      procedureIds: ['prc_A'],
      ownerAccountIds: [],
      classifiedByAccountId: 'acc-classifier',
      secondReviewRequired,
      ...LOADED,
    });
    const dispose = (facts: AuthzFacts, subject: string) =>
      judge(changeDispositionSelfReview, 'change.dispose', facts, [subject]);
    expect(dispose(impact(true), 'acc-classifier')).toBe('VIOLATION');
    expect(dispose(impact(true), OTHER)).toBe('PASS');
    expect(dispose(impact(false), 'acc-classifier')).toBe('NOT_APPLICABLE');
  });
});

describe('ADMIN_SELF_GRANT_CONTROLLED (S03-DR-059)', () => {
  type RoleFacts = Extract<AuthzFacts, { kind: 'ROLE' }>;
  const role = (
    grantsControlled: boolean,
    grantee?: NonNullable<RoleFacts['grantee']>,
  ): RoleFacts => ({
    kind: 'ROLE',
    roleId: 'rol_1',
    roleKey: 'QUALITY_APPROVER',
    grantsControlled,
    ...(grantee === undefined ? {} : { grantee }),
    ...LOADED,
  });
  const user = (id: string) => ({ type: 'USER' as const, id, memberAccountIds: [] });
  const group = (members: string[]) => ({
    type: 'GROUP' as const,
    id: 'grp-quality',
    memberAccountIds: members,
  });
  const grant = (facts: AuthzFacts, subject: string) =>
    judge(adminSelfGrantControlled, 'roles.manage', facts, [subject]);

  it('flags a self-grant of a controlled role, directly or through a group', () => {
    expect(grant(role(true, user(REQUESTER)), REQUESTER)).toBe('VIOLATION');
    expect(grant(role(true, group([OTHER, REQUESTER])), REQUESTER)).toBe('VIOLATION');
  });

  it('passes a grant to someone else, or of a role without controlled permissions', () => {
    expect(grant(role(true, user(OTHER)), REQUESTER)).toBe('PASS');
    expect(grant(role(true, group([OTHER])), REQUESTER)).toBe('PASS');
    expect(grant(role(false, user(REQUESTER)), REQUESTER)).toBe('PASS');
  });

  it('flags a self-grant of a mapping that binds controlled decisions (T03-017)', () => {
    const mapping = (
      grantsControlled: boolean,
      grantee: NonNullable<RoleFacts['grantee']>,
    ): AuthzFacts => ({
      kind: 'ROLE_MAPPING',
      mappingId: 'rmp_1',
      mappingKey: 'finance-approvers',
      grantsControlled,
      grantee,
      ...LOADED,
    });
    expect(grant(mapping(true, user(REQUESTER)), REQUESTER)).toBe('VIOLATION');
    expect(grant(mapping(true, group([REQUESTER])), REQUESTER)).toBe('VIOLATION');
    expect(grant(mapping(true, user(OTHER)), REQUESTER)).toBe('PASS');
    expect(grant(mapping(false, user(REQUESTER)), REQUESTER)).toBe('PASS');
  });

  it('applies only to roles.manage on a role with a grantee', () => {
    expect(grant(role(true), REQUESTER)).toBe('NOT_APPLICABLE');
    expect(
      judge(adminSelfGrantControlled, 'tenant.admin', role(true, user(REQUESTER)), [REQUESTER]),
    ).toBe('NOT_APPLICABLE');
    expect(grant({ kind: 'GENERIC', ...LOADED }, REQUESTER)).toBe('NOT_APPLICABLE');
  });
});

describe('SOD_RULES', () => {
  it('has a rule for every key, keyed by itself', () => {
    expect(Object.keys(SOD_RULES).sort()).toEqual([...SOD_RULE_KEYS].sort());
    for (const [key, rule] of Object.entries(SOD_RULES)) expect(rule.key).toBe(key);
  });

  it('leaves the rules without loaded facts inapplicable', () => {
    const outcomes = sodEngine({
      permission: 'roles.manage',
      subjects: [OTHER],
      facts: { kind: 'GENERIC', ...LOADED },
      policies: [],
      membership: null,
    });
    expect(outcomes.every((o) => o.result === 'NOT_APPLICABLE')).toBe(true);
  });
});
