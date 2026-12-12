import type { BackgroundJobHealth, DeadLetterItemView, Instant } from '@procedureos/contracts';

/** Background job health and dead-letter fixtures for the Jobs section tests (T17-032). */

const at = (value: string) => value as Instant;
const ulid = (seed: string) => seed.padEnd(26, '0');

export const MEASURED_AT = at('2026-12-11T12:00:00.000Z');

export const HEALTH: BackgroundJobHealth = {
  jobs: { pending: 4, running: 1, failedLast24h: 2, oldestPendingAgeSeconds: 9_600 },
  outbox: { pending: 0, oldestPendingAgeSeconds: null },
  deadLetters: { open: 2, replaying: 1 },
  measuredAt: MEASURED_AT,
};

export function deadLetter(overrides: Partial<DeadLetterItemView> = {}): DeadLetterItemView {
  return {
    id: `dlq_${ulid('01JDEAD1')}`,
    sourceKind: 'JOB',
    task: 'integration.dispatch',
    jobKey: 'integration.dispatch:run-42',
    attempts: 5,
    firstFailedAt: at('2026-12-11T09:00:00.000Z'),
    lastFailedAt: at('2026-12-11T10:30:00.000Z'),
    lastErrorCode: 'UPSTREAM_UNAVAILABLE',
    lastErrorClass: 'TRANSIENT',
    errorFingerprint: `sha256:${'ab'.repeat(32)}`,
    status: 'OPEN',
    replayCount: 0,
    correlationId: `cor_${ulid('01JC0RRE1')}`,
    dataOrigin: 'LIVE',
    revision: 3,
    createdAt: at('2026-12-11T10:30:00.000Z'),
    updatedAt: at('2026-12-11T10:30:00.000Z'),
    ...overrides,
  };
}

export const DISPATCH = deadLetter();

export const INBOUND = deadLetter({
  id: `dlq_${ulid('01JDEAD2')}`,
  sourceKind: 'INBOUND_EVENT',
  task: 'events.inbound',
  consumerKey: 'jira.issue-updated',
  inboundEventId: `ibe_${ulid('01JEVENT')}`,
  lastErrorCode: 'PERMANENT:PAYLOAD_INVALID',
  lastErrorClass: 'PERMANENT',
  dataOrigin: 'SYNTHETIC',
  revision: 1,
});

export const DISCARDED = deadLetter({
  id: `dlq_${ulid('01JDEAD3')}`,
  status: 'DISCARDED',
  resolutionNote: 'The Jira project was deleted on purpose.',
  resolvedBy: 'user:557058:grace',
  resolvedAt: at('2026-12-11T11:00:00.000Z'),
  revision: 4,
});
