import { DEFAULT_PUBLICATION_POLICY } from '@procedureos/contracts';
import type {
  AuthzDecision,
  AuthzFacts,
  ExecutionFacts,
  Instant,
  PermissionKey,
  PolicySnapshotMember,
  PolicySnapshotRoleMapping,
  Principal,
  ResourceRef,
  RoleTemplateKey,
  TenantId,
} from '@procedureos/contracts';
import { describe, expect, it, vi } from 'vitest';
import { buildPolicySnapshot } from '../policy-snapshot.js';
import { TEMPLATE_ROLE_SEEDS } from '../seed-defaults.js';
import { sodEngine } from '../sod/rules/index.js';
import { compilePolicy } from './compiled-policy.js';
import { authzAuditFragment } from './decision.js';
import type { CompiledPolicy } from './compiled-policy.js';
import { evaluate, evaluateReach } from './evaluate.js';
import type { EvaluationInput, GroupMembershipView, ReachInput } from './evaluate.js';
import { factsDigest } from './facts.js';
import type { SodEvaluator } from './sod.js';

const TENANT: TenantId = 'tnt_01JF0000000000000000000001';
const NOW = '2026-12-11T10:00:00.000Z' as Instant;
const EARLIER = '2026-12-01T00:00:00.000Z' as Instant;
const LATER = '2026-12-31T00:00:00.000Z' as Instant;
const U = 'acc-u';
const OTHER = 'acc-other';
const LOADED = { loadedAt: NOW, loadedBy: 'test' };

type Member = {
  readonly role?: RoleTemplateKey;
  readonly mapping?: string;
  readonly user?: string;
  readonly group?: string;
  readonly procedure?: string;
  readonly validFrom?: Instant;
  readonly validUntil?: Instant | null;
  readonly decisionGrant?: boolean;
};

function policy(
  members: readonly Member[],
  mappings: readonly Partial<PolicySnapshotRoleMapping>[] = [],
): CompiledPolicy {
  const roleMappings: PolicySnapshotRoleMapping[] = mappings.map((m) => ({
    id: `rmp_${m.key ?? 'x'}`,
    key: 'x',
    purpose: 'APPROVAL',
    requiredPermissions: [],
    status: 'ACTIVE',
    ...m,
  }));
  const snapshotMembers: PolicySnapshotMember[] = members.map((m, i) => ({
    id: `rmb_${String(i).padStart(4, '0')}`,
    target:
      m.mapping === undefined
        ? { kind: 'ROLE', id: `rol_${m.role ?? 'PARTICIPANT'}` }
        : { kind: 'ROLE_MAPPING', id: `rmp_${m.mapping}` },
    principal:
      m.group === undefined ? { type: 'USER', id: m.user ?? U } : { type: 'GROUP', id: m.group },
    scope: m.procedure === undefined ? { kind: 'TENANT' } : { kind: 'PROCEDURE', id: m.procedure },
    validFrom: m.validFrom ?? EARLIER,
    validUntil: m.validUntil ?? null,
    memberDecisionGrant: m.decisionGrant ?? false,
  }));
  const snapshot = buildPolicySnapshot({
    tenantId: TENANT,
    templateVersion: 1,
    roles: TEMPLATE_ROLE_SEEDS.map((seed) => ({
      id: `rol_${seed.key}`,
      key: seed.key,
      kind: 'TEMPLATE',
      status: 'ACTIVE',
      permissions: seed.permissions,
    })),
    members: snapshotMembers,
    roleMappings,
    sodPolicies: [],
    delegations: [],
    appContextGrants: [],
    publicationPolicy: DEFAULT_PUBLICATION_POLICY,
  });
  return compilePolicy(snapshot, { id: 'apv_0001', no: 3 });
}

const PROCEDURE_A = 'prc_A';
const PROCEDURE_B = 'prc_B';

const procedure = (id = PROCEDURE_A, owners: string[] = []): AuthzFacts => ({
  kind: 'PROCEDURE',
  procedureId: id,
  ownerAccountIds: owners,
  ...LOADED,
});

const execution = (overrides: Partial<ExecutionFacts> = {}): ExecutionFacts => ({
  runId: 'run_1',
  procedureId: PROCEDURE_A,
  versionId: 'prv_1',
  requesterAccountId: OTHER,
  initiatorAccountId: OTHER,
  ownerAccountIds: [],
  participantAccountIds: [],
  procedureOwnerAccountIds: [],
  policies: {},
  ...overrides,
});

