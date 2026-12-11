import {
  ROLE_ASSIGNMENT_REVOKED_AUDIT_ACTION,
  ROLE_MEMBER_AGGREGATE,
  RevokeRoleAssignmentPayload,
  RevokeRoleAssignmentResult,
  RoleAssignmentRevokedAuditPayload,
  evaluatedPrincipalOf,
} from '@procedureos/contracts';
import type {
  RevokeRoleAssignmentResult as Result,
  RoleAssignmentRevokedAuditPayload as RevokedAudit,
} from '@procedureos/contracts';
import { DomainRejection, defineCommand } from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerResult } from '@procedureos/kernel';
import { lockTenantPolicy } from '../../infra/policy-repository.js';
import {
  readAssignment,
  readRoleByKey,
  revokeAssignment,
} from '../../infra/role-assignment-repository.js';
import {
  effectiveAdministrators,
  lockedRevision,
  principalOf,
  recordAssignmentChange,
  registerAuditPayloadOnce,
  roleFacts,
} from '../role-assignments.js';

export type RevokeRoleAssignmentDeps = {
  /** The audit writer's payload registry; `iam.role.revoked` is registered with it once. */
  readonly payloads: AuditPayloadRegistry;
};

/**
 * `revokeRoleAssignment` (S03 design §4.5, T03-013/T03-016): ends a role assignment, naming it in
 * `expected`. `roles.manage` on the role, users only. Revoking the last assignment that makes a
 * user an administrator is `PRECONDITION_FAILED` (`pos.iam.lastAdmin`, S03-DR-029, S03-AC-014):
 * the tenant row lock serializes it with every other IAM change. Every revocation bumps the
 * policy version, emits `RoleAssignmentChanged` and writes an `ADMIN` audit row.
 */
export function revokeRoleAssignmentCommand(deps: RevokeRoleAssignmentDeps) {
  registerAuditPayloadOnce(
    deps.payloads,
    ROLE_ASSIGNMENT_REVOKED_AUDIT_ACTION,
    RoleAssignmentRevokedAuditPayload,
  );
  return defineCommand({
    name: 'revokeRoleAssignment',
    payload: RevokeRoleAssignmentPayload,
    result: RevokeRoleAssignmentResult,
    permission: 'roles.manage',
    requireExpected: true,
    auditPayload: RevokeRoleAssignmentPayload,

    async resource(tx, { roleMemberId }, ctx) {
      const assignment = await readAssignment(tx, ctx.tenantId, roleMemberId);
      if (assignment === null) return null;
      const role = await readRoleByKey(tx, ctx.tenantId, assignment.roleKey);
      if (role === null) return null;
      return { ref: { kind: 'ROLE', id: role.id }, facts: roleFacts(role, ctx.receivedAt) };
    },

    async handler(ctx, { roleMemberId, reason }): Promise<HandlerResult<Result>> {
      const revision = lockedRevision(ctx, roleMemberId);
      const tenantId = ctx.trusted.tenantId;
      await lockTenantPolicy(ctx.tx, tenantId);
      const assignment = await readAssignment(ctx.tx, tenantId, roleMemberId);
      if (assignment === null) {
        throw new DomainRejection('NOT_FOUND', { reason: 'ROLE_MEMBER_NOT_FOUND' });
      }
      if (assignment.status !== 'ACTIVE') {
        throw new DomainRejection('PRECONDITION_FAILED', { reason: 'ALREADY_REVOKED' });
      }

      // Two are enough to tell whether another administrator remains.
      const admins = await effectiveAdministrators(ctx.tx, tenantId, ctx.now, 2);
      if (admins.length === 1 && admins[0]?.id === roleMemberId) {
        throw new DomainRejection('PRECONDITION_FAILED', {
          messageKey: 'pos.iam.lastAdmin',
          reason: 'LAST_ADMIN',
        });
      }

      const revoked = await revokeAssignment(ctx.tx, tenantId, roleMemberId, {
        revision,
        revokedBy: evaluatedPrincipalOf(ctx.trusted.principal),
        reason,
        now: ctx.now,
      });
      if (!revoked) {
        throw new DomainRejection('CONFLICT_STALE_REVISION', { reason: 'ROLE_MEMBER_CHANGED' });
      }
      const principal = principalOf(assignment);
      const version = await recordAssignmentChange(ctx, {
        command: 'revokeRoleAssignment',
        roleKey: assignment.roleKey,
        roleMemberId,
        revision: revision + 1,
        principal,
        change: 'REVOKED',
      });
      const audit: RevokedAudit = {
        roleMemberId,
        roleKey: assignment.roleKey,
        principal,
        reason,
        policyVersionId: version.policyVersionId,
      };
      ctx.audit({
        kind: 'ADMIN',
        action: ROLE_ASSIGNMENT_REVOKED_AUDIT_ACTION,
        aggregate: { type: ROLE_MEMBER_AGGREGATE, id: roleMemberId, revision: revision + 1 },
        payload: audit,
      });
      return {
        result: { policyVersionId: version.policyVersionId },
        revisions: { [`${ROLE_MEMBER_AGGREGATE}:${roleMemberId}`]: revision + 1 },
      };
    },
  });
}
