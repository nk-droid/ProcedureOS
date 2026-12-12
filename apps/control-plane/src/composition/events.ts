import type { IdGenerator, JobScheduler } from '@procedureos/contracts';
import {
  ForgeEventDefinitionError,
  ForgeEventIngress,
  ForgeEventRegistry,
} from '@procedureos/kernel';
import type { Database, TaskRegistry } from '@procedureos/kernel';
import type { ForgeEventsDeps } from '../kernel/http/routes/events-forge.js';
import { CompositionError } from './ports.js';

export type ForgeEventCompositionDeps = {
  readonly db: Pick<Database, 'withTenantTx' | 'withUnboundTx'>;
  /** Over {@link ForgeEventCompositionDeps.tasks}. */
  readonly scheduler: JobScheduler;
  readonly ids: IdGenerator;
  /** Sealed: every processor task must be in it (composeTasks). */
  readonly tasks: TaskRegistry;
  /** Registers the kinds; the process registers none yet (see {@link composeForgeEvents}). */
  readonly register?: (registry: ForgeEventRegistry) => void;
};

/**
 * The Forge event kinds the `api` role accepts and their ingress (IF-06, T02-038). S15 registers
 * its product kinds here with `registerForgeEventKind` (processor tasks go in composeTasks), and
 * S03 its lifecycle kinds with `registerLifecycleKind` (T03-007); no kind is registered yet, so
 * every event is answered `NOT_FOUND`. Throws {@link CompositionError} when a kind is invalid or
 * names a processor task the process does not run.
 */
export function composeForgeEvents(deps: ForgeEventCompositionDeps): ForgeEventsDeps {
  const registry = new ForgeEventRegistry();
  try {
    deps.register?.(registry);
    registry.seal(deps.tasks);
  } catch (error) {
    if (error instanceof ForgeEventDefinitionError) throw new CompositionError(error.message);
    throw error;
  }
  return {
    registry,
    ingress: new ForgeEventIngress({ db: deps.db, scheduler: deps.scheduler, ids: deps.ids }),
  };
}