type ApprovalFacts = Extract<AuthzFacts, { kind: 'APPROVAL' }>;

const approval = (
  binding = 'role-mapping:finance-approvers',
  overrides: Partial<ApprovalFacts> = {},
): AuthzFacts => ({
  kind: 'APPROVAL',
  stepId: 'stp_1',
  nodeId: 'financeApproval',
  approvalRoleBinding: binding,
  requiredApprovals: 1,
  existingApprovals: [],
  coveredPerformerAccountIds: [],
  approversOfRelatedNodes: {},
  execution: execution(),
  ...LOADED,
  ...overrides,
});

const ref = (kind: ResourceRef['kind'], id = 'res_1'): ResourceRef => ({ kind, id });
const user: Principal = { type: 'USER', accountId: U };

function run(
  p: CompiledPolicy | null,
  permission: PermissionKey,
  resource: ResourceRef,
  facts: AuthzFacts | undefined,
  overrides: Partial<EvaluationInput> = {},
) {
  return evaluate({
    tenantId: TENANT,
    tenantStatus: 'ACTIVE',
    policy: p,
    principal: user,
    standing: { status: 'ACTIVE', accountType: 'atlassian' },
    permission,
    controlled: false,
    resource,
    facts,
    sod: () => [],
    now: NOW,
    ...overrides,
  });
}

function decided(result: ReturnType<typeof evaluate>): AuthzDecision {
  if (result.kind !== 'DECIDED') throw new Error(`expected a decision, got ${result.kind}`);
  return result.decision;
}

const outcome = (result: ReturnType<typeof evaluate>) => {
  const d = decided(result);
  return [d.allowed, d.code ?? null, d.reasons];
};

const ALLOWED = [true, null, ['GRANT_VIA_ROLE']];
const denied = (reason: string) => [false, 'FORBIDDEN', [reason]];
const TENANT_REF = ref('TENANT', TENANT);

describe('deny by default (S03-DR-041)', () => {
  const author = policy([{ role: 'PROCEDURE_AUTHOR' }]);

  it('denies a user without roles', () => {
    expect(outcome(run(policy([]), 'procedure.read', ref('PROCEDURE'), procedure()))).toEqual(
      denied('NO_GRANT'),
    );
  });

  it('denies an unknown permission', () => {
    const unknown = 'procedure.teleport' as PermissionKey;
    expect(outcome(run(author, unknown, ref('PROCEDURE'), procedure()))).toEqual(
      denied('NO_GRANT'),
    );
  });

  it('denies a resource without facts, with facts of another kind, or of another tenant', () => {
    expect(outcome(run(author, 'procedure.read', ref('PROCEDURE'), undefined))).toEqual(
      denied('NO_GRANT'),
    );
    expect(outcome(run(author, 'procedure.read', ref('PROCEDURE'), approval()))).toEqual(
      denied('NO_GRANT'),
    );
    const generic: AuthzFacts = { kind: 'GENERIC', procedureIds: [PROCEDURE_A], ...LOADED };
    expect(outcome(run(author, 'procedure.read', ref('PROCEDURE'), generic))).toEqual(
      denied('NO_GRANT'),
    );
    const foreign = ref('TENANT', 'tnt_01JF0000000000000000000099');
    expect(outcome(run(author, 'agent.use', foreign, undefined))).toEqual(denied('NO_GRANT'));
    expect(outcome(run(author, 'agent.use', TENANT_REF, undefined))).toEqual(ALLOWED);
  });

  it('denies inactive tenants, unknown, inactive and non-Atlassian accounts', () => {
    const read = (overrides: Partial<EvaluationInput>) =>
      outcome(run(author, 'procedure.read', ref('PROCEDURE'), procedure(), overrides));
    expect(read({ tenantStatus: 'SUSPENDED' })).toEqual(denied('TENANT_NOT_ACTIVE'));
    expect(read({ policy: null })).toEqual(denied('TENANT_NOT_ACTIVE'));
    expect(read({ standing: null })).toEqual(denied('PRINCIPAL_INACTIVE'));
    expect(read({ standing: { status: 'INACTIVE', accountType: 'atlassian' } })).toEqual(
      denied('PRINCIPAL_INACTIVE'),
    );
    expect(read({ standing: { status: 'ACTIVE', accountType: 'customer' } })).toEqual(
      denied('PRINCIPAL_INACTIVE'),
    );
  });
});

