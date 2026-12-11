import { z } from 'zod';
import { DataOrigin } from '../enums.js';
import { zId, zInstant, zSafeText } from '../validation/index.js';

/*
 * Dead-letter items (S02-DR-094, S02 design §3.5, §4.4, §5.10; ADM-007, INT-009). Work the kernel
 * gave up on — a job after its last attempt, an event delivery, an outbox fan-out, the processing
 * of an inbound event — is parked as an item that a tenant admin replays or discards. Items of
 * platform jobs have no tenant and are handled by operators (ops CLI) only.
 */

/** The aggregate name of an item in `expected` and revision keys (`dead_letter_item:<id>`). */
export const DEAD_LETTER_ITEM_AGGREGATE = 'dead_letter_item';

export const DEAD_LETTER_STATUSES = ['OPEN', 'REPLAYING', 'RESOLVED', 'DISCARDED'] as const;
/**
 * `OPEN`: waiting for a decision. `REPLAYING`: re-enqueued, the outcome is pending. `RESOLVED`: the
 * replay succeeded. `DISCARDED`: closed by an admin with a reason.
 */
export type DeadLetterStatus = (typeof DEAD_LETTER_STATUSES)[number];

export const DEAD_LETTER_SOURCE_KINDS = [
  'JOB',
  'EVENT_DELIVERY',
  'OUTBOX_FANOUT',
  'INBOUND_EVENT',
] as const;
export type DeadLetterSourceKind = (typeof DEAD_LETTER_SOURCE_KINDS)[number];

export const DEAD_LETTER_ERROR_CLASSES = ['TRANSIENT', 'PERMANENT', 'TIMEOUT', 'CRASH'] as const;
export type DeadLetterErrorClass = (typeof DEAD_LETTER_ERROR_CLASSES)[number];

/** Task keys, e.g. `integration.dispatch`. */
const zTaskKey = z
  .string()
  .max(128)
  .regex(/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/);

/** Why an item is discarded (S02-DR-094): 10 to 500 characters. */
export const zDiscardReason = zSafeText(500, { min: 10 });

/**
 * `replayDeadLetterItem` — `tenant.admin`. Re-enqueues an `OPEN` item's work; the envelope names
 * the item in `expected` (`{ aggregate: 'dead_letter_item', id, revision }`).
 */
export const ReplayDeadLetterItemPayload = z.strictObject({ dlqId: zId('dlq') });
export type ReplayDeadLetterItemPayload = z.output<typeof ReplayDeadLetterItemPayload>;

/** `discardDeadLetterItem` — `tenant.admin`. Closes an `OPEN` item; `expected` as for replays. */
export const DiscardDeadLetterItemPayload = z.strictObject({
  dlqId: zId('dlq'),
  reason: zDiscardReason,
});
export type DiscardDeadLetterItemPayload = z.output<typeof DiscardDeadLetterItemPayload>;

/** The item after `replayDeadLetterItem` (`REPLAYING`) or `discardDeadLetterItem` (`DISCARDED`). */
export const DeadLetterItemChange = z.strictObject({
  dlqId: zId('dlq'),
  status: z.enum(DEAD_LETTER_STATUSES),
  revision: z.number().int().min(1),
});
export type DeadLetterItemChange = z.output<typeof DeadLetterItemChange>;

/** `listDeadLetterItems` — `tenant.admin`; the tenant's items, newest first. */
export const ListDeadLetterItemsParams = z.strictObject({
  status: z.enum(DEAD_LETTER_STATUSES).optional(),
  sourceKind: z.enum(DEAD_LETTER_SOURCE_KINDS).optional(),
  task: zTaskKey.optional(),
});
export type ListDeadLetterItemsParams = z.output<typeof ListDeadLetterItemsParams>;

/** One item as `listDeadLetterItems` shows it; the payload it would replay is never shown. */
export const DeadLetterItemView = z.strictObject({
  id: zId('dlq'),
  sourceKind: z.enum(DEAD_LETTER_SOURCE_KINDS),
  task: zTaskKey,
  consumerKey: z.string().max(160).optional(),
  jobKey: z.string().max(220).optional(),
  outboxEventId: zId('obx').optional(),
  inboundEventId: zId('ibe').optional(),
  /** Logical attempts the latest run consumed. */
  attempts: z.number().int().min(0),
  firstFailedAt: zInstant,
  lastFailedAt: zInstant,
  /** A catalog code, `TASK_TIMEOUT`, `WORKER_CRASH` or `PERMANENT:<CODE>`. */
  lastErrorCode: z.string().max(80),
  lastErrorClass: z.enum(DEAD_LETTER_ERROR_CLASSES),
  /** `sha256:` of error name, code and top stack frame: groups items that failed alike. */
  errorFingerprint: z.string().max(71),
  status: z.enum(DEAD_LETTER_STATUSES),
  replayCount: z.number().int().min(0),
  /** The discard reason. */
  resolutionNote: z.string().max(500).optional(),
  /** `user:<accountId>`, `job:<jobKey>` or `ops:<operator>`. */
  resolvedBy: z.string().max(400).optional(),
  resolvedAt: zInstant.optional(),
  correlationId: zId('cor'),
  dataOrigin: DataOrigin,
  /** Name it in `expected` to replay or discard the item. */
  revision: z.number().int().min(1),
  createdAt: zInstant,
  updatedAt: zInstant,
});
export type DeadLetterItemView = z.output<typeof DeadLetterItemView>;
