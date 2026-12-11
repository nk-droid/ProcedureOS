import type { TxOptions } from '../../db/tx.js';
import type { CommandDefinition } from '../define-command.js';

/**
 * S7 (S02-DR-017): the command's transaction settings. `Database.withTenantTx` binds the tenant,
 * correlation and principal with `set_config` and sets `statement_timeout` and `lock_timeout`; a
 * pool or connection failure surfaces as `DEPENDENCY_UNAVAILABLE`. S14 owns retries.
 */
export function commandTxOptions(
  definition: Pick<CommandDefinition, 'isolation' | 'timeoutMs'>,
): TxOptions {
  return { isolation: definition.isolation, timeoutMs: definition.timeoutMs };
}
