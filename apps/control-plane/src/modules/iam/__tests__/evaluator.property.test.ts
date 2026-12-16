import {
  AGENT_KINDS,
  AUDIT_KINDS,
  AUDIT_RESULTS,
  AppPrincipalReason,
  CONTINUATIONS,
  DEFAULT_PUBLICATION_POLICY,
  DELEGABLE_PERMISSIONS,
  PERMISSION_KEYS,
  PRINCIPAL_TYPES,
  READ_PERMISSION_BY_RESOURCE_KIND,
  RESOURCE_KINDS,
  SOD_MODES,
  SOD_RULE_KEYS,
  TENANT_ADMIN_IMPLIES,
  TENANT_STATUSES,
  permissionMeta,
} from '@procedureos/contracts';
import type {
  AppContextGrant,
  AuditKind,
  AuditResult,
  AuthzDecision,
  AuthzFacts,
  AuthzTrace,
  CapabilityState,
  CorrelationId,
  ExecutionFacts,
  Instant,
  PermissionKey,
  PolicySnapshotDelegation,
  PolicySnapshotMember,
  PolicySnapshotRole,
  PolicySnapshotRoleMapping,
  PolicySnapshotSodPolicy,
  PrefixedId,
  Principal,
  PrincipalType,
  ProcedureAuthzPolicies,
  ResourceKind,
  ResourceRef,
  TenantId,
  TenantStatus,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { FixedClock, TEST_TENANT_ID, trustedContext } from '@procedureos/kernel/testing';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { IamAuthorizationService } from '../app/authorization-service.js';
import { ACTIONS_BY_RESOURCE_KIND, CapabilitiesService } from '../app/capabilities.js';
import type { EvaluationDeps } from '../app/evaluation-session.js';
import { refKey } from '../app/facts-registry.js';
import { GroupsUnavailableError } from '../app/identity-directory.js';
import type { IdentityDirectory } from '../app/identity-directory.js';
import type { PolicyStore, TenantPolicy } from '../app/policy-store.js';
import { compilePolicy } from '../domain/evaluator/compiled-policy.js';
import type { CompiledPolicy } from '../domain/evaluator/compiled-policy.js';
import { evaluate } from '../domain/evaluator/evaluate.js';
import type {
  EvaluationInput,
  GroupMembershipView,
  PrincipalStanding,
} from '../domain/evaluator/evaluate.js';
import {
  bindingOf,
  constraintSatisfied,
  factsDescribe,
  mappingKeyOf,
  procedureIdsOf,
} from '../domain/evaluator/facts.js';
import { CONTINUATION_MAX_AGE_MS, permissionRule } from '../domain/evaluator/principal-gate.js';
import type {
  ContinuationEvidence,
  ContinuationOrigin,
} from '../domain/evaluator/principal-gate.js';
import type { SodEvaluator, SodOutcome } from '../domain/evaluator/sod.js';
import { buildPolicySnapshot, digestPolicySnapshot } from '../domain/policy-snapshot.js';
import type { PolicySnapshotInput } from '../domain/policy-snapshot.js';
import { TEMPLATE_ROLE_SEEDS } from '../domain/seed-defaults.js';
import { sodEngine } from '../domain/sod/rules/index.js';

/**
 * Evaluator properties (T03-032; S03-DR-041/042/043/049, S03-AC-024) over generated policies,
 * principals and facts. 1,000 runs per property on every PR; nightly CI sets
 * `POS_PROPERTY_RUNS=10000`. A failure prints the fast-check seed and path that reproduce it;
 * its shrunk counterexample becomes a named case under "regressions" below.
 */
const RUNS = propertyRuns(process.env['POS_PROPERTY_RUNS']);
const TIMEOUT_MS = Math.max(30_000, RUNS * 30);
const OPTIONS = { numRuns: RUNS };

function propertyRuns(value: string | undefined): number {
  if (value === undefined || value === '') return 1_000;
  const runs = Number(value);
  if (!Number.isInteger(runs) || runs < 1) {
    throw new RangeError(`POS_PROPERTY_RUNS must be a positive integer, got ${value}`);
  }
  return runs;
}

// ---------------------------------------------------------------------------------------------
// The universe: few accounts, groups, procedures and mappings, so that grants, facts and SoD
// subjects collide often.

const TENANT = TEST_TENANT_ID;
const FOREIGN_TENANT: TenantId = 'tnt_01JF0000000000000000000099';
const clock = new FixedClock('2026-12-11T10:00:00.000Z');
const NOW = clock.now();
const LONG_AGO = '2026-11-01T00:00:00.000Z' as Instant;
const LATER = '2027-01-01T00:00:00.000Z' as Instant;
const SYNCED_AT = '2026-12-11T09:59:30.000Z' as Instant;
const LOADED = { loadedAt: NOW, loadedBy: 'test' };
const TENANT_FACTS: AuthzFacts = { kind: 'TENANT', loadedAt: NOW, loadedBy: 'iam' };
const TX = Object.freeze({}) as Tx;
const VERSION = { id: 'apv_0001', no: 1 } as const;
const AUDIT_ID: PrefixedId<'aud'> = 'aud_01JF0000000000000000000003';
const CORRELATION: CorrelationId = 'cor_01JF0000000000000000000004';

const ACCOUNTS = ['acc-a', 'acc-b', 'acc-c'] as const;
const GROUP_IDS = ['grp-1', 'grp-2'] as const;
const PROCEDURES = ['prc_A', 'prc_B'] as const;
const NODES = ['n1', 'n2', 'n3'] as const;
const MAPPING_KEYS = ['finance-approvers', 'quality-reviewers'] as const;
const CUSTOM_ROLE_KEYS = ['CUSTOM_ONE', 'CUSTOM_TWO'] as const;
/** Both edges of `[validFrom, validUntil)` around NOW. */
const INSTANTS = [
  LONG_AGO,
  '2026-12-11T09:00:00.000Z',
  NOW,
  '2026-12-11T10:00:00.001Z',
  LATER,
] as Instant[];
/** Permissions a mapping may require of its members (S03 design §5.6). */
const REQUIRED_PERMISSIONS: PermissionKey[] = [
  'approval.decide',
  'evidence.assess',
  'execution.read',
  'qualification.read',
];

/** `likely` `weight` times as often as `otherwise`. */
function mostly<T>(
  likely: fc.Arbitrary<T>,
  otherwise: fc.Arbitrary<T>,
  weight = 6,
): fc.Arbitrary<T> {
  return fc.oneof({ weight, arbitrary: likely }, { weight: 1, arbitrary: otherwise });
}

const accountArb = fc.constantFrom(...ACCOUNTS);
const accountsArb = fc.subarray([...ACCOUNTS]);
const procedureArb = fc.constantFrom(...PROCEDURES);
const procedureIdsArb = fc.subarray([...PROCEDURES]);
const nodeArb = fc.constantFrom(...NODES);
const statusArb = mostly(fc.constant('ACTIVE' as const), fc.constant('ARCHIVED' as const));

// ---------------------------------------------------------------------------------------------
// Policies: roles, grants with scopes and constraints, group grants, role mappings (archived ones
// too) and SoD policies, as the rows a policy snapshot is built from.

type PolicyRows = Pick<
  PolicySnapshotInput,
  'roles' | 'members' | 'roleMappings' | 'sodPolicies' | 'delegations' | 'appContextGrants'
>;
type MemberRow = Omit<PolicySnapshotMember, 'id'>;
type Target = PolicySnapshotMember['target'];

/** A permission with one of the constraints the catalog allows for it (S03-DR-031). */
const grantOfArb = (keys: fc.Arbitrary<PermissionKey>) =>
  fc.record({ key: keys, pick: fc.nat(4) }).map(({ key, pick }) => {
    const constraints = permissionMeta(key).constraints;
    return { key, constraint: constraints[pick % constraints.length] ?? 'ANY' };
  });
const permissionGrantArb = grantOfArb(fc.constantFrom(...PERMISSION_KEYS));
const grantsArb = fc.uniqueArray(permissionGrantArb, {
  maxLength: 16,
  selector: (grant) => `${grant.key}:${grant.constraint}`,
});

const roleArb: fc.Arbitrary<PolicySnapshotRole> = fc.oneof(
  fc
    .record({ seed: fc.constantFrom(...TEMPLATE_ROLE_SEEDS), status: statusArb })
    .map(({ seed, status }): PolicySnapshotRole => ({
      id: `rol_${seed.key}`,
      key: seed.key,
      kind: 'TEMPLATE',
      status,
      permissions: seed.permissions,
    })),
  fc
    .record({
      key: fc.constantFrom(...CUSTOM_ROLE_KEYS),
      status: statusArb,
      permissions: grantsArb,
    })
    .map(({ key, status, permissions }): PolicySnapshotRole => ({
      id: `rol_${key}`,
      key,
      kind: 'CUSTOM',
      status,
      permissions,
    })),
);

const mappingId = (key: string): PrefixedId<'rmp'> => `rmp_${key}`;

const mappingArb: fc.Arbitrary<PolicySnapshotRoleMapping> = fc
  .record({
    key: fc.constantFrom(...MAPPING_KEYS),
    purpose: fc.constantFrom(...(['APPROVAL', 'TASK', 'BOTH'] as const)),
    requiredPermissions: fc.subarray(REQUIRED_PERMISSIONS, { maxLength: 2 }),
    status: statusArb,
  })
  .map((mapping) => ({ id: mappingId(mapping.key), ...mapping }));

const scopeArb: fc.Arbitrary<PolicySnapshotMember['scope']> = fc.oneof(
  { weight: 3, arbitrary: fc.constant({ kind: 'TENANT' } as const) },
  { weight: 2, arbitrary: procedureArb.map((id) => ({ kind: 'PROCEDURE', id }) as const) },
  // ORG_UNIT scopes arrive with R3 and match nothing until then.
  { weight: 1, arbitrary: fc.constant({ kind: 'ORG_UNIT', id: 'org_1' } as const) },
);

/** Mostly valid now: from at most NOW, until later or open. */
const validityArb = fc
  .record({
    validFrom: mostly(fc.constantFrom(...INSTANTS.slice(0, 3)), fc.constantFrom(...INSTANTS), 3),
    validUntil: fc.option(fc.constantFrom(...INSTANTS), { nil: null, freq: 2 }),
  })
  .map(({ validFrom, validUntil }) => ({
    validFrom,
    // role_members_validity_ck: valid_until > valid_from.
    validUntil:
      validUntil !== null && Date.parse(validUntil) > Date.parse(validFrom) ? validUntil : null,
  }));

const memberPrincipalArb: fc.Arbitrary<PolicySnapshotMember['principal']> = fc.oneof(
  { weight: 3, arbitrary: accountArb.map((id) => ({ type: 'USER', id }) as const) },
  {
    weight: 2,
    arbitrary: fc.constantFrom(...GROUP_IDS).map((id) => ({ type: 'GROUP', id }) as const),
  },
);

function memberRowArb(
  targets: fc.Arbitrary<Target>,
  principals: fc.Arbitrary<PolicySnapshotMember['principal']> = memberPrincipalArb,
): fc.Arbitrary<MemberRow> {
  return fc
    .record({
      target: targets,
      principal: principals,
      scope: scopeArb,
      validity: validityArb,
      decisionGrant: fc.boolean(),
    })
    .map(({ target, principal, scope, validity, decisionGrant }) => ({
      target,
      principal,
      scope,
      ...validity,
      // role_members_decision_grant_ck: only a group's role-mapping membership carries one.
      memberDecisionGrant:
        decisionGrant && principal.type === 'GROUP' && target.kind === 'ROLE_MAPPING',
    }));
}

/** role_members_active_key: one active membership per target, principal and scope. */
const memberKey = (member: MemberRow): string =>
  [
    member.target.kind,
    member.target.id,
    member.principal.type,
    member.principal.id,
    member.scope.kind,
    'id' in member.scope ? member.scope.id : '',
  ].join('|');

const withIds = (rows: readonly MemberRow[]): PolicySnapshotMember[] =>
  rows.map((row, i) => ({ id: `rmb_${String(i).padStart(4, '0')}`, ...row }));

const targetsOf = (rows: Pick<PolicyRows, 'roles' | 'roleMappings'>): Target[] => [
  ...rows.roles.map((role) => ({ kind: 'ROLE', id: role.id }) as const),
  ...rows.roleMappings.map((mapping) => ({ kind: 'ROLE_MAPPING', id: mapping.id }) as const),
];

const sodParametersArb = fc.record(
  { includeInitiator: fc.boolean(), minIndependentApprovals: fc.integer({ min: 1, max: 3 }) },
  { requiredKeys: [] },
);

const sodPolicyArb: fc.Arbitrary<PolicySnapshotSodPolicy> = fc
  .record({
    ruleKey: fc.constantFrom(...SOD_RULE_KEYS),
    procedure: fc.option(procedureArb, { nil: null }),
    mode: fc.constantFrom(...SOD_MODES),
    locked: fc.boolean(),
    parameters: sodParametersArb,
  })
  .map(({ ruleKey, procedure, mode, locked, parameters }) => ({
    ruleKey,
    scope: procedure === null ? { kind: 'TENANT' } : { kind: 'PROCEDURE', id: procedure },
    mode,
    // sod_policies_locked_ck: only a tenant rule is locked.
    locked: procedure === null && locked,
    parameters,
  }));

/** sod_policies_rule_key: one row per rule and scope. */
const sodKey = (policy: PolicySnapshotSodPolicy): string =>
  [policy.ruleKey, policy.scope.kind, 'id' in policy.scope ? policy.scope.id : ''].join('|');
const sodPoliciesArb = fc.uniqueArray(sodPolicyArb, { maxLength: 6, selector: sodKey });

/** Delegations and app-context grants: snapshot content the R1 evaluator does not read. */
const delegationsArb: fc.Arbitrary<PolicySnapshotDelegation[]> = fc
  .uniqueArray(
    fc.record({
      n: fc.integer({ min: 1, max: 9 }),
      delegator: accountArb,
      delegate: accountArb,
      permissions: fc.subarray([...DELEGABLE_PERMISSIONS], { minLength: 1, maxLength: 3 }),
    }),
    { maxLength: 2, selector: (delegation) => delegation.n },
  )
  .map((list) =>
    list.map(({ n, delegator, delegate, permissions }) => ({
      id: `dlg_${String(n)}`,
      delegatorAccountId: delegator,
      delegateAccountId: delegate,
      permissions,
      resourceScope: { kind: 'TENANT' },
      validFrom: LONG_AGO,
      validUntil: LATER,
    })),
  );

const appContextGrantsArb: fc.Arbitrary<AppContextGrant[]> = fc
  .uniqueArray(fc.integer({ min: 1, max: 9 }), { maxLength: 2 })
  .map((ns) =>
    ns.map((n) => ({
      grantId: `01JF000000000000000000000${String(n)}`,
      operationClass: 'CONTEXT_REFRESH_BACKGROUND',
      scope: { kind: 'CONTEXT_REGISTER', registerKey: `register-${String(n)}` },
      approvedBy: 'acc-a',
      approvedAt: LONG_AGO,
    })),
  );

const randomRowsArb: fc.Arbitrary<PolicyRows> = fc
  .record({
    roles: fc.uniqueArray(roleArb, { maxLength: 4, selector: (role) => role.id }),
    roleMappings: fc.uniqueArray(mappingArb, { maxLength: 2, selector: (mapping) => mapping.key }),
    sodPolicies: sodPoliciesArb,
    delegations: delegationsArb,
    appContextGrants: appContextGrantsArb,
  })
  .chain((rows) => {
    const targets = targetsOf(rows);
    const members =
      targets.length === 0
        ? fc.constant([])
        : fc.uniqueArray(memberRowArb(fc.constantFrom(...targets)), {
            maxLength: 8,
            selector: memberKey,
          });
    return members.map((list) => ({ ...rows, members: withIds(list) }));
  });

const ALL_ROLE_KEYS = ['CUSTOM_ALL', 'CUSTOM_ALL_AGAIN'] as const;

/** Every permission but `withheld`, each with its `pick`-th allowed constraint (S03-DR-031). */
const allPermissionsRole = (
  key: (typeof ALL_ROLE_KEYS)[number],
  pick: number,
  withheld: readonly PermissionKey[],
): PolicySnapshotRole => ({
  id: `rol_${key}`,
  key,
  kind: 'CUSTOM',
  status: 'ACTIVE',
  permissions: PERMISSION_KEYS.filter((key) => !withheld.includes(key)).map((key) => {
    const constraints = permissionMeta(key).constraints;
    return { key, constraint: constraints[pick % constraints.length] ?? 'ANY' };
  }),
});

const mappingMember = (
  key: string,
  principal: PolicySnapshotMember['principal'],
  memberDecisionGrant: boolean,
): MemberRow => ({
  target: { kind: 'ROLE_MAPPING', id: mappingId(key) },
  principal,
  scope: { kind: 'TENANT' },
  validFrom: LONG_AGO,
  validUntil: null,
  memberDecisionGrant,
});

const EVERYONE: PolicySnapshotMember['principal'][] = [
  ...ACCOUNTS.map((id) => ({ type: 'USER', id }) as const),
  ...GROUP_IDS.map((id) => ({ type: 'GROUP', id }) as const),
];

/** Mostly held from LONG_AGO on; otherwise a generated validity, edges of NOW included. */
const holdingArb = mostly(fc.constant({ validFrom: LONG_AGO, validUntil: null }), validityArb, 2);

/** Some of `rows`, each with its own validity. */
const someHeldArb = <T extends object>(
  rows: readonly T[],
  constraints: { minLength: number; maxLength: number },
): fc.Arbitrary<(T & { validFrom: Instant; validUntil: Instant | null })[]> =>
  fc
    .subarray([...rows], constraints)
    .chain((picked) => fc.tuple(...picked.map((row) => holdingArb.map((v) => ({ ...row, ...v })))));

const HOLDERS = EVERYONE.map((principal) => ({ principal }));

const GENEROUS_MAPPING_MEMBERS: MemberRow[] = MAPPING_KEYS.flatMap((key) => [
  ...ACCOUNTS.map((id) => mappingMember(key, { type: 'USER', id }, false)),
  mappingMember(key, { type: 'GROUP', id: 'grp-1' }, true),
  mappingMember(key, { type: 'GROUP', id: 'grp-2' }, false),
]);

/**
 * Accounts and groups holding every permission, with some mapping memberships, so that decisions
 * reach the binding and SoD steps often. The two roles grant each permission under different
 * constraints, so a principal often holds one permission twice and one of the grants may fail;
 * the first withholds at most one of the permissions the mappings require, so a binding often
 * fails on exactly one requirement; the second is sometimes archived.
 */
const generousRowsArb: fc.Arbitrary<PolicyRows> = fc
  .record({
    picks: fc.tuple(fc.nat(2), fc.integer({ min: 1, max: 2 })),
    holders: fc.tuple(
      someHeldArb(HOLDERS, { minLength: 1, maxLength: HOLDERS.length }),
      someHeldArb(HOLDERS, { minLength: 0, maxLength: 2 }),
    ),
    mappingMembers: someHeldArb(GENEROUS_MAPPING_MEMBERS, {
      minLength: 1,
      maxLength: GENEROUS_MAPPING_MEMBERS.length,
    }),
    required: fc.subarray(REQUIRED_PERMISSIONS, { minLength: 1, maxLength: 2 }),
    withheldAt: fc.nat(2),
    againStatus: statusArb,
    sodPolicies: sodPoliciesArb,
  })
  .map(
    ({
      picks: [pick, offset],
      holders,
      mappingMembers,
      required,
      withheldAt,
      againStatus,
      sodPolicies,
    }) => ({
      roles: [
        allPermissionsRole(
          'CUSTOM_ALL',
          pick,
          required.filter((_, i) => i === withheldAt),
        ),
        { ...allPermissionsRole('CUSTOM_ALL_AGAIN', pick + offset, []), status: againStatus },
      ],
      roleMappings: MAPPING_KEYS.map((key) => ({
        id: mappingId(key),
        key,
        purpose: 'APPROVAL',
        requiredPermissions: required,
        status: 'ACTIVE',
      })),
      members: withIds([
        ...ALL_ROLE_KEYS.flatMap((key, i) =>
          (holders[i] ?? []).map(({ principal, validFrom, validUntil }): MemberRow => ({
            target: { kind: 'ROLE', id: `rol_${key}` },
            principal,
            scope: { kind: 'TENANT' },
            validFrom,
            validUntil,
            memberDecisionGrant: false,
          })),
        ),
        ...mappingMembers,
      ]),
      sodPolicies,
      delegations: [],
      appContextGrants: [],
    }),
  );

const rowsArb = fc.oneof(randomRowsArb, generousRowsArb);

// ---------------------------------------------------------------------------------------------
// Facts per resource kind (S03 design §4.1).

const procedurePoliciesArb: fc.Arbitrary<ProcedureAuthzPolicies> = fc.record(
  {
    requesterSelfApproval: fc.constantFrom(...(['forbidden', 'allowed'] as const)),
    evidencePerformerSoleApproval: fc.constantFrom(...(['forbidden', 'allowed'] as const)),
    requireIndependentReview: fc.boolean(),
    distinctApproverSets: fc.array(fc.subarray([...NODES], { minLength: 2 }), { maxLength: 2 }),
    secondReviewFor: fc.subarray([...(['MIGRATION', 'CHANGE_DISPOSITION'] as const)]),
  },
  { requiredKeys: [] },
);

const executionArb: fc.Arbitrary<ExecutionFacts> = fc.record({
  runId: fc.constant('run_1'),
  procedureId: procedureArb,
  versionId: fc.constant('prv_1'),
  requesterAccountId: accountArb,
  initiatorAccountId: accountArb,
  ownerAccountIds: accountsArb,
  participantAccountIds: accountsArb,
  procedureOwnerAccountIds: accountsArb,
  policies: procedurePoliciesArb,
});

/** A mapping of the policy, a key no mapping has, a case variant, or an unreadable binding. */
const bindingArb = mostly(
  fc.constantFrom(...MAPPING_KEYS).map((key) => `role-mapping:${key}`),
  fc.constantFrom('role-mapping:unknown-key', 'role-mapping:Finance-Approvers', 'APPROVER'),
);
const outcomeArb = fc.constantFrom(...(['APPROVE', 'REJECT', 'REQUEST_CHANGES'] as const));
const acceptanceArb = fc.constantFrom(
  ...(['PENDING', 'ACCEPTED', 'REJECTED', 'INVALIDATED'] as const),
);

const genericFactsArb: fc.Arbitrary<AuthzFacts> = fc
  .record(
    {
      ownerAccountIds: accountsArb,
      participantAccountIds: accountsArb,
      createdByAccountId: accountArb,
      procedureIds: procedureIdsArb,
    },
    { requiredKeys: [] },
  )
  .map((facts) => ({ kind: 'GENERIC', ...facts, ...LOADED }));

function factsArb(kind: ResourceKind): fc.Arbitrary<AuthzFacts> {
  switch (kind) {
    case 'TENANT':
      return fc.constant({ kind, ...LOADED });
    case 'PROCEDURE':
      return fc
        .record({ procedureId: procedureArb, ownerAccountIds: accountsArb })
        .map((facts) => ({ kind, ...facts, ...LOADED }));
    case 'PROCEDURE_DRAFT':
      return fc
        .record({
          procedureId: procedureArb,
          ownerAccountIds: accountsArb,
          authorAccountIds: accountsArb,
        })
        .map((facts) => ({ kind, draftId: 'drf_1', ...facts, ...LOADED }));
    case 'PROCEDURE_VERSION':
      return fc
        .record({
          procedureId: procedureArb,
          ownerAccountIds: accountsArb,
          draftAuthorAccountIds: accountsArb,
          reviews: fc.array(fc.record({ reviewerAccountId: accountArb, outcome: outcomeArb }), {
            maxLength: 3,
          }),
          policies: procedurePoliciesArb,
        })
        .map((facts) => ({ kind, versionId: 'prv_1', ...facts, ...LOADED }));
    case 'SOURCE':
      return procedureIdsArb.map((procedureIds) => ({
        kind,
        sourceId: 'src_1',
        procedureIds,
        ...LOADED,
      }));
    case 'EXECUTION':
      return executionArb.map((execution) => ({ kind, execution, ...LOADED }));
    case 'STEP':
      return fc
        .record(
          {
            nodeId: nodeArb,
            assigneeAccountIds: accountsArb,
            taskRoleBinding: bindingArb,
            performerAccountIds: accountsArb,
            execution: executionArb,
          },
          { requiredKeys: ['nodeId', 'assigneeAccountIds', 'performerAccountIds', 'execution'] },
        )
        .map((facts) => ({ kind, stepId: 'stp_1', ...facts, ...LOADED }));
    case 'APPROVAL':
      return fc
        .record({
          nodeId: nodeArb,
          approvalRoleBinding: bindingArb,
          requiredApprovals: fc.integer({ min: 1, max: 3 }),
          existingApprovals: fc.array(fc.record({ accountId: accountArb, outcome: outcomeArb }), {
            maxLength: 2,
          }),
          coveredPerformerAccountIds: accountsArb,
          approversOfRelatedNodes: fc.dictionary(nodeArb, accountsArb, { maxKeys: 3 }),
          execution: executionArb,
        })
        .map((facts) => ({ kind, stepId: 'stp_1', ...facts, ...LOADED }));
    case 'EVIDENCE':
      return fc
        .record(
          {
            submittedByAccountId: accountArb,
            reviewerRoleBinding: bindingArb,
            acceptance: acceptanceArb,
            execution: executionArb,
          },
          { requiredKeys: ['submittedByAccountId', 'acceptance'] },
        )
        .map((facts) => ({ kind, evidenceId: 'evd_1', ...facts, ...LOADED }));
    case 'DEVIATION':
      return fc
        .record(
          { raisedByAccountId: accountArb, execution: executionArb },
          { requiredKeys: ['raisedByAccountId'] },
        )
        .map((facts) => ({ kind, deviationId: 'dev_1', ...facts, ...LOADED }));
    case 'WAIVER':
      return fc
        .record(
          {
            requestedByAccountId: accountArb,
            deviationRaisedByAccountId: accountArb,
            deciderRoleBinding: bindingArb,
            execution: executionArb,
          },
          { requiredKeys: ['requestedByAccountId', 'deviationRaisedByAccountId'] },
        )
        .map((facts) => ({ kind, waiverId: 'wvr_1', ...facts, ...LOADED }));
    case 'QUALIFICATION_SCOPE':
    case 'QUALIFICATION_RECORD':
      return fc
        .record(
          { decisionRoleBinding: bindingArb, execution: executionArb, procedureId: procedureArb },
          { requiredKeys: [] },
        )
        .map((facts) => ({ kind, id: 'qal_1', ...facts, ...LOADED }));
    case 'CHANGE_REVIEW':
    case 'CHANGE_IMPACT':
      return fc
        .record(
          {
            procedureIds: procedureIdsArb,
            ownerAccountIds: accountsArb,
            classifiedByAccountId: accountArb,
            secondReviewRequired: fc.boolean(),
          },
          { requiredKeys: ['procedureIds', 'ownerAccountIds', 'secondReviewRequired'] },
        )
        .map((facts) => ({ kind, id: 'chg_1', ...facts, ...LOADED }));
    case 'HOLD':
      return fc
        .record(
          {
            placedByAccountId: accountArb,
            releaseRoleBinding: bindingArb,
            procedureIds: procedureIdsArb,
          },
          { requiredKeys: ['placedByAccountId', 'procedureIds'] },
        )
        .map((facts) => ({ kind, holdId: 'hld_1', ...facts, ...LOADED }));
    case 'MIGRATION_PLAN':
      return fc
        .record({
          plannedByAccountId: accountArb,
          secondReviewRequired: fc.boolean(),
          execution: executionArb,
        })
        .map((facts) => ({ kind, planId: 'mig_1', ...facts, ...LOADED }));
    case 'ROLE':
      return fc
        .record(
          {
            grantsControlled: fc.boolean(),
            grantee: fc.record({
              type: fc.constantFrom(...(['USER', 'GROUP'] as const)),
              id: accountArb,
              memberAccountIds: accountsArb,
            }),
          },
          { requiredKeys: ['grantsControlled'] },
        )
        .map((facts) => ({ kind, roleId: 'rol_1', roleKey: 'APPROVER', ...facts, ...LOADED }));
    case 'ROLE_MAPPING':
      return fc
        .record(
          {
            grantsControlled: fc.boolean(),
            grantee: fc.record({
              type: fc.constantFrom(...(['USER', 'GROUP'] as const)),
              id: accountArb,
              memberAccountIds: accountsArb,
            }),
          },
          { requiredKeys: ['grantsControlled'] },
        )
        .map((facts) => ({
          kind,
          mappingId: 'rmp_1',
          mappingKey: 'finance-approvers',
          ...facts,
          ...LOADED,
        }));
    case 'DOSSIER':
    case 'ANALYTICS':
    case 'CLAIM':
    case 'INTEGRATION':
    case 'DELEGATION':
    case 'AGENT_DRAFT':
      return genericFactsArb;
  }
}

const refArb = (kind: ResourceKind): fc.Arbitrary<ResourceRef> =>
  kind === 'TENANT'
    ? mostly(fc.constant(TENANT), fc.constant(FOREIGN_TENANT)).map((id) => ({ kind, id }))
    : fc.constantFrom('res_1', 'res_2').map((id) => ({ kind, id }));

/** A resource the permission applies to (mostly) with its facts: missing or of another kind too. */
function targetArb(permission: PermissionKey) {
  return mostly(
    fc.constantFrom(...permissionMeta(permission).resourceKinds),
    fc.constantFrom(...RESOURCE_KINDS),
    10,
  ).chain((kind) =>
    fc.record({
      resource: refArb(kind),
      facts: fc.oneof(
        { weight: 16, arbitrary: factsArb(kind) },
        { weight: 1, arbitrary: fc.constant(undefined) },
        { weight: 1, arbitrary: fc.constantFrom(...RESOURCE_KINDS).chain(factsArb) },
      ),
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Principals of every type and status.

const agentArb: fc.Arbitrary<Principal> = fc
  .record({
    accountId: accountArb,
    agent: fc.constantFrom(...AGENT_KINDS),
    toolKey: fc.constantFrom('procedure.get', 'approval.decide'),
  })
  .map((agent) => ({ type: 'AGENT_ON_BEHALF_OF_USER', ...agent }));

const principalArb: fc.Arbitrary<Principal> = fc.oneof(
  { weight: 4, arbitrary: accountArb.map((accountId): Principal => ({ type: 'USER', accountId })) },
  { weight: 2, arbitrary: agentArb },
  {
    weight: 1,
    arbitrary: fc
      .constantFrom(...AppPrincipalReason.options)
      .map((reason): Principal => ({ type: 'APP', reason })),
  },
  {
    weight: 1,
    arbitrary: fc
      .record({
        jobKey: fc.constantFrom(...CONTINUATIONS.map((c) => c.command), 'ops:reindex'),
        onBehalfOf: fc.option(accountArb, { nil: undefined, freq: 8 }),
      })
      .map(({ jobKey, onBehalfOf }): Principal => ({
        type: 'SYSTEM_JOB',
        jobKey,
        ...(onBehalfOf === undefined ? {} : { onBehalfOf }),
      })),
  },
);

const standingArb: fc.Arbitrary<PrincipalStanding | null> = fc.oneof(
  { weight: 12, arbitrary: fc.constant({ status: 'ACTIVE', accountType: 'atlassian' } as const) },
  {
    weight: 1,
    arbitrary: fc.record({
      status: fc.constantFrom(...(['ACTIVE', 'INACTIVE', 'UNKNOWN'] as const)),
      accountType: fc.constantFrom(...(['atlassian', 'customer', 'app', 'unknown'] as const)),
    }),
  },
  { weight: 1, arbitrary: fc.constant(null) },
);

const tenantStatusArb = mostly<TenantStatus>(
  fc.constant('ACTIVE'),
  fc.constantFrom(...TENANT_STATUSES),
  12,
);
const hasPolicyArb = mostly(fc.constant(true), fc.constant(false), 20);

const anyPermissionArb = fc.constantFrom(...PERMISSION_KEYS);
/** Permissions some SoD rule governs (S03 design §5.4). */
const sodGovernedArb = fc.constantFrom(
  ...PERMISSION_KEYS.filter((key) => permissionMeta(key).sodRules.length > 0),
);
/** Permissions a grant may carry with several constraints (S03-DR-031). */
const constrainedArb = fc.constantFrom(
  ...PERMISSION_KEYS.filter((key) => permissionMeta(key).constraints.length > 1),
);
const continuedArb = fc.constantFrom(...CONTINUATIONS.map((c) => c.permission));
/** Permissions whose resources name a role-mapping binding (S03 design §5.3 step 4). */
const boundArb = fc.constantFrom<PermissionKey>(
  'approval.decide',
  'evidence.assess',
  'waiver.decide',
  'qualification.decide',
  'hold.release',
);

/**
 * Any permission, biased to SoD-governed, constrained and bound ones; for a job, mostly one it
 * continues.
 */
const permissionFor = (principal: Principal): fc.Arbitrary<PermissionKey> =>
  principal.type === 'SYSTEM_JOB'
    ? mostly(continuedArb, anyPermissionArb, 4)
    : fc.oneof(
        { weight: 3, arbitrary: anyPermissionArb },
        { weight: 2, arbitrary: sodGovernedArb },
        { weight: 1, arbitrary: constrainedArb },
        { weight: 1, arbitrary: boundArb },
      );

/** The originating command's audit event, mostly a valid one for `account`. */
const originArb = (account: string): fc.Arbitrary<ContinuationOrigin> =>
  fc
    .record({
      tenantId: mostly(fc.constant(TENANT), fc.constant(FOREIGN_TENANT), 20),
      kind: mostly<AuditKind>(fc.constant('COMMAND'), fc.constantFrom(...AUDIT_KINDS), 20),
      result: mostly<AuditResult>(fc.constant('SUCCEEDED'), fc.constantFrom(...AUDIT_RESULTS), 20),
      controlled: mostly(fc.constant(true), fc.constant(false), 20),
      principalType: mostly<PrincipalType>(
        fc.constant('USER'),
        fc.constantFrom(...PRINCIPAL_TYPES),
        20,
      ),
      ref: mostly(fc.constant(account), accountArb, 20),
      authorized: mostly(fc.constant(true), fc.constant(false), 20),
      ageMs: mostly(
        fc.integer({ min: 0, max: CONTINUATION_MAX_AGE_MS }),
        fc.integer({ min: -60_000, max: 2 * CONTINUATION_MAX_AGE_MS }),
        20,
      ),
    })
    .map((origin) => ({
      id: AUDIT_ID,
      tenantId: origin.tenantId,
      kind: origin.kind,
      result: origin.result,
      controlled: origin.controlled,
      principal: {
        type: origin.principalType,
        ref: origin.ref,
        onBehalfOf: null,
        agent: null,
        toolKey: null,
      },
      evaluatedPrincipal: origin.authorized ? `user:${origin.ref}` : null,
      command: 'decide',
      occurredAt: new Date(Date.parse(NOW) - origin.ageMs).toISOString() as Instant,
    }));

/** What the audit holds for a job's continuation: mostly one continuing `permission`. */
function continuationArb(
  principal: Principal,
  permission: PermissionKey,
): fc.Arbitrary<ContinuationEvidence | undefined> {
  if (principal.type !== 'SYSTEM_JOB') return fc.constant(undefined);
  const entries = CONTINUATIONS.filter((c) => c.permission === permission);
  const commandArb = mostly(
    fc.constantFrom(...(entries.length > 0 ? entries : CONTINUATIONS).map((c) => c.command)),
    fc.constantFrom(...CONTINUATIONS.map((c) => c.command), 'unknownCommand'),
    10,
  );
  const evidence = fc
    .record({
      command: commandArb,
      origin: fc.option(originArb(principal.onBehalfOf ?? 'acc-a'), { nil: null, freq: 8 }),
      declared: mostly(fc.constant(true), fc.constant(false), 20),
      other: fc.option(fc.constantFrom(...PERMISSION_KEYS), { nil: null }),
    })
    .map(({ command, origin, declared, other }) => ({
      ref: { command, auditEventId: AUDIT_ID, correlationId: CORRELATION },
      origin,
      originPermission: declared
        ? (CONTINUATIONS.find((c) => c.command === command)?.permission ?? null)
        : other,
    }));
  return fc.option(evidence, { nil: undefined, freq: 10 });
}

// ---------------------------------------------------------------------------------------------
// Scenarios: one evaluation's inputs.

type Scenario = {
  readonly rows: PolicyRows;
  readonly tenantStatus: TenantStatus;
  readonly hasPolicy: boolean;
  readonly principal: Principal;
  readonly standing: PrincipalStanding | null;
  /** The acting account's groups. */
  readonly groupIds: readonly string[];
  readonly permission: PermissionKey;
  /** The permission is controlled, or the command is (S03-DR-034). */
  readonly controlled: boolean;
  readonly resource: ResourceRef;
  readonly facts: AuthzFacts | undefined;
  readonly continuation: ContinuationEvidence | undefined;
};

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .record({
    rows: rowsArb,
    tenantStatus: tenantStatusArb,
    hasPolicy: hasPolicyArb,
    principal: principalArb,
    standing: standingArb,
    groupIds: fc.subarray([...GROUP_IDS]),
    commandControlled: mostly(fc.constant(false), fc.constant(true)),
  })
  .chain(({ commandControlled, ...base }) =>
    permissionFor(base.principal).chain((permission) =>
      fc
        .record({
          target: targetArb(permission),
          continuation: continuationArb(base.principal, permission),
        })
        .map(({ target, continuation }) => ({
          ...base,
          permission,
          controlled: permissionMeta(permission).controlled || commandControlled,
          resource: target.resource,
          facts: target.facts,
          continuation,
        })),
    ),
  );

const snapshotInput = (rows: PolicyRows): PolicySnapshotInput => ({
  tenantId: TENANT,
  templateVersion: 1,
  publicationPolicy: DEFAULT_PUBLICATION_POLICY,
  ...rows,
});

const compile = (rows: PolicyRows): CompiledPolicy =>
  compilePolicy(buildPolicySnapshot(snapshotInput(rows)), VERSION);

const digestOf = (rows: PolicyRows) =>
  digestPolicySnapshot(buildPolicySnapshot(snapshotInput(rows))).hash;

const groupsOf = (groupIds: readonly string[]): GroupMembershipView => ({
  groupIds: new Set(groupIds),
  syncedAt: SYNCED_AT,
});

function inputOf(s: Scenario, sod: SodEvaluator = sodEngine): EvaluationInput {
  return {
    tenantId: TENANT,
    tenantStatus: s.tenantStatus,
    policy: s.hasPolicy ? compile(s.rows) : null,
    principal: s.principal,
    standing: s.standing,
    permission: s.permission,
    controlled: s.controlled,
    resource: s.resource,
    facts: s.facts,
    sod,
    ...(s.continuation === undefined ? {} : { continuation: s.continuation }),
    now: NOW,
  };
}

/** Evaluates as `EvaluationSession.decide` does: without groups, then with them when asked. */
function decide(s: Scenario, sod: SodEvaluator = sodEngine): AuthzDecision {
  const input = inputOf(s, sod);
  const first = evaluate(input);
  if (first.kind === 'DECIDED') return first.decision;
  const second = evaluate({ ...input, groups: groupsOf(s.groupIds) });
  if (second.kind === 'DECIDED') return second.decision;
  throw new Error('groups asked twice');
}

const traceOf = (decision: AuthzDecision): AuthzTrace => {
  if (decision.trace === undefined) throw new Error('every evaluator decision has a trace');
  return decision.trace;
};

/** An ALLOW names how the grant was found. */
const GRANT_REASON: unknown = expect.stringMatching(/^GRANT_VIA_(ROLE|GROUP)$/);
const ANY_DECISION: unknown = expect.objectContaining({ kind: 'DECIDED' });

const enforcedViolation = (outcome: SodOutcome): boolean =>
  outcome.mode === 'ENFORCE' && outcome.result === 'VIOLATION';

const accountOf = (principal: Principal): string | null =>
  principal.type === 'USER' || principal.type === 'AGENT_ON_BEHALF_OF_USER'
    ? principal.accountId
    : null;

// ---------------------------------------------------------------------------------------------
// Oracles read the policy rows directly, not the compiled policy.

/** The member row is the account's own, or a group's the account belongs to. */
const holds = (member: PolicySnapshotMember, accountId: string, groupIds: readonly string[]) =>
  member.principal.type === 'USER'
    ? member.principal.id === accountId
    : groupIds.includes(member.principal.id);

const IMPLIED_BY_ADMIN: readonly PermissionKey[] = TENANT_ADMIN_IMPLIES;

/** Within `[validFrom, validUntil)` at NOW (S03-DR-033). */
const validNow = (member: PolicySnapshotMember): boolean =>
  Date.parse(member.validFrom) <= Date.parse(NOW) &&
  (member.validUntil === null || Date.parse(NOW) < Date.parse(member.validUntil));

/** A tenant scope covers everything, a procedure scope its procedure's resources; R1 has no org units. */
const covers = (scope: PolicySnapshotMember['scope'], facts: AuthzFacts): boolean =>
  scope.kind === 'TENANT' ||
  (scope.kind === 'PROCEDURE' && procedureIdsOf(facts).includes(scope.id));

/**
 * The rows give the account `permission` on these facts: a valid, in-scope membership of an
 * active role carrying it with a satisfied constraint, or `tenant.admin` for an administrative key
 * (S03-DR-033/035).
 */
function grantHeld(
  rows: PolicyRows,
  accountId: string,
  groupIds: readonly string[],
  permission: PermissionKey,
  facts: AuthzFacts,
): boolean {
  return rows.members.some((member) => {
    const { target } = member;
    if (target.kind !== 'ROLE') return false;
    const role = rows.roles.find((r) => r.id === target.id);
    if (role?.status !== 'ACTIVE') return false;
    if (!holds(member, accountId, groupIds) || !validNow(member)) return false;
    if (!covers(member.scope, facts)) return false;
    return role.permissions.some(({ key, constraint }) =>
      key === permission
        ? constraintSatisfied(constraint, accountId, facts)
        : key === 'tenant.admin' && IMPLIED_BY_ADMIN.includes(permission),
    );
  });
}

/**
 * The account meets the role-mapping binding the resource names for `permission` (S03 design §5.3
 * step 4): a valid, in-scope membership of that active mapping, and every permission it requires.
 */
function bindingHeld(
  rows: PolicyRows,
  accountId: string,
  groupIds: readonly string[],
  permission: PermissionKey,
  facts: AuthzFacts,
): boolean {
  const binding = bindingOf(permission, facts);
  if (binding === undefined) return true;
  const key = mappingKeyOf(binding);
  const mapping = rows.roleMappings.find((m) => m.status === 'ACTIVE' && m.key === key);
  if (mapping === undefined) return false;
  const member = rows.members.some(
    (m) =>
      m.target.kind === 'ROLE_MAPPING' &&
      m.target.id === mapping.id &&
      holds(m, accountId, groupIds) &&
      validNow(m) &&
      covers(m.scope, facts),
  );
  return (
    member &&
    mapping.requiredPermissions.every((required) =>
      grantHeld(rows, accountId, groupIds, required, facts),
    )
  );
}

/**
 * What a user's or agent's evaluation must establish before SoD runs (S03 design §5.3 steps 1–4,
 * S03-DR-042/043), as read from the rows; empty when everything holds.
 */
function unmetBeforeSod(s: Scenario): string[] {
  const accountId = accountOf(s.principal);
  if (accountId === null) return ['a user or agent account'];
  const unmet: string[] = [];
  const rule = permissionRule(s.principal.type, s.permission, s.controlled);
  if (rule !== 'IF_AUTHORIZED' && rule !== 'AS_USER') unmet.push(`principal rule ${rule}`);
  if (s.tenantStatus !== 'ACTIVE' || !s.hasPolicy) unmet.push('an active tenant with a policy');
  if (s.standing?.status !== 'ACTIVE' || s.standing.accountType !== 'atlassian') {
    unmet.push('an active Atlassian account');
  }
  const facts = s.facts ?? (s.resource.kind === 'TENANT' ? TENANT_FACTS : undefined);
  const ownTenant = s.resource.kind !== 'TENANT' || s.resource.id === TENANT;
  if (facts === undefined || !factsDescribe(s.resource, facts) || !ownTenant) {
    return [...unmet, 'facts describing a resource of the tenant'];
  }
  const { rows, groupIds, permission } = s;
  if (
    s.principal.type === 'AGENT_ON_BEHALF_OF_USER' &&
    !grantHeld(rows, accountId, groupIds, 'agent.use', TENANT_FACTS)
  ) {
    unmet.push('a grant of agent.use');
  }
  if (!grantHeld(rows, accountId, groupIds, permission, facts)) {
    unmet.push(`a grant of ${permission}`);
  }
  if (!bindingHeld(rows, accountId, groupIds, permission, facts)) {
    unmet.push('the role-mapping binding');
  }
  return unmet;
}

/**
 * S03-DR-044: the job continues, for the user who decided, a successful and authorized controlled
 * command of that user in this tenant, at most 24 h old, under a `CONTINUATIONS` entry for exactly
 * the permission asked.
 */
function continuesAuthorizedDecision(s: Scenario): boolean {
  const { principal, continuation } = s;
  if (principal.type !== 'SYSTEM_JOB' || continuation === undefined) return false;
  const entry = CONTINUATIONS.find((c) => c.command === continuation.ref.command);
  const { origin } = continuation;
  if (entry?.permission !== s.permission || origin === null) return false;
  return (
    origin.tenantId === TENANT &&
    origin.kind === 'COMMAND' &&
    origin.result === 'SUCCEEDED' &&
    origin.controlled &&
    origin.principal.type === 'USER' &&
    origin.evaluatedPrincipal !== null &&
    continuation.originPermission === entry.permission &&
    principal.onBehalfOf === origin.principal.ref &&
    Date.parse(NOW) - Date.parse(origin.occurredAt) <= CONTINUATION_MAX_AGE_MS
  );
}

/**
 * The only ALLOWs the principal gate gives without grants (S03 design §5.3 step 1, S03-DR-044):
 * an app's non-controlled work its `AS_APP` rule admits, and a job's valid continuation.
 */
function gateAllowsWithoutGrants(s: Scenario): boolean {
  if (s.principal.type === 'APP') {
    return !s.controlled && permissionRule('APP', s.permission, false) === 'AS_APP';
  }
  return continuesAuthorizedDecision(s);
}

/** Reasons only a grant, once found, can lead to (S03 design §5.3 steps 3–6). */
const LATER_STEP_REASONS: readonly string[] = [
  'CONSTRAINT_NOT_MET',
  'NOT_IN_ROLE_MAPPING',
  'ROLE_MAPPING_UNMAPPED',
  ...SOD_RULE_KEYS.map((rule) => `SOD_${rule}`),
];

/** The rows without any role membership of the account or of its groups. */
function withoutGrantsOf(rows: PolicyRows, accountId: string, groupIds: readonly string[]) {
  return {
    ...rows,
    members: rows.members.filter(
      (member) => member.target.kind !== 'ROLE' || !holds(member, accountId, groupIds),
    ),
  };
}

const EXTRA_ROLE_ID: PrefixedId<'rol'> = 'rol_CUSTOM_EXTRA';

/** A member id sorting right before the `position`-th row `withIds` numbered, or after them all. */
const idAt = (position: number): PrefixedId<'rmb'> =>
  position === 0 ? 'rmb_000' : `rmb_${String(position - 1).padStart(4, '0')}x`;

/**
 * The scenario's rows plus one grant: a role-member row for an existing role or mapping, a new
 * active role with its member row, or one more permission on an existing role. Mostly a grant that
 * concerns the acting account (directly or through one of its groups) and the permission asked, so
 * that it can interact with the decision.
 */
function withOneMoreGrant(s: Scenario): fc.Arbitrary<PolicyRows> {
  const { rows } = s;
  const accountId = accountOf(s.principal);
  const own: PolicySnapshotMember['principal'][] =
    accountId === null
      ? []
      : [
          { type: 'USER', id: accountId },
          ...s.groupIds.map((id) => ({ type: 'GROUP', id }) as const),
        ];
  const principals =
    own.length === 0 ? memberPrincipalArb : mostly(fc.constantFrom(...own), memberPrincipalArb, 3);
  const grantArb = fc.oneof(
    { weight: 4, arbitrary: grantOfArb(fc.constant(s.permission)) },
    { weight: 2, arbitrary: grantOfArb(fc.constantFrom('agent.use', ...REQUIRED_PERMISSIONS)) },
    { weight: 1, arbitrary: permissionGrantArb },
  );
  /** The rows plus a member row sorting anywhere among them, as a fresh ULID would. */
  const withMember = (targets: fc.Arbitrary<Target>): fc.Arbitrary<PolicySnapshotMember[]> =>
    fc
      .record({ member: memberRowArb(targets, principals), position: fc.nat() })
      .map(({ member, position }) => [
        ...rows.members,
        { id: idAt(position % (rows.members.length + 1)), ...member },
      ]);

  const options: fc.Arbitrary<PolicyRows>[] = [
    fc
      .record({
        permissions: fc.uniqueArray(grantArb, {
          minLength: 1,
          maxLength: 4,
          selector: (grant) => `${grant.key}:${grant.constraint}`,
        }),
        members: withMember(fc.constant({ kind: 'ROLE', id: EXTRA_ROLE_ID } as const)),
      })
      .map(({ permissions, members }) => ({
        ...rows,
        roles: [
          ...rows.roles,
          { id: EXTRA_ROLE_ID, key: 'CUSTOM_EXTRA', kind: 'CUSTOM', status: 'ACTIVE', permissions },
        ],
        members,
      })),
  ];
  const targets = targetsOf(rows);
  if (targets.length > 0) {
    options.push(withMember(fc.constantFrom(...targets)).map((members) => ({ ...rows, members })));
  }
  if (rows.roles.length > 0) {
    options.push(
      fc
        .record({ role: fc.constantFrom(...rows.roles), grant: grantArb })
        .map(({ role, grant }) => ({
          ...rows,
          roles: rows.roles.map((r) =>
            r.id === role.id ? { ...r, permissions: [...r.permissions, grant] } : r,
          ),
        })),
    );
  }
  return fc.oneof(...options);
}

/** Seeded PRNG, so a failing permutation is reproducible from the fast-check seed. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

/** The same rows in another order, nested lists and parameter keys included. */
function reordered(rows: PolicyRows, random: () => number): PolicyRows {
  return {
    roles: shuffled(rows.roles, random).map((role) => ({
      ...role,
      permissions: shuffled(role.permissions, random),
    })),
    members: shuffled(rows.members, random),
    roleMappings: shuffled(rows.roleMappings, random).map((mapping) => ({
      ...mapping,
      requiredPermissions: shuffled(mapping.requiredPermissions, random),
    })),
    sodPolicies: shuffled(rows.sodPolicies, random).map((policy) => ({
      ...policy,
      parameters: Object.fromEntries(shuffled(Object.entries(policy.parameters), random)),
    })),
    delegations: shuffled(rows.delegations, random).map((delegation) => ({
      ...delegation,
      permissions: shuffled(delegation.permissions, random),
    })),
    appContextGrants: shuffled(rows.appContextGrants, random),
  };
}

// ---------------------------------------------------------------------------------------------
// Properties of the pure evaluator.

describe('deny by default (S03-DR-041)', () => {
  it(
    'never allows without a grant, except where the principal gate admits by design',
    { timeout: TIMEOUT_MS },
    () => {
      fc.assert(
        fc.property(scenarioArb, (s) => {
          const accountId = accountOf(s.principal);
          const rows = accountId === null ? s.rows : withoutGrantsOf(s.rows, accountId, s.groupIds);
          const decision = decide({ ...s, rows });
          const { grantPath, sod } = traceOf(decision);
          // Allowed only by the gate; denied at or before the grant step (S03-DR-042).
          expect({
            allowedPastTheGate: decision.allowed && !gateAllowsWithoutGrants(s),
            code: decision.code ?? null,
            laterStepReasons: decision.reasons.filter((r) => LATER_STEP_REASONS.includes(r)),
            grantPath,
            sod,
          }).toEqual({
            allowedPastTheGate: false,
            code: decision.allowed ? null : 'FORBIDDEN',
            laterStepReasons: [],
            grantPath: [],
            sod: [],
          });
        }),
        OPTIONS,
      );
    },
  );

  it('allows a user or an agent only on grants the policy holds', { timeout: TIMEOUT_MS }, () => {
    fc.assert(
      fc.property(scenarioArb, (s) => {
        const decision = decide(s);
        const checked = decision.allowed && accountOf(s.principal) !== null;
        expect(checked ? unmetBeforeSod(s) : []).toEqual([]);
      }),
      OPTIONS,
    );
  });
});

const sodOutcomesArb: fc.Arbitrary<SodOutcome[]> = fc.array(
  fc.record({
    rule: fc.constantFrom(...SOD_RULE_KEYS),
    mode: fc.constantFrom(...SOD_MODES),
    result: fc.constantFrom(...(['PASS', 'VIOLATION', 'NOT_APPLICABLE'] as const)),
  }),
  { maxLength: 4 },
);

describe('separation of duties ⇒ deny (S03-DR-042, S03 design §5.4)', () => {
  it(
    'denies on any enforced violation of the seeded rules, naming the first',
    { timeout: TIMEOUT_MS },
    () => {
      fc.assert(
        fc.property(scenarioArb, (s) => {
          const decision = decide(s);
          const { sod } = traceOf(decision);
          const first = sod.find(enforcedViolation);
          expect({
            verdict:
              first === undefined
                ? decision.code !== 'SOD_VIOLATION'
                : [decision.allowed, decision.code, decision.reasons],
            // Evaluation is total: once SoD runs, every rule's result is recorded in table order.
            rules: sod.map((outcome) => outcome.rule),
          }).toEqual({
            verdict: first === undefined ? true : [false, 'SOD_VIOLATION', [`SOD_${first.rule}`]],
            rules: sod.length === 0 ? [] : SOD_RULE_KEYS,
          });
        }),
        OPTIONS,
      );
    },
  );

  it(
    'lets SoD decide once a grant is established, and never before',
    { timeout: TIMEOUT_MS },
    () => {
      fc.assert(
        fc.property(scenarioArb, sodOutcomesArb, (s, outcomes) => {
          const calls: unknown[] = [];
          const sod: SodEvaluator = (input) => {
            calls.push(input);
            return outcomes;
          };
          const decision = decide(s, sod);
          const ran = calls.length > 0;
          const first = outcomes.find(enforcedViolation);
          const unmet = unmetBeforeSod(s);
          expect({
            calls: calls.length,
            // SoD runs exactly when the gate, status, grant and binding steps all hold.
            unmet: ran ? unmet : unmet.length > 0,
            sod: traceOf(decision).sod,
            verdict: [decision.allowed, decision.code ?? null, decision.reasons],
          }).toEqual({
            calls: ran ? 1 : 0,
            unmet: ran ? [] : true,
            sod: ran ? outcomes : [],
            verdict: !ran
              ? [decision.allowed, decision.allowed ? null : 'FORBIDDEN', decision.reasons]
              : first === undefined
                ? [true, null, [GRANT_REASON]]
                : [false, 'SOD_VIOLATION', [`SOD_${first.rule}`]],
          });
        }),
        OPTIONS,
      );
    },
  );
});

/** What a policy that allowed may answer once it holds one more grant (see below). */
const AFTER_ONE_MORE_GRANT: readonly string[] = [
  'ALLOW',
  'SOD_VIOLATION',
  'ROLE_MAPPING_UNMAPPED',
  'NOT_IN_ROLE_MAPPING',
];

const outcomeOf = (decision: AuthzDecision): string => {
  if (decision.allowed) return 'ALLOW';
  return decision.code === 'SOD_VIOLATION' ? decision.code : (decision.reasons[0] ?? 'NONE');
};

describe('monotonicity modulo SoD', () => {
  /*
   * Precisely: let P′ be the policy P plus one grant (see withOneMoreGrant). For the same
   * principal, standing, groups, permission, resource, facts and clock, if P allows then P′ allows,
   * unless P′ denies with `SOD_VIOLATION` or with a binding reason (`ROLE_MAPPING_UNMAPPED`,
   * `NOT_IN_ROLE_MAPPING`).
   */
  it(
    'never turns an ALLOW into a DENY by adding a grant, unless SoD or a binding explains it',
    { timeout: TIMEOUT_MS },
    () => {
      fc.assert(
        fc.property(
          scenarioArb.chain((s) => withOneMoreGrant(s).map((rows) => ({ s, rows }))),
          ({ s, rows }) => {
            const before = decide(s);
            const after = decide({ ...s, rows });
            expect(AFTER_ONE_MORE_GRANT).toContain(before.allowed ? outcomeOf(after) : 'ALLOW');
          },
        ),
        OPTIONS,
      );
    },
  );
});

describe('agents (S03-DR-043)', () => {
  it('never allows an agent a controlled action', { timeout: TIMEOUT_MS }, () => {
    fc.assert(
      fc.property(scenarioArb, agentArb, (s, agent) => {
        const decision = decide({ ...s, principal: agent, controlled: true });
        expect([decision.allowed, decision.code, decision.reasons]).toEqual([
          false,
          'FORBIDDEN',
          ['AGENT_CONTROLLED_ACTION'],
        ]);
        // Denied at the gate: no grant was read and no SoD reason is shown.
        expect(traceOf(decision)).toMatchObject({ grantPath: [], sod: [] });
      }),
      OPTIONS,
    );
  });
});

describe('determinism', () => {
  it('gives the same decision and trace for the same inputs', { timeout: TIMEOUT_MS }, () => {
    fc.assert(
      fc.property(scenarioArb, (s) => {
        const decision = decide(s);
        expect(decide(s)).toEqual(decision);
        // Load metadata is not an input: the trace has the facts only as a digest without it.
        const reloaded =
          s.facts === undefined
            ? s
            : { ...s, facts: { ...s.facts, loadedAt: LATER, loadedBy: 'x' } };
        expect(decide(reloaded)).toEqual(decision);
        // Groups given up front change nothing when the evaluation does not need them.
        const input = inputOf(s);
        const without = evaluate(input);
        expect(evaluate({ ...input, groups: groupsOf(s.groupIds) })).toEqual(
          without.kind === 'DECIDED' ? without : ANY_DECISION,
        );
      }),
      OPTIONS,
    );
  });

  it(
    'hashes the policy snapshot the same however its rows are ordered, and decides the same on it',
    { timeout: TIMEOUT_MS },
    () => {
      fc.assert(
        fc.property(scenarioArb, fc.integer(), (s, seed) => {
          const random = mulberry32(seed);
          const rows = reordered(s.rows, random);
          expect(digestOf(rows)).toBe(digestOf(s.rows));
          expect(decide({ ...s, rows, groupIds: shuffled(s.groupIds, random) })).toEqual(decide(s));
        }),
        OPTIONS,
      );
    },
  );
});

// ---------------------------------------------------------------------------------------------
// Capability parity (S03-AC-024, S03-DR-049): `getMyCapabilities` and `authorize` share
// `EvaluationSession.decide`; both services run here over the same in-memory policy, directory,
// continuation and facts.

type CapabilityResource = { readonly ref: ResourceRef; readonly facts: AuthzFacts | undefined };

type ParityScenario = {
  readonly rows: PolicyRows;
  readonly tenantStatus: TenantStatus;
  readonly hasPolicy: boolean;
  readonly principal: Principal;
  readonly continuation: ContinuationEvidence | undefined;
  readonly standing: PrincipalStanding | null;
  readonly groupIds: readonly string[];
  /** The directory cannot confirm the groups fresh for a controlled check (S03-DR-025). */
  readonly groupsUnavailable: boolean;
  /** Facts as the loaders return them; `undefined`: missing, or without a loader. */
  readonly resources: readonly CapabilityResource[];
  readonly includeTenant: boolean;
};

const capabilityResourceArb: fc.Arbitrary<CapabilityResource> = fc
  .constantFrom(...RESOURCE_KINDS)
  .chain((kind) =>
    kind === 'TENANT'
      ? refArb(kind).map((ref) => ({ ref, facts: ref.id === TENANT ? TENANT_FACTS : undefined }))
      : fc.record({
          ref: refArb(kind),
          facts: fc.option(factsArb(kind), { nil: undefined, freq: 6 }),
        }),
  );

const parityScenarioArb: fc.Arbitrary<ParityScenario> = fc
  .record({
    rows: rowsArb,
    tenantStatus: tenantStatusArb,
    hasPolicy: hasPolicyArb,
    principal: principalArb,
    standing: standingArb,
    groupIds: fc.subarray([...GROUP_IDS]),
    groupsUnavailable: fc.boolean(),
    resources: fc.array(capabilityResourceArb, { minLength: 1, maxLength: 5 }),
    includeTenant: fc.boolean(),
  })
  .chain((base) =>
    permissionFor(base.principal)
      .chain((permission) => continuationArb(base.principal, permission))
      .map((continuation) => ({ ...base, continuation })),
  );

type Services = {
  readonly capabilities: CapabilitiesService;
  readonly authorization: IamAuthorizationService;
};

function servicesFor(s: ParityScenario, facts: ReadonlyMap<string, AuthzFacts>): Services {
  const tenant: TenantPolicy = {
    status: s.tenantStatus,
    policy: s.hasPolicy ? compile(s.rows) : null,
  };
  const view = groupsOf(s.groupIds);
  const { continuation } = s;
  const deps: EvaluationDeps = {
    clock,
    policies: { locked: () => Promise.resolve(tenant), cached: () => Promise.resolve(tenant) },
    directory: {
      lookup: () =>
        Promise.resolve(s.standing === null ? null : { standing: s.standing, groups: null }),
      groupsFor: (_ctx, _accountId, _cached, controlled) =>
        controlled && s.groupsUnavailable
          ? Promise.reject(new GroupsUnavailableError())
          : Promise.resolve({ view, refreshed: false }),
    },
    sod: sodEngine,
    continuations: {
      evidence: () =>
        continuation === undefined
          ? Promise.reject(new Error('no continuation was asked for'))
          : Promise.resolve(continuation),
    },
  };
  const db = { withReadTx: <T>(_ctx: TrustedContext, fn: (tx: Tx) => Promise<T>) => fn(TX) };
  return {
    capabilities: new CapabilitiesService({
      ...deps,
      db,
      facts: {
        loadMany: (_tx, _ctx, refs) =>
          Promise.resolve(
            new Map(
              refs.flatMap((ref): [string, AuthzFacts][] => {
                const found = facts.get(refKey(ref));
                return found === undefined ? [] : [[refKey(ref), found]];
              }),
            ),
          ),
      },
    }),
    authorization: new IamAuthorizationService({
      ...deps,
      db,
      // `authorize` reads the policy store and the directory only through the faked methods.
      policies: deps.policies as unknown as PolicyStore,
      directory: deps.directory as unknown as IdentityDirectory,
    }),
  };
}

/** What `authorize` answers in a command transaction, as a capability state. */
async function authorizedState(
  authorization: IamAuthorizationService,
  ctx: TrustedContext,
  permission: PermissionKey,
  ref: ResourceRef,
  facts: AuthzFacts,
): Promise<CapabilityState> {
  try {
    const decision = await authorization.authorize(ctx, permission, ref, facts, {
      tx: TX,
      controlled: permissionMeta(permission).controlled,
    });
    if (decision.allowed) return 'ALLOWED';
    return decision.code === 'SOD_VIOLATION' ? 'SOD_BLOCKED' : 'DENIED';
  } catch (error) {
    if (error instanceof GroupsUnavailableError) return 'INDETERMINATE';
    throw error;
  }
}

/** S03 design §6.3: the caller may read the resource, so it is not concealed. */
async function visibleTo(
  authorization: IamAuthorizationService,
  ctx: TrustedContext,
  ref: ResourceRef,
  facts: AuthzFacts,
): Promise<boolean> {
  const read = READ_PERMISSION_BY_RESOURCE_KIND[ref.kind];
  if (read === null) return ref.id === TENANT;
  return (await authorizedState(authorization, ctx, read, ref, facts)) === 'ALLOWED';
}

async function parityHolds(s: ParityScenario): Promise<void> {
  const facts = new Map<string, AuthzFacts>();
  for (const resource of s.resources) {
    const key = refKey(resource.ref);
    if (resource.facts !== undefined && !facts.has(key)) facts.set(key, resource.facts);
  }
  const { capabilities, authorization } = servicesFor(s, facts);
  const ctx = trustedContext({
    principal: s.principal,
    ...(s.continuation === undefined ? {} : { continuationOf: s.continuation.ref }),
  });
  const refs = s.resources.map((resource) => resource.ref);
  const map = await capabilities.getMyCapabilities(ctx, refs, { includeTenant: s.includeTenant });
  const agent = s.principal.type === 'AGENT_ON_BEHALF_OF_USER';

  const unique = [...new Map(refs.map((ref) => [refKey(ref), ref])).values()];
  for (const ref of unique) {
    const actions = map.resources.find((r) => refKey(r.ref) === refKey(ref))?.actions;
    const resourceFacts = facts.get(refKey(ref));
    const visible =
      resourceFacts !== undefined && (await visibleTo(authorization, ctx, ref, resourceFacts));
    expect({ ref, visible: actions !== undefined }).toEqual({ ref, visible });
    if (actions === undefined || resourceFacts === undefined) continue;
    for (const permission of ACTIONS_BY_RESOURCE_KIND.get(ref.kind) ?? []) {
      const state = await authorizedState(authorization, ctx, permission, ref, resourceFacts);
      expect({ ref, permission, state: actions[permission]?.state }).toEqual({
        ref,
        permission,
        state,
      });
      // S03-DR-043 through the capabilities path too.
      expect(agent && permissionMeta(permission).controlled && state === 'ALLOWED').toBe(false);
    }
  }
  expect(map.omittedCount).toBe(unique.length - map.resources.length);

  if (!s.includeTenant) {
    expect(map.tenant).toEqual({});
    return;
  }
  // Before any resource is named (S03 design §5.7): the same answer whatever was asked for.
  const alone = await capabilities.getMyCapabilities(ctx, [], { includeTenant: true });
  expect(map.tenant).toEqual(alone.tenant);
  expect(Object.keys(map.tenant)).toEqual([...PERMISSION_KEYS]);
  const tenantRef: ResourceRef = { kind: 'TENANT', id: TENANT };
  for (const permission of PERMISSION_KEYS) {
    const { resourceKinds, controlled } = permissionMeta(permission);
    const state = map.tenant[permission];
    if (resourceKinds.includes('TENANT')) {
      const onTenant = await authorizedState(
        authorization,
        ctx,
        permission,
        tenantRef,
        TENANT_FACTS,
      );
      if (onTenant !== 'DENIED' || resourceKinds.length === 1) {
        expect({ permission, state }).toEqual({ permission, state: onTenant });
      } else {
        expect({ permission, state }).not.toEqual({ permission, state: 'ALLOWED' });
      }
    }
    // S03-DR-043: navigation never offers an agent a controlled action.
    expect(agent && controlled && (state === 'ALLOWED' || state === 'CONDITIONAL')).toBe(false);
  }
  // Navigation never hides what a resource admits (S17-DR-018).
  for (const { ref, actions } of map.resources) {
    for (const [permission, action] of Object.entries(actions)) {
      if (action.state !== 'ALLOWED') continue;
      expect({ ref, permission, state: map.tenant[permission as PermissionKey] }).not.toEqual({
        ref,
        permission,
        state: 'DENIED',
      });
    }
  }
}

describe('capability parity (S03-AC-024, S03-DR-049)', () => {
  it(
    'answers ALLOWED exactly when authorize allows, for every action, and omits invisible resources; the tenant-level answer reveals none and hides none',
    { timeout: TIMEOUT_MS },
    async () => {
      await fc.assert(fc.asyncProperty(parityScenarioArb, parityHolds), OPTIONS);
    },
  );
});
