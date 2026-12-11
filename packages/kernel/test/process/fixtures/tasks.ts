import { z } from 'zod';
import { defineTask } from '../../../src/jobs/define-task.js';

/** The task the process tests run: holds its worker for `holdMs` unless the attempt is aborted. */
export const HOLD_TASK = 'proc.hold';

export const HoldPayload = z.strictObject({
  label: z.string().min(1).max(64),
  holdMs: z.number().int().min(0).max(600_000),
});

export type HoldEvents = {
  readonly started: (label: string, attempt: number) => void;
  readonly finished: (label: string) => void;
  readonly aborted: (label: string) => void;
};

export const holdTask = (events?: HoldEvents) =>
  defineTask({
    key: HOLD_TASK,
    payload: HoldPayload,
    scope: 'PLATFORM',
    timeoutMs: 600_000,
    maxAttempts: 3,
    handler: (ctx, p) =>
      new Promise<void>((resolve, reject) => {
        events?.started(p.label, ctx.attempt);
        const timer = setTimeout(() => {
          events?.finished(p.label);
          resolve();
        }, p.holdMs);
        ctx.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            events?.aborted(p.label);
            reject(ctx.signal.reason as Error);
          },
          { once: true },
        );
      }),
  });