describe('principal-type gate (S03-DR-043/044)', () => {
  const approver = policy(
    [{ role: 'APPROVER' }, { role: 'PROCEDURE_AUTHOR' }, { mapping: 'finance-approvers' }],
    [{ key: 'finance-approvers' }],
  );

  it('denies an agent every controlled permission (S03-AC-020)', () => {
    const agent: Principal = {
      type: 'AGENT_ON_BEHALF_OF_USER',
      accountId: U,
      agent: 'ROVO',
      toolKey: 'approval.decide',
    };
    const d = decided(
      run(approver, 'approval.decide', ref('APPROVAL'), approval(), {
        principal: agent,
        controlled: true,
      }),
    );
    expect([d.allowed, d.reasons]).toEqual([false, ['AGENT_CONTROLLED_ACTION']]);
    expect(d.trace?.principalType).toBe('AGENT_ON_BEHALF_OF_USER');
    expect(d.evaluatedPrincipal).toBe(`agent:ROVO:approval.decide:user:${U}`);
  });

  it('evaluates an agent with the user grants once agent.use is held', () => {
    const agent: Principal = {
      type: 'AGENT_ON_BEHALF_OF_USER',
      accountId: U,
      agent: 'MCP',
      toolKey: 'procedure.get',
    };
    const read = (p: CompiledPolicy) =>
      outcome(run(p, 'procedure.read', ref('PROCEDURE'), procedure(), { principal: agent }));
    expect(read(policy([{ role: 'PROCEDURE_AUTHOR' }]))).toEqual(ALLOWED);
    expect(read(policy([{ role: 'ORG_ADMIN' }, { role: 'AUDITOR', user: OTHER }]))).toEqual(
      denied('NO_GRANT'),
    );
  });

  it('allows an app only non-controlled work (S03-AC-021)', () => {
    const app: Principal = { type: 'APP', reason: 'SCHEDULED_RECONCILIATION' };
    const refresh = decided(
      run(policy([]), 'source.refresh', ref('SOURCE'), undefined, { principal: app }),
    );
    expect([refresh.allowed, refresh.evaluatedPrincipal]).toEqual([
      true,
      'app:SCHEDULED_RECONCILIATION',
    ]);
    const publish = run(policy([]), 'procedure.publish', ref('PROCEDURE_VERSION'), undefined, {
      principal: app,
      controlled: true,
    });
    expect(outcome(publish)).toEqual(denied('PRINCIPAL_TYPE_NOT_PERMITTED'));
  });

  it('denies a job without a valid continuation', () => {
    const job: Principal = { type: 'SYSTEM_JOB', jobKey: 'applyMigration', onBehalfOf: U };
    expect(
      outcome(
        run(approver, 'migration.approve', ref('MIGRATION_PLAN'), undefined, { principal: job }),
      ),
    ).toEqual(denied('CONTINUATION_INVALID'));
  });

  it('allows a job continuing a recent user decision, for that user and without grants', () => {
    const job: Principal = { type: 'SYSTEM_JOB', jobKey: 'applyMigration', onBehalfOf: U };
    const continueFrom = (occurredAt: Instant) =>
      decided(
        run(policy([]), 'migration.approve', ref('MIGRATION_PLAN'), undefined, {
          principal: job,
          controlled: true,
          continuation: {
            ref: {
              command: 'applyMigration',
              auditEventId: 'aud_01JF0000000000000000000003',
              correlationId: 'cor_01JF0000000000000000000004',
            },
            origin: {
              id: 'aud_01JF0000000000000000000003',
              tenantId: TENANT,
              kind: 'COMMAND',
              result: 'SUCCEEDED',
              controlled: true,
              principal: { type: 'USER', ref: U, onBehalfOf: null, agent: null, toolKey: null },
              evaluatedPrincipal: `user:${U}`,
              command: 'approveMigration',
              occurredAt,
            },
            originPermission: 'migration.approve',
          },
        }),
      );
    const allowed = continueFrom('2026-12-11T09:00:00.000Z' as Instant);
    expect([allowed.allowed, allowed.reasons, allowed.evaluatedPrincipal]).toEqual([
      true,
      [],
      `job:applyMigration:for:${U}`,
    ]);
    expect(allowed.trace).toMatchObject({ principalType: 'SYSTEM_JOB', onBehalfOfAccountId: U });
    const expired = continueFrom(EARLIER);
    expect([expired.allowed, expired.reasons]).toEqual([false, ['CONTINUATION_INVALID']]);
  });
});

