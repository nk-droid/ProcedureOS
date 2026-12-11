import { parseInstant } from '@procedureos/contracts';
import type { CorrelationId, IdGenerator, Instant } from '@procedureos/contracts';
import { parseCronItems } from 'graphile-worker';
import type { ParsedCronItem, TimestampDigest } from 'graphile-worker';
import { z } from 'zod';
import { TASK_KEY_PATTERN } from './define-task.js';
import type { AnyTaskDefinition, TaskRegistry } from './define-task.js';
import { PHYSICAL_MAX_ATTEMPTS } from './scheduler.js';
import type { JobEnvelope, JobMeta } from './scheduler.js';

/**
 * Cron items (S02 design §5.12; S02-DR-090). A module declares a recurring job once with
 * {@link defineCron}; the worker's runner turns the sealed {@link CronRegistry} into Graphile
 * crontab items. Each tick runs once across all worker instances: Graphile records the last tick
 * per item in `_private_known_crontabs` and adds the tick's job only on the instance whose update
 * advances it (SPK-04 Q05). A cron runs a `PLATFORM` task; cron tasks that act per tenant fan out
 * through their owner's service API.
 *
 * Graphile adds a tick's job with its own payload (`_cron`), not the kernel envelope, so the runner
 * converts it with {@link cronTickEnvelope} before the task wrapper runs it: the tick becomes the
 * logical job `cron:<key>:<tick>`, with logical attempts and dead-lettering like any other job.
 */

/** e.g. `kernel.workers.sweep`; the Graphile crontab identifier. */
export const CRON_KEY_PATTERN = TASK_KEY_PATTERN;
/** Five-field crontab schedules, UTC, minute resolution (Graphile Worker). */
export const CRON_SCHEDULE_PATTERN = /^\S+( \S+){4}$/;
/** How far back a cron may backfill ticks missed while no worker ran. */
export const MAX_CRON_BACKFILL_MS = 7 * 24 * 60 * 60 * 1000;
/** How far back {@link missedCronTicks} looks; older gaps are reported as this many minutes. */
export const MAX_MISSED_TICK_LOOKBACK_MS = 31 * 24 * 60 * 60 * 1000;
/**
 * Ticks this close to a worker's start are not reported missed: another instance may be adding
 * them at that moment.
 */
export const MISSED_TICK_GRACE_MS = 5_000;

const MINUTE_MS = 60_000;

/** What a module declares; {@link defineCron} validates it and applies defaults. */
export type CronSpec = {
  readonly key: string;
  /** Crontab schedule in UTC, e.g. `0 2 * * *`. */
  readonly schedule: string;
  /** A registered `PLATFORM` task. */
  readonly task: string;
  /** The task payload of every tick; validated against the task's schema. Default `{}`. */
  readonly payload?: unknown;
  /**
   * Ticks missed while no worker ran are added at start if this recent; default 0 (skipped).
   * Graphile's backfill is not exercised yet [VERIFY: SPK-04].
   */
  readonly backfillPeriodMs?: number;
};

/** A validated cron item with defaults applied. Frozen. */
export type CronDefinition = {
  readonly key: string;
  readonly schedule: string;
  readonly task: string;
  readonly payload: unknown;
  readonly backfillPeriodMs: number;
  /** Whether a tick at `at` (a whole UTC minute) is due. */
  matches(at: Date): boolean;
};

/** A cron definition is invalid; raised while composing the process. */
export class CronDefinitionError extends Error {
  readonly cron: string;

  constructor(cron: string, problem: string) {
    super(`cron ${cron}: ${problem}`);
    this.name = 'CronDefinitionError';
    this.cron = cron;
  }
}

const digest = (at: Date): TimestampDigest => ({
  min: at.getUTCMinutes(),
  hour: at.getUTCHours(),
  date: at.getUTCDate(),
  month: at.getUTCMonth() + 1,
  dow: at.getUTCDay(),
});

