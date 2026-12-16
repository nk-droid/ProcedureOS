import type { CommandRegistry } from '@procedureos/kernel';
import { proposeSubjectMappingCommand } from './commands/propose-subject-mapping.js';
import { reviewSubjectMappingCommand } from './commands/review-subject-mapping.js';

/** Registers the subject-mapping commands (T05-009 thin: propose and review; retire is R2). */
export function registerContextCommands(registry: CommandRegistry): CommandRegistry {
  return registry.register(proposeSubjectMappingCommand()).register(reviewSubjectMappingCommand());
}