describe('grants by scope, constraint and validity (S03-DR-033)', () => {
  it('honours assignment and revocation (S03-AC-010)', () => {
    const save = (p: CompiledPolicy) =>
      outcome(run(p, 'procedure.author', ref('PROCEDURE'), procedure()));
    expect(save(policy([]))).toEqual(denied('NO_GRANT'));
    expect(save(policy([{ role: 'PROCEDURE_AUTHOR' }]))).toEqual(ALLOWED);
    expect(save(policy([{ role: 'PROCEDURE_AUTHOR', validUntil: EARLIER }]))).toEqual(
      denied('NO_GRANT'),
    );
    expect(save(policy([{ role: 'PROCEDURE_AUTHOR', validFrom: LATER }]))).toEqual(
      denied('NO_GRANT'),
    );
    expect(save(policy([{ role: 'PROCEDURE_AUTHOR', validUntil: LATER }]))).toEqual(ALLOWED);
  });

  it('limits procedure-scoped grants to that procedure (S03-AC-027)', () => {
    const owner = policy([{ role: 'PROCEDURE_OWNER', procedure: PROCEDURE_A }]);
    const change = (procedureId: string, owners: string[]): AuthzFacts => ({
      kind: 'CHANGE_REVIEW',
      id: 'chr_1',
      procedureIds: [procedureId],
      ownerAccountIds: owners,
      secondReviewRequired: false,
      ...LOADED,
    });
    const classify = (facts: AuthzFacts) =>
      outcome(run(owner, 'change.classify', ref('CHANGE_REVIEW'), facts, { controlled: true }));
    expect(classify(change(PROCEDURE_A, [U]))).toEqual(ALLOWED);
    expect(classify(change(PROCEDURE_B, [U]))).toEqual(denied('NO_GRANT'));
    expect(classify(change(PROCEDURE_A, [OTHER]))).toEqual(denied('CONSTRAINT_NOT_MET'));
    expect(outcome(run(owner, 'procedure.create', TENANT_REF, undefined))).toEqual(
      denied('NO_GRANT'),
    );
  });

  it('checks PARTICIPATING, ASSIGNED and SELF against the facts', () => {
    const participant = policy([{ role: 'PARTICIPANT' }]);
    const exec = (participants: string[]): AuthzFacts => ({
      kind: 'EXECUTION',
      execution: execution({ participantAccountIds: participants }),
      ...LOADED,
    });
    expect(outcome(run(participant, 'execution.read', ref('EXECUTION'), exec([U])))).toEqual(
      ALLOWED,
    );
    expect(outcome(run(participant, 'execution.read', ref('EXECUTION'), exec([])))).toEqual(
      denied('CONSTRAINT_NOT_MET'),
    );

    const step = (assignees: string[]): AuthzFacts => ({
      kind: 'STEP',
      stepId: 'stp_1',
      nodeId: 'n1',
      assigneeAccountIds: assignees,
      performerAccountIds: [],
      execution: execution(),
      ...LOADED,
    });
    expect(outcome(run(participant, 'evidence.submit', ref('STEP'), step([U])))).toEqual(ALLOWED);
    expect(outcome(run(participant, 'evidence.submit', ref('STEP'), step([OTHER])))).toEqual(
      denied('CONSTRAINT_NOT_MET'),
    );

    const evidence = (by: string): AuthzFacts => ({
      kind: 'EVIDENCE',
      evidenceId: 'evd_1',
      submittedByAccountId: by,
      acceptance: 'PENDING',
      ...LOADED,
    });
    expect(outcome(run(participant, 'evidence.replace', ref('EVIDENCE'), evidence(U)))).toEqual(
      ALLOWED,
    );
    expect(outcome(run(participant, 'evidence.replace', ref('EVIDENCE'), evidence(OTHER)))).toEqual(
      denied('CONSTRAINT_NOT_MET'),
    );
  });

  it('gives tenant.admin the administrative keys and nothing controlled (S03-DR-035)', () => {
    const admin = policy([{ role: 'ORG_ADMIN' }]);
    expect(outcome(run(admin, 'roles.manage', TENANT_REF, undefined))).toEqual(ALLOWED);
    expect(outcome(run(admin, 'demo.manage', TENANT_REF, undefined))).toEqual(ALLOWED);
    expect(
      outcome(run(admin, 'approval.decide', ref('APPROVAL'), approval(), { controlled: true })),
    ).toEqual(denied('NO_GRANT'));
  });

  it('records the grant path, policy version and a facts digest without load metadata', () => {
    const d = decided(
      run(
        policy([{ role: 'PROCEDURE_OWNER', procedure: PROCEDURE_A }]),
        'procedure.read',
        ref('PROCEDURE'),
        procedure(),
      ),
    );
    expect(d.policyVersionId).toBe('apv_0001');
    expect(d.evaluatedPrincipal).toBe(`user:${U}`);
    expect(d.trace?.grantPath).toEqual([
      {
        via: 'ROLE',
        roleKey: 'PROCEDURE_OWNER',
        scope: `PROCEDURE:${PROCEDURE_A}`,
        constraint: 'ANY',
      },
    ]);
    expect(d.trace?.factsDigest).toBe(
      factsDigest({ ...procedure(), loadedAt: LATER, loadedBy: 'elsewhere' }),
    );
    expect(d.trace?.evaluatedAt).toBe(NOW);
  });
});

