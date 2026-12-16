import { RUNTIME_QUERIES } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { executionRegister } from './deps.js';
import type { RuntimeQueryDeps } from './deps.js';

const SPEC = RUNTIME_QUERIES.listExecutions;

/**
 * `listExecutions` (S10 design §4.2): the tenant's runs, newest change first, keyset-paged on
 * `(updatedAt, runId)` with the kernel's signed cursors (S02-DR-035).
 */
export function listExecutionsQuery(deps: Pick<RuntimeQueryDeps, 'reads'>) {
  return defineQuery({
    name: 'listExecutions',
    params: SPEC.params,
    kind: 'LIST',
    result: SPEC.result,
    permission: SPEC.permission,
    sort: { keys: ['updatedAt'], direction: 'desc' },
    cursorKey: (item) => [item.updatedAt, item.runId],
    resource: (_tx, _params, ctx) => Promise.resolve(executionRegister(ctx.receivedAt)),
    async handler({ trusted, tx }, params, page) {
      const after =
        page.after === null ? null : ([String(page.after[0]), String(page.after[1])] as const);
      return deps.reads.listRuns(tx, trusted.tenantId, params, after, page.fetch);
    },
  });
}
