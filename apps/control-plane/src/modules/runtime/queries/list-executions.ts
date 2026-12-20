import { RUNTIME_QUERIES } from '@procedureos/contracts';
import type { TrustedContext, Tx } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import type { RunVisibility } from '../repo/query-repository.js';
import { EXECUTION_REGISTER_ID, executionRegister } from './deps.js';
import type { RuntimeQueryDeps } from './deps.js';

const SPEC = RUNTIME_QUERIES.listExecutions;

/**
 * `listExecutions` (S10 design §4.2): the runs the viewer may read, newest change first,
 * keyset-paged on `(updatedAt, runId)` with the kernel's signed cursors (S02-DR-035). Any
 * `execution.read` grant passes the gate, as for `getIssueLinks`; the handler then narrows the
 * list: a register-wide (`ANY`) grant sees every run, a participant- or owner-scoped one sees the
 * runs the viewer takes part in (S03-AC-028), and a viewer with neither sees none. The filter runs
 * in the statement, ahead of the cursor and the limit, so a page is never short of readable runs.
 */
export function listExecutionsQuery(deps: Pick<RuntimeQueryDeps, 'reads' | 'authz'>) {
  return defineQuery({
    name: 'listExecutions',
    params: SPEC.params,
    kind: 'LIST',
    result: SPEC.result,
    permission: SPEC.permission,
    sort: { keys: ['updatedAt'], direction: 'desc' },
    cursorKey: (item) => [item.updatedAt, item.runId],
    resource: (_tx, _params, ctx) =>
      Promise.resolve(executionRegister(ctx.receivedAt, viewerAccounts(ctx))),
    async handler({ trusted, tx }, params, page) {
      const visibility = await visibilityOf(deps, tx, trusted);
      if (visibility === null) return [];
      const after =
        page.after === null ? null : ([String(page.after[0]), String(page.after[1])] as const);
      return deps.reads.listRuns(tx, trusted.tenantId, params, after, page.fetch, visibility);
    },
  });
}

const viewerAccounts = (ctx: TrustedContext): readonly string[] =>
  ctx.principal.type === 'USER' || ctx.principal.type === 'AGENT_ON_BEHALF_OF_USER'
    ? [ctx.principal.accountId]
    : [];

/**
 * Which runs the viewer reads: all of them when `execution.read` allows the register with nobody
 * listed on it (only an `ANY` grant does), else the runs a user takes part in; `null` for none.
 */
async function visibilityOf(
  deps: Pick<RuntimeQueryDeps, 'authz'>,
  tx: Tx,
  trusted: TrustedContext,
): Promise<RunVisibility | null> {
  const register = executionRegister(trusted.receivedAt);
  const decision = await deps.authz.authorize(
    trusted,
    SPEC.permission,
    { kind: 'EXECUTION', id: EXECUTION_REGISTER_ID },
    register.facts,
    { tx, controlled: false },
  );
  if (decision.allowed) return { kind: 'ALL' };
  const [accountId] = viewerAccounts(trusted);
  return accountId === undefined ? null : { kind: 'PARTICIPANT', accountId };
}
