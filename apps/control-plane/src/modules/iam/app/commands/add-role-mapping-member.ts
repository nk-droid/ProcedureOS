import {
  AddRoleMappingMemberPayload,
  AddRoleMappingMemberResult,
  ROLE_MAPPING_MEMBER_ADDED_AUDIT_ACTION,
  ROLE_MEMBER_AGGREGATE,
  RoleMappingMemberAddedAuditPayload,
  evaluatedPrincipalOf,
} from '@procedureos/contracts';
import type {
  AddRoleMappingMemberResult as Result,
  RoleMappingMemberAddedAuditPayload as AddedAudit,
} from '@procedureos/contracts';
import {
  DomainRejection,
  KernelInvariantError,
  defineCommand,
  fieldError,
} from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerResult } from '@procedureos/kernel';
import { lockTenantPolicy } from '../../infra/policy-repository.js';
import {
  findActiveMappingMember,
  insertMappingMember,
  readRoleMappingByKey,
} from '../../infra/role-mapping-repository.js';
import type { IdentityDirectory } from '../identity-directory.js';
import {
  actingAccountId,
  checkGrantee,
  emitMembershipChanged,
  granteeMembers,
  memberValidity,
  recordPolicyChange,
  registerAuditPayloadOnce,
  selfGrantFlagged,
  stillApplies,
  supersede,
} from '../role-assignments.js';
import { archivedMapping, mappingResource } from '../role-mappings.js';

export type AddRoleMappingMemberDeps = {
  /** Validates a user member, adding it from Atlassian on first sight (JIT, S03-DR-022). */
  readonly directory: Pick<IdentityDirectory, 'lookup'>;
  /** The audit writer's payload registry; `iam.roleMapping.memberAdded` is registered once. */
  readonly payloads: AuditPayloadRegistry;
};

/** The reason recorded on a member replaced because its decision grant changed. */
export const DECISION_GRANT_CHANGED_REASON = 'Replaced: the member decision grant changed.';

/**
 * `addRoleMappingMember` (S03 design §4.5, T03-017; ADM-004, IAM-004, S03-DR-037/039): an
 * Atlassian user or group joins a mapping tenant-wide for `[validFrom, validUntil)`. A group may
 * carry the decision grant that lets its members decide for the mapping; a user may not (a direct
 * member decides anyway). `roles.manage` on the mapping, users only; an archived mapping is
 * refused. An identical active member is returned as it is (`created: false`); one with the other
 * decision grant is replaced (`UPDATED`), one that no longer applies superseded. Every addition
 * bumps the policy version (`MAPPING_CHANGED`), emits `RoleAssignmentChanged` and writes an
 * `ADMIN` audit row flagging R1 self-grants of controlled mappings (S03-DR-059).
 */
export function addRoleMappingMemberCommand(deps: AddRoleMappingMemberDeps) {
  registerAuditPayloadOnce(
    deps.payloads,
    ROLE_MAPPING_MEMBER_ADDED_AUDIT_ACTION,
    RoleMappingMemberAddedAuditPayload,
  );
  return defineCommand({
    name: 'addRoleMappingMember',
    payload: AddRoleMappingMemberPayload,
    result: AddRoleMappingMemberResult,
    permission: 'roles.manage',
    // `principal` is the member, not a claim about the caller (S02-DR-008).
    identityFieldAllowList: ['principal'],
    auditPayload: AddRoleMappingMemberPayload,

    async resource(tx, { mappingKey, principal }, ctx) {
      const mapping = await readRoleMappingByKey(tx, ctx.tenantId, mappingKey);
      if (mapping === null) return null;
      return mappingResource(mapping, ctx.receivedAt, {
        type: principal.type,
        id: principal.id,
        memberAccountIds: await granteeMembers(tx, ctx, principal),
      });
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      actingAccountId(ctx.trusted);
      const tenantId = ctx.trusted.tenantId;
      const { principal } = payload;
      const memberDecisionGrant = payload.memberDecisionGrant ?? false;
      if (memberDecisionGrant && principal.type !== 'GROUP') {
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [fieldError(['payload', 'memberDecisionGrant'], 'CUSTOM:GROUPS_ONLY')],
          reason: 'DECISION_GRANT_FOR_USER',
        });
      }
      const { validFrom, validUntil } = memberValidity(payload, ctx.now);
      // Before any lock: the lookup may reach Atlassian.
      await checkGrantee(deps.directory, ctx, principal);

      const pointer = await lockTenantPolicy(ctx.tx, tenantId);
      const mapping = await readRoleMappingByKey(ctx.tx, tenantId, payload.mappingKey);
      if (mapping === null) {
        throw new DomainRejection('NOT_FOUND', { reason: 'ROLE_MAPPING_NOT_FOUND' });
      }
      if (mapping.status !== 'ACTIVE') throw archivedMapping('mappingKey');
      const target = {
        mappingId: mapping.id,
        principalType: principal.type,
        principalId: principal.id,
      };

      let change: 'GRANTED' | 'UPDATED' = 'GRANTED';
      const existing = await findActiveMappingMember(ctx.tx, tenantId, target);
      if (existing !== null) {
        if (stillApplies(existing, ctx.now)) {
          if (existing.memberDecisionGrant === memberDecisionGrant) {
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
          change = 'UPDATED';
          await supersede(ctx, existing, DECISION_GRANT_CHANGED_REASON);
        } else {
          await supersede(ctx, existing);
        }
      }

      const roleMemberId = ctx.ids.nextAt('rmb', ctx.now);
      const inserted = await insertMappingMember(ctx.tx, tenantId, {
        ...target,
        id: roleMemberId,
        memberDecisionGrant,
        validFrom,
        validUntil,
        grantedBy: evaluatedPrincipalOf(ctx.trusted.principal),
        now: ctx.now,
      });
      if (!inserted) {
        throw new KernelInvariantError(
          'iam.mapping_member_conflict',
          'an identical active mapping member appeared under the tenant policy lock',
        );
      }
      const version = await recordPolicyChange(ctx, {
        command: 'addRoleMappingMember',
        cause: 'MAPPING_CHANGED',
      });
      emitMembershipChanged(
        ctx,
        {
          targetKind: 'ROLE_MAPPING',
          targetKey: mapping.key,
          roleMemberId,
          revision: 1,
          principal,
          change,
        },
        version,
      );
      const audit: AddedAudit = {
        roleMemberId,
        mappingKey: mapping.key,
        principal,
        memberDecisionGrant,
        validFrom,
        validUntil,
        policyVersionId: version.policyVersionId,
        selfGrantOfControlledMapping: selfGrantFlagged(ctx.authz),
      };
      ctx.audit({
        kind: 'ADMIN',
        action: ROLE_MAPPING_MEMBER_ADDED_AUDIT_ACTION,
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
