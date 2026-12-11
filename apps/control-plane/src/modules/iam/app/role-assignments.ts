import {
  CONTROLLED_PERMISSIONS,
  ROLE_MEMBER_AGGREGATE,
  RoleAssignmentChanged,
  evaluatedPrincipalOf,
  formatInstant,
} from '@procedureos/contracts';
import type {
  AssignmentScope,
  AuthzDecision,
  AuthzFacts,
  FieldError,
  Instant,
  PermissionKey,
  PolicyChangeCause,
  PrefixedId,
  RolePrincipal,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import {
  DomainRejection,
  KernelInvariantError,
  fieldError,
  tableAggregateLock,
} from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerContext } from '@procedureos/kernel';
import {
  effectiveAdminAssignments,
  insertAssignment,
  readRoles,
  revokeAssignment,
} from '../infra/role-assignment-repository.js';
import type {
  AssignmentTarget,
  StoredAssignment,
  StoredRole,
} from '../infra/role-assignment-repository.js';
import { cachedDirectoryEntry } from './identity-directory.js';
import type { IdentityDirectory } from './identity-directory.js';
import { bumpPolicyVersion } from './policy-versioning.js';
import type { PolicyVersionRef, PolicyVersioningDeps } from './policy-versioning.js';

/*
 * What the role-assignment and role-mapping commands share (T03-013, T03-016, T03-017): which
 * roles administer the tenant, who administers it now, how a grantee and a validity are checked,
 * and how a change is recorded (policy version, event).
 */

/** `revokeRoleAssignment` names the assignment in `expected` (S02-DR-020). */
export const ROLE_MEMBER_LOCK = tableAggregateLock({
  aggregate: ROLE_MEMBER_AGGREGATE,
  table: 'public.role_members',
});

/** The permission whose user holders are administrators (S03-DR-029). */
const ADMIN_PERMISSION: PermissionKey = 'tenant.admin';

const controlled: ReadonlySet<string> = new Set(CONTROLLED_PERMISSIONS);

export const grantsPermission = (role: StoredRole, key: PermissionKey): boolean =>
  role.status === 'ACTIVE' && role.permissions.some((grant) => grant.key === key);

/** The role carries a CONTROLLED permission (S03-DR-034, S03-DR-059). */
export const grantsControlled = (role: StoredRole): boolean =>
  role.permissions.some((grant) => controlled.has(grant.key));

/** `ROLE` facts of a role, with the grantee of an assignment being made. */
export function roleFacts(
  role: StoredRole,
  loadedAt: Instant,
  grantee?: NonNullable<Extract<AuthzFacts, { kind: 'ROLE' }>['grantee']>,
): AuthzFacts {
  return {
    kind: 'ROLE',
    roleId: role.id,
    roleKey: role.key,
    grantsControlled: grantsControlled(role),
    ...(grantee === undefined ? {} : { grantee }),
    loadedAt,
    loadedBy: 'iam',
  };
}

/** IDs of the active roles granting `tenant.admin`: `ORG_ADMIN` in R1. */
export async function administratorRoleIds(tx: Tx, tenantId: TenantId): Promise<string[]> {
  const roles = await readRoles(tx, tenantId, { includeArchived: false });
  return roles.filter((role) => grantsPermission(role, ADMIN_PERMISSION)).map((role) => role.id);
}

/**
 * Up to `limit` assignments that make someone an administrator at `now`: `tenant.admin` held by
 * a user (groups never count), tenant-wide, within its validity, whose directory entry is not
 * inactive (S03-DR-028/029).
 */
export async function effectiveAdministrators(
  tx: Tx,
  tenantId: TenantId,
  now: Instant,
  limit: number,
): Promise<{ readonly id: string; readonly accountId: string }[]> {
  const roleIds = await administratorRoleIds(tx, tenantId);
  return effectiveAdminAssignments(tx, tenantId, { roleIds, now, limit });
}

/** The handler's events as the policy versioning's outbox: S13 writes them in the transaction. */
function handlerOutbox(ctx: HandlerContext): PolicyVersioningDeps['outbox'] {
  return {
    enqueue: (_tx, event) => {
      const { tenantId, ...rest } = event;
      if (tenantId !== undefined && tenantId !== ctx.trusted.tenantId) {
        throw new KernelInvariantError(
          'iam.cross_tenant_event',
          'a policy event names another tenant',
        );
      }
      ctx.emit(rest);
      return Promise.resolve();
    },
  };
}

/** A `role_members` row as the validity checks read it: a role assignment or a mapping member. */
type MemberValidity = {
  readonly status: 'ACTIVE' | 'REVOKED';
  readonly validFrom: Date;
  readonly validUntil: Date | null;
};

/** `ACTIVE` and within its validity at `now`. */
export const isEffective = (member: MemberValidity, now: Instant): boolean =>
  member.status === 'ACTIVE' &&
  member.validFrom.getTime() <= Date.parse(now) &&
  (member.validUntil === null || member.validUntil.getTime() > Date.parse(now));

/** In effect at `now`, or due to start later: what an identical new member would duplicate. */
export const stillApplies = (member: MemberValidity, now: Instant): boolean =>
  isEffective(member, now) || member.validFrom.getTime() > Date.parse(now);

