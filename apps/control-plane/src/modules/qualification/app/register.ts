import type { AuditPayloadRegistry, CommandRegistry } from '@procedureos/kernel';
import type { QualificationModuleDeps } from '../ports/index.js';
import { recordQualificationDecisionCommand } from './record-qualification-decision.js';

/**
 * Registers the R1 qualification commands (PRG-DEC-02: `recordQualificationDecision` only). The
 * runtime, approval, scope and IR ports must all be wired: without them a decision cannot be
 * checked, so the process registers nothing until its providers land.
 */
export function registerQualificationCommands(
  registry: CommandRegistry,
  deps: QualificationModuleDeps & { readonly payloads: AuditPayloadRegistry },
): CommandRegistry {
  return registry.register(recordQualificationDecisionCommand(deps));
}