/**
 * Declares a cron item once (S02 design §4.2). Throws {@link CronDefinitionError} for an invalid
 * key, schedule, task key or backfill period; the task itself is checked by
 * {@link CronRegistry.checkTasks}.
 */
export function defineCron(spec: CronSpec): CronDefinition {
  const key = spec.key;
  const fail = (problem: string) => new CronDefinitionError(key, problem);
  if (typeof key !== 'string' || key.length > 128 || !CRON_KEY_PATTERN.test(key)) {
    throw fail('key must look like module.cron (lowercase, dot-separated, at most 128 characters)');
  }
  if (typeof spec.task !== 'string' || !TASK_KEY_PATTERN.test(spec.task)) {
    throw fail('task must be a task key');
  }
  const schedule = spec.schedule;
  if (
    typeof schedule !== 'string' ||
    schedule.length > 100 ||
    !CRON_SCHEDULE_PATTERN.test(schedule)
  ) {
    throw fail('schedule must be a five-field crontab schedule');
  }
  let item: ParsedCronItem;
  try {
    [item] = parseCronItems([{ task: spec.task, match: schedule, identifier: key }]) as [
      ParsedCronItem,
    ];
  } catch {
    throw fail('schedule must be a five-field crontab schedule');
  }
  const backfillPeriodMs = spec.backfillPeriodMs ?? 0;
  if (
    !Number.isInteger(backfillPeriodMs) ||
    backfillPeriodMs < 0 ||
    backfillPeriodMs > MAX_CRON_BACKFILL_MS
  ) {
    throw fail('backfillPeriodMs must be an integer from 0 to 7 days');
  }
  const match = item.match;
  return Object.freeze({
    key,
    schedule,
    task: spec.task,
    payload: spec.payload ?? {},
    backfillPeriodMs,
    matches: (at: Date) => match(digest(at)),
  });
}

/**
 * Every cron item the worker runs (S02-DR-090). Filled while composing the process, then sealed;
 * the runner reads it at start.
 */
export class CronRegistry {
  readonly #definitions = new Map<string, CronDefinition>();
  #sealed = false;

