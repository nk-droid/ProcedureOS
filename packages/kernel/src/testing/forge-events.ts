import { zInstant } from '@procedureos/contracts';
import { z } from 'zod';
import { UlidGenerator } from '../ids/ulid-generator.js';
import { defineTask } from '../jobs/define-task.js';
import type { TaskDefinition } from '../jobs/define-task.js';
import { ForgeEventJob, inboundDeadLetterItem } from '../inbound/forge-events.js';
import type { ForgeEventKindSpec } from '../inbound/forge-events.js';
import { InboundLedger } from '../inbound/ledger.js';
import type { InboundEvent, SettledInboundStatus } from '../inbound/ledger.js';

/**
 * A Forge product event kind for tests only (T02-038): S15 registers the real ones. It mimics a
 * page change: a page ID and version (S02-DR-096 ordering), and the platform's delivery ID when a
 * test sends one; without it the payload hash deduplicates (E-19).
 */
export const TEST_FORGE_EVENT_KIND = 'test-page-updated';
export const TEST_FORGE_EVENT_TASK = 'test.forge-event.process';

export const TestForgeEventPayload = z.strictObject({
  deliveryId: z
    .string()
    .max(64)
    .regex(/^[A-Za-z0-9:._-]+$/)
    .optional(),
  pageId: z.string().max(20).regex(/^\d+$/),
  version: z.number().int().min(0).max(1_000_000),
  occurredAt: zInstant.optional(),
});
export type TestForgeEventPayload = z.output<typeof TestForgeEventPayload>;

/** The test kind's registration, as S15 would write one. */
export function testForgeEventKind(
  overrides: Partial<ForgeEventKindSpec<typeof TestForgeEventPayload>> = {},
): ForgeEventKindSpec<typeof TestForgeEventPayload> {
  return {
    kind: TEST_FORGE_EVENT_KIND,
    schema: TestForgeEventPayload,
    processorTask: TEST_FORGE_EVENT_TASK,
    dedupeKey: (payload) => payload.deliveryId,
    ordering: (payload) => ({ key: `test_page:${payload.pageId}`, revision: payload.version }),
    occurredAt: (payload) => payload.occurredAt,
    ...overrides,
  };
}

/** A processed test event: the row as read, and how the processor settled it. */
export type ProcessedTestEvent = InboundEvent & { readonly settled: SettledInboundStatus };

/**
 * The test kind's processor task: reads the ledger row, settles it `PROCESSED`, or
 * `IGNORED_STALE` when a later version of the page was processed already, and reports it.
 */
export function testForgeEventTask(
  onProcessed: (event: ProcessedTestEvent) => void = () => undefined,
): TaskDefinition<typeof ForgeEventJob, 'TENANT'> {
  const ledger = new InboundLedger({ ids: new UlidGenerator() });
  return defineTask({
    key: TEST_FORGE_EVENT_TASK,
    payload: ForgeEventJob,
    scope: 'TENANT',
    maxAttempts: 3,
    handler: async (ctx, { inboundId }) => {
      const processed = await ctx.withTenantTx(async (tx) => {
        const event = await ledger.read(tx, inboundId);
        if (event?.status !== 'RECEIVED') return null;
        let settled: SettledInboundStatus = 'PROCESSED';
        if (event.ordering !== undefined) {
          await ledger.lockOrdering(tx, event.consumerKey, event.ordering.key);
          const last = await ledger.lastProcessedRevision(
            tx,
            event.consumerKey,
            event.ordering.key,
          );
          if (last !== null && event.ordering.revision <= last) settled = 'IGNORED_STALE';
        }
        await ledger.settle(tx, inboundId, settled);
        return { ...event, settled };
      });
      if (processed !== null) onProcessed(processed);
    },
    deadLetterItem: inboundDeadLetterItem,
  });
}