describe('group grants', () => {
  const groups = (ids: string[]): GroupMembershipView => ({
    groupIds: new Set(ids),
    syncedAt: '2026-12-11T09:59:00.000Z' as Instant,
  });
  const viaGroup = policy([{ role: 'PROCEDURE_AUTHOR', group: 'grp-authors' }]);

  it('asks for groups only when a group grant could apply', () => {
    expect(run(viaGroup, 'procedure.author', ref('PROCEDURE'), procedure()).kind).toBe(
      'NEEDS_GROUPS',
    );
    expect(run(viaGroup, 'tenant.admin', TENANT_REF, undefined).kind).toBe('DECIDED');
    const both = policy([
      { role: 'PROCEDURE_AUTHOR', group: 'grp-authors' },
      { role: 'PROCEDURE_AUTHOR' },
    ]);
    expect(run(both, 'procedure.author', ref('PROCEDURE'), procedure()).kind).toBe('DECIDED');
  });

  it('allows through a group the user belongs to and records its freshness', () => {
    const d = decided(
      run(viaGroup, 'procedure.author', ref('PROCEDURE'), procedure(), {
        groups: groups(['grp-authors']),
      }),
    );
    expect(d.reasons).toEqual(['GRANT_VIA_GROUP']);
    expect(d.trace?.grantPath[1]).toEqual({
      via: 'GROUP',
      groupId: 'grp-authors',
      syncedAt: '2026-12-11T09:59:00.000Z',
    });
    expect(d.trace?.groupFreshnessSeconds).toBe(60);
    expect(
      outcome(
        run(viaGroup, 'procedure.author', ref('PROCEDURE'), procedure(), {
          groups: groups(['grp-other']),
        }),
      ),
    ).toEqual(denied('NO_GRANT'));
  });
});

