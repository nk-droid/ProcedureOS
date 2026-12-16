import { featureFlagLock, setFeatureFlagCommand } from '@procedureos/kernel';
import type { AggregateLockRegistry, CommandRegistry, FlagRegistry } from '@procedureos/kernel';
import { registerAdministrationCommands } from './administration.js';
import type { AdministrationCommandDeps } from './administration.js';
import { registerProcedureCommands } from '../modules/procedure/index.js';
import { registerDeadLetterCommands } from './dead-letters.js';
import type { DeadLetterCommandDeps } from './dead-letters.js';

export type ProcessCommandDeps = DeadLetterCommandDeps &
  AdministrationCommandDeps & {
    /** The flags tenants may override (`ComposedFlags.definitions`). */
    readonly flags: Pick<FlagRegistry, 'get'>;
  };

/**
 * Registers every command the `api` process serves, with the aggregate locks they name in
 * `expected`, and seals the registry: the kernel's `setFeatureFlag` (T02-021), the dead-letter
 * commands (T02-035) and the administration commands (T03-008, T03-013, T03-016, T03-017).
 * `main-api.ts` and the integration harness both register through here, so the registry-wide
 * suites (audit coverage, the audit payload catalog check; T02-028) see exactly the commands
 * production serves. Module commands join here as their modules land.
 */
export function registerProcessCommands(
  registry: CommandRegistry,
  locks: AggregateLockRegistry,
  deps: ProcessCommandDeps,
): CommandRegistry {
  locks.register(featureFlagLock);
  registry.register(setFeatureFlagCommand({ flags: deps.flags, payloads: deps.payloads }));
  registerDeadLetterCommands(registry, locks, { scheduler: deps.scheduler });
  registerProcedureCommands(registry, locks);
  return registerAdministrationCommands(registry, locks, deps).seal();
}