export const principalOf = (assignment: StoredAssignment): RolePrincipal => ({
  type: assignment.principalType,
  id: assignment.principalId,
});

export function scopeOf(assignment: StoredAssignment): AssignmentScope {
  switch (assignment.scopeKind) {
    case 'TENANT':
      return { kind: 'TENANT' };
    case 'PROCEDURE':
      return { kind: 'PROCEDURE', id: assignment.scopeId as PrefixedId<'prc'> };
    case 'ORG_UNIT':
      // R3; no command writes it yet.
      throw new KernelInvariantError('iam.org_unit_scope', 'ORG_UNIT scopes arrive with R3');
  }
}

/**
 * The handler's IAM change as the next policy version (S03 design §5.5): bumped, with
 * `AuthorizationPolicyChanged` and the cache notification, unless the snapshot is unchanged.
 */
export function recordPolicyChange(
  ctx: HandlerContext,
  change: { readonly command: string; readonly cause: PolicyChangeCause },
): Promise<PolicyVersionRef> {
  return bumpPolicyVersion(
    ctx.tx,
    { ids: ctx.ids, outbox: handlerOutbox(ctx) },
    {
      tenantId: ctx.trusted.tenantId,
      cause: change.cause,
      command: change.command,
      correlationId: ctx.trusted.correlationId,
      createdBy: evaluatedPrincipalOf(ctx.trusted.principal),
      now: ctx.now,
    },
  );
}

/** A role or role-mapping membership changed (`RoleAssignmentChanged`, S03 design §4.7). */
export type MembershipChange = {
  readonly targetKind: 'ROLE' | 'ROLE_MAPPING';
  /** The role key, or the role-mapping key. */
  readonly targetKey: string;
  readonly roleMemberId: string;
  /** The member's revision after the change. */
  readonly revision: number;
  readonly principal: RolePrincipal;
  readonly change: 'GRANTED' | 'REVOKED' | 'UPDATED';
};

export function emitMembershipChanged(
  ctx: HandlerContext,
  change: MembershipChange,
  version: PolicyVersionRef,
): void {
  ctx.emit({
    eventType: RoleAssignmentChanged.type,
    schemaVersion: RoleAssignmentChanged.schemaVersion,
    aggregate: { type: ROLE_MEMBER_AGGREGATE, id: change.roleMemberId, revision: change.revision },
    data: {
      targetKind: change.targetKind,
      targetKey: change.targetKey,
      roleMemberId: change.roleMemberId,
      principal: change.principal,
      change: change.change,
      policyVersionId: version.policyVersionId,
    },
  });
}

/** The assignment change as one policy version and one `RoleAssignmentChanged` (S03 §4.7, §5.5). */
export async function recordAssignmentChange(
  ctx: HandlerContext,
  change: {
    readonly command: string;
    readonly roleKey: string;
    readonly roleMemberId: string;
    readonly revision: number;
    readonly principal: RolePrincipal;
    readonly change: 'GRANTED' | 'REVOKED';
  },
): Promise<PolicyVersionRef> {
  const version = await recordPolicyChange(ctx, {
    command: change.command,
    cause: 'MEMBER_CHANGED',
  });
  emitMembershipChanged(
    ctx,
    {
      targetKind: 'ROLE',
      targetKey: change.roleKey,
      roleMemberId: change.roleMemberId,
      revision: change.revision,
      principal: change.principal,
      change: change.change,
    },
    version,
  );
  return version;
}

/** The reason recorded on an assignment a new one of the same role, principal and scope replaces. */
export const SUPERSEDED_REASON = 'Superseded by a new assignment of the same role.';

/**
 * Revokes an `ACTIVE` member a new one replaces under `role_members_active_key` (an assignment
 * that no longer applies, or a mapping member whose decision grant changes); locks it first
 * (S02-DR-021).
 */
export async function supersede(
  ctx: HandlerContext,
  member: { readonly id: string },
  reason: string = SUPERSEDED_REASON,
): Promise<void> {
  const locked = await ctx.lock(ROLE_MEMBER_AGGREGATE, member.id);
  const revoked = await revokeAssignment(ctx.tx, ctx.trusted.tenantId, member.id, {
    revision: locked.revision,
    revokedBy: evaluatedPrincipalOf(ctx.trusted.principal),
    reason,
    now: ctx.now,
  });
  if (!revoked) {
    throw new KernelInvariantError(
      'iam.supersede_failed',
      'a locked assignment could not be revoked',
    );
  }
}

/**
 * Inserts the assignment; the tenant policy row is locked, so an identical active one cannot
 * appear meanwhile and a refused insert is a defect.
 */
export async function insertLockedAssignment(
  ctx: HandlerContext,
  row: AssignmentTarget & {
    readonly id: string;
    readonly validFrom: Instant;
    readonly validUntil: Instant | null;
  },
): Promise<void> {
  const inserted = await insertAssignment(ctx.tx, ctx.trusted.tenantId, {
    ...row,
    displayName: null,
    grantedBy: evaluatedPrincipalOf(ctx.trusted.principal),
    now: ctx.now,
  });
  if (!inserted) {
    throw new KernelInvariantError(
      'iam.assignment_conflict',
      'an identical active assignment appeared under the tenant policy lock',
    );
  }
}

