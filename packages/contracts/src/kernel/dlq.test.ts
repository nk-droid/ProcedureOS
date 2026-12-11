import { describe, expect, it } from 'vitest';
import {
  DeadLetterItemChange,
  DeadLetterItemView,
  DiscardDeadLetterItemPayload,
  ListDeadLetterItemsParams,
  ReplayDeadLetterItemPayload,
} from './dlq.js';
import { BackgroundJobHealth, GetBackgroundJobHealthParams } from './jobs.js';

const DLQ_ID = 'dlq_01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const COR_ID = 'cor_01JF3Z8Q4M7N2P5R6S9T0V1W2X';
const AT = '2026-12-12T10:00:00.000Z';

describe('replayDeadLetterItem and discardDeadLetterItem (S02-DR-094)', () => {
  it('name the item by its dlq_ ID and nothing else', () => {
    expect(ReplayDeadLetterItemPayload.safeParse({ dlqId: DLQ_ID }).success).toBe(true);
    expect(ReplayDeadLetterItemPayload.safeParse({ dlqId: 'ffl_x' }).success).toBe(false);
    expect(
      ReplayDeadLetterItemPayload.safeParse({ dlqId: DLQ_ID, tenantId: 'tnt_x' }).success,
    ).toBe(false);
  });

  it('discard needs a reason of 10 to 500 safe characters', () => {
    const reason = 'Connection was removed for good';
    expect(DiscardDeadLetterItemPayload.safeParse({ dlqId: DLQ_ID, reason }).success).toBe(true);
    expect(DiscardDeadLetterItemPayload.safeParse({ dlqId: DLQ_ID }).success).toBe(false);
    expect(
      DiscardDeadLetterItemPayload.safeParse({ dlqId: DLQ_ID, reason: 'too short' }).success,
    ).toBe(false);
    expect(
      DiscardDeadLetterItemPayload.safeParse({ dlqId: DLQ_ID, reason: 'x'.repeat(501) }).success,
    ).toBe(false);
    expect(
      DiscardDeadLetterItemPayload.safeParse({ dlqId: DLQ_ID, reason: 'Removed\u0000for good' })
        .success,
    ).toBe(false);
  });

  it('answer with the item status and revision', () => {
    expect(
      DeadLetterItemChange.safeParse({ dlqId: DLQ_ID, status: 'REPLAYING', revision: 2 }).success,
    ).toBe(true);
    expect(
      DeadLetterItemChange.safeParse({ dlqId: DLQ_ID, status: 'RETRYING', revision: 2 }).success,
    ).toBe(false);
  });
});

describe('listDeadLetterItems', () => {
  it('filters by status, source kind and task', () => {
    expect(ListDeadLetterItemsParams.safeParse({}).success).toBe(true);
    expect(
      ListDeadLetterItemsParams.safeParse({
        status: 'OPEN',
        sourceKind: 'EVENT_DELIVERY',
        task: 'pos.event.deliver',
      }).success,
    ).toBe(true);
    expect(ListDeadLetterItemsParams.safeParse({ task: 'Not A Task' }).success).toBe(false);
    expect(ListDeadLetterItemsParams.safeParse({ tenantId: 'tnt_x' }).success).toBe(false);
  });

  it('shows an item without the payload it would replay', () => {
    const view = {
      id: DLQ_ID,
      sourceKind: 'JOB',
      task: 'integration.dispatch',
      jobKey: 'ijb_1',
      attempts: 10,
      firstFailedAt: AT,
      lastFailedAt: AT,
      lastErrorCode: 'PERMANENT:CONNECTION_REVOKED',
      lastErrorClass: 'PERMANENT',
      errorFingerprint: `sha256:${'0'.repeat(64)}`,
      status: 'OPEN',
      replayCount: 0,
      correlationId: COR_ID,
      dataOrigin: 'LIVE',
      revision: 1,
      createdAt: AT,
      updatedAt: AT,
    };
    expect(DeadLetterItemView.safeParse(view).success).toBe(true);
    expect(DeadLetterItemView.safeParse({ ...view, originalPayload: {} }).success).toBe(false);
    expect(DeadLetterItemView.safeParse({ ...view, status: 'FAILED' }).success).toBe(false);
  });
});

describe('getBackgroundJobHealth', () => {
  it('takes no parameters and answers with counts and ages only', () => {
    expect(GetBackgroundJobHealthParams.safeParse({}).success).toBe(true);
    expect(GetBackgroundJobHealthParams.safeParse({ tenantId: 'tnt_x' }).success).toBe(false);
    const health = {
      jobs: { pending: 3, running: 1, failedLast24h: 0, oldestPendingAgeSeconds: 12 },
      outbox: { pending: 0, oldestPendingAgeSeconds: null },
      deadLetters: { open: 2, replaying: 0 },
      measuredAt: AT,
    };
    expect(BackgroundJobHealth.safeParse(health).success).toBe(true);
    expect(
      BackgroundJobHealth.safeParse({ ...health, deadLetters: { open: -1, replaying: 0 } }).success,
    ).toBe(false);
  });
});
