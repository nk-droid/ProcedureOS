import { DEFAULT_PUBLICATION_POLICY, SOD_RULE_KEYS, canonicalize } from '@procedureos/contracts';
import type {
  AuthzDecision,
  AuthzFacts,
  ExecutionFacts,
  Instant,
  PermissionKey,
  PolicySnapshotMember,
  ResourceRef,
  TenantId,
} from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { buildPolicySnapshot } from '../policy-snapshot.js';
import { TEMPLATE_ROLE_SEEDS } from '../seed-defaults.js';
import { sodEngine } from '../sod/rules/index.js';
import { compilePolicy } from './compiled-policy.js';
import { NO_FACTS_DIGEST, assembleDecision, authzAuditFragment } from './decision.js';
import { evaluate } from './evaluate.js';
import type { GroupMembershipView } from './evaluate.js';
import { factsDigest } from './facts.js';

const TENANT: TenantId = 'tnt_01JF0000000000000000000001';
const NOW = '2026-12-11T10:00:00.000Z' as Instant;
const EARLIER = '2026-12-01T00:00:00.000Z' as Instant;
const APPROVER = 'acc-approver';
const REQUESTER = 'acc-requester';

/** APPROVER and PARTICIPANT for `APPROVER`; `finance-approvers` maps `grp-finance` with a grant. */
const policy = compilePolicy(
  buildPolicySnapshot({
    tenantId: TENANT,
    templateVersion: 1,
    roles: TEMPLATE_ROLE_SEEDS.map((seed) => ({
      id: `rol_${seed.key}`,
      key: seed.key,
      kind: 'TEMPLATE',
      status: 'ACTIVE',
      permissions: seed.permissions,
    })),
    members: [
      ...(['APPROVER', 'PARTICIPANT'] as const).map((role, i): PolicySnapshotMember => ({
        id: `rmb_000${String(i)}`,
        target: { kind: 'ROLE', id: `rol_${role}` },
        principal: { type: 'USER', id: APPROVER },
        scope: { kind: 'TENANT' },
        validFrom: EARLIER,
        validUntil: null,
        memberDecisionGrant: false,
      })),
      {
        id: 'rmb_0009',
        target: { kind: 'ROLE_MAPPING', id: 'rmp_finance' },
        principal: { type: 'GROUP', id: 'grp-finance' },
        scope: { kind: 'TENANT' },
        validFrom: EARLIER,
        validUntil: null,
        memberDecisionGrant: true,
      },
    ],
    roleMappings: [
      {
        id: 'rmp_finance',
        key: 'finance-approvers',
        purpose: 'APPROVAL',
        requiredPermissions: [],
        status: 'ACTIVE',
      },
    ],
    sodPolicies: [],
    delegations: [],
    appContextGrants: [],
    publicationPolicy: DEFAULT_PUBLICATION_POLICY,
  }),
  { id: 'apv_0007', no: 7 },
);

const execution = (participants: readonly string[] = [APPROVER]): ExecutionFacts => ({
  runId: 'run_1',
  procedureId: 'prc_1',
  versionId: 'pv_1',
  requesterAccountId: REQUESTER,
  initiatorAccountId: REQUESTER,
  ownerAccountIds: [],
  participantAccountIds: participants,
  procedureOwnerAccountIds: [],
  policies: { requesterSelfApproval: 'forbidden' },
});

const approvalFacts = (participants?: readonly string[]): AuthzFacts => ({
  kind: 'APPROVAL',
  stepId: 'stp_1',
  nodeId: 'financeApproval',
  approvalRoleBinding: 'role-mapping:finance-approvers',
  requiredApprovals: 1,
  existingApprovals: [],
  coveredPerformerAccountIds: [],
  approversOfRelatedNodes: {},
  execution: execution(participants),
  loadedAt: NOW,
  loadedBy: 'execution',
});

const APPROVAL: ResourceRef = { kind: 'APPROVAL', id: 'apr_1' };
const FINANCE: GroupMembershipView = {
  groupIds: new Set(['grp-finance']),
  syncedAt: '2026-12-11T09:59:30.000Z' as Instant,
};

function decide(
  permission: PermissionKey,
  facts: AuthzFacts,
  accountId = APPROVER,
  resource: ResourceRef = APPROVAL,
): AuthzDecision {
  const result = evaluate({
    tenantId: TENANT,
    tenantStatus: 'ACTIVE',
    policy,
    principal: { type: 'USER', accountId },
    standing: { status: 'ACTIVE', accountType: 'atlassian' },
    groups: FINANCE,
    permission,
    controlled: permission === 'approval.decide',
    resource,
    facts,
    sod: sodEngine,
    now: NOW,
  });
  if (result.kind !== 'DECIDED') throw new Error('expected a decision');
  return result.decision;
}

const FRAGMENT_KEYS = [
  'allowed',
  'controlled',
  'decision',
  'evaluatedAt',
  'evaluatedPrincipal',
  'factsDigest',
  'grantPath',
  'permission',
  'policyVersionId',
  'principalType',
  'reasons',
  'resource',
  'sod',
];