describe('role-mapping binding (§5.3 step 4)', () => {
  const mapping = { key: 'finance-approvers' };

  it('denies an unmapped or unreadable binding', () => {
    const p = policy([{ role: 'APPROVER' }], [mapping]);
    const decide = (facts: AuthzFacts) =>
      outcome(run(p, 'approval.decide', ref('APPROVAL'), facts, { controlled: true }));
    expect(decide(approval('role-mapping:unknown-key'))).toEqual(denied('ROLE_MAPPING_UNMAPPED'));
    expect(decide(approval('APPROVER'))).toEqual(denied('ROLE_MAPPING_UNMAPPED'));
    const archived = policy([{ role: 'APPROVER' }], [{ ...mapping, status: 'ARCHIVED' }]);
    expect(
      outcome(run(archived, 'approval.decide', ref('APPROVAL'), approval(), { controlled: true })),
    ).toEqual(denied('ROLE_MAPPING_UNMAPPED'));
  });

  it('never matches a key case variant (S03-DR-037)', () => {
    const p = policy(
      [{ role: 'APPROVER' }, { mapping: 'finance-approvers', decisionGrant: true }],
      [mapping],
    );
    expect(
      outcome(
        run(p, 'approval.decide', ref('APPROVAL'), approval('role-mapping:Finance-Approvers'), {
          controlled: true,
        }),
      ),
    ).toEqual(denied('ROLE_MAPPING_UNMAPPED'));
  });

  it('S03-AC-015: an approver outside the bound mapping is denied with a DENY fragment', () => {
    const p = policy(
      [{ role: 'APPROVER' }, { mapping: 'finance-approvers', user: OTHER, decisionGrant: true }],
      [{ ...mapping, requiredPermissions: ['approval.decide'] }],
    );
    const d = decided(
      run(p, 'approval.decide', ref('APPROVAL', 'apr_1'), approval(), { controlled: true }),
    );
    expect([d.allowed, d.code, d.reasons]).toEqual([false, 'FORBIDDEN', ['NOT_IN_ROLE_MAPPING']]);
    expect(authzAuditFragment(d)).toMatchObject({
      decision: 'DENY',
      allowed: false,
      code: 'FORBIDDEN',
      permission: 'approval.decide',
      resource: { kind: 'APPROVAL', id: 'apr_1' },
      controlled: true,
      reasons: ['NOT_IN_ROLE_MAPPING'],
    });
  });

  it('requires membership on top of the grant', () => {
    const notMember = policy(
      [{ role: 'APPROVER' }, { mapping: 'finance-approvers', user: OTHER }],
      [mapping],
    );
    expect(
      outcome(run(notMember, 'approval.decide', ref('APPROVAL'), approval(), { controlled: true })),
    ).toEqual(denied('NOT_IN_ROLE_MAPPING'));

    const member = policy(
      [{ role: 'APPROVER' }, { mapping: 'finance-approvers', decisionGrant: true }],
      [mapping],
    );
    const d = decided(
      run(member, 'approval.decide', ref('APPROVAL'), approval(), { controlled: true }),
    );
    expect(d.allowed).toBe(true);
    expect(d.trace?.grantPath.at(-1)).toEqual({
      via: 'ROLE_MAPPING',
      mappingKey: 'finance-approvers',
      memberDecisionGrant: true,
    });
  });

  it('resolves group members and the mapping’s required permissions', () => {
    const viaGroup = policy(
      [{ role: 'APPROVER' }, { mapping: 'finance-approvers', group: 'grp-finance' }],
      [{ ...mapping, requiredPermissions: ['qualification.read'] }],
    );
    const decide = (groups?: GroupMembershipView) =>
      run(viaGroup, 'approval.decide', ref('APPROVAL'), approval(), {
        controlled: true,
        ...(groups === undefined ? {} : { groups }),
      });
    expect(decide().kind).toBe('NEEDS_GROUPS');
    const finance = { groupIds: new Set(['grp-finance']), syncedAt: NOW };
    expect(outcome(decide(finance))).toEqual(denied('NOT_IN_ROLE_MAPPING'));

    const qualified = policy(
      [
        { role: 'APPROVER' },
        { role: 'AUDITOR' },
        { mapping: 'finance-approvers', group: 'grp-finance' },
      ],
      [{ ...mapping, requiredPermissions: ['qualification.read'] }],
    );
    expect(
      outcome(
        run(qualified, 'approval.decide', ref('APPROVAL'), approval(), {
          controlled: true,
          groups: finance,
        }),
      ),
    ).toEqual(ALLOWED);
  });
});

describe('separation of duties hook (S03-DR-042)', () => {
  const approver = policy(
    [{ role: 'APPROVER' }, { mapping: 'finance-approvers' }],
    [{ key: 'finance-approvers' }],
  );

  it('runs only after a grant and denies on an enforced violation', () => {
    const sod = vi.fn<SodEvaluator>(() => [
      { rule: 'DISTINCT_APPROVERS', mode: 'DISABLED', result: 'VIOLATION' },
      { rule: 'REQUESTER_SELF_APPROVAL', mode: 'ENFORCE', result: 'VIOLATION' },
    ]);
    const d = decided(
      run(approver, 'approval.decide', ref('APPROVAL'), approval(), { controlled: true, sod }),
    );
    expect([d.allowed, d.code, d.reasons]).toEqual([
      false,
      'SOD_VIOLATION',
      ['SOD_REQUESTER_SELF_APPROVAL'],
    ]);
    expect(d.trace?.sod).toHaveLength(2);
    expect(sod).toHaveBeenCalledWith(
      expect.objectContaining({
        permission: 'approval.decide',
        subjects: [U],
        membership: { mappingKey: 'finance-approvers', via: 'DIRECT', memberDecisionGrant: false },
      }),
    );

    sod.mockClear();
    run(policy([]), 'approval.decide', ref('APPROVAL'), approval(), { controlled: true, sod });
    expect(sod).not.toHaveBeenCalled();
  });

  it('allows when every enforced rule passes', () => {
    const sod: SodEvaluator = () => [
      { rule: 'REQUESTER_SELF_APPROVAL', mode: 'ENFORCE', result: 'PASS' },
      { rule: 'PERFORMER_SOLE_APPROVER', mode: 'ENFORCE', result: 'NOT_APPLICABLE' },
    ];
    expect(
      outcome(
        run(approver, 'approval.decide', ref('APPROVAL'), approval(), { controlled: true, sod }),
      ),
    ).toEqual(ALLOWED);
  });
});

