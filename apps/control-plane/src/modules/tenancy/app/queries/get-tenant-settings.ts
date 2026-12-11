import { NoTenancyParams, TenantSettingsView } from '@procedureos/contracts';
import type {
  AuthorizationService,
  AuthzReason,
  TenantSettingsView as View,
} from '@procedureos/contracts';
import {
  AUTHENTICATED_ONLY,
  DomainRejection,
  KernelInvariantError,
  defineQuery,
} from '@procedureos/kernel';
import { administrationWindow } from '../../../iam/index.js';
import { fullView, presentationView } from '../../domain/settings.js';
import { readTenantSettings } from '../../infra/tenancy-repository.js';

/** Denials that say the caller is not an active principal of an active tenant. */
const NOT_ACTIVE: readonly AuthzReason[] = [
  'PRINCIPAL_INACTIVE',
  'TENANT_NOT_ACTIVE',
  'PRINCIPAL_TYPE_NOT_PERMITTED',
];

/**
 * `getTenantSettings` (S03 design §4.6, T03-008; S03-DR-016): the presentation subset for any
 * active principal of the tenant, the full document for holders of `tenant.settings.manage` (which
 * `tenant.admin` implies). Every view says whether administration can be claimed: whether the
 * tenant is active without an administrator, by the rule `claimTenantAdministration` applies
 * (S03-DR-028), so the first-run UI can offer the claim (design §5.9).
 *
 * No permission is needed for the subset, so the S9 check is `AUTHENTICATED_ONLY` and the query is
 * registered as a kernel query, like `getMyCapabilities`; the handler authorizes
 * `tenant.settings.manage` itself to choose the projection. A caller whose account or tenant is
 * not active is `FORBIDDEN`.
 */
export function getTenantSettingsQuery(authz: Pick<AuthorizationService, 'authorize'>) {
  return defineQuery({
    name: 'getTenantSettings',
    params: NoTenancyParams,
    kind: 'GET',
    result: TenantSettingsView,
    permission: AUTHENTICATED_ONLY,

    async handler({ trusted, tx, now }): Promise<View> {
      const { tenantId, environment } = trusted;
      let decision;
      try {
        decision = await authz.authorize(
          trusted,
          'tenant.settings.manage',
          { kind: 'TENANT', id: tenantId },
          undefined,
          { tx, controlled: false },
        );
      } catch {
        // Fails closed as the kernel's own check does (S02-DR-019).
        throw new DomainRejection('DEPENDENCY_UNAVAILABLE', { reason: 'AUTHZ_FAILED' });
      }
      if (!decision.allowed && decision.reasons.some((r) => NOT_ACTIVE.includes(r))) {
        throw new DomainRejection('FORBIDDEN', { reason: 'NOT_AN_ACTIVE_PRINCIPAL' });
      }
      const settings = await readTenantSettings(tx, tenantId);
      if (settings === null) {
        throw new KernelInvariantError('tenancy.settings_missing', 'an active tenant has settings');
      }
      const claimable = (await administrationWindow(tx, tenantId, now)) === 'OPEN';
      return decision.allowed
        ? fullView(settings, tenantId, environment, claimable)
        : presentationView(settings, environment, claimable);
    },
  });
}
