import { z } from 'zod';
import { zInstant } from '../validation/index.js';

/*
 * Background work health of the caller's tenant (S02 design §4.4; ADM-007): its jobs, its unpublished
 * events and its dead-letter items. Counts only, never payloads; never another tenant's.
 */

const count = z.number().int().min(0);
/** Seconds since the oldest waiting entry became due; `null` when nothing is waiting. */
const age = z.number().int().min(0).nullable();

/** `getBackgroundJobHealth` — `tenant.admin`; no parameters. */
export const GetBackgroundJobHealthParams = z.strictObject({});
export type GetBackgroundJobHealthParams = z.output<typeof GetBackgroundJobHealthParams>;

export const BackgroundJobHealth = z.strictObject({
  jobs: z.strictObject({
    /** Scheduled and not running, due or not. */
    pending: count,
    running: count,
    /**
     * Jobs that failed for good in the last 24 hours: dead-lettered, or given up by the job queue
     * itself after its own retries.
     */
    failedLast24h: count,
    oldestPendingAgeSeconds: age,
  }),
  outbox: z.strictObject({
    /** Events committed and not yet handed to their consumers. */
    pending: count,
    oldestPendingAgeSeconds: age,
  }),
  deadLetters: z.strictObject({ open: count, replaying: count }),
  measuredAt: zInstant,
});
export type BackgroundJobHealth = z.output<typeof BackgroundJobHealth>;
