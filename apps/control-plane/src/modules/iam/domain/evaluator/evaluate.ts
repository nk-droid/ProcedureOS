import {
  canonicalize,
  evaluatedPrincipalOf,
  isPermissionKey,
  sha256Of,
} from '@procedureos/contracts';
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
import {
  activeAt,
  bindingOf,
  constraintSatisfied,
  factsDescribe,
  factsDigest,
  mappingKeyOf,
  scopeMatches,
} from './facts.js';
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
  readonly now: Instant;
};

export type Evaluation =
  | { readonly kind: 'DECIDED'; readonly decision: AuthzDecision }
  /** Group grants or group mapping members could apply: load the groups and evaluate again. */
  | { readonly kind: 'NEEDS_GROUPS' };

/** Decisions of a tenant without a policy version name this placeholder. */
export const NO_POLICY_VERSION = 'apv_none';

class GroupsNeeded extends Error {}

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

class Evaluator {
  readonly #in: EvaluationInput;
  readonly #facts: AuthzFacts | undefined;
  readonly #path: AuthzGrantPathEntry[] = [];
  #sod: readonly SodOutcome[] = [];
  #groupsUsed = false;

  constructor(input: EvaluationInput) {
    this.#in = input;
    this.#facts =
      input.facts ??
      (input.resource.kind === 'TENANT'
        ? { kind: 'TENANT', loadedAt: input.now, loadedBy: 'iam' }
        : undefined);
  }

  decide(): AuthzDecision {
    const { principal, permission, controlled, policy, standing, resource } = this.#in;
    if (!isPermissionKey(permission)) return this.#deny('NO_GRANT');

    let accountId: string;
    switch (principal.type) {
      case 'APP':
        // The kernel admits an app only to commands registered for its reason (S03-DR-044).
        return controlled ? this.#deny('PRINCIPAL_TYPE_NOT_PERMITTED') : this.#finish(true, []);
      case 'SYSTEM_JOB':
        // A continuation must reference the user's ALLOW decision; contexts carry none yet.
        return this.#deny('CONTINUATION_INVALID');
      case 'AGENT_ON_BEHALF_OF_USER':
        if (controlled) return this.#deny('AGENT_CONTROLLED_ACTION');
        accountId = principal.accountId;
        break;
      case 'USER':
        accountId = principal.accountId;
    }

    if (this.#in.tenantStatus !== 'ACTIVE' || policy === null) {
      return this.#deny('TENANT_NOT_ACTIVE');
    }
    if (standing?.status !== 'ACTIVE' || standing.accountType !== 'atlassian') {
      return this.#deny('PRINCIPAL_INACTIVE');
    }
    const facts = this.#facts;
    if (
      facts === undefined ||
      !factsDescribe(resource, facts) ||
      (resource.kind === 'TENANT' && resource.id !== this.#in.tenantId)
    ) {
      return this.#deny('NO_GRANT');
    }

    if (principal.type === 'AGENT_ON_BEHALF_OF_USER') {
      const tenantFacts: AuthzFacts = { kind: 'TENANT', loadedAt: this.#in.now, loadedBy: 'iam' };
      if (!this.#grant(policy, accountId, 'agent.use', tenantFacts).found) {
        return this.#deny('NO_GRANT');
      }
    }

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
    const freshness =
      this.#groupsUsed && groups !== undefined
        ? Math.max(0, Math.floor((Date.parse(now) - Date.parse(groups.syncedAt)) / 1000))
        : undefined;
    return {
      allowed,
      ...(code === undefined ? {} : { code }),
      policyVersionId: policy?.versionId ?? NO_POLICY_VERSION,
      evaluatedPrincipal: evaluatedPrincipalOf(principal),
      reasons,
      trace: {
        permission,
        resource,
        principalType: principal.type,
        controlled,
        grantPath: this.#path,
        sod: this.#sod,
        factsDigest:
          this.#facts === undefined ? sha256Of(canonicalize(null)) : factsDigest(this.#facts),
        evaluatedAt: now,
        ...(freshness === undefined ? {} : { groupFreshnessSeconds: freshness }),
      },
    };
  }
}
