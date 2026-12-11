import type { Clock, DeadLetterItemView, PrefixedId, Tx } from '@procedureos/contracts';
import { txClient, withKernelTx } from '../db/tx.js';
import type { Database } from '../db/tx.js';
import {
  DEAD_LETTER_VIEW_COLUMNS,
  deadLetterView,
  discardDeadLetterItem,
  lockDeadLetterItem,
  replayDeadLetterItem,
  resolvedByOperator,
} from './dead-letter.js';
import type {
  DeadLetterChangeResult,
  DeadLetterFilter,
  DeadLetterRow,
  ReplayOptions,
  StoredDeadLetterItem,
} from './dead-letter.js';

/** The most items one `pos-ops dlq list` prints. */
export const PLATFORM_DEAD_LETTER_LIST_MAX = 500;

export type PlatformDeadLettersOptions = {
  readonly db: Database;
  /** Over the registry every role composes, so that the item's task is known. */
  readonly scheduler: ReplayOptions['scheduler'];
  readonly clock: Clock;
};

/** The item as it was before an operator's change. */
export type PlatformDeadLetterBefore = Pick<
  DeadLetterItemView,
  'id' | 'sourceKind' | 'task' | 'status' | 'revision' | 'correlationId'
>;

/** What an operator's replay or discard did: nothing when there is no such platform item. */
export type PlatformDeadLetterOutcome =
  | { readonly found: false }
  | {
      readonly found: true;
      readonly before: PlatformDeadLetterBefore;
      readonly result: DeadLetterChangeResult;
    };

const LIST_PLATFORM = `
  SELECT ${DEAD_LETTER_VIEW_COLUMNS} FROM kernel.dead_letter_items
   WHERE tenant_id IS NULL AND ($1::text IS NULL OR status = $1)
     AND ($2::text IS NULL OR source_kind = $2) AND ($3::text IS NULL OR task = $3)
   ORDER BY created_at DESC, id DESC
   LIMIT $4`;

const before = (item: StoredDeadLetterItem): PlatformDeadLetterBefore => ({
  id: item.id,
  sourceKind: item.sourceKind,
  task: item.task,
  status: item.status,
  revision: item.revision,
  correlationId: item.correlationId,
});

/**
 * Platform dead-letter items (no tenant) for operators, `pos-ops dlq … --platform` (S02-DR-094,
 * S02 design §4.8): tenant admins never see them and operators never reach a tenant's. Each change
 * runs in one kernel transaction that locks the item, so concurrent operators serialize and the
 * later one finds it no longer `OPEN`. Platform items have no tenant audit trail: the caller logs
 * the change as `ops.action`.
 */
export class PlatformDeadLetters {
  readonly #db: Database;
  readonly #scheduler: ReplayOptions['scheduler'];
  readonly #clock: Clock;

  constructor(options: PlatformDeadLettersOptions) {
    this.#db = options.db;
    this.#scheduler = options.scheduler;
    this.#clock = options.clock;
  }

  /** Newest first, at most `limit` (1 to {@link PLATFORM_DEAD_LETTER_LIST_MAX}), no payloads. */
  list(filter: DeadLetterFilter, limit: number): Promise<DeadLetterItemView[]> {
    const fetch = Math.min(Math.max(Math.trunc(limit), 1), PLATFORM_DEAD_LETTER_LIST_MAX);
    return withKernelTx(this.#db, async (tx) => {
      const { rows } = await txClient(tx).query<DeadLetterRow>(LIST_PLATFORM, [
        filter.status ?? null,
        filter.sourceKind ?? null,
        filter.task ?? null,
        fetch,
      ]);
      return rows.map(deadLetterView);
    });
  }

  /** `OPEN` → `REPLAYING`: the item's task is enqueued again as `replay:<dlqId>:<n>`. */
  replay(dlqId: PrefixedId<'dlq'>): Promise<PlatformDeadLetterOutcome> {
    return this.#change(dlqId, (tx, item) =>
      replayDeadLetterItem(tx, item, { scheduler: this.#scheduler, now: this.#clock.now() }),
    );
  }

  /** `OPEN` → `DISCARDED`, resolved by `ops:<operator>` with `reason` (10 to 500 characters). */
  discard(
    dlqId: PrefixedId<'dlq'>,
    options: { readonly operator: string; readonly reason: string },
  ): Promise<PlatformDeadLetterOutcome> {
    return this.#change(dlqId, (tx, item) =>
      discardDeadLetterItem(tx, item, {
        reason: options.reason,
        resolvedBy: resolvedByOperator(options.operator),
        now: this.#clock.now(),
      }),
    );
  }

  #change(
    dlqId: PrefixedId<'dlq'>,
    apply: (tx: Tx, item: StoredDeadLetterItem) => Promise<DeadLetterChangeResult>,
  ): Promise<PlatformDeadLetterOutcome> {
    return withKernelTx(this.#db, async (tx) => {
      const item = await lockDeadLetterItem(tx, dlqId);
      if (item === null) return { found: false };
      return { found: true, before: before(item), result: await apply(tx, item) };
    });
  }
}
