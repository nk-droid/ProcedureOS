import { z } from 'zod';
import { isErrorCode } from '../errors.js';
import { zAnyId, zId, zInstant } from '../validation/index.js';

/*
 * Audit query and execution timeline contracts (S12 design §4.2, T12-027, AUD-008). Views carry
 * allow-listed summary fields only, never raw audit payloads, and the query result never counts
 * rows the caller cannot see.
 */

export const MAX_AUDIT_QUERY_SPAN_DAYS = 366;

export const QueryAuditEventsParams = z
  .strictObject({
    from: zInstant,
    until: zInstant,
    runId: zId('run').optional(),
    procedureId: zId('prc').optional(),
    procedureVersionId: zId('pv').optional(),
    principalRef: z.string().min(1).max(160).optional(),
    actions: z.array(z.string().min(1).max(64)).min(1).max(20).optional(),
    results: z
      .array(z.enum(['SUCCEEDED', 'REJECTED']))
      .min(1)
      .max(2)
      .optional(),
    correlationId: zId('cor').optional(),
    subject: z.strictObject({ type: z.string().max(64), id: zAnyId }).optional(),
  })
  .refine((p) => Date.parse(p.from) < Date.parse(p.until), {
    error: 'from must be before until',
    path: ['until'],
  })
  .refine(
    (p) => Date.parse(p.until) - Date.parse(p.from) <= MAX_AUDIT_QUERY_SPAN_DAYS * 86_400_000,
    { error: `The range spans at most ${String(MAX_AUDIT_QUERY_SPAN_DAYS)} days`, path: ['until'] },
  );
export type QueryAuditEventsParams = z.output<typeof QueryAuditEventsParams>;

export const AuditQueryEventView = z.strictObject({
  id: zId('aud'),
  eventType: z.string().max(64),
  occurredAt: zInstant,
  actor: z.strictObject({ type: z.string().max(32), ref: z.string().max(160) }).optional(),
  result: z.enum(['SUCCEEDED', 'REJECTED']),
  aggregate: z
    .strictObject({
      type: z.string().max(64),
      id: z.string().max(64),
      revision: z.number().int().optional(),
    })
    .optional(),
  refs: z.strictObject({
    runId: z.string().max(64).optional(),
    procedureVersionId: z.string().max(64).optional(),
    stepId: z.string().max(64).optional(),
    decisionId: z.string().max(64).optional(),
  }),
  /** Allow-listed fields of the event's payload; empty when its type has no allow-list entry. */
  summary: z.record(z.string().max(64), z.union([z.string().max(200), z.number(), z.boolean()])),
  correlationId: z.string().max(64),
});
export type AuditQueryEventView = z.output<typeof AuditQueryEventView>;

export const QueryAuditEventsResult = z.strictObject({
  items: z.array(AuditQueryEventView).max(200),
  /** Absent whenever filtering removed any row. */
  totalEstimate: z.number().int().min(0).optional(),
});
export type QueryAuditEventsResult = z.output<typeof QueryAuditEventsResult>;

export const GetExecutionTimelineParams = z.strictObject({
  runId: zId('run'),
  includeRejected: z.boolean().default(false),
});
export type GetExecutionTimelineParams = z.output<typeof GetExecutionTimelineParams>;

export const RejectedAttemptView = z.strictObject({
  attemptedAt: zInstant,
  command: z.string().max(64),
  code: z.string().max(64).refine(isErrorCode),
  messageKey: z.string().max(128),
  surface: z.string().max(32),
  principal: z.strictObject({ type: z.string().max(32), ref: z.string().max(160) }).optional(),
  correlationId: z.string().max(64),
});
export type RejectedAttemptView = z.output<typeof RejectedAttemptView>;

export const ExecutionTimelineEntry = z.strictObject({
  at: zInstant,
  kind: z.enum(['STATE_CHANGE', 'EVENT', 'REJECTED_ATTEMPT']),
  eventType: z.string().max(64),
  actor: z.strictObject({ type: z.string().max(32), ref: z.string().max(160) }).optional(),
  refs: AuditQueryEventView.shape.refs,
  summary: AuditQueryEventView.shape.summary,
  rejected: RejectedAttemptView.optional(),
  correlationId: z.string().max(64),
});
export type ExecutionTimelineEntry = z.output<typeof ExecutionTimelineEntry>;

export const GetExecutionTimelineResult = z.strictObject({
  entries: z.array(ExecutionTimelineEntry).max(1000),
});
export type GetExecutionTimelineResult = z.output<typeof GetExecutionTimelineResult>;

export const GetRejectedAttemptsParams = z.strictObject({ runId: zId('run') });
export const GetRejectedAttemptsResult = z.strictObject({
  items: z.array(RejectedAttemptView).max(500),
});

export const AUDIT_QUERIES = {
  queryAuditEvents: {
    permission: 'audit.read',
    params: QueryAuditEventsParams,
    result: QueryAuditEventsResult,
  },
  getExecutionTimeline: {
    permission: 'execution.read',
    params: GetExecutionTimelineParams,
    result: GetExecutionTimelineResult,
  },
  getRejectedAttempts: {
    permission: 'execution.read',
    params: GetRejectedAttemptsParams,
    result: GetRejectedAttemptsResult,
  },
} as const;
export type AuditQueryName = keyof typeof AUDIT_QUERIES;
