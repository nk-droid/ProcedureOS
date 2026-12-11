import { DEAD_LETTER_ITEM_AGGREGATE } from '@procedureos/contracts';
import type { DeadLetterItemChange } from '@procedureos/contracts';
import { DomainRejection, fieldError, lockDeadLetterItem } from '@procedureos/kernel';
import type {
  DeadLetterChangeResult,
  HandlerContext,
  HandlerResult,
  StoredDeadLetterItem,
} from '@procedureos/kernel';

/**
 * What `replayDeadLetterItem` and `discardDeadLetterItem` share (S02 design §4.4, §5.10): the item
 * they change is the tenant's, named in `expected` and locked at S11, so a platform item or another
 * tenant's is `NOT_FOUND` there; and each change writes a `SYSTEM` audit row next to the command's
 * `COMMAND` row.
 */

/**
 * The item `dlqId`, locked at S11: naming another item in `expected` (or none) means the caller's
 * view is not of this one → `CONFLICT_STALE_REVISION`.
 */
export async function lockedItem(
  ctx: HandlerContext,
  dlqId: string,
): Promise<StoredDeadLetterItem> {
  if (!ctx.locked.has(`${DEAD_LETTER_ITEM_AGGREGATE}:${dlqId}`)) {
    throw new DomainRejection('CONFLICT_STALE_REVISION', {
      fieldErrors: [fieldError(['expected'], 'STALE')],
      reason: 'DLQ_ITEM_NOT_EXPECTED',
    });
  }
  const item = await lockDeadLetterItem(ctx.tx, dlqId);
  if (item === null) throw new DomainRejection('NOT_FOUND', { reason: 'DLQ_ITEM_NOT_FOUND' });
  return item;
}

/**
 * The command's result and its `SYSTEM` audit row `action`; a refusal (the item is not `OPEN`, or
 * its work cannot be enqueued again) → `PRECONDITION_FAILED` with the refusal as reason.
 */
export function changed(
  ctx: HandlerContext,
  item: StoredDeadLetterItem,
  outcome: DeadLetterChangeResult,
  action: string,
): HandlerResult<DeadLetterItemChange> {
  if (!outcome.ok) throw new DomainRejection('PRECONDITION_FAILED', { reason: outcome.reason });
  ctx.audit({
    kind: 'SYSTEM',
    action,
    aggregate: { type: DEAD_LETTER_ITEM_AGGREGATE, id: item.id, revision: outcome.revision },
    before: { state: item.status, revision: item.revision },
    after: { state: outcome.status, revision: outcome.revision },
  });
  return {
    result: { dlqId: item.id, status: outcome.status, revision: outcome.revision },
    revisions: { [`${DEAD_LETTER_ITEM_AGGREGATE}:${item.id}`]: outcome.revision },
  };
}
