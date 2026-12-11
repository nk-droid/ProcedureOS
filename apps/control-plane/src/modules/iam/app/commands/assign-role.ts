import {
  AssignRolePayload,
  AssignRoleResult,
  ROLE_ASSIGNED_AUDIT_ACTION,
  ROLE_MEMBER_AGGREGATE,
  RoleAssignedAuditPayload,
} from '@procedureos/contracts';
import type {
  AssignRoleResult as Result,
  RoleAssignedAuditPayload as AssignedAudit,
} from '@procedureos/contracts';
import {
  DomainRejection,
  KernelInvariantError,
  defineCommand,
  fieldError,
} from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerResult } from '@procedureos/kernel';
import { lockTenantPolicy } from '../../infra/policy-repository.js';
import { findActiveAssignment, readRoleByKey } from '../../infra/role-assignment-repository.js';
import type { IdentityDirectory } from '../identity-directory.js';
import {
  actingAccountId,
  checkGrantee,
  granteeMembers,
  insertLockedAssignment,
  memberValidity,
  recordAssignmentChange,
  registerAuditPayloadOnce,
  roleFacts,
  selfGrantFlagged,
  stillApplies,
  supersede,
} from '../role-assignments.js';

export type AssignRoleDeps = {
  /** Validates a user grantee, adding it from Atlassian on first sight (JIT, S03-DR-022). */
  readonly directory: Pick<IdentityDirectory, 'lookup'>;
  /** The audit writer's payload registry; `iam.role.assigned` is registered with it once. */
  readonly payloads: AuditPayloadRegistry;
};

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
      const { validFrom, validUntil } = memberValidity(payload, ctx.now);
      const scope = payload.scope ?? { kind: 'TENANT' as const };
      // Before any lock: the lookup may reach Atlassian.
      await checkGrantee(deps.directory, ctx, payload.principal);

      const pointer = await lockTenantPolicy(ctx.tx, ctx.trusted.tenantId);
      const role = await readRoleByKey(ctx.tx, ctx.trusted.tenantId, payload.roleKey);
      if (role === null) throw new DomainRejection('NOT_FOUND', { reason: 'ROLE_NOT_FOUND' });
      if (role.status !== 'ACTIVE') {
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [fieldError(['payload', 'roleKey'], 'CUSTOM:ROLE_ARCHIVED')],
          reason: 'ARCHIVED',
        });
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
        if (stillApplies(existing, ctx.now)) {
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
