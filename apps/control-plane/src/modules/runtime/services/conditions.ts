import type {
  Clock,
  ConditionHandoff,
  ObligationConditionPort,
  PrefixedId,
  Tx,
} from '@procedureos/contracts';
import { DomainRejection, moduleDb } from '@procedureos/kernel';
import type { RuntimeTables } from '../repo/schema.js';

const db = (tx: Tx) => moduleDb<RuntimeTables>(tx);

/** The `condition_handoff` an obligation keeps (design §3.5); its key is the obligation's. */
type StoredHandoff = Omit<ConditionHandoff, 'obligationKey'> & {
  readonly qualificationRecordId?: string;
};

const sameHandoff = (a: unknown, b: StoredHandoff): boolean => {
  if (typeof a !== 'object' || a === null) return false;
  const stored = a as Record<string, unknown>;
  const keys = Object.keys(b) as (keyof StoredHandoff)[];
  return Object.keys(stored).length === keys.length && keys.every((k) => stored[k] === b[k]);
};

/**
 * S10's side of an ongoing qualification condition (S10-DR-049, design §3.5): once the decision
 * step completed, S13 hands each condition to its run's `QUALIFICATION_CONDITION` obligation with
 * the linked case, owner, due date and breach policy, attached to the qualification record the run
 * acknowledged. The obligation stays `ACTIVE`: run completion never satisfies a condition. The same
 * hand-off again is a no-op; another one for a handed-off condition is stale.
 */
export class RuntimeConditionHandoffs implements Pick<
  ObligationConditionPort,
  'recordConditionHandoff'
> {
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  async recordConditionHandoff(
    tx: Tx,
    req: { readonly obligationId: PrefixedId<'obl'>; readonly handoff: ConditionHandoff },
  ): Promise<void> {
    // RLS binds the read to the caller's tenant; the write repeats the row's tenant.
    const obligation = await db(tx)
      .selectFrom('execution_obligations')
      .select(['tenant_id', 'run_id', 'obligation_key', 'lifecycle', 'status', 'condition_handoff'])
      .where('id', '=', req.obligationId)
      .forUpdate()
      .executeTakeFirst();
    if (
      obligation?.lifecycle !== 'QUALIFICATION_CONDITION' ||
      obligation.obligation_key !== req.handoff.obligationKey
    ) {
      throw new DomainRejection('NOT_FOUND', { reason: 'CONDITION_OBLIGATION_NOT_FOUND' });
    }
    if (obligation.status !== 'ACTIVE') {
      throw new DomainRejection('CONFLICT_STALE_REVISION', { reason: 'CONDITION_NOT_ACTIVE' });
    }
    const run = await db(tx)
      .selectFrom('execution_runs')
      .select('final_decision_ack')
      .where('tenant_id', '=', obligation.tenant_id)
      .where('id', '=', obligation.run_id)
      .executeTakeFirst();
    const ack = run?.final_decision_ack as { readonly qualificationRecordId?: unknown } | null;
    const recordId = ack?.qualificationRecordId;
    const { linkedCaseRef, ownerRef, dueAt, breachPolicyRef } = req.handoff;
    const stored: StoredHandoff = {
      ...(typeof recordId === 'string' ? { qualificationRecordId: recordId } : {}),
      linkedCaseRef,
      ownerRef,
      dueAt,
      breachPolicyRef,
    };
    if (obligation.condition_handoff !== null) {
      if (sameHandoff(obligation.condition_handoff, stored)) return;
      throw new DomainRejection('CONFLICT_STALE_REVISION', {
        reason: 'CONDITION_ALREADY_HANDED_OFF',
      });
    }
    await db(tx)
      .updateTable('execution_obligations')
      .set((eb) => ({
        condition_handoff: JSON.stringify(stored),
        updated_at: new Date(this.#clock.now()),
        revision: eb('revision', '+', eb.lit(1).$castTo<string>()),
      }))
      .where('tenant_id', '=', obligation.tenant_id)
      .where('id', '=', req.obligationId)
      .execute();
  }
}
