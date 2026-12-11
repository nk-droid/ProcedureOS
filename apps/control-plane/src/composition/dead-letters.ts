import { deadLetterItemLock } from '@procedureos/kernel';
import type {
  AggregateLockRegistry,
  CommandRegistry,
  KernelJobScheduler,
} from '@procedureos/kernel';
import { discardDeadLetterItemCommand } from '../kernel/commands/discard-dead-letter-item.js';
import { replayDeadLetterItemCommand } from '../kernel/commands/replay-dead-letter-item.js';

export type DeadLetterCommandDeps = {
  /** Over the process's whole task registry (`composeTasks`), so replayed tasks are known. */
  readonly scheduler: Pick<KernelJobScheduler, 'prepare' | 'schedule'>;
};

/**
 * Registers `replayDeadLetterItem` and `discardDeadLetterItem` (T02-035; S02 design §4.4) with the
 * `dead_letter_item` lock they name in `expected`.
 */
export function registerDeadLetterCommands(
  registry: CommandRegistry,
  locks: AggregateLockRegistry,
  deps: DeadLetterCommandDeps,
): CommandRegistry {
  locks.register(deadLetterItemLock);
  return registry
    .register(replayDeadLetterItemCommand({ scheduler: deps.scheduler }))
    .register(discardDeadLetterItemCommand());
}
