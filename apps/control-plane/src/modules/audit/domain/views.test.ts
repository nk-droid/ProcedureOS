import type { AuditEventView } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { summarizePayload } from './payload-allowlist.js';
import { buildTimeline, toAuditQueryView } from './views.js';

const event = (over: Partial<AuditEventView>): AuditEventView =>
  ({
    id: 'aud_01M9ZM9ZGJ2QT1NHET2E2M6VV1',
    seq: '1',
    occurredAt: '2026-12-16T10:00:00.000Z',
    kind: 'COMMAND',
    action: 'submitEvidence',
    command: 'submitEvidence',
    result: 'SUCCEEDED',
    errorCode: null,
    principal: { type: 'USER', ref: 'acct-1' },
    surface: 'API',
    aggregate: null,
    refs: { executionId: 'run_01M9ZM9ZGJ2QT1NHET2E2M6VV1', procedureVersionId: null, subjects: [] },
    correlationId: 'cor_01M9ZM9ZGJ2QT1NHET2E2M6VV1',
    payload: null,
    ...over,
  }) as unknown as AuditEventView;

describe('payload allow-list', () => {
  it('keeps listed scalar fields only', () => {
    expect(
      summarizePayload('submitEvidence', {
        runId: 'run_1',
        obligationId: 'obl_1',
        content: { statement: 'secret' },
        stepId: 'stp_1',
      }),
    ).toEqual({ runId: 'run_1', obligationId: 'obl_1' });
  });

  it('is empty for an action with no entry, a non-object payload, or inherited keys', () => {
    expect(summarizePayload('somethingNew', { a: 1 })).toEqual({});
    expect(summarizePayload('toString', { a: 1 })).toEqual({});
    expect(summarizePayload('submitEvidence', 'text')).toEqual({});
    expect(summarizePayload('submitEvidence', null)).toEqual({});
  });

  it('truncates long values', () => {
    const out = summarizePayload('submitEvidence', { runId: 'x'.repeat(500) });
    expect(String(out['runId'])).toHaveLength(200);
  });
});

describe('timeline', () => {
  const rejected = event({
    seq: '2',
    kind: 'REJECTION',
    result: 'REJECTED',
    errorCode: 'DECISION_SUPERSEDED',
    payload: { content: 'x' },
  });
  const ok1 = event({ seq: '3', occurredAt: '2026-12-16T09:00:00.000Z' as never });
  const unknown = event({ seq: '4', action: 'newThing', command: 'newThing', payload: { a: 1 } });

  it('orders by time then sequence and hides rejected attempts unless asked', () => {
    const hidden = buildTimeline([rejected, unknown, ok1], false);
    expect(hidden.map((e) => e.eventType)).toEqual(['submitEvidence', 'newThing']);
    const shown = buildTimeline([rejected, unknown, ok1], true);
    expect(shown.map((e) => e.kind)).toEqual(['EVENT', 'REJECTED_ATTEMPT', 'EVENT']);
  });

  it('keeps an unlisted event type with an empty summary', () => {
    const entry = buildTimeline([unknown], false)[0];
    expect(entry?.summary).toEqual({});
  });

  it('never echoes the payload of a rejected attempt', () => {
    const entry = buildTimeline([rejected], true)[0];
    expect(JSON.stringify(entry)).not.toContain('"content"');
    expect(entry?.rejected?.code).toBe('DECISION_SUPERSEDED');
  });

  it('maps an audit row to the query view without raw payload', () => {
    const view = toAuditQueryView(event({ payload: { runId: 'run_1', secret: 's' } }));
    expect(view.summary).toEqual({ runId: 'run_1' });
    expect(JSON.stringify(view)).not.toContain('secret');
  });
});
