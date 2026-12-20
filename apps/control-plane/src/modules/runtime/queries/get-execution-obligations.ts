import { RUNTIME_QUERIES } from '@procedureos/contracts';
import type { Tx } from '@procedureos/contracts';
import { KernelError, defineQuery } from '@procedureos/kernel';
import type { ExecState } from '@procedureos/runtime-core';
import { notFound, runResource } from './deps.js';
import type { RuntimeQueryDeps } from './deps.js';
import { obligationView } from './read-model.js';

const SPEC = RUNTIME_QUERIES.getExecutionObligations;

/**
 * Where each step comes in the run's pinned procedure. The run stays readable when its procedure
 * cannot be loaded (the runtime refuses to advance it, S10-DR-004): the order is then by key.
 */
async function stepOrder(
  deps: Pick<RuntimeQueryDeps, 'irs'>,
  tx: Tx,
  run: ExecState['run'],
): Promise<ReadonlyMap<string, number>> {
  if (deps.irs === undefined) return new Map();
  try {
    return (await deps.irs.load(tx, run.procedureVersionId, run.artifactHash)).nodeOrder;
  } catch (error) {
    if (error instanceof KernelError) return new Map();
    throw error;
  }
}

/**
 * `getExecutionObligations` (S10 design §4.2): the run's obligations in the order the procedure
 * reaches their steps, optionally by status, without their activating facts.
 */
export function getExecutionObligationsQuery(
  deps: Pick<RuntimeQueryDeps, 'state' | 'reads' | 'irs'>,
) {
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
      const order = await stepOrder(deps, tx, loaded.state.run);
      const position = (nodeId: string | null): number =>
        (nodeId === null ? undefined : order.get(nodeId)) ?? Number.MAX_SAFE_INTEGER;
      const items = loaded.state.obligations
        .filter((obligation) => wanted === undefined || wanted.includes(obligation.status))
        .toSorted((a, b) => position(a.nodeId) - position(b.nodeId))
        .map((obligation) => obligationView(obligation, runId));
      return { items };
    },
  });
}
