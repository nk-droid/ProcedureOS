import { isPermissionKey } from '@procedureos/contracts';
import type {
  AuthzDecision,
  AuthzFacts,
  AuthzGrantPathEntry,
  AuthzReason,
  Instant,
  PermissionKey,
  Principal,
  ResourceRef,
  TenantId,
  TenantStatus,
} from '@procedureos/contracts';
import type { CompiledGrant, CompiledMapping, CompiledPolicy } from './compiled-policy.js';
import { assembleDecision } from './decision.js';
import {
  activeAt,
  bindingOf,
  constraintSatisfied,
  factsDescribe,
  mappingKeyOf,
  scopeAdmitsAny,
  scopeMatches,
} from './facts.js';
import { principalGate } from './principal-gate.js';
import type { ContinuationEvidence } from './principal-gate.js';
import type { MappingMembership, SodEvaluator, SodOutcome } from './sod.js';

/** The acting account's directory entry (`tenancy.tenant_users`). */
export type PrincipalStanding = {
  readonly status: 'ACTIVE' | 'INACTIVE' | 'UNKNOWN';
  readonly accountType: 'atlassian' | 'customer' | 'app' | 'unknown';
};

/** The acting account's Atlassian groups, as of `syncedAt`. */
export type GroupMembershipView = {
  readonly groupIds: ReadonlySet<string>;
  readonly syncedAt: Instant;
};

export type EvaluationInput = {
  readonly tenantId: TenantId;
  readonly tenantStatus: TenantStatus;
  /** `null` while the tenant has no policy version (it is not `ACTIVE` then). */
  readonly policy: CompiledPolicy | null;
  readonly principal: Principal;
  /** `null`: the account is not in the tenant's directory. */
  readonly standing: PrincipalStanding | null;
  /** Absent until the evaluation asks for them (`NEEDS_GROUPS`). */
  readonly groups?: GroupMembershipView;
  readonly permission: PermissionKey;
  /** The permission is controlled, or the command is (S03-DR-034). */
  readonly controlled: boolean;
  readonly resource: ResourceRef;
  readonly facts: AuthzFacts | undefined;
  readonly sod: SodEvaluator;
  /** `SYSTEM_JOB`: the continuation its context names and what the audit holds for it. */
  readonly continuation?: ContinuationEvidence;
  readonly now: Instant;
};

export type Evaluation =
  | { readonly kind: 'DECIDED'; readonly decision: AuthzDecision }
  /** Group grants or group mapping members could apply: load the groups and evaluate again. */
  | { readonly kind: 'NEEDS_GROUPS' };

/**
 * How far the caller's grants of a permission reach before any resource is named (S03 design
 * §5.7, tenant-level capabilities): `TENANT_WIDE` when a grant admits every resource (tenant
 * scope, constraint `ANY`), `SOME` when grants admit only some (a narrower constraint or a
 * procedure scope), `NONE` without a grant or when the principal or tenant gate refuses.
 */
export type Reach = 'TENANT_WIDE' | 'SOME' | 'NONE';

export type ReachEvaluation =
  { readonly kind: 'DECIDED'; readonly reach: Reach } | { readonly kind: 'NEEDS_GROUPS' };

/** What a reach evaluation reads: no resource, no facts, no SoD. */
export type ReachInput = Omit<EvaluationInput, 'resource' | 'facts' | 'sod'>;

/** Decisions of a tenant without a policy version name this placeholder. */
export const NO_POLICY_VERSION = 'apv_none';

class GroupsNeeded extends Error {}

/** The principal-type and status gates: refused, admitted without grants, or the grants decide. */
type Admission =
  | { readonly kind: 'DENY'; readonly reason: AuthzReason }
  | { readonly kind: 'ALLOW' }
  | {
      readonly kind: 'GRANTS';
      readonly accountId: string;
      readonly agentUse: boolean;
      readonly policy: CompiledPolicy;
    };

