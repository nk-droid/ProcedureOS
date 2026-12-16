import { createHmac } from 'node:crypto';
import { CommandRejected } from '@procedureos/contracts';
import type { OutboxEventInput, Sha256, Tx } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { RejectionAuditInput } from '../audit/writer.js';
import { Secret } from '../config/secret.js';
import type { TxOptions } from '../db/tx.js';
import { UlidGenerator } from '../ids/ulid-generator.js';
import { FixedClock } from '../testing/clock.js';
import { TEST_TENANT_ID, trustedContext } from '../testing/context.js';
import {
  REJECTION_TX_TIMEOUT_MS,
  RejectionRecorder,
  principalPseudonym,
} from './rejection-recorder.js';
import type { RejectionWriteFailure } from './rejection-recorder.js';
import { StageRejection } from './rejection.js';
import type { PipelineStage } from './rejection.js';
import type { CommandTarget } from './target.js';

const TX = Object.freeze({}) as Tx;
const NOW = '2026-12-11T10:00:00.000Z';
const SALT = new Secret(new Uint8Array(32).fill(7));
const ids = new UlidGenerator();
const HASH = `sha256:${'a'.repeat(64)}` as Sha256;

type Recorded = {
  readonly txOptions: TxOptions[];
  readonly audits: RejectionAuditInput[];
  readonly events: OutboxEventInput[];
  readonly failures: RejectionWriteFailure[];
};

function recorder(failWith?: Error): { recorder: RejectionRecorder } & Recorded {
  const recorded: Recorded = { txOptions: [], audits: [], events: [], failures: [] };
  const instance = new RejectionRecorder({
    db: {
      withTenantTx: (_ctx, options, fn) => {
        recorded.txOptions.push(options);
        return fn(TX);
      },
    },
    audit: {
      appendRejection: (_tx, input) => {
        if (failWith !== undefined) return Promise.reject(failWith);
        recorded.audits.push(input);
        return Promise.resolve(ids.next('aud'));
      },
    },
    outbox: {
      enqueue: (_tx, event) => {
        recorded.events.push(event);
        return Promise.resolve(ids.next('obx'));
      },
    },
    clock: new FixedClock(NOW),
    pseudonymSalt: SALT,
    onWriteFailed: (failure) => recorded.failures.push(failure),
  });
  return { recorder: instance, ...recorded };
}

const payloadSchema = z.strictObject({
  title: z.string().max(5),
  labels: z.record(z.string(), z.string().max(5)),
});

const rejected = (stage: PipelineStage, target?: CommandTarget) => ({
  command: 'publishProcedure',
  payloadSchema,
  rejection: new StageRejection(stage, stage === 'S4' ? 'VALIDATION_FAILED' : 'FORBIDDEN', {
    fieldErrors:
      stage === 'S4'
        ? [
            { path: 'payload.title', code: 'TOO_BIG', message: 'canary-value' },
            { path: 'payload.labels.canary-key', code: 'TOO_BIG', message: 'canary-value' },
          ]
        : [],
    request: {
      command: 'publishProcedure',
      commandId: ids.next('cor').slice(4),
      requestHash: HASH,
      expected: [],
    },
  }),
  target,
});

describe('RejectionRecorder', () => {
  it('writes a REJECTION row and a CommandRejected event in one short transaction', async () => {
    const r = recorder();
    const procedure = ids.next('prc');
    const ctx = trustedContext();

    expect(await r.recorder.record(ctx, rejected('S4', { type: 'procedure', id: procedure }))).toBe(
      true,
    );

    expect(r.txOptions).toEqual([{ timeoutMs: REJECTION_TX_TIMEOUT_MS }]);
    expect(r.audits).toEqual([
      expect.objectContaining({
        action: 'publishProcedure',
        stage: 'S4',
        errorCode: 'VALIDATION_FAILED',
        result: 'REJECTED',
        requestHash: HASH,
        aggregate: { type: 'procedure', id: procedure },
        // Paths and codes only; the client's own key is masked (S02-DR-026).
        fieldErrors: [
          { path: 'payload.title', code: 'TOO_BIG' },
          { path: 'payload.labels.*', code: 'TOO_BIG' },
        ],
        occurredAt: NOW,
      }),
    ]);
    const [event] = r.events;
    expect(event).toEqual({
      eventType: 'CommandRejected',
      schemaVersion: 1,
      aggregate: { type: 'procedure', id: procedure, revision: 0 },
      occurredAt: NOW,
      data: {
        command: 'publishProcedure',
        code: 'VALIDATION_FAILED',
        stage: 'S4',
        target: { type: 'procedure', id: procedure },
        principalPseudonym: createHmac('sha256', SALT.reveal())
          .update('USER:account-0001')
          .digest('hex')
          .slice(0, 16),
        surface: 'UI_GLOBAL_PAGE',
      },
    });
    expect(CommandRejected.data.safeParse(event?.data).success).toBe(true);
    expect(JSON.stringify(r.events)).not.toContain('canary');
  });

  it('names the tenant when the target is not a prefixed ID', async () => {
    const r = recorder();
    await r.recorder.record(trustedContext(), rejected('S9', { type: 'role', id: 'tenant.admin' }));

    expect(r.audits[0]?.aggregate).toEqual({ type: 'role', id: 'tenant.admin' });
    expect(r.events[0]?.aggregate).toEqual({ type: 'tenant', id: TEST_TENANT_ID, revision: 0 });
    expect(r.events[0]?.data).not.toHaveProperty('target');
  });

  it('audits S7 without an event and leaves S2 to the rate limiter', async () => {
    const r = recorder();
    await r.recorder.record(trustedContext(), rejected('S7'));
    expect(await r.recorder.record(trustedContext(), rejected('S2'))).toBe(false);

    expect(r.audits.map((audit) => audit.stage)).toEqual(['S7']);
    expect(r.events).toEqual([]);
  });

  it('reports a failed write instead of throwing (E-16)', async () => {
    const r = recorder(new Error('connection refused'));
    const ctx = trustedContext();

    await expect(r.recorder.record(ctx, rejected('S9'))).resolves.toBe(false);

    expect(r.failures).toEqual([
      {
        command: 'publishProcedure',
        stage: 'S9',
        code: 'FORBIDDEN',
        correlationId: ctx.correlationId,
        error: expect.any(Error) as Error,
      },
    ]);
  });
});

describe('principalPseudonym', () => {
  it('is 16 hex characters, stable per salt and distinct per principal', () => {
    const user = principalPseudonym(SALT, { type: 'USER', accountId: 'account-0001' });
    expect(user).toMatch(/^[0-9a-f]{16}$/);
    expect(principalPseudonym(SALT, { type: 'USER', accountId: 'account-0001' })).toBe(user);
    expect(principalPseudonym(SALT, { type: 'USER', accountId: 'account-0002' })).not.toBe(user);
    expect(
      principalPseudonym(new Secret(new Uint8Array(32).fill(8)), {
        type: 'USER',
        accountId: 'account-0001',
      }),
    ).not.toBe(user);
  });
});
