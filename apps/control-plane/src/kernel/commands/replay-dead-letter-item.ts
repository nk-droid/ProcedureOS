import { DeadLetterItemChange, ReplayDeadLetterItemPayload } from '@procedureos/contracts';
import { defineCommand, replayDeadLetterItem } from '@procedureos/kernel';
import type { KernelJobScheduler } from '@procedureos/kernel';
import { changed, lockedItem } from './dead-letter-item.js';

/** The `SYSTEM` audit action of every replay (S02 design §4.4). */
export const DLQ_REPLAY_AUDIT_ACTION = 'kernel.dlq.replay';

export type ReplayDeadLetterItemDeps = {
  /**
   * Over the task registry the worker runs, so the item's task is known here; its jobs are
   * scheduled in the command's transaction.
   */
  readonly scheduler: Pick<KernelJobScheduler, 'prepare' | 'schedule'>;
};

/**
 * `replayDeadLetterItem` (S02-DR-094, S02 design §4.4, §5.10; ADM-007): `OPEN` → `REPLAYING`. The
 * item's task is enqueued again as `replay:<dlqId>:<n>` with the task's own attempts (a fan-out's
 * outbox row goes back to the publisher instead), and its outcome resolves or reopens the item.
 * `tenant.admin`, users only, the item named in `expected`; a second click on a stale revision →
 * `CONFLICT_STALE_REVISION`, an item that is not `OPEN` or whose work cannot be enqueued →
 * `PRECONDITION_FAILED`.
 */
export function replayDeadLetterItemCommand(deps: ReplayDeadLetterItemDeps) {
  return defineCommand({
    name: 'replayDeadLetterItem',
    payload: ReplayDeadLetterItemPayload,
    result: DeadLetterItemChange,
    permission: 'tenant.admin',
    requireExpected: true,
    auditPayload: ReplayDeadLetterItemPayload,

    async handler(ctx, { dlqId }) {
      const item = await lockedItem(ctx, dlqId);
      const outcome = await replayDeadLetterItem(ctx.tx, item, {
        scheduler: deps.scheduler,
        now: ctx.now,
      });
      return changed(ctx, item, outcome, DLQ_REPLAY_AUDIT_ACTION);
    },
  });
}
