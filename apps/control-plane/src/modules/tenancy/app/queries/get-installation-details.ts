import { InstallationDetails, NoTenancyParams } from '@procedureos/contracts';
import { KernelInvariantError, defineQuery } from '@procedureos/kernel';
import { installationDetailsView } from '../../domain/installation.js';
import { readInstallationDetails } from '../../infra/tenancy-repository.js';

/**
 * `getInstallationDetails` (S03 design §4.6; ADM-007, T03-024): the caller tenant's identity,
 * site, data region and policy version, with its installations (product, app version, status,
 * when installed and last seen). Values the tables do not hold are left out. Requires
 * `integrations.manage`, which `tenant.admin` implies (S03-DR-035): the design's
 * "`tenant.admin` | `integrations.manage`". Users only.
 */
export function getInstallationDetailsQuery() {
  return defineQuery({
    name: 'getInstallationDetails',
    params: NoTenancyParams,
    kind: 'GET',
    result: InstallationDetails,
    permission: 'integrations.manage',
    allowedPrincipals: ['USER'],

    async handler({ trusted, tx }) {
      const facts = await readInstallationDetails(tx, trusted.tenantId);
      if (facts === null) {
        throw new KernelInvariantError('tenancy.tenant_missing', 'a bound tenant has a tenant row');
      }
      return installationDetailsView(facts);
    },
  });
}
