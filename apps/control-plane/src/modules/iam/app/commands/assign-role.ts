import {
  AssignRolePayload,
  AssignRoleResult,
  ROLE_ASSIGNED_AUDIT_ACTION,
  ROLE_MEMBER_AGGREGATE,
  RoleAssignedAuditPayload,
} from '@procedureos/contracts';
import type {
  AssignRoleResult as Result,
  AuthzDecision,
  FieldError,
  Instant,
  RoleAssignedAuditPayload as AssignedAudit,
  RolePrincipal,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import {
  DomainRejection,
  KernelInvariantError,
  defineCommand,
  fieldError,
} from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerContext, HandlerResult } from '@procedureos/kernel';
import { lockTenantPolicy } from '../../infra/policy-repository.js';
import { findActiveAssignment, readRoleByKey } from '../../infra/role-assignment-repository.js';
import { cachedDirectoryEntry } from '../identity-directory.js';
import type { IdentityDirectory } from '../identity-directory.js';
import {
  actingAccountId,
  insertLockedAssignment,
  isEffective,
  recordAssignmentChange,
  registerAuditPayloadOnce,
  roleFacts,
  supersede,
} from '../role-assignments.js';

export type AssignRoleDeps = {
  /** Validates a user grantee, adding it from Atlassian on first sight (JIT, S03-DR-022). */
  readonly directory: Pick<IdentityDirectory, 'lookup'>;
  /** The audit writer's payload registry; `iam.role.assigned` is registered with it once. */
  readonly payloads: AuditPayloadRegistry;
};

const invalid = (fieldErrors: readonly FieldError[], reason: string) =>
  new DomainRejection('VALIDATION_FAILED', { fieldErrors, reason });

/** `[validFrom, validUntil)` must end after `now` and after it starts (S03-DR-033). */
function validity(
  payload: AssignRolePayload,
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
 * (and added) as the app. A group is addressed by its stable ID and may have no members yet: the
 * admin overview shows that gap (S03-DR-071).
 */
async function checkGrantee(
  deps: AssignRoleDeps,
  ctx: HandlerContext,
  principal: RolePrincipal,
): Promise<void> {
  if (principal.type === 'GROUP') return;
  const path = ['payload', 'principal', 'id'];
  let entry;
  try {
    entry = await deps.directory.lookup(ctx.tx, ctx.trusted, principal.id);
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
async function granteeMembers(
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
const selfGrantFlagged = (decision: AuthzDecision | null): boolean =>
  decision?.trace?.sod.some(
    (outcome) => outcome.rule === 'ADMIN_SELF_GRANT_CONTROLLED' && outcome.result === 'VIOLATION',
  ) === true;

/**
 * `assignRole` (S03 design §4.5, T03-013): grants a role to an Atlassian user or group, tenant-wide
 * or for one procedure, for `[validFrom, validUntil)`. `roles.manage` on the role, users only.
 * An identical active assignment is returned as it is (`created: false`); one that no longer
 * applies is superseded. Every grant bumps the policy version, emits `RoleAssignmentChanged` and
 * writes an `ADMIN` audit row flagging R1 self-grants of controlled roles (S03-DR-059).
 */
export function assignRoleCommand(deps: AssignRoleDeps) {
  registerAuditPayloadOnce(deps.payloads, ROLE_ASSIGNED_AUDIT_ACTION, RoleAssignedAuditPayload);
  return defineCommand({
    name: 'assignRole',
    payload: AssignRolePayload,
    result: AssignRoleResult,
    permission: 'roles.manage',
    // `principal` is the grantee, not a claim about the caller (S02-DR-008).
    identityFieldAllowList: ['principal'],
    auditPayload: AssignRolePayload,

    async resource(tx, { roleKey, principal }, ctx) {
      const role = await readRoleByKey(tx, ctx.tenantId, roleKey);
      if (role === null) return null;
      return {
        ref: { kind: 'ROLE', id: role.id },
        facts: roleFacts(role, ctx.receivedAt, {
          type: principal.type,
          id: principal.id,
          memberAccountIds: await granteeMembers(tx, ctx, principal),
        }),
      };
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      actingAccountId(ctx.trusted);
      const { validFrom, validUntil } = validity(payload, ctx.now);
      const scope = payload.scope ?? { kind: 'TENANT' as const };
      // Before any lock: the lookup may reach Atlassian.
      await checkGrantee(deps, ctx, payload.principal);

      const pointer = await lockTenantPolicy(ctx.tx, ctx.trusted.tenantId);
      const role = await readRoleByKey(ctx.tx, ctx.trusted.tenantId, payload.roleKey);
      if (role === null) throw new DomainRejection('NOT_FOUND', { reason: 'ROLE_NOT_FOUND' });
      if (role.status !== 'ACTIVE') {
        throw invalid([fieldError(['payload', 'roleKey'], 'CUSTOM:ROLE_ARCHIVED')], 'ARCHIVED');
      }
      const target = {
        roleId: role.id,
        principalType: payload.principal.type,
        principalId: payload.principal.id,
        scopeKind: scope.kind,
        scopeId: scope.kind === 'TENANT' ? null : scope.id,
      };

      const existing = await findActiveAssignment(ctx.tx, ctx.trusted.tenantId, target);
      if (existing !== null) {
        const stillApplies =
          isEffective(existing, ctx.now) || existing.validFrom.getTime() > Date.parse(ctx.now);
        if (stillApplies) {
          if (pointer.versionId === null) {
            throw new KernelInvariantError('iam.policy_unversioned', 'the tenant has no policy');
          }
          return {
            result: {
              roleMemberId: existing.id as Result['roleMemberId'],
              policyVersionId: pointer.versionId,
              created: false,
            },
            revisions: {},
          };
        }
        await supersede(ctx, existing);
      }

      const roleMemberId = ctx.ids.nextAt('rmb', ctx.now);
      await insertLockedAssignment(ctx, { ...target, id: roleMemberId, validFrom, validUntil });
      const version = await recordAssignmentChange(ctx, {
        command: 'assignRole',
        roleKey: role.key,
        roleMemberId,
        revision: 1,
        principal: payload.principal,
        change: 'GRANTED',
      });
      const audit: AssignedAudit = {
        roleMemberId,
        roleKey: role.key,
        principal: payload.principal,
        scope,
        validFrom,
        validUntil,
        policyVersionId: version.policyVersionId,
        selfGrantOfControlledRole: selfGrantFlagged(ctx.authz),
      };
      ctx.audit({
        kind: 'ADMIN',
        action: ROLE_ASSIGNED_AUDIT_ACTION,
        aggregate: { type: ROLE_MEMBER_AGGREGATE, id: roleMemberId, revision: 1 },
        payload: audit,
      });
      return {
        result: { roleMemberId, policyVersionId: version.policyVersionId, created: true },
        revisions: { [`${ROLE_MEMBER_AGGREGATE}:${roleMemberId}`]: 1 },
      };
    },
  });
}