describe('separation of duties with the seeded rules (S03-AC-016/017/019)', () => {
  const mapping = { key: 'finance-approvers' };
  const approverInMapping = policy(
    [{ role: 'APPROVER' }, { mapping: 'finance-approvers' }],
    [mapping],
  );
  const decide = (p: CompiledPolicy, facts: AuthzFacts, groups?: GroupMembershipView) =>
    outcome(
      run(p, 'approval.decide', ref('APPROVAL'), facts, {
        controlled: true,
        sod: sodEngine,
        ...(groups === undefined ? {} : { groups }),
      }),
    );
  const sodDenied = (rule: string) => [false, 'SOD_VIOLATION', [`SOD_${rule}`]];

  it('denies the requester their own approval (S03-AC-016)', () => {
    const own = approval(undefined, { execution: execution({ requesterAccountId: U }) });
    expect(decide(approverInMapping, own)).toEqual(sodDenied('REQUESTER_SELF_APPROVAL'));
    expect(decide(approverInMapping, approval())).toEqual(ALLOWED);
  });

  it('denies a performer as sole approver, not as a second one (S03-AC-017)', () => {
    expect(
      decide(approverInMapping, approval(undefined, { coveredPerformerAccountIds: [U] })),
    ).toEqual(sodDenied('PERFORMER_SOLE_APPROVER'));
    const second = approval(undefined, {
      coveredPerformerAccountIds: [U],
      requiredApprovals: 2,
      existingApprovals: [{ accountId: OTHER, outcome: 'APPROVE' }],
    });
    expect(decide(approverInMapping, second)).toEqual(ALLOWED);
  });

  it('denies a decision through a group without a decision grant, not task work (S03-AC-019)', () => {
    const viaGroup = (decisionGrant: boolean) =>
      policy(
        [{ role: 'APPROVER' }, { mapping: 'finance-approvers', group: 'grp-fin', decisionGrant }],
        [mapping],
      );
    const finance: GroupMembershipView = { groupIds: new Set(['grp-fin']), syncedAt: NOW };
    expect(decide(viaGroup(false), approval(), finance)).toEqual(
      sodDenied('GROUP_PROXY_WITHOUT_GRANT'),
    );
    expect(decide(viaGroup(true), approval(), finance)).toEqual(ALLOWED);
    const task: AuthzFacts = {
      kind: 'STEP',
      stepId: 'stp_2',
      nodeId: 'prepare',
      assigneeAccountIds: [U],
      taskRoleBinding: 'role-mapping:finance-approvers',
      performerAccountIds: [],
      execution: execution(),
      ...LOADED,
    };
    expect(
      outcome(run(viaGroup(false), 'evidence.submit', ref('STEP'), task, { sod: sodEngine })),
    ).toEqual(ALLOWED);
  });
});

