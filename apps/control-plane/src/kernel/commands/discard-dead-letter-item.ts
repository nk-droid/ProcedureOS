import {
  DeadLetterItemChange,
  DiscardDeadLetterItemPayload,
  evaluatedPrincipalOf,
} from '@procedureos/contracts';
import { defineCommand, discardDeadLetterItem } from '@procedureos/kernel';
import { changed, lockedItem } from './dead-letter-item.js';

/** The `SYSTEM` audit action of every discard (S02 design §4.4). */
export const DLQ_DISCARD_AUDIT_ACTION = 'kernel.dlq.discard';

/**
 * `discardDeadLetterItem` (S02-DR-094, S02 design §4.4, §5.10; ADM-007): `OPEN` → `DISCARDED`
 * with the reason (10 to 500 characters) as the item's resolution note and the caller as who
 * resolved it. `tenant.admin`, users only, the item named in `expected`. The reason is kept on
 * the item and in the `COMMAND` audit payload.
 */
export function discardDeadLetterItemCommand() {
  return defineCommand({
    name: 'discardDeadLetterItem',
    payload: DiscardDeadLetterItemPayload,
    result: DeadLetterItemChange,
    permission: 'tenant.admin',
    requireExpected: true,
    auditPayload: DiscardDeadLetterItemPayload,

    async handler(ctx, { dlqId, reason }) {
      const item = await lockedItem(ctx, dlqId);
      const outcome = await discardDeadLetterItem(ctx.tx, item, {
        reason,
        resolvedBy: evaluatedPrincipalOf(ctx.trusted.principal),
        now: ctx.now,
      });
      return changed(ctx, item, outcome, DLQ_DISCARD_AUDIT_ACTION);
    },
  });
}
