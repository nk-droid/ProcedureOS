import {
  ClaimTenantAdministrationPayload,
  ClaimTenantAdministrationResult,
  ROLE_MEMBER_AGGREGATE,
  TENANT_ADMINISTRATION_CLAIMED_AUDIT_ACTION,
  TenantAdministrationClaimedAuditPayload,
} from '@procedureos/contracts';
import type {
  ClaimTenantAdministrationResult as Result,
  TenantAdministrationClaimedAuditPayload as ClaimedAudit,
  TrustedContext,
} from '@procedureos/contracts';
import { AUTHENTICATED_ONLY, DomainRejection, defineCommand } from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerResult } from '@procedureos/kernel';
import {
  administrationWindow,
  claimAdministration,
  registerAuditPayloadOnce,
} from '../../../iam/index.js';
import type { IdentityDirectory } from '../../../iam/index.js';

/** Atlassian could not say whether the caller administers the site (S03-DR-028). */
export class SiteAdminCheckUnavailableError extends Error {
  /** `NO_USER_TOKEN`: the invocation carried no user token (Forge `appUserToken` not enabled). */
  readonly reason: 'NO_USER_TOKEN' | 'ATLASSIAN_UNAVAILABLE';

  constructor(reason: 'NO_USER_TOKEN' | 'ATLASSIAN_UNAVAILABLE', options?: { cause?: unknown }) {
    super(`the site administrator check failed: ${reason}`, options);
    this.name = 'SiteAdminCheckUnavailableError';
    this.reason = reason;
  }
}

/**
 * Whether the calling user administers the Atlassian site or Jira, asked as that user through the
 * S15 gateway [VERIFY: SPK-03]. Throws {@link SiteAdminCheckUnavailableError} when it cannot tell.
 */
export type SiteAdminCheck = {
  isSiteOrProductAdmin(ctx: TrustedContext): Promise<boolean>;
};

export type ClaimTenantAdministrationDeps = {
  /** The caller's standing; an account met for the first time is added from Atlassian (JIT). */
  readonly directory: Pick<IdentityDirectory, 'lookup'>;
  /** Without it no claim can be verified: every claim is `SOURCE_UNAVAILABLE`. */
  readonly siteAdmins: SiteAdminCheck | undefined;
  /** The audit writer's payload registry; the claim's `ADMIN` payload is registered once. */
  readonly payloads: AuditPayloadRegistry;
};

const COMMAND = 'claimTenantAdministration';

const administered = () =>
  new DomainRejection('PRECONDITION_FAILED', {
    messageKey: 'pos.tenant.administrationClaimed',
    reason: 'ADMINISTRATOR_EXISTS',
  });

/**
 * `claimTenantAdministration` (S03 design §4.5, §7; S03-DR-028, T03-016): the bootstrap path to
 * a first administrator when the installing user is not known [VERIFY: SPK-01]. Succeeds only
 * while the tenant has no active `ORG_ADMIN` user, for a caller Atlassian confirms administers
 * the site or Jira; at most once per such window, since the grant runs under the tenant policy
 * lock. A caller who is not an administrator → `FORBIDDEN`; an administered tenant →
 * `PRECONDITION_FAILED`; Atlassian unable to answer → `SOURCE_UNAVAILABLE`.
 *
 * The precondition is the authorization, so the command is `AUTHENTICATED_ONLY` and registers as
 * a kernel command (S02 registry); only `USER` principals may call it. The Atlassian check runs
 * before the tenant row is locked, so a slow answer never holds the lock.
 */
export function claimTenantAdministrationCommand(deps: ClaimTenantAdministrationDeps) {
  registerAuditPayloadOnce(
    deps.payloads,
    TENANT_ADMINISTRATION_CLAIMED_AUDIT_ACTION,
    TenantAdministrationClaimedAuditPayload,
  );
  return defineCommand({
    name: COMMAND,
    payload: ClaimTenantAdministrationPayload,
    result: ClaimTenantAdministrationResult,
    permission: AUTHENTICATED_ONLY,
    allowedPrincipals: ['USER'],

    async handler(ctx): Promise<HandlerResult<Result>> {
      const { trusted } = ctx;
      if (trusted.principal.type !== 'USER') {
        throw new DomainRejection('FORBIDDEN', { reason: 'NOT_A_USER' });
      }
      let entry;
      try {
        entry = await deps.directory.lookup(ctx.tx, trusted, trusted.principal.accountId);
      } catch {
        throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'DIRECTORY_UNAVAILABLE' });
      }
      if (entry?.standing.status !== 'ACTIVE' || entry.standing.accountType !== 'atlassian') {
        throw new DomainRejection('FORBIDDEN', { reason: 'PRINCIPAL_INACTIVE' });
      }

      switch (await administrationWindow(ctx.tx, trusted.tenantId, ctx.now)) {
        case 'TENANT_NOT_ACTIVE':
          throw new DomainRejection('FORBIDDEN', { reason: 'TENANT_NOT_ACTIVE' });
        case 'ADMINISTERED':
          throw administered();
        case 'OPEN':
          break;
      }

      if (deps.siteAdmins === undefined) {
        throw new DomainRejection('SOURCE_UNAVAILABLE', {
          messageKey: 'pos.tenant.adminCheckUnavailable',
          reason: 'ADMIN_CHECK_UNCONFIGURED',
        });
      }
      let admin: boolean;
      try {
        admin = await deps.siteAdmins.isSiteOrProductAdmin(trusted);
      } catch (error) {
        throw new DomainRejection('SOURCE_UNAVAILABLE', {
          messageKey: 'pos.tenant.adminCheckUnavailable',
          reason:
            error instanceof SiteAdminCheckUnavailableError
              ? `ADMIN_CHECK_${error.reason}`
              : 'ADMIN_CHECK_FAILED',
        });
      }
      if (!admin) {
        throw new DomainRejection('FORBIDDEN', {
          messageKey: 'pos.tenant.claimRequiresSiteAdmin',
          reason: 'NOT_SITE_ADMIN',
        });
      }

      const claim = await claimAdministration(ctx, COMMAND);
      switch (claim.status) {
        case 'ADMINISTERED':
          throw administered();
        case 'GRANTED':
          break;
      }
      const audit: ClaimedAudit = {
        roleMemberId: claim.roleMemberId,
        policyVersionId: claim.policyVersionId,
        verifiedBy: 'SITE_OR_PRODUCT_ADMIN',
      };
      ctx.audit({
        kind: 'ADMIN',
        action: TENANT_ADMINISTRATION_CLAIMED_AUDIT_ACTION,
        aggregate: { type: ROLE_MEMBER_AGGREGATE, id: claim.roleMemberId, revision: 1 },
        payload: audit,
      });
      return {
        result: { roleMemberId: claim.roleMemberId, policyVersionId: claim.policyVersionId },
        revisions: { [`${ROLE_MEMBER_AGGREGATE}:${claim.roleMemberId}`]: 1 },
      };
    },
  });
}
