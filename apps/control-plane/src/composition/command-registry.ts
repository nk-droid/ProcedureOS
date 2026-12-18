import { featureFlagLock, setFeatureFlagCommand } from '@procedureos/kernel';
import type { AggregateLockRegistry, CommandRegistry, FlagRegistry } from '@procedureos/kernel';
import type { ComposedRuntime } from './runtime.js';
import { registerAdministrationCommands } from './administration.js';
import type { AdministrationCommandDeps } from './administration.js';
import { registerContextCommands } from '../modules/context/index.js';
import type { ContextCommandDeps } from '../modules/context/index.js';
import { registerCompilerCommands } from '../modules/compiler/index.js';
import type { CompilerModuleDeps } from '../modules/compiler/index.js';
import { registerProcedureCommands } from '../modules/procedure/index.js';
import { registerQualificationCommands } from '../modules/qualification/index.js';
import type { QualificationModuleDeps } from '../modules/qualification/index.js';
import { importSourceCommand, refreshSourceCommand, sourceLock } from '../modules/source/index.js';
import { registerWorkCommands } from '../modules/work/index.js';
import type { WorkCommandDeps } from '../modules/work/index.js';
import type { ProcedureModuleDeps } from '../modules/procedure/index.js';
import { registerDeadLetterCommands } from './dead-letters.js';
import type { DeadLetterCommandDeps } from './dead-letters.js';
import type { SourceCommandDeps } from './source.js';
import { registerIntegrationCommands } from '../modules/integration/index.js';
import type { IssueLinkModuleDeps } from '../modules/integration/index.js';
import { registerEvidenceCommands } from '../modules/evidence/index.js';
import { registerExtractionCommands } from '../modules/extraction/index.js';
import type { ExtractionCommandDeps } from '../modules/extraction/index.js';
import type { EvidenceModuleDeps } from '../modules/evidence/index.js';
import {
  loadSampleWorkspaceCommand,
  publishSampleSopRevisionCommand,
  resetSampleWorkspaceCommand,
} from '../modules/sample/index.js';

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
    /** The context commands' ports: the issue-security attestation's gateway check (T05-016 thin). */
    readonly contextCommands?: ContextCommandDeps;
    /** The execution to Jira issue links (S15): `linkExecutionToIssue`, served with its browse proof. */
    readonly integration?: IssueLinkModuleDeps;
    /** The runtime commands whose ports are composed (`composeTasks`), with their locks. */
    readonly runtime?: Pick<ComposedRuntime, 'commands' | 'locks'>;
    /** `decideApproval` (T11-013), registered once S10's runtime is bound (`composeWork`). */
    readonly work?: WorkCommandDeps | undefined;
    /**
     * The ports of `recordQualificationDecision` (S13). Absent until S10's runtime control and
     * prerequisite reader, S11's approvals and the IR reader are delivered: the command is then not
     * served.
     */
    readonly qualification?: QualificationModuleDeps;
    /** `startProcedureDrafting` (judge-path plan §4 B; `composeExtraction(...).commands`). */
    readonly extraction?: ExtractionCommandDeps;
    /**
     * Serves the sample workspace commands (judge path A1; `composeSampleWorkspace`), whose loader
     * follows `loadSampleWorkspace` and `resetSampleWorkspace` up. Harnesses that do not compose
     * the sample workspace leave them out.
     */
    readonly sampleWorkspace?: boolean;
  };

/**
 * Registers every command the `api` process serves, with the aggregate locks they name in
 * `expected`, and seals the registry: the kernel's `setFeatureFlag` (T02-021), the dead-letter
 * commands (T02-035), the administration commands (T03-008, T03-013, T03-016, T03-017),
 * `importSource` (T04-008), `validateProcedure` (T06-036), the runtime commands whose ports are
 * composed (T10-018, T10-020) and, once S10's runtime is bound, `decideApproval` (T11-013).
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
  if (deps.integration !== undefined) registerIntegrationCommands(registry, deps.integration);
  registerContextCommands(registry, deps.contextCommands);
  if (deps.qualification !== undefined) {
    registerQualificationCommands(registry, { ...deps.qualification, payloads: deps.payloads });
  }
  locks.register(sourceLock);
  registry.register(importSourceCommand({ ...deps.source, payloads: deps.payloads }));
  registry.register(refreshSourceCommand({ ...deps.source, payloads: deps.payloads }));
  for (const lock of deps.runtime?.locks ?? []) locks.register(lock);
  for (const command of deps.runtime?.commands ?? []) registry.register(command);
  if (deps.work !== undefined) registerWorkCommands(registry, deps.work);
  if (deps.extraction !== undefined) registerExtractionCommands(registry, locks, deps.extraction);
  if (deps.sampleWorkspace === true) {
    registry
      .registerKernel(loadSampleWorkspaceCommand({ directory: deps.directory }))
      .registerKernel(resetSampleWorkspaceCommand({ directory: deps.directory }))
      .registerKernel(publishSampleSopRevisionCommand());
  }
  return registerAdministrationCommands(registry, locks, deps).seal();
}
