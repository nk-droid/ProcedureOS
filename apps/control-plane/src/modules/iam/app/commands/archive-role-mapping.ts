import {
  ArchiveRoleMappingPayload,
  ROLE_MAPPING_AGGREGATE,
  ROLE_MAPPING_ARCHIVED_AUDIT_ACTION,
  RoleMappingArchivedAuditPayload,
  RoleMappingChangeResult,
} from '@procedureos/contracts';
import type {
  RoleMappingArchivedAuditPayload as ArchivedAudit,
  RoleMappingChangeResult as Result,
} from '@procedureos/contracts';
import { DomainRejection, defineCommand } from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerResult } from '@procedureos/kernel';
import { lockTenantPolicy } from '../../infra/policy-repository.js';
import { readRoleMappingByKey, writeRoleMapping } from '../../infra/role-mapping-repository.js';
import {
  actingAccountId,
  recordPolicyChange,
  registerAuditPayloadOnce,
} from '../role-assignments.js';
import { lockedMappingRevision, mappingResource } from '../role-mappings.js';

export type ArchiveRoleMappingDeps = {
  /** The audit writer's payload registry; `iam.roleMapping.archived` is registered with it once. */
  readonly payloads: AuditPayloadRegistry;
};

/**
 * `archiveRoleMapping` (S03 design §4.5, T03-017; S03-DR-040): retires a mapping. From the next
 * policy version on it resolves `UNMAPPED`, so approvals and tasks bound to it fail closed and the
 * admin overview reports them; its members are kept as they are. `roles.manage` on the mapping,
 * users only; `expected` names it. Archiving an archived mapping is `PRECONDITION_FAILED`. The key
 * stays taken. Bumps the policy version (`MAPPING_CHANGED`) and writes an `ADMIN` audit row.
 */
export function archiveRoleMappingCommand(deps: ArchiveRoleMappingDeps) {
  registerAuditPayloadOnce(
    deps.payloads,
    ROLE_MAPPING_ARCHIVED_AUDIT_ACTION,
    RoleMappingArchivedAuditPayload,
  );
  return defineCommand({
    name: 'archiveRoleMapping',
    payload: ArchiveRoleMappingPayload,
    result: RoleMappingChangeResult,
    permission: 'roles.manage',
    requireExpected: true,
    auditPayload: ArchiveRoleMappingPayload,

    async resource(tx, { key }, ctx) {
      const mapping = await readRoleMappingByKey(tx, ctx.tenantId, key);
      return mapping === null ? null : mappingResource(mapping, ctx.receivedAt);
    },

    async handler(ctx, { key }): Promise<HandlerResult<Result>> {
      actingAccountId(ctx.trusted);
      const tenantId = ctx.trusted.tenantId;
      await lockTenantPolicy(ctx.tx, tenantId);
      const mapping = await readRoleMappingByKey(ctx.tx, tenantId, key);
      if (mapping === null) {
        throw new DomainRejection('NOT_FOUND', { reason: 'ROLE_MAPPING_NOT_FOUND' });
      }
      const revision = lockedMappingRevision(ctx, mapping.id);
      if (mapping.status !== 'ACTIVE') {
        throw new DomainRejection('PRECONDITION_FAILED', { reason: 'ALREADY_ARCHIVED' });
      }

      const written = await writeRoleMapping(ctx.tx, tenantId, mapping.id, {
        revision,
        values: {
          name: mapping.name,
          description: mapping.description,
          purpose: mapping.purpose,
          requiredPermissions: mapping.requiredPermissions,
          status: 'ARCHIVED',
        },
        now: ctx.now,
      });
      if (!written) {
        throw new DomainRejection('CONFLICT_STALE_REVISION', { reason: 'ROLE_MAPPING_CHANGED' });
      }
      const version = await recordPolicyChange(ctx, {
        command: 'archiveRoleMapping',
        cause: 'MAPPING_CHANGED',
      });
      const roleMappingId = mapping.id as Result['roleMappingId'];
      const audit: ArchivedAudit = {
        roleMappingId,
        key: mapping.key,
        policyVersionId: version.policyVersionId,
      };
      ctx.audit({
        kind: 'ADMIN',
        action: ROLE_MAPPING_ARCHIVED_AUDIT_ACTION,
        aggregate: { type: ROLE_MAPPING_AGGREGATE, id: mapping.id, revision: revision + 1 },
        payload: audit,
      });
      return {
        result: { roleMappingId, policyVersionId: version.policyVersionId },
        revisions: { [`${ROLE_MAPPING_AGGREGATE}:${mapping.id}`]: revision + 1 },
      };
    },
  });
}
