import { DeadLetterItemView, ListDeadLetterItemsParams } from '@procedureos/contracts';
import { defineQuery, listDeadLetterItems } from '@procedureos/kernel';

/**
 * `listDeadLetterItems` (S02-DR-094, S02 design §4.4; ADM-007): the caller tenant's dead-letter
 * items, newest first, filtered by status, source kind and task. `tenant.admin`, users only. The
 * payload a replay would enqueue is never shown; platform items never appear (RLS).
 */
export function listDeadLetterItemsQuery() {
  return defineQuery({
    name: 'listDeadLetterItems',
    params: ListDeadLetterItemsParams,
    kind: 'LIST',
    result: DeadLetterItemView,
    permission: 'tenant.admin',
    allowedPrincipals: ['USER'],
    sort: { keys: ['createdAt'], direction: 'desc' },
    handler: (ctx, params, page) => listDeadLetterItems(ctx.tx, params, page),
  });
}
