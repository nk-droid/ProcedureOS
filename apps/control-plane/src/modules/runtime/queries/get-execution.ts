import { RUNTIME_QUERIES } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { notFound, runResource } from './deps.js';
import type { RuntimeQueryDeps } from './deps.js';
import { executionView, viewerOf } from './read-model.js';

const SPEC = RUNTIME_QUERIES.getExecution;

/** `getExecution` (S10 design §4.2, S10-DR-101). */
export function getExecutionQuery(deps: RuntimeQueryDeps) {
  return defineQuery({
    name: 'getExecution',
    params: SPEC.params,
    kind: 'GET',
    result: SPEC.result,
    permission: SPEC.permission,
    // A caller without `execution.read` learns nothing, not even that the run exists (S10-DR-101).
    readPermission: SPEC.permission,
    resource: runResource(deps),
    async handler({ trusted, tx }, { runId }) {
      const loaded = await deps.state.findState(tx, runId);
      if (loaded === null) throw notFound('RUN_NOT_FOUND');
      const { header, state } = loaded;
      const [extras, viewer] = await Promise.all([
        deps.reads.runExtras(tx, trusted.tenantId, runId, state.run.currentDecisionId),
        viewerOf(deps.authz, trusted, runId),
      ]);
      const scopeDimensions =
        extras.snapshotId === undefined || deps.scopes === undefined
          ? null
          : await deps.scopes.scopeOf(tx, trusted.tenantId, extras.snapshotId);
      return executionView(
        header,
        state,
        scopeDimensions === null ? extras : { ...extras, scopeDimensions },
        viewer,
      );
    },
  });
}