/** `CONFLICT_STALE_REVISION` unless `expected` named the assignment (S02-DR-020). */
export function lockedRevision(ctx: HandlerContext, roleMemberId: string): number {
  const locked = ctx.locked.get(`${ROLE_MEMBER_AGGREGATE}:${roleMemberId}`);
  if (locked === undefined) {
    throw new DomainRejection('CONFLICT_STALE_REVISION', {
      fieldErrors: [fieldError(['expected'], 'STALE')],
      reason: 'ROLE_MEMBER_NOT_EXPECTED',
    });
  }
  return locked.revision;
}

/** The acting user's account ID; the commands here admit `USER` principals only. */
export function actingAccountId(trusted: TrustedContext): string {
  if (trusted.principal.type !== 'USER') {
    throw new KernelInvariantError('iam.not_a_user', 'a USER-only command ran for another type');
  }
  return trusted.principal.accountId;
}

export const instantOf = (value: Date): Instant => formatInstant(value);

/** Registers an `ADMIN` audit payload once per registry, as the bus does for commands. */
export function registerAuditPayloadOnce(
  payloads: AuditPayloadRegistry,
  action: string,
  schema: Parameters<AuditPayloadRegistry['register']>[1],
): void {
  const known = payloads
    .entries()
    .some(([key, registered]) => registered === schema && key.startsWith(`${action}@`));
  if (!known) payloads.register(action, schema);
}

const invalid = (fieldErrors: readonly FieldError[], reason: string) =>
  new DomainRejection('VALIDATION_FAILED', { fieldErrors, reason });

/** `[validFrom, validUntil)` must end after `now` and after it starts (S03-DR-033). */
export function memberValidity(
  payload: { readonly validFrom?: Instant | undefined; readonly validUntil?: Instant | undefined },
  now: Instant,
): { readonly validFrom: Instant; readonly validUntil: Instant | null } {
  const validFrom = payload.validFrom ?? now;
  const validUntil = payload.validUntil ?? null;
  if (validUntil !== null) {
    if (Date.parse(validUntil) <= Date.parse(now)) {
      throw invalid([fieldError(['payload', 'validUntil'], 'CUSTOM:IN_THE_PAST')], 'EXPIRED');
    }
    if (Date.parse(validUntil) <= Date.parse(validFrom)) {
      throw invalid(
        [fieldError(['payload', 'validUntil'], 'CUSTOM:NOT_AFTER_VALID_FROM')],
        'EMPTY_VALIDITY',
      );
    }
  }
  return { validFrom, validUntil };
}

/**
 * A user grantee must be an active Atlassian account; one the directory has not met is looked up
 * (and added) as the app (JIT, S03-DR-022). A group is addressed by its stable ID and may have no
 * members yet: the admin overview shows that gap (S03-DR-071). Call it before any lock: the lookup
 * may reach Atlassian.
 */
export async function checkGrantee(
  directory: Pick<IdentityDirectory, 'lookup'>,
  ctx: HandlerContext,
  principal: RolePrincipal,
): Promise<void> {
  if (principal.type === 'GROUP') return;
  const path = ['payload', 'principal', 'id'];
  let entry;
  try {
    entry = await directory.lookup(ctx.tx, ctx.trusted, principal.id);
  } catch {
    // Atlassian could not say whether the account exists: nothing is granted.
    throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'DIRECTORY_UNAVAILABLE' });
  }
  if (entry === null)
    throw invalid([fieldError(path, 'CUSTOM:UNKNOWN_ACCOUNT')], 'UNKNOWN_ACCOUNT');
  if (entry.standing.accountType !== 'atlassian') {
    throw invalid([fieldError(path, 'CUSTOM:ACCOUNT_NOT_ELIGIBLE')], 'ACCOUNT_NOT_ELIGIBLE');
  }
  if (entry.standing.status !== 'ACTIVE') {
    throw invalid([fieldError(path, 'CUSTOM:ACCOUNT_INACTIVE')], 'ACCOUNT_INACTIVE');
  }
}

/** The caller, when the grantee is them or a group their cached memberships include. */
export async function granteeMembers(
  tx: Tx,
  ctx: TrustedContext,
  principal: RolePrincipal,
): Promise<string[]> {
  if (principal.type !== 'GROUP' || ctx.principal.type !== 'USER') return [];
  const caller = ctx.principal.accountId;
  const entry = await cachedDirectoryEntry(tx, ctx.tenantId, caller);
  return entry?.groups?.groupIds.has(principal.id) === true ? [caller] : [];
}

/** `ADMIN_SELF_GRANT_CONTROLLED` found a violation; recorded only while it is not enforced (R1). */
export const selfGrantFlagged = (decision: AuthzDecision | null): boolean =>
  decision?.trace?.sod.some(
    (outcome) => outcome.rule === 'ADMIN_SELF_GRANT_CONTROLLED' && outcome.result === 'VIOLATION',
  ) === true;
