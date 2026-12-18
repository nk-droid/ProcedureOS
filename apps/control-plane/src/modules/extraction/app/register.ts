import type { AggregateLockRegistry, CommandRegistry } from '@procedureos/kernel';
import { tableAggregateLock } from '@procedureos/kernel';
import { EXTRACTION_RUN_AGGREGATE } from '../infra/run-repository.js';
import { startProcedureDraftingCommand } from './commands/start-procedure-drafting.js';
import type { StartDraftingDeps } from './commands/start-procedure-drafting.js';
import { draftingQueries } from './queries/drafting-queries.js';

/** The ports the drafter's command needs; its job's are {@link DraftingTaskDeps}. */
export type ExtractionCommandDeps = StartDraftingDeps;

/** `extraction_run` in `expected` names a run row (no command takes it yet). */
export const EXTRACTION_RUN_LOCK = tableAggregateLock({
  aggregate: EXTRACTION_RUN_AGGREGATE,
  table: 'public.extraction_runs',
});

export function registerExtractionCommands(
  registry: CommandRegistry,
  locks: AggregateLockRegistry,
  deps: ExtractionCommandDeps,
): void {
  locks.register(EXTRACTION_RUN_LOCK);
  registry.register(startProcedureDraftingCommand(deps));
}

export function extractionQueries() {
  return draftingQueries();
}
