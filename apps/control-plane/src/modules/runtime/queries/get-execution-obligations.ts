import { RUNTIME_QUERIES } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { notFound, runResource } from './deps.js';
import type { RuntimeQueryDeps } from './deps.js';
import { obligationView } from './read-model.js';

const SPEC = RUNTIME_QUERIES.getExecutionObligations;

/**
 * `getExecutionObligations` (S10 design §4.2): the run's obligations in activation order, optionally
 * by status, without their activating facts.
 */
export function getExecutionObligationsQuery(deps: Pick<RuntimeQueryDeps, 'state' | 'reads'>) {
  return defineQuery({
    name: 'getExecutionObligations',
    params: SPEC.params,
    kind: 'GET',
    result: SPEC.result,
    permission: SPEC.permission,
    // A caller without `execution.read` learns nothing, not even that the run exists (S10-DR-101).
    readPermission: SPEC.permission,
    resource: runResource(deps),
    async handler({ tx }, { runId, status }) {
      const loaded = await deps.state.findState(tx, runId);
      if (loaded === null) throw notFound('RUN_NOT_FOUND');
      const wanted: readonly string[] | undefined = status;
      const items = loaded.state.obligations
        .filter((obligation) => wanted === undefined || wanted.includes(obligation.status))
        .map((obligation) => obligationView(obligation, runId));
      return { items };
    },
  });
}
