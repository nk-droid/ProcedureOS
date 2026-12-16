import { formatInstant } from '@procedureos/contracts';
import type {
  Clock,
  Instant,
  PrefixedId,
  RuntimeTimerKind,
  RuntimeTimerStatus,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { RuntimeTables } from './schema.js';

export type RuntimeTimer = {
  readonly timerId: PrefixedId<'tmr'>;
  readonly runId: PrefixedId<'run'>;
  readonly stepId: PrefixedId<'stp'> | null;
  readonly kind: RuntimeTimerKind;
  readonly fireAt: Instant;
  readonly status: RuntimeTimerStatus;
};

export type NewRuntimeTimer = Omit<RuntimeTimer, 'status'> & {
  readonly payload?: Readonly<Record<string, unknown>>;
};

const db = (tx: Tx) => moduleDb<RuntimeTables>(tx);

type TimerRow = {
  id: string;
  run_id: string;
  step_id: string | null;
  kind: string;
  fire_at: Date;
  status: string;
};

function toTimer(row: TimerRow): RuntimeTimer {
  return {
    timerId: row.id as PrefixedId<'tmr'>,
    runId: row.run_id as PrefixedId<'run'>,
    stepId: row.step_id as PrefixedId<'stp'> | null,
    kind: row.kind as RuntimeTimerKind,
    fireAt: formatInstant(row.fire_at),
    status: row.status as RuntimeTimerStatus,
  };
}

const COLUMNS = ['id', 'run_id', 'step_id', 'kind', 'fire_at', 'status'] as const;

/**
 * `runtime_timers` (design §3.7): durable delayed work whose jobs the orchestrator schedules. A
 * timer row outlives a lost job, so the recovery sweep can re-enqueue it. Writers hold the run
 * lock first (S10-DR-081).
 */
export class RuntimeTimerRepository {
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  async insert(tx: Tx, tenantId: TenantId, timer: NewRuntimeTimer): Promise<void> {
    await db(tx)
      .insertInto('runtime_timers')
      .values({
        id: timer.timerId,
        tenant_id: tenantId,
        run_id: timer.runId,
        step_id: timer.stepId,
        kind: timer.kind,
        fire_at: timer.fireAt,
        job_key: `rt:tmr:${timer.timerId}`,
        payload: JSON.stringify(timer.payload ?? {}),
        updated_at: new Date(this.#clock.now()),
      })
      .execute();
  }

  /** `SELECT … FOR UPDATE`; `null` when not found. */
  async lock(tx: Tx, tenantId: TenantId, timerId: string): Promise<RuntimeTimer | null> {
    const row = await db(tx)
      .selectFrom('runtime_timers')
      .select(COLUMNS)
      .where('tenant_id', '=', tenantId)
      .where('id', '=', timerId)
      .forUpdate()
      .executeTakeFirst();
    return row === undefined ? null : toTimer(row);
  }

  /** Moves a `SCHEDULED` timer on; `false` when it was not `SCHEDULED` any more. */
  async settle(
    tx: Tx,
    tenantId: TenantId,
    timerId: string,
    to: Exclude<RuntimeTimerStatus, 'SCHEDULED'>,
    cancelledReason: string | null = null,
  ): Promise<boolean> {
    const now = new Date(this.#clock.now());
    const result = await db(tx)
      .updateTable('runtime_timers')
      .set((eb) => ({
        status: to,
        fired_at: to === 'FIRED' ? now : null,
        cancelled_reason: cancelledReason,
        updated_at: now,
        revision: eb('revision', '+', eb.lit(1).$castTo<string>()),
      }))
      .where('tenant_id', '=', tenantId)
      .where('id', '=', timerId)
      .where('status', '=', 'SCHEDULED')
      .executeTakeFirst();
    return result.numUpdatedRows === 1n;
  }

  /** `SCHEDULED` timers due before `before`, oldest first: their jobs may have been lost. */
  async listOverdue(
    tx: Tx,
    tenantId: TenantId,
    before: Instant,
    limit: number,
  ): Promise<RuntimeTimer[]> {
    const rows = await db(tx)
      .selectFrom('runtime_timers')
      .select(COLUMNS)
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'SCHEDULED')
      .where('fire_at', '<', new Date(before))
      .orderBy('fire_at')
      .orderBy('id')
      .limit(limit)
      .execute();
    return rows.map(toTimer);
  }
}
