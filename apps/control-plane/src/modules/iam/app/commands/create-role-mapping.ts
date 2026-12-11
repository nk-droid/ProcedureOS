import {
  CreateRoleMappingPayload,
  ROLE_MAPPING_AGGREGATE,
  ROLE_MAPPING_CREATED_AUDIT_ACTION,
  RoleMappingChangeResult,
  RoleMappingCreatedAuditPayload,
  evaluatedPrincipalOf,
} from '@procedureos/contracts';
import type {
  RoleMappingChangeResult as Result,
  RoleMappingCreatedAuditPayload as CreatedAudit,
} from '@procedureos/contracts';
import {
  DomainRejection,
  KernelInvariantError,
  defineCommand,
  fieldError,
} from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerResult } from '@procedureos/kernel';
import { lockTenantPolicy } from '../../infra/policy-repository.js';
import { insertRoleMapping, readRoleMappingByKey } from '../../infra/role-mapping-repository.js';
import {
  actingAccountId,
  recordPolicyChange,
  registerAuditPayloadOnce,
} from '../role-assignments.js';
import { requiredPermissionsFor } from '../role-mappings.js';

export type CreateRoleMappingDeps = {
  /** The audit writer's payload registry; `iam.roleMapping.created` is registered with it once. */
  readonly payloads: AuditPayloadRegistry;
};

/**
 * `createRoleMapping` (S03 design §4.5, T03-017; ADM-004, S03-DR-037): a named set of Atlassian
 * users and groups that PDL binds as `role-mapping:<key>`. `roles.manage` on the tenant, users
 * only. A key the tenant has, active or archived, is refused: an archived key is never given to a
 * new mapping, so procedures still naming it stay `UNMAPPED` (S03-DR-040). The new mapping bumps
 * the policy version (`MAPPING_CHANGED`) and writes an `ADMIN` audit row; members are added by
 * `addRoleMappingMember`.
 */
export function createRoleMappingCommand(deps: CreateRoleMappingDeps) {
  registerAuditPayloadOnce(
    deps.payloads,
    ROLE_MAPPING_CREATED_AUDIT_ACTION,
    RoleMappingCreatedAuditPayload,
  );
  return defineCommand({
    name: 'createRoleMapping',
    payload: CreateRoleMappingPayload,
    result: RoleMappingChangeResult,
    permission: 'roles.manage',
    auditPayload: CreateRoleMappingPayload,

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      actingAccountId(ctx.trusted);
      const tenantId = ctx.trusted.tenantId;
      const requiredPermissions = requiredPermissionsFor(
        payload.purpose,
        payload.requiredPermissions,
      );
      await lockTenantPolicy(ctx.tx, tenantId);
      const existing = await readRoleMappingByKey(ctx.tx, tenantId, payload.key);
      if (existing !== null) {
        const taken = existing.status === 'ACTIVE' ? 'KEY_TAKEN' : 'KEY_ARCHIVED';
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [fieldError(['payload', 'key'], `CUSTOM:${taken}`)],
          reason: taken,
        });
      }

      const roleMappingId = ctx.ids.nextAt('rmp', ctx.now);
      const inserted = await insertRoleMapping(ctx.tx, tenantId, {
        id: roleMappingId,
        key: payload.key,
        name: payload.name,
        description: payload.description ?? '',
        purpose: payload.purpose,
        requiredPermissions,
        createdBy: evaluatedPrincipalOf(ctx.trusted.principal),
        now: ctx.now,
      });
      if (!inserted) {
        throw new KernelInvariantError(
          'iam.role_mapping_conflict',
          'a role mapping key appeared under the tenant policy lock',
        );
      }
      const version = await recordPolicyChange(ctx, {
        command: 'createRoleMapping',
        cause: 'MAPPING_CHANGED',
      });
      const audit: CreatedAudit = {
        roleMappingId,
        key: payload.key,
        name: payload.name,
        purpose: payload.purpose,
        requiredPermissions,
        policyVersionId: version.policyVersionId,
      };
      ctx.audit({
        kind: 'ADMIN',
        action: ROLE_MAPPING_CREATED_AUDIT_ACTION,
        aggregate: { type: ROLE_MAPPING_AGGREGATE, id: roleMappingId, revision: 1 },
        payload: audit,
      });
      return {
        result: { roleMappingId, policyVersionId: version.policyVersionId },
        revisions: { [`${ROLE_MAPPING_AGGREGATE}:${roleMappingId}`]: 1 },
      };
    },
  });
}
