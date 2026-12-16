import type {
  AuditEventView,
  AuditQueryEventView,
  ExecutionTimelineEntry,
  RejectedAttemptView,
} from '@procedureos/contracts';
import { summarizePayload } from './payload-allowlist.js';

type Refs = AuditQueryEventView['refs'];

const refsOf = (event: AuditEventView): Refs => {
  const subject = (type: string): string | undefined =>
    event.refs.subjects.find((s) => s.type === type)?.id;
  const stepId = subject('step');
  const decisionId = subject('decision');
  return {
    ...(event.refs.executionId === null ? {} : { runId: event.refs.executionId }),
    ...(event.refs.procedureVersionId === null
      ? {}
      : { procedureVersionId: event.refs.procedureVersionId }),
    ...(stepId === undefined ? {} : { stepId }),
    ...(decisionId === undefined ? {} : { decisionId }),
  };
};

const actorOf = (event: AuditEventView) => ({
  type: event.principal.type,
  ref: event.principal.ref,
});

export const isRejection = (event: AuditEventView): boolean =>
  event.kind === 'REJECTION' || event.result === 'REJECTED';

/** An audit event as the query shows it: allow-listed summary only, never the payload. */
export function toAuditQueryView(event: AuditEventView): AuditQueryEventView {
  return {
    id: event.id,
    eventType: event.command ?? event.action,
    occurredAt: event.occurredAt,
    actor: actorOf(event),
    result: isRejection(event) ? 'REJECTED' : 'SUCCEEDED',
    ...(event.aggregate === null
      ? {}
      : {
          aggregate: {
            type: event.aggregate.type,
            id: event.aggregate.id,
            ...(event.aggregate.revision === null ? {} : { revision: event.aggregate.revision }),
          },
        }),
    refs: refsOf(event),
    summary: summarizePayload(event.command ?? event.action, event.payload),
    correlationId: event.correlationId,
  };
}

export function toRejectedAttempt(event: AuditEventView): RejectedAttemptView {
  return {
    attemptedAt: event.occurredAt,
    command: event.command ?? event.action,
    code: event.errorCode ?? 'INTERNAL_ERROR',
    messageKey: `pos.error.${event.errorCode ?? 'INTERNAL_ERROR'}`,
    surface: event.surface,
    principal: actorOf(event),
    correlationId: event.correlationId,
  };
}

/**
 * The run's timeline: state changes and successful commands, plus rejected attempts when asked,
 * in `(occurredAt, seq)` order. An event type with no allow-list entry still appears, with an
 * empty summary.
 */
export function buildTimeline(
  events: readonly AuditEventView[],
  includeRejected: boolean,
): ExecutionTimelineEntry[] {
  const ordered = [...events].sort((a, b) =>
    a.occurredAt === b.occurredAt
      ? BigInt(a.seq) < BigInt(b.seq)
        ? -1
        : 1
      : a.occurredAt < b.occurredAt
        ? -1
        : 1,
  );
  const entries: ExecutionTimelineEntry[] = [];
  for (const event of ordered) {
    if (isRejection(event)) {
      if (!includeRejected) continue;
      entries.push({
        at: event.occurredAt,
        kind: 'REJECTED_ATTEMPT',
        eventType: event.command ?? event.action,
        actor: actorOf(event),
        refs: refsOf(event),
        summary: {},
        rejected: toRejectedAttempt(event),
        correlationId: event.correlationId,
      });
      continue;
    }
    entries.push({
      at: event.occurredAt,
      kind: event.kind === 'TRANSITION' ? 'STATE_CHANGE' : 'EVENT',
      eventType: event.command ?? event.action,
      actor: actorOf(event),
      refs: refsOf(event),
      summary: summarizePayload(event.command ?? event.action, event.payload),
      correlationId: event.correlationId,
    });
  }
  return entries;
}
