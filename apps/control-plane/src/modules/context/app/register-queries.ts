import type { QueryRegistry } from '@procedureos/kernel';
import { getDecisionExplanationQuery } from './queries/get-decision-explanation.js';
import type { DecisionExplanationDeps } from './queries/get-decision-explanation.js';

export type ContextQueryDeps = DecisionExplanationDeps;

/** Registers the context queries (`getDecisionExplanation`; the dossier is R2). */
export function registerContextQueries(
  registry: QueryRegistry,
  deps: ContextQueryDeps,
): QueryRegistry {
  return registry.register(getDecisionExplanationQuery(deps));
}
