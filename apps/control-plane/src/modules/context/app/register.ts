import type { CommandRegistry } from '@procedureos/kernel';
import { proposeSubjectMappingCommand } from './commands/propose-subject-mapping.js';
import { recordIssueSecurityAttestationCommand } from './commands/record-issue-security-attestation.js';
import type { IssueSecurityAttestationDeps } from './commands/record-issue-security-attestation.js';
import { reviewSubjectMappingCommand } from './commands/review-subject-mapping.js';

export type ContextCommandDeps = {
  /** `recordIssueSecurityAttestation` (T05-016 thin), served once a gateway check is composed. */
  readonly attestations?: IssueSecurityAttestationDeps;
};

/**
 * Registers the subject-mapping commands (T05-009 thin: propose and review; retire is R2) and,
 * with a gateway, the issue-security attestation.
 */
export function registerContextCommands(
  registry: CommandRegistry,
  deps: ContextCommandDeps = {},
): CommandRegistry {
  registry.register(proposeSubjectMappingCommand()).register(reviewSubjectMappingCommand());
  if (deps.attestations !== undefined) {
    registry.register(recordIssueSecurityAttestationCommand(deps.attestations));
  }
  return registry;
}