describe('assembleDecision', () => {
  const base = {
    allowed: false,
    reasons: ['NO_GRANT'],
    code: 'FORBIDDEN',
    principal: { type: 'USER', accountId: APPROVER },
    permission: 'procedure.read',
    resource: { kind: 'PROCEDURE', id: 'prc_1' },
    controlled: false,
    policyVersionId: 'apv_0007',
    grantPath: [],
    sod: [],
    facts: undefined,
    now: NOW,
  } as const;

  it('records group freshness only when groups were consulted', () => {
    expect(assembleDecision(base).trace?.groupFreshnessSeconds).toBeUndefined();
    const withGroups = assembleDecision({ ...base, groupsSyncedAt: FINANCE.syncedAt });
    expect(withGroups.trace?.groupFreshnessSeconds).toBe(30);
  });

  it('digests missing facts as null and copies the resource reference', () => {
    const resource = { kind: 'PROCEDURE', id: 'prc_1', title: 'Weld inspection' } as ResourceRef;
    const decision = assembleDecision({ ...base, resource });
    expect(decision.trace?.factsDigest).toBe(NO_FACTS_DIGEST);
    expect(decision.trace?.resource).toEqual({ kind: 'PROCEDURE', id: 'prc_1' });
  });
});

describe('authzAuditFragment (S03-DR-046, IAM-007)', () => {
  it('records an allowed approval with version, principal, grant path and digest (S03-AC-022)', () => {
    const facts = approvalFacts();
    const fragment = authzAuditFragment(decide('approval.decide', facts));
    expect(fragment).toEqual({
      decision: 'ALLOW',
      allowed: true,
      policyVersionId: 'apv_0007',
      evaluatedPrincipal: `user:${APPROVER}`,
      reasons: ['GRANT_VIA_ROLE'],
      permission: 'approval.decide',
      resource: APPROVAL,
      principalType: 'USER',
      controlled: true,
      grantPath: [
        { via: 'ROLE', roleKey: 'APPROVER', scope: 'TENANT', constraint: 'ANY' },
        { via: 'ROLE_MAPPING', mappingKey: 'finance-approvers', memberDecisionGrant: true },
      ],
      sod: expect.any(Array) as unknown,
      factsDigest: factsDigest(facts),
      evaluatedAt: NOW,
      groupFreshnessSeconds: 30,
    });
    expect(fragment?.sod.map((s) => s.rule)).toEqual([...SOD_RULE_KEYS]);
    expect(fragment?.sod.every((s) => s.result !== 'VIOLATION')).toBe(true);
  });

  it('records a denial with its code and the violated rule', () => {
    const fragment = authzAuditFragment(decide('approval.decide', approvalFacts(), REQUESTER));
    expect(fragment).toMatchObject({
      decision: 'DENY',
      allowed: false,
      code: 'FORBIDDEN',
      reasons: ['NO_GRANT'],
      evaluatedPrincipal: `user:${REQUESTER}`,
      grantPath: [],
    });
  });

  it('carries only the contract fields, whatever the decision object holds', () => {
    const decision = decide('execution.read', approvalFacts());
    const padded = {
      ...decision,
      facts: approvalFacts(),
      trace: { ...decision.trace, facts: approvalFacts(), title: 'Acme Steel' },
    } as AuthzDecision;
    const fragment = authzAuditFragment(padded);
    expect(Object.keys(fragment ?? {}).sort()).toEqual(FRAGMENT_KEYS);
    expect(JSON.stringify(fragment)).not.toMatch(/Acme|stp_1|financeApproval|acc-requester/);
  });

  it('is null for a decision without a trace', () => {
    const { allowed, policyVersionId, evaluatedPrincipal, reasons } = decide(
      'execution.read',
      approvalFacts(),
    );
    const bare: AuthzDecision = { allowed, policyVersionId, evaluatedPrincipal, reasons };
    expect(authzAuditFragment(bare)).toBeNull();
  });

  it('digests facts of 1 MB or more without changing the evaluation', () => {
    const crowd = Array.from({ length: 50_000 }, (_, i) => `acc-participant-${String(i)}`);
    const large = approvalFacts([...crowd, APPROVER]);
    expect(canonicalize(large).length).toBeGreaterThanOrEqual(1_000_000);

    const small = decide('execution.read', approvalFacts());
    const big = decide('execution.read', large);
    expect([big.allowed, big.code, big.reasons]).toEqual([
      small.allowed,
      small.code,
      small.reasons,
    ]);
    expect(big.trace?.grantPath).toEqual(small.trace?.grantPath);

    const serialized = JSON.stringify(authzAuditFragment(big));
    expect(serialized.length).toBeLessThan(4_096);
    expect(serialized).not.toContain('acc-participant-');
    expect(authzAuditFragment(big)?.factsDigest).toBe(factsDigest(large));
    expect(factsDigest(large)).not.toBe(factsDigest(approvalFacts()));
  });
});
