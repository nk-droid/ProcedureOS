import type { RuntimeQueryDeps } from './deps.js';
import { getExecutionObligationsQuery } from './get-execution-obligations.js';
import { getExecutionQuery } from './get-execution.js';
import { getStepDetailQuery } from './get-step-detail.js';
import { listExecutionsQuery } from './list-executions.js';

export type { RunScopeSource, RuntimeQueryDeps } from './deps.js';
export type { RuntimeQueryAuthz } from './read-model.js';
export { getExecutionObligationsQuery, getExecutionQuery, getStepDetailQuery, listExecutionsQuery };

/** The runtime queries for the query registry (T10-025); `getExecutionTimeline` waits (PRG-DEC-02). */
export function runtimeQueries(deps: RuntimeQueryDeps) {
  return [
    getExecutionQuery(deps),
    listExecutionsQuery(deps),
    getStepDetailQuery(deps),
    getExecutionObligationsQuery(deps),
  ] as const;
}
