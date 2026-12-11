import {
  CONTROLLED_PERMISSIONS,
  ROLE_MEMBER_AGGREGATE,
  RoleAssignmentChanged,
  evaluatedPrincipalOf,
  formatInstant,
} from '@procedureos/contracts';
import type {
  AssignmentScope,
  AuthzFacts,
  Instant,
  PermissionKey,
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
import { bumpPolicyVersion } from './policy-versioning.js';
import type { PolicyVersionRef, PolicyVersioningDeps } from './policy-versioning.js';

/*
 * What the role-assignment commands share (T03-013, T03-016): which roles administer the tenant,
 * who administers it now, and how an assignment change is recorded (policy version, event).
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

/** `ACTIVE` and within its validity at `now`. */
export const isEffective = (assignment: StoredAssignment, now: Instant): boolean =>
  assignment.status === 'ACTIVE' &&
  assignment.validFrom.getTime() <= Date.parse(now) &&
  (assignment.validUntil === null || assignment.validUntil.getTime() > Date.parse(now));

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
  const version = await bumpPolicyVersion(
    ctx.tx,
    { ids: ctx.ids, outbox: handlerOutbox(ctx) },
    {
      tenantId: ctx.trusted.tenantId,
      cause: 'MEMBER_CHANGED',
      command: change.command,
      correlationId: ctx.trusted.correlationId,
      createdBy: evaluatedPrincipalOf(ctx.trusted.principal),
      now: ctx.now,
    },
  );
  ctx.emit({
    eventType: RoleAssignmentChanged.type,
    schemaVersion: RoleAssignmentChanged.schemaVersion,
    aggregate: { type: ROLE_MEMBER_AGGREGATE, id: change.roleMemberId, revision: change.revision },
    data: {
      targetKind: 'ROLE',
      targetKey: change.roleKey,
      roleMemberId: change.roleMemberId,
      principal: change.principal,
      change: change.change,
      policyVersionId: version.policyVersionId,
    },
  });
  return version;
}

/** The reason recorded on an assignment a new one of the same role, principal and scope replaces. */
export const SUPERSEDED_REASON = 'Superseded by a new assignment of the same role.';

/**
 * Revokes an `ACTIVE` assignment that no longer applies (expired, or not yet valid) so a new one
 * can take its place under `role_members_active_key`; locks it first (S02-DR-021).
 */
export async function supersede(ctx: HandlerContext, assignment: StoredAssignment): Promise<void> {
  const locked = await ctx.lock(ROLE_MEMBER_AGGREGATE, assignment.id);
  const revoked = await revokeAssignment(ctx.tx, ctx.trusted.tenantId, assignment.id, {
    revision: locked.revision,
    revokedBy: evaluatedPrincipalOf(ctx.trusted.principal),
    reason: SUPERSEDED_REASON,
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
