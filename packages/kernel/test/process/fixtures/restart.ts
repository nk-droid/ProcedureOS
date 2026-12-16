import { CommandRejected, buildEventRegistry, defineEvent } from '@procedureos/contracts';
import type { Tx } from '@procedureos/contracts';
import { z } from 'zod';
import { txClient, txTenant } from '../../../src/db/tx.js';
import { defineTask } from '../../../src/jobs/define-task.js';
import type { TaskSpec } from '../../../src/jobs/define-task.js';

/**
 * What the worker-restart proof (T02-039) and its worker (`restart-worker.ts`) share: a counting
 * task, which counts through an internal command dispatched with the job's idempotency key, a
 * counting consumer, the effects table both count in, and the kill points.
 */

/** Where an armed worker stops until the test SIGKILLs it (`restart-worker.ts`). */
export const KILL_POINTS = [
  /** The count command's transaction is open, its effect written, not committed. */
  'job.in-tx',
  /** The count command committed; the job has not completed. */
  'job.after-commit',
  /** The delivery's transaction is open, the consumer's effect written, not committed. */
  'delivery.in-tx',
  /** The delivery committed; its job has not completed. */
  'delivery.after-commit',
  /** The publisher added the target event's delivery job; its batch has not committed. */
  'publish.after-add-job',
  /** The publisher committed the batch holding the target event. */
  'publish.after-commit',
  /** The dead-letter transaction recorded the item, not committed. */
  'dlq.in-tx',
  /** The dead-letter transaction committed; the job has not completed. */
  'dlq.after-commit',
] as const;
export type KillPoint = (typeof KILL_POINTS)[number];

export const COUNT_TASK = 'proc.count';
export const COUNT_COMMAND = 'procCount';
export const COUNTER_CONSUMER = 'proc-counter';

export const CountPayload = z.strictObject({
  label: z.string().min(1).max(64),
  /** Refused at once: the job is dead-lettered. */
  fail: z.boolean().optional(),
});
export type CountPayload = z.output<typeof CountPayload>;

/** The counting task; the worker supplies the handler and hooks, the test only schedules. */
export const countTask = (
  spec: Pick<TaskSpec<typeof CountPayload, 'TENANT'>, 'handler' | 'onDeadLetter'>,
) =>
  defineTask({
    key: COUNT_TASK,
    payload: CountPayload,
    scope: 'TENANT',
    maxAttempts: 3,
    backoff: { baseMs: 200, capMs: 1_000 },
    timeoutMs: 30_000,
    ...spec,
  });

export const ProcedureCreated = defineEvent({
  type: 'ProcedureCreated',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({ procedureId: z.string().max(64) }),
});

export const EVENTS = buildEventRegistry([ProcedureCreated, CommandRejected]);

/**
 * One row per counted job (`job`, its label) and delivered event (`event`, its ID). `applied`
 * counts every application: the effects are not idempotent on their own.
 */
export const EFFECTS_SQL = `
  CREATE TABLE public.proc_effects (
    tenant_id text NOT NULL, kind text NOT NULL, key text NOT NULL,
    applied integer NOT NULL DEFAULT 1, PRIMARY KEY (tenant_id, kind, key));
  SELECT kernel.apply_tenant_rls('public.proc_effects');
  SELECT kernel.apply_mutable('public.proc_effects');`;

/** Counts one application of `key` in the transaction's tenant; a second one counts two. */
export async function applyEffect(tx: Tx, kind: 'job' | 'event', key: string): Promise<void> {
  await txClient(tx).query(
    `INSERT INTO public.proc_effects (tenant_id, kind, key) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id, kind, key) DO UPDATE SET applied = proc_effects.applied + 1`,
    [txTenant(tx), kind, key],
  );
}

/** mulberry32: a small seeded PRNG, so a seed replays the same plan. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** One crash: the work committed before the armed worker starts, and where it is killed. */
export type Round = {
  readonly point: KillPoint;
  /** Count jobs in scheduling order; `fail` ones are dead-lettered. */
  readonly jobs: readonly { readonly label: string; readonly fail: boolean }[];
  /** `ProcedureCreated` events committed in one transaction. */
  readonly events: number;
  /** The job (job and dlq points) or event (delivery and publish points) the kill targets. */
  readonly target: number;
};

/**
 * A round per kill point, in a seeded order, each with a seeded amount of other work around its
 * target, so the kill lands mid-stream: earlier work completes, later work is still pending.
 */
export function restartPlan(seed: number): Round[] {
  const random = seededRandom(seed);
  const between = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
  const points = [...KILL_POINTS];
  for (let i = points.length - 1; i > 0; i -= 1) {
    const j = between(0, i);
    [points[i], points[j]] = [points[j]!, points[i]!];
  }
  return points.map((point, round) => {
    const jobCount = between(2, 5);
    const events = between(2, 5);
    const failing = point.startsWith('dlq.');
    const jobTarget = between(0, jobCount - 1);
    const jobs = Array.from({ length: jobCount }, (_, i) => ({
      label: `cnt-${String(seed)}-${String(round)}-${String(i)}`,
      // The target fails exactly when the point is a dead-letter one; the rest by chance.
      fail: i === jobTarget ? failing : random() < 0.25,
    }));
    const onEvents = point.startsWith('delivery.') || point.startsWith('publish.');
    return { point, jobs, events, target: onEvents ? between(0, events - 1) : jobTarget };
  });
}
