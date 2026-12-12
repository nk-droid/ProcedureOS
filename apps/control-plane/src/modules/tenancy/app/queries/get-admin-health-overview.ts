import { AdminHealthOverview, NoTenancyParams } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import type { AdminOverviewAggregator } from '../admin-overview.js';

/**
 * `getAdminHealthOverview` (S03 design §4.6, §5.8; ADM-007, S03-DR-070, T03-024): one section per
 * provider, each `OK`, `DEGRADED` or `UNAVAILABLE`. Requires `integrations.manage`, which
 * `tenant.admin` implies (S03-DR-035): the design's "`tenant.admin` | `integrations.manage`".
 * Users only. The providers read in transactions of their own ({@link AdminOverviewAggregator}),
 * so a provider that fails cannot abort the others' reads.
 */
export function getAdminHealthOverviewQuery(overview: Pick<AdminOverviewAggregator, 'overview'>) {
  return defineQuery({
    name: 'getAdminHealthOverview',
    params: NoTenancyParams,
    kind: 'GET',
    result: AdminHealthOverview,
    permission: 'integrations.manage',
    allowedPrincipals: ['USER'],
    handler: ({ trusted, now }) => overview.overview(trusted, now),
  });
}
