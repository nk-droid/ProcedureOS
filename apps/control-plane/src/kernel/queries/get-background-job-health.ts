import { BackgroundJobHealth, GetBackgroundJobHealthParams } from '@procedureos/contracts';
import { backgroundJobHealth, defineQuery } from '@procedureos/kernel';

/**
 * `getBackgroundJobHealth` (S02 design §4.4; ADM-007): the caller tenant's jobs (waiting, running,
 * failed for good in the last 24 hours, the oldest due job's wait), unpublished events and open or
 * replaying dead-letter items. `tenant.admin`, users only; counts of other tenants and of platform
 * jobs never enter it.
 */
export function getBackgroundJobHealthQuery() {
  return defineQuery({
    name: 'getBackgroundJobHealth',
    params: GetBackgroundJobHealthParams,
    kind: 'GET',
    result: BackgroundJobHealth,
    permission: 'tenant.admin',
    allowedPrincipals: ['USER'],
    handler: (ctx) => backgroundJobHealth(ctx.tx, ctx.now),
  });
}