describe('reach before any resource is named (S03 design §5.7, tenant-level capabilities)', () => {
  const groups = (ids: string[]): GroupMembershipView => ({
    groupIds: new Set(ids),
    syncedAt: '2026-12-11T09:59:00.000Z' as Instant,
  });

  function reach(
    p: CompiledPolicy | null,
    permission: PermissionKey,
    over: Partial<ReachInput> = {},
  ) {
    const result = evaluateReach({
      tenantId: TENANT,
      tenantStatus: 'ACTIVE',
      policy: p,
      principal: user,
      standing: { status: 'ACTIVE', accountType: 'atlassian' },
      permission,
      controlled: false,
      now: NOW,
      ...over,
    });
    return result.kind === 'DECIDED' ? result.reach : result.kind;
  }

  it('reaches every resource through a tenant-scoped grant without a constraint', () => {
    const approver = policy([{ role: 'APPROVER' }]);
    expect(reach(approver, 'approval.decide')).toBe('TENANT_WIDE');
    expect(reach(approver, 'evidence.assess')).toBe('TENANT_WIDE');
  });

  it('reaches some resources through a constraint or a procedure scope', () => {
    // PARTICIPANT reads only the runs it takes part in; PROCEDURE_OWNER owns some procedures.
    expect(reach(policy([{ role: 'PARTICIPANT' }]), 'execution.read')).toBe('SOME');
    expect(reach(policy([{ role: 'PROCEDURE_OWNER' }]), 'procedure.own')).toBe('SOME');
    const scoped = policy([{ role: 'PROCEDURE_AUTHOR', procedure: PROCEDURE_A }]);
    expect(reach(scoped, 'procedure.author')).toBe('SOME');
    // The widest grant wins.
    const both = policy([{ role: 'PARTICIPANT' }, { role: 'OPERATIONS_MANAGER' }]);
    expect(reach(both, 'execution.read')).toBe('TENANT_WIDE');
  });

  it('reaches nothing without a grant, outside its validity, or for an unknown permission', () => {
    expect(reach(policy([]), 'procedure.read')).toBe('NONE');
    expect(reach(policy([{ role: 'PARTICIPANT' }]), 'approval.decide')).toBe('NONE');
    expect(reach(policy([{ role: 'APPROVER', validFrom: LATER }]), 'approval.decide')).toBe('NONE');
    expect(reach(policy([{ role: 'APPROVER', validUntil: NOW }]), 'approval.decide')).toBe('NONE');
    expect(reach(policy([{ role: 'APPROVER', user: OTHER }]), 'approval.decide')).toBe('NONE');
    expect(reach(policy([{ role: 'ORG_ADMIN' }]), 'procedure.teleport' as PermissionKey)).toBe(
      'NONE',
    );
  });

  it('gives ORG_ADMIN the admin keys and the library read, and no run work', () => {
    const admin = policy([{ role: 'ORG_ADMIN' }]);
    expect(reach(admin, 'roles.manage')).toBe('TENANT_WIDE');
    expect(reach(admin, 'procedure.read')).toBe('TENANT_WIDE');
    expect(reach(admin, 'execution.read')).toBe('NONE');
    expect(reach(admin, 'approval.decide')).toBe('NONE');
  });

  it('passes the same gates as authorize', () => {
    const approver = policy([{ role: 'APPROVER' }, { role: 'PROCEDURE_AUTHOR' }]);
    expect(reach(approver, 'approval.decide', { tenantStatus: 'SUSPENDED' })).toBe('NONE');
    expect(reach(approver, 'approval.decide', { policy: null })).toBe('NONE');
    expect(reach(approver, 'approval.decide', { standing: null })).toBe('NONE');
    const agent = (toolKey: string): Principal => ({
      type: 'AGENT_ON_BEHALF_OF_USER',
      accountId: U,
      agent: 'ROVO',
      toolKey,
    });
    expect(
      reach(approver, 'approval.decide', { principal: agent('approval.decide'), controlled: true }),
    ).toBe('NONE');
    expect(reach(approver, 'procedure.read', { principal: agent('procedure.get') })).toBe(
      'TENANT_WIDE',
    );
    const withoutAgentUse = policy([{ role: 'ORG_ADMIN' }]);
    expect(reach(withoutAgentUse, 'procedure.read', { principal: agent('procedure.get') })).toBe(
      'NONE',
    );
  });

  it('asks for groups only when a group grant could widen the reach', () => {
    const viaGroup = policy([
      { role: 'PARTICIPANT' },
      { role: 'OPERATIONS_MANAGER', group: 'grp-ops' },
    ]);
    expect(reach(viaGroup, 'execution.read')).toBe('NEEDS_GROUPS');
    expect(reach(viaGroup, 'execution.read', { groups: groups(['grp-ops']) })).toBe('TENANT_WIDE');
    expect(reach(viaGroup, 'execution.read', { groups: groups(['grp-other']) })).toBe('SOME');
    expect(reach(policy([{ role: 'OPERATIONS_MANAGER' }]), 'execution.read')).toBe('TENANT_WIDE');
    expect(reach(viaGroup, 'roles.manage')).toBe('NONE');
  });
});
