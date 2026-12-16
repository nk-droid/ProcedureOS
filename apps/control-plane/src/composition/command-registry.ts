import { featureFlagLock, setFeatureFlagCommand } from '@procedureos/kernel';
import type { AggregateLockRegistry, CommandRegistry, FlagRegistry } from '@procedureos/kernel';
import type { ComposedRuntime } from './runtime.js';
import { registerAdministrationCommands } from './administration.js';
import type { AdministrationCommandDeps } from './administration.js';
import { registerContextCommands } from '../modules/context/index.js';
import { registerCompilerCommands } from '../modules/compiler/index.js';
import type { CompilerModuleDeps } from '../modules/compiler/index.js';
import { registerProcedureCommands } from '../modules/procedure/index.js';
import { importSourceCommand, sourceLock } from '../modules/source/index.js';
import type { ProcedureModuleDeps } from '../modules/procedure/index.js';
import { registerDeadLetterCommands } from './dead-letters.js';
import type { DeadLetterCommandDeps } from './dead-letters.js';
import type { SourceCommandDeps } from './source.js';
import { registerEvidenceCommands } from '../modules/evidence/index.js';
import type { EvidenceModuleDeps } from '../modules/evidence/index.js';

export type ProcessCommandDeps = DeadLetterCommandDeps &
  AdministrationCommandDeps & {
    /** The flags tenants may override (`ComposedFlags.definitions`). */
    readonly flags: Pick<FlagRegistry, 'get'>;
    /** `importSource` (T04-008; `composeSource`). */
    readonly source: SourceCommandDeps;
    /** The ports of the procedure module; each is optional until its owner delivers it. */
    readonly procedure?: ProcedureModuleDeps;
    /** `validateProcedure` (T06-036; `composeCompiler(...).module`). */
    readonly compiler?: CompilerModuleDeps;
    /** The evidence module (S12): submission, assessment and verification commands. */
    readonly evidence?: EvidenceModuleDeps;
    /** The runtime commands whose ports are composed (`composeTasks`), with their locks. */
    readonly runtime?: Pick<ComposedRuntime, 'commands' | 'locks'>;
  };

/**
 * Registers every command the `api` process serves, with the aggregate locks they name in
 * `expected`, and seals the registry: the kernel's `setFeatureFlag` (T02-021), the dead-letter
 * commands (T02-035), the administration commands (T03-008, T03-013, T03-016, T03-017),
 * `importSource` (T04-008), `validateProcedure` (T06-036) and the runtime commands whose ports are
 * composed (T10-018, T10-020).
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
  registerProcedureCommands(registry, locks, deps.procedure);
  registerCompilerCommands(registry, deps.compiler);
  if (deps.evidence !== undefined) registerEvidenceCommands(registry, deps.evidence);
  registerContextCommands(registry);
  locks.register(sourceLock);
  registry.register(importSourceCommand({ ...deps.source, payloads: deps.payloads }));
  for (const lock of deps.runtime?.locks ?? []) locks.register(lock);
  for (const command of deps.runtime?.commands ?? []) registry.register(command);
  return registerAdministrationCommands(registry, locks, deps).seal();
}
