import type { QueryRegistry } from '@procedureos/kernel';
import { getApprovalHistoryQuery } from './queries/get-approval-history.js';
import { getTaskDetailQuery } from './queries/get-task-detail.js';
import type { WorkQueryDeps } from './queries/deps.js';

export type { WorkQueryDeps } from './queries/deps.js';

/** Registers the work queries of the R1 demo cut: `getTaskDetail` and `getApprovalHistory`. */
export function registerWorkQueries(registry: QueryRegistry, deps: WorkQueryDeps): QueryRegistry {
  return registry.register(getTaskDetailQuery(deps)).register(getApprovalHistoryQuery(deps));
}
