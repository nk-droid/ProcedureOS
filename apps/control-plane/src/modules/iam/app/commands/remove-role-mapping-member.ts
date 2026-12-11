import {
  ROLE_MAPPING_MEMBER_REMOVED_AUDIT_ACTION,
  ROLE_MEMBER_AGGREGATE,
  RemoveRoleMappingMemberPayload,
  RemoveRoleMappingMemberResult,
  RoleMappingMemberRemovedAuditPayload,
  evaluatedPrincipalOf,
} from '@procedureos/contracts';
import type {
  RemoveRoleMappingMemberResult as Result,
  RoleMappingMemberRemovedAuditPayload as RemovedAudit,
  RolePrincipal,
} from '@procedureos/contracts';
import { DomainRejection, defineCommand } from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerResult } from '@procedureos/kernel';
import { lockTenantPolicy } from '../../infra/policy-repository.js';
import { revokeAssignment } from '../../infra/role-assignment-repository.js';
import { readMappingMember, readRoleMappingByKey } from '../../infra/role-mapping-repository.js';
import {
  emitMembershipChanged,
  lockedRevision,
  recordPolicyChange,
  registerAuditPayloadOnce,
} from '../role-assignments.js';
import { mappingResource } from '../role-mappings.js';

export type RemoveRoleMappingMemberDeps = {
  /** The audit writer's payload registry; `iam.roleMapping.memberRemoved` is registered once. */
  readonly payloads: AuditPayloadRegistry;
};

/**
 * `removeRoleMappingMember` (S03 design §4.5, T03-017): ends a mapping membership, naming the
 * member in `expected`; an archived mapping's members may be removed too. `roles.manage` on the
 * mapping, users only. A role assignment's ID is `NOT_FOUND` here (`revokeRoleAssignment` keeps
 * the last-admin guard); a removed member is `PRECONDITION_FAILED`. Every removal bumps the policy
 * version (`MAPPING_CHANGED`), emits `RoleAssignmentChanged` and writes an `ADMIN` audit row.
 */
export function removeRoleMappingMemberCommand(deps: RemoveRoleMappingMemberDeps) {
  registerAuditPayloadOnce(
    deps.payloads,
    ROLE_MAPPING_MEMBER_REMOVED_AUDIT_ACTION,
    RoleMappingMemberRemovedAuditPayload,
  );
  return defineCommand({
    name: 'removeRoleMappingMember',
    payload: RemoveRoleMappingMemberPayload,
    result: RemoveRoleMappingMemberResult,
    permission: 'roles.manage',
    requireExpected: true,
    auditPayload: RemoveRoleMappingMemberPayload,

    async resource(tx, { roleMemberId }, ctx) {
      const member = await readMappingMember(tx, ctx.tenantId, roleMemberId);
      if (member === null) return null;
      const mapping = await readRoleMappingByKey(tx, ctx.tenantId, member.mappingKey);
      return mapping === null ? null : mappingResource(mapping, ctx.receivedAt);
    },

    async handler(ctx, { roleMemberId, reason }): Promise<HandlerResult<Result>> {
      const revision = lockedRevision(ctx, roleMemberId);
      const tenantId = ctx.trusted.tenantId;
      await lockTenantPolicy(ctx.tx, tenantId);
      const member = await readMappingMember(ctx.tx, tenantId, roleMemberId);
      if (member === null) {
        throw new DomainRejection('NOT_FOUND', { reason: 'ROLE_MEMBER_NOT_FOUND' });
      }
      if (member.status !== 'ACTIVE') {
        throw new DomainRejection('PRECONDITION_FAILED', { reason: 'ALREADY_REVOKED' });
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
      const principal: RolePrincipal = { type: member.principalType, id: member.principalId };
      const version = await recordPolicyChange(ctx, {
        command: 'removeRoleMappingMember',
        cause: 'MAPPING_CHANGED',
      });
      emitMembershipChanged(
        ctx,
        {
          targetKind: 'ROLE_MAPPING',
          targetKey: member.mappingKey,
          roleMemberId,
          revision: revision + 1,
          principal,
          change: 'REVOKED',
        },
        version,
      );
      const audit: RemovedAudit = {
        roleMemberId,
        mappingKey: member.mappingKey,
        principal,
        reason,
        policyVersionId: version.policyVersionId,
      };
      ctx.audit({
        kind: 'ADMIN',
        action: ROLE_MAPPING_MEMBER_REMOVED_AUDIT_ACTION,
        aggregate: { type: ROLE_MEMBER_AGGREGATE, id: roleMemberId, revision: revision + 1 },
        payload: audit,
      });
      return {
        result: { roleMemberId, policyVersionId: version.policyVersionId },
        revisions: { [`${ROLE_MEMBER_AGGREGATE}:${roleMemberId}`]: revision + 1 },
      };
    },
  });
}
