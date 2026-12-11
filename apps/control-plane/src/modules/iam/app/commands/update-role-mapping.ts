import {
  DEFAULT_REQUIRED_PERMISSIONS,
  ROLE_MAPPING_AGGREGATE,
  ROLE_MAPPING_UPDATED_AUDIT_ACTION,
  RoleMappingChangeResult,
  RoleMappingUpdatedAuditPayload,
  UpdateRoleMappingPayload,
} from '@procedureos/contracts';
import type {
  PermissionKey,
  RoleMappingChangeResult as Result,
  RoleMappingUpdatedAuditPayload as UpdatedAudit,
} from '@procedureos/contracts';
import {
  DomainRejection,
  KernelInvariantError,
  defineCommand,
  fieldError,
} from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerResult } from '@procedureos/kernel';
import { lockTenantPolicy } from '../../infra/policy-repository.js';
import { readRoleMappingByKey, writeRoleMapping } from '../../infra/role-mapping-repository.js';
import type { StoredRoleMapping } from '../../infra/role-mapping-repository.js';
import {
  actingAccountId,
  recordPolicyChange,
  registerAuditPayloadOnce,
} from '../role-assignments.js';
import {
  archivedMapping,
  lockedMappingRevision,
  mappingResource,
  normalizedPermissions,
} from '../role-mappings.js';

export type UpdateRoleMappingDeps = {
  /** The audit writer's payload registry; `iam.roleMapping.updated` is registered with it once. */
  readonly payloads: AuditPayloadRegistry;
};

type Field = UpdatedAudit['changedFields'][number];

const sameKeys = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((key, i) => key === b[i]);

/**
 * The mapping after the update: omitted fields keep their value, except that a new purpose
 * without required permissions takes that purpose's defaults (S03-DR-037).
 */
function updated(mapping: StoredRoleMapping, payload: UpdateRoleMappingPayload) {
  const purpose = payload.purpose ?? mapping.purpose;
  const requiredPermissions =
    payload.requiredPermissions !== undefined
      ? normalizedPermissions(payload.requiredPermissions)
      : purpose !== mapping.purpose
        ? normalizedPermissions(DEFAULT_REQUIRED_PERMISSIONS[purpose])
        : (mapping.requiredPermissions as readonly PermissionKey[]);
  const next = {
    name: payload.name ?? mapping.name,
    description: payload.description ?? mapping.description,
    purpose,
    requiredPermissions,
  };
  const changed: Field[] = [];
  if (next.name !== mapping.name) changed.push('name');
  if (next.description !== mapping.description) changed.push('description');
  if (next.purpose !== mapping.purpose) changed.push('purpose');
  if (!sameKeys(next.requiredPermissions, mapping.requiredPermissions)) {
    changed.push('requiredPermissions');
  }
  return { next, changed };
}

/**
 * `updateRoleMapping` (S03 design §4.5, T03-017): renames a mapping or changes its description,
 * purpose or required permissions; the key never changes. `roles.manage` on the mapping, users
 * only; `expected` names it. An archived mapping is refused. A change the policy records (purpose,
 * required permissions) bumps the policy version (`MAPPING_CHANGED`); a rename leaves it as it is,
 * since snapshots hold no names. An update that changes nothing writes nothing.
 */
export function updateRoleMappingCommand(deps: UpdateRoleMappingDeps) {
  registerAuditPayloadOnce(
    deps.payloads,
    ROLE_MAPPING_UPDATED_AUDIT_ACTION,
    RoleMappingUpdatedAuditPayload,
  );
  return defineCommand({
    name: 'updateRoleMapping',
    payload: UpdateRoleMappingPayload,
    result: RoleMappingChangeResult,
    permission: 'roles.manage',
    requireExpected: true,
    auditPayload: UpdateRoleMappingPayload,

    async resource(tx, { key }, ctx) {
      const mapping = await readRoleMappingByKey(tx, ctx.tenantId, key);
      return mapping === null ? null : mappingResource(mapping, ctx.receivedAt);
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      actingAccountId(ctx.trusted);
      const tenantId = ctx.trusted.tenantId;
      if (
        payload.name === undefined &&
        payload.description === undefined &&
        payload.purpose === undefined &&
        payload.requiredPermissions === undefined
      ) {
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [fieldError(['payload'], 'CUSTOM:NOTHING_TO_UPDATE')],
          reason: 'NOTHING_TO_UPDATE',
        });
      }
      const pointer = await lockTenantPolicy(ctx.tx, tenantId);
      const mapping = await readRoleMappingByKey(ctx.tx, tenantId, payload.key);
      if (mapping === null) {
        throw new DomainRejection('NOT_FOUND', { reason: 'ROLE_MAPPING_NOT_FOUND' });
      }
      const revision = lockedMappingRevision(ctx, mapping.id);
      if (mapping.status !== 'ACTIVE') throw archivedMapping('key');

      const { next, changed } = updated(mapping, payload);
      const roleMappingId = mapping.id as Result['roleMappingId'];
      if (changed.length === 0) {
        if (pointer.versionId === null) {
          throw new KernelInvariantError('iam.policy_unversioned', 'the tenant has no policy');
        }
        return { result: { roleMappingId, policyVersionId: pointer.versionId }, revisions: {} };
      }

      const written = await writeRoleMapping(ctx.tx, tenantId, mapping.id, {
        revision,
        values: { ...next, status: 'ACTIVE' },
        now: ctx.now,
      });
      if (!written) {
        throw new DomainRejection('CONFLICT_STALE_REVISION', { reason: 'ROLE_MAPPING_CHANGED' });
      }
      const version = await recordPolicyChange(ctx, {
        command: 'updateRoleMapping',
        cause: 'MAPPING_CHANGED',
      });
      const audit: UpdatedAudit = {
        roleMappingId,
        key: mapping.key,
        changedFields: changed,
        name: next.name,
        purpose: next.purpose,
        requiredPermissions: [...next.requiredPermissions],
        policyVersionId: version.policyVersionId,
      };
      ctx.audit({
        kind: 'ADMIN',
        action: ROLE_MAPPING_UPDATED_AUDIT_ACTION,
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
