import type { Instant, PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import type { HandlerContext } from '@procedureos/kernel';
import { lockTenantPolicy, readPolicyPointer } from '../infra/policy-repository.js';
import { findActiveAssignment, readRoleByKey } from '../infra/role-assignment-repository.js';
import {
  actingAccountId,
  effectiveAdministrators,
  insertLockedAssignment,
  recordAssignmentChange,
  supersede,
} from './role-assignments.js';

/*
 * Bootstrap administration (S03-DR-028, T03-016): the IAM half of `claimTenantAdministration`.
 * The tenancy command verifies the caller; this module decides whether the tenant still lacks an
 * administrator and grants `ORG_ADMIN`, both under the tenant policy lock.
 */

/** The template role a claim grants. */
export const ADMINISTRATOR_ROLE_KEY = 'ORG_ADMIN';

/** `OPEN` while the tenant is active and nobody administers it. */
export type AdministrationWindow = 'OPEN' | 'ADMINISTERED' | 'TENANT_NOT_ACTIVE';

/**
 * Whether a claim could succeed now, unlocked: a pre-check before the caller is verified with
 * Atlassian. {@link claimAdministration} decides again under the lock.
 */
export async function administrationWindow(
  tx: Tx,
  tenantId: TenantId,
  now: Instant,
): Promise<AdministrationWindow> {
  const pointer = await readPolicyPointer(tx, tenantId, 'NONE');
  if (pointer.status !== 'ACTIVE') return 'TENANT_NOT_ACTIVE';
  const admins = await effectiveAdministrators(tx, tenantId, now, 1);
  return admins.length === 0 ? 'OPEN' : 'ADMINISTERED';
}

export type AdministrationClaim =
  | {
      readonly status: 'GRANTED';
      readonly roleMemberId: PrefixedId<'rmb'>;
      readonly policyVersionId: PrefixedId<'apv'>;
    }
  | { readonly status: 'ADMINISTERED' };

/**
 * Grants `ORG_ADMIN` to the acting user, tenant-wide and without end, if the tenant has no
 * administrator once its policy row is locked: of concurrent claims exactly one is granted, the
 * others find it (S03-DR-028). A lapsed `ORG_ADMIN` assignment of the caller is superseded. The
 * grant bumps the policy version and emits `RoleAssignmentChanged`; the caller audits the claim.
 */
export async function claimAdministration(
  ctx: HandlerContext,
  command: string,
): Promise<AdministrationClaim> {
  const accountId = actingAccountId(ctx.trusted);
  const tenantId = ctx.trusted.tenantId;
  await lockTenantPolicy(ctx.tx, tenantId);
  const admins = await effectiveAdministrators(ctx.tx, tenantId, ctx.now, 1);
  if (admins.length > 0) return { status: 'ADMINISTERED' };

  const role = await readRoleByKey(ctx.tx, tenantId, ADMINISTRATOR_ROLE_KEY);
  if (role?.status !== 'ACTIVE') {
    throw new KernelInvariantError('iam.admin_role_missing', 'the tenant has no active ORG_ADMIN');
  }
  const target = {
    roleId: role.id,
    principalType: 'USER' as const,
    principalId: accountId,
    scopeKind: 'TENANT' as const,
    scopeId: null,
  };
  const lapsed = await findActiveAssignment(ctx.tx, tenantId, target);
  if (lapsed !== null) await supersede(ctx, lapsed);

  const roleMemberId = ctx.ids.nextAt('rmb', ctx.now);
  await insertLockedAssignment(ctx, {
    ...target,
    id: roleMemberId,
    validFrom: ctx.now,
    validUntil: null,
  });
  const version = await recordAssignmentChange(ctx, {
    command,
    roleKey: role.key,
    roleMemberId,
    revision: 1,
    principal: { type: 'USER', id: accountId },
    change: 'GRANTED',
  });
  return { status: 'GRANTED', roleMemberId, policyVersionId: version.policyVersionId };
}