type GrantSearch =
  | { readonly found: true; readonly via: 'ROLE' | 'GROUP'; readonly path: AuthzGrantPathEntry[] }
  | { readonly found: false; readonly reason: 'NO_GRANT' | 'CONSTRAINT_NOT_MET' };

const roleEntry = (grant: CompiledGrant): AuthzGrantPathEntry => ({
  via: 'ROLE',
  roleKey: grant.roleKey,
  scope: grant.scope.kind === 'TENANT' ? 'TENANT' : `${grant.scope.kind}:${grant.scope.id}`,
  constraint: grant.constraint,
});

/**
 * The pure authorization evaluation (S03 design §5.3; S03-DR-041/042): (1) principal-type gate,
 * (2) tenant and principal status, (3) scoped grants with constraints, direct before group,
 * (4) role-mapping binding, (6) SoD. Delegation (5) arrives with R2. Deny by default: unknown
 * permissions, missing or mismatched facts and unreadable bindings all deny.
 */
export function evaluate(input: EvaluationInput): Evaluation {
  try {
    return { kind: 'DECIDED', decision: new Evaluator(input).decide() };
  } catch (error) {
    if (error instanceof GroupsNeeded) return { kind: 'NEEDS_GROUPS' };
    throw error;
  }
}

/** How far one grant reaches: `NONE` when it is not active or its scope admits nothing. */
function reachOf(grant: CompiledGrant, now: Instant): Reach {
  if (!activeAt(grant, now) || !scopeAdmitsAny(grant.scope)) return 'NONE';
  return grant.scope.kind === 'TENANT' && grant.constraint === 'ANY' ? 'TENANT_WIDE' : 'SOME';
}

function widest(reaches: readonly Reach[]): Reach {
  if (reaches.includes('TENANT_WIDE')) return 'TENANT_WIDE';
  return reaches.includes('SOME') ? 'SOME' : 'NONE';
}

/**
 * The same gates as `evaluate` (principal type, tenant and principal status, an agent's own
 * `agent.use`), then the widest of the caller's active grants of the permission, direct before
 * group. It names no resource, so it reads no facts and judges no binding or SoD: those are
 * decided per resource. Deny by default: an unknown permission or an `ORG_UNIT` scope (R3)
 * reaches nothing.
 */
export function evaluateReach(input: ReachInput): ReachEvaluation {
  const evaluation: EvaluationInput = {
    ...input,
    resource: { kind: 'TENANT', id: input.tenantId },
    facts: undefined,
    sod: () => [],
  };
  try {
    return { kind: 'DECIDED', reach: new Evaluator(evaluation).reach() };
  } catch (error) {
    if (error instanceof GroupsNeeded) return { kind: 'NEEDS_GROUPS' };
    throw error;
  }
}

class Evaluator {
  readonly #in: EvaluationInput;
  readonly #facts: AuthzFacts | undefined;
  readonly #path: AuthzGrantPathEntry[] = [];
  #sod: readonly SodOutcome[] = [];
  #groupsUsed = false;
  /** The user a job continues for. */
  #onBehalfOf: string | undefined;

  constructor(input: EvaluationInput) {
    this.#in = input;
    this.#facts =
      input.facts ??
      (input.resource.kind === 'TENANT'
        ? { kind: 'TENANT', loadedAt: input.now, loadedBy: 'iam' }
        : undefined);
  }