  register(definition: CronDefinition): this {
    if (this.#sealed) throw new CronDefinitionError(definition.key, 'the registry is sealed');
    if (!Object.isFrozen(definition)) {
      throw new CronDefinitionError(definition.key, 'use defineCron() to declare cron items');
    }
    if (this.#definitions.has(definition.key)) {
      throw new CronDefinitionError(definition.key, 'is already registered');
    }
    this.#definitions.set(definition.key, definition);
    return this;
  }

  seal(): this {
    this.#sealed = true;
    return this;
  }

  get sealed(): boolean {
    return this.#sealed;
  }

  get(key: string): CronDefinition | undefined {
    return this.#definitions.get(key);
  }

  /** Cron keys in code-unit order. */
  keys(): readonly string[] {
    return Object.freeze([...this.#definitions.keys()].sort());
  }

  definitions(): readonly CronDefinition[] {
    return Object.freeze(this.keys().flatMap((key) => this.#definitions.get(key) ?? []));
  }

  /**
   * Throws {@link CronDefinitionError} unless every cron's task is registered in `tasks`, is a
   * `PLATFORM` task and accepts the cron's payload.
   */
  checkTasks(tasks: TaskRegistry): void {
    for (const cron of this.#definitions.values()) {
      const task = tasks.get(cron.task);
      if (task === undefined) {
        throw new CronDefinitionError(cron.key, `${cron.task} is not a registered task`);
      }
      if (task.scope !== 'PLATFORM') {
        throw new CronDefinitionError(cron.key, `${cron.task} must be a PLATFORM task`);
      }
      if (!task.payload.safeParse(cron.payload).success) {
        throw new CronDefinitionError(cron.key, `payload does not match ${cron.task}`);
      }
    }
  }
}

/**
 * Graphile crontab items for `registry`. A tick's job carries the cron key and payload; Graphile
 * adds `_cron: { ts, backfilled }`. Physical attempts as for scheduled jobs: crashes and failed
 * hand-offs only.
 */
export function graphileCronItems(registry: CronRegistry): ParsedCronItem[] {
  return parseCronItems(
    registry.definitions().map((cron) => ({
      task: cron.task,
      match: cron.schedule,
      identifier: cron.key,
      options: { backfillPeriod: cron.backfillPeriodMs, maxAttempts: PHYSICAL_MAX_ATTEMPTS },
      payload: { [CRON_MARKER]: cron.key, data: cron.payload },
    })),
  );
}

const CRON_MARKER = '__posCron';

const CronPayloadSchema = z.looseObject({
  [CRON_MARKER]: z.string().max(128).regex(CRON_KEY_PATTERN),
  data: z.unknown(),
  _cron: z.looseObject({ ts: z.string().max(40), backfilled: z.boolean().optional() }),
});

/** One tick as its job starts. */
export type CronTick = {
  readonly key: string;
  readonly task: string;
  /** The tick's minute. */
  readonly scheduledFor: Instant;
  /** Added at worker start for a tick missed while no worker ran. */
  readonly backfilled: boolean;
  /** The logical job's key: `cron:<key>:<tick>`. */
  readonly jobKey: string;
  readonly correlationId: CorrelationId;
};

/**
 * The kernel envelope for a tick's job, or `null` when `payload` is not one Graphile added for a
 * cron item (the job was scheduled by the kernel and carries its envelope). The tick is the logical
 * job `cron:<key>:<tick>`: a crash re-runs it with the same key, so its retries are not doubled.
 */
export function cronTickEnvelope(
  payload: unknown,
  definition: AnyTaskDefinition,
  ids: IdGenerator,
): { readonly envelope: JobEnvelope; readonly tick: CronTick } | null {
  if (typeof payload !== 'object' || payload === null || '__pos' in payload) return null;
  const parsed = CronPayloadSchema.safeParse(payload);
  if (!parsed.success) return null;
  const ts = parseInstant(parsed.data._cron.ts);
  if (!ts.ok) return null;
  const key = parsed.data[CRON_MARKER];
  const correlationId = ids.next('cor');
  const jobKey = `cron:${key}:${ts.value}`;
  const meta: JobMeta = {
    v: 1,
    tenantId: null,
    correlationId,
    causationId: null,
    // A bare ULID, as the scheduler makes them.
    chainId: ids.next('cor').slice('cor_'.length),
    baseKey: jobKey,
    attempt: 1,
    maxAttempts: definition.maxAttempts,
    timeoutMs: definition.timeoutMs,
    backoff: { baseMs: definition.backoff.baseMs, capMs: definition.backoff.capMs },
    queue: null,
    priority: null,
  };
  return {
    envelope: { data: parsed.data.data, __pos: meta },
    tick: {
      key,
      task: definition.key,
      scheduledFor: ts.value,
      backfilled: parsed.data._cron.backfilled === true,
      jobKey,
      correlationId,
    },
  };
}

/**
 * Ticks of `cron` that no worker ran and Graphile will not backfill when a worker starts at
 * `start`: due after `since` (the item's last tick, or since it became known), older than its
 * backfill period and older than {@link MISSED_TICK_GRACE_MS}. Looks back at most
 * {@link MAX_MISSED_TICK_LOOKBACK_MS}.
 */
export function missedCronTicks(cron: CronDefinition, since: Date, start: Date): number {
  const until = start.getTime() - Math.max(cron.backfillPeriodMs, MISSED_TICK_GRACE_MS);
  const from = Math.max(since.getTime(), start.getTime() - MAX_MISSED_TICK_LOOKBACK_MS);
  // The first whole minute after `from`.
  let at = Math.floor(from / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
  let missed = 0;
  for (; at < until; at += MINUTE_MS) {
    if (cron.matches(new Date(at))) missed += 1;
  }
  return missed;
}
