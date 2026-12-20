import { RUNTIME_QUERIES } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { notFound, runResource } from './deps.js';
import type { RuntimeQueryDeps } from './deps.js';
import { stepView, viewerOf } from './read-model.js';

const SPEC = RUNTIME_QUERIES.getStepDetail;

/** `getStepDetail` (S10 design §4.2): block reasons, completion basis and the attempt chain. */
export function getStepDetailQuery(deps: RuntimeQueryDeps) {
  return defineQuery({
    name: 'getStepDetail',
    params: SPEC.params,
    kind: 'GET',
    result: SPEC.result,
    permission: SPEC.permission,
    // A caller without `execution.read` learns nothing, not even that the run exists (S10-DR-101).
    readPermission: SPEC.permission,
    resource: runResource(deps),
    async handler({ trusted, tx }, { runId, stepId }) {
      const loaded = await deps.state.findState(tx, runId);
      if (loaded === null) throw notFound('RUN_NOT_FOUND');
      const { steps } = loaded.state;
      const step = steps.find((candidate) => candidate.stepId === stepId);
      if (step === undefined) throw notFound('STEP_NOT_FOUND');
      return stepView(step, runId, steps, await viewerOf(deps.authz, tx, trusted, runId));
    },
  });
}
