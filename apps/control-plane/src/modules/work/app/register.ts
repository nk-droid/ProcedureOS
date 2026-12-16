import type { Clock } from '@procedureos/contracts';
import type { CommandRegistry } from '@procedureos/kernel';
import { createWorkRepos } from '../gateway/repos.js';
import type { DecideApprovalDeps } from '../ports/index.js';
import { decideApprovalCommand } from './commands/decide-approval.js';

export type WorkCommandDeps = DecideApprovalDeps & { readonly clock: Clock };

/**
 * Registers the work commands of the R1 demo cut: `decideApproval` (T11-013). `assignStep` is not
 * built under PRG-DEC-02. The command names no aggregate in `expected`, so no lock is registered.
 */
export function registerWorkCommands(
  registry: CommandRegistry,
  deps: WorkCommandDeps,
): CommandRegistry {
  return registry.register(decideApprovalCommand(deps, createWorkRepos(deps.clock)));
}