  decide(): AuthzDecision {
    const { permission, resource } = this.#in;
    const admission = this.#admit();
    if (admission.kind === 'DENY') return this.#deny(admission.reason);
    if (admission.kind === 'ALLOW') return this.#finish(true, []);
    const { accountId, policy } = admission;

    const facts = this.#facts;
    if (
      facts === undefined ||
      !factsDescribe(resource, facts) ||
      (resource.kind === 'TENANT' && resource.id !== this.#in.tenantId)
    ) {
      return this.#deny('NO_GRANT');
    }
    if (admission.agentUse && !this.#agentMayUse(policy, accountId)) return this.#deny('NO_GRANT');

    const grant = this.#grant(policy, accountId, permission, facts);
    if (!grant.found) return this.#deny(grant.reason);
    this.#path.push(...grant.path);

    let membership: MappingMembership | null = null;
    const binding = bindingOf(permission, facts);
    if (binding !== undefined) {
      const key = mappingKeyOf(binding);
      const mapping = key === null ? undefined : policy.mappings.get(key);
      if (mapping === undefined) return this.#deny('ROLE_MAPPING_UNMAPPED');
      membership = this.#membership(mapping, accountId, facts);
      if (membership === null) return this.#deny('NOT_IN_ROLE_MAPPING');
      this.#path.push({
        via: 'ROLE_MAPPING',
        mappingKey: mapping.key,
        memberDecisionGrant: membership.memberDecisionGrant,
      });
      for (const required of mapping.requiredPermissions) {
        if (!this.#grant(policy, accountId, required, facts).found) {
          return this.#deny('NOT_IN_ROLE_MAPPING');
        }
      }
    }

    this.#sod = this.#in.sod({
      permission,
      subjects: [accountId],
      facts,
      policies: policy.sodPolicies,
      membership,
    });
    const violation = this.#sod.find((r) => r.mode === 'ENFORCE' && r.result === 'VIOLATION');
    if (violation !== undefined) {
      return this.#finish(false, [`SOD_${violation.rule}`], 'SOD_VIOLATION');
    }
    return this.#finish(true, [grant.via === 'GROUP' ? 'GRANT_VIA_GROUP' : 'GRANT_VIA_ROLE']);
  }

  /** See `evaluateReach`. */
  reach(): Reach {
    const admission = this.#admit();
    if (admission.kind === 'DENY') return 'NONE';
    if (admission.kind === 'ALLOW') return 'TENANT_WIDE';
    const { accountId, policy } = admission;
    if (admission.agentUse && !this.#agentMayUse(policy, accountId)) return 'NONE';

    const { permission, now } = this.#in;
    const direct = (policy.userGrants.get(accountId)?.get(permission) ?? []).map((grant) =>
      reachOf(grant, now),
    );
    if (direct.includes('TENANT_WIDE')) return 'TENANT_WIDE';
    const viaGroups = (policy.groupGrants.get(permission) ?? []).filter(
      (g) => reachOf(g.grant, now) !== 'NONE',
    );
    if (viaGroups.length === 0) return widest(direct);
    const groups = this.#groups();
    return widest([
      ...direct,
      ...viaGroups.filter((g) => groups.groupIds.has(g.groupId)).map((g) => reachOf(g.grant, now)),
    ]);
  }

  /** (1) The principal-type gate, then (2) the tenant's and the principal's status. */
  #admit(): Admission {
    const { principal, permission, controlled, policy, standing } = this.#in;
    if (!isPermissionKey(permission)) return { kind: 'DENY', reason: 'NO_GRANT' };

    const gate = principalGate({
      tenantId: this.#in.tenantId,
      principal,
      permission,
      controlled,
      continuation: this.#in.continuation,
      now: this.#in.now,
    });
    if (gate.kind === 'DENY') return gate;
    if (gate.kind === 'ALLOW') {
      this.#onBehalfOf = gate.onBehalfOfAccountId;
      return { kind: 'ALLOW' };
    }
    if (this.#in.tenantStatus !== 'ACTIVE' || policy === null) {
      return { kind: 'DENY', reason: 'TENANT_NOT_ACTIVE' };
    }
    if (standing?.status !== 'ACTIVE' || standing.accountType !== 'atlassian') {
      return { kind: 'DENY', reason: 'PRINCIPAL_INACTIVE' };
    }
    return { kind: 'GRANTS', accountId: gate.accountId, agentUse: gate.agentUse, policy };
  }

  /** An agent acts only for a user who holds `agent.use` on the tenant. */
  #agentMayUse(policy: CompiledPolicy, accountId: string): boolean {
    const tenantFacts: AuthzFacts = { kind: 'TENANT', loadedAt: this.#in.now, loadedBy: 'iam' };
    return this.#grant(policy, accountId, 'agent.use', tenantFacts).found;
  }

  #groups(): GroupMembershipView {
    const { groups } = this.#in;
    if (groups === undefined) throw new GroupsNeeded();
    this.#groupsUsed = true;
    return groups;
  }

  /** A grant of `permission` in scope whose constraint holds: the user's own, then a group's. */
  #grant(
    policy: CompiledPolicy,
    accountId: string,
    permission: PermissionKey,
    facts: AuthzFacts,
  ): GrantSearch {
    const { now } = this.#in;
    const applies = (grant: CompiledGrant) =>
      activeAt(grant, now) && scopeMatches(grant.scope, facts);
    let inScope = false;

    for (const grant of policy.userGrants.get(accountId)?.get(permission) ?? []) {
      if (!applies(grant)) continue;
      inScope = true;
      if (constraintSatisfied(grant.constraint, accountId, facts)) {
        return { found: true, via: 'ROLE', path: [roleEntry(grant)] };
      }
    }

    const viaGroups = (policy.groupGrants.get(permission) ?? []).filter((g) => applies(g.grant));
    if (viaGroups.length > 0) {
      const groups = this.#groups();
      for (const { groupId, grant } of viaGroups) {
        if (!groups.groupIds.has(groupId)) continue;
        inScope = true;
        if (constraintSatisfied(grant.constraint, accountId, facts)) {
          return {
            found: true,
            via: 'GROUP',
            path: [roleEntry(grant), { via: 'GROUP', groupId, syncedAt: groups.syncedAt }],
          };
        }
      }
    }
    return { found: false, reason: inScope ? 'CONSTRAINT_NOT_MET' : 'NO_GRANT' };
  }

  /** Direct membership first; otherwise a group, preferring one with a decision grant. */
  #membership(
    mapping: CompiledMapping,
    accountId: string,
    facts: AuthzFacts,
  ): MappingMembership | null {
    const members = mapping.members.filter(
      (m) => activeAt(m, this.#in.now) && scopeMatches(m.scope, facts),
    );
    const direct = members.find((m) => m.principal.type === 'USER' && m.principal.id === accountId);
    if (direct !== undefined) {
      return {
        mappingKey: mapping.key,
        via: 'DIRECT',
        memberDecisionGrant: direct.memberDecisionGrant,
      };
    }
    const groupMembers = members.filter((m) => m.principal.type === 'GROUP');
    if (groupMembers.length === 0) return null;
    const groups = this.#groups();
    const matches = groupMembers.filter((m) => groups.groupIds.has(m.principal.id));
    const best = matches.find((m) => m.memberDecisionGrant) ?? matches[0];
    return best === undefined
      ? null
      : {
          mappingKey: mapping.key,
          via: 'GROUP',
          groupId: best.principal.id,
          memberDecisionGrant: best.memberDecisionGrant,
        };
  }

  #deny(reason: AuthzReason): AuthzDecision {
    return this.#finish(false, [reason], 'FORBIDDEN');
  }

  #finish(
    allowed: boolean,
    reasons: AuthzReason[],
    code?: 'FORBIDDEN' | 'SOD_VIOLATION',
  ): AuthzDecision {
    const { principal, permission, resource, controlled, policy, groups, now } = this.#in;
    return assembleDecision({
      allowed,
      reasons,
      ...(code === undefined ? {} : { code }),
      principal,
      permission,
      resource,
      controlled,
      policyVersionId: policy?.versionId ?? NO_POLICY_VERSION,
      grantPath: this.#path,
      sod: this.#sod,
      facts: this.#facts,
      ...(this.#groupsUsed && groups !== undefined ? { groupsSyncedAt: groups.syncedAt } : {}),
      ...(this.#onBehalfOf === undefined ? {} : { onBehalfOfAccountId: this.#onBehalfOf }),
      now,
    });
  }
}
