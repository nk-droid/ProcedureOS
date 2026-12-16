import type { QueryRegistry } from '@procedureos/kernel';
import { getQualificationStatusQuery } from './queries/get-qualification-status.js';
import type { QualificationQueryDeps } from './queries/get-qualification-status.js';

export type { QualificationQueryDeps } from './queries/get-qualification-status.js';

/** Registers the qualification queries of the R1 demo cut: `getQualificationStatus` by run. */
export function registerQualificationQueries(
  registry: QueryRegistry,
  deps: QualificationQueryDeps = {},
): QueryRegistry {
  return registry.register(getQualificationStatusQuery(deps));
}
