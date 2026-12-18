import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type {
  Instant,
  Principal,
  TrustedContext,
  Tx,
  UnboundContext,
} from '@procedureos/contracts';
import { storedAuditEventHash } from '../../src/audit/event-hash.js';
import { AuditPayloadRegistry } from '../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../src/audit/writer.js';
import type { AuditWriterOptions } from '../../src/audit/writer.js';
import { txClient, withKernelTx } from '../../src/db/tx.js';
import { UlidGenerator, ulidTime } from '../../src/ids/ulid-generator.js';
import { FixedClock } from '../../src/testing/clock.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';

/** T02-026: AuditWriter (S02-DR-071–073, S02-AC-016/017). */
let tdb: TestDatabase;
const ids = new UlidGenerator();
const clock = new FixedClock('2026-12-11T12:30:00.250Z');
const tenant = ids.next('tnt');
const payloads = new AuditPayloadRegistry();
payloads.register('runs.stepCompleted', z.strictObject({ step: z.number().int() }));

const writer = (overrides: Partial<AuditWriterOptions> = {}) =>
  new KernelAuditWriter({ clock, ids, payloads, strictPayloads: true, ...overrides });

const ctx = (principal: Principal = { type: 'USER', accountId: 'acc-1' }): TrustedContext => ({
  tenantId: tenant,
  workspace: 'LIVE',
  installationId: 'ins-1',
  cloudId: 'cloud-1',
  environment: 'development',
  principal,
  surface: 'UI_ISSUE_PANEL',
  tokens: { user: true, app: false },
  correlationId: ids.next('cor'),
  causationId: 'cause-1',
  locale: 'en',
  timezone: 'UTC',
  receivedAt: clock.now(),
});

const inTenant = <T>(fn: (tx: Tx) => Promise<T>, context: TrustedContext = ctx()) =>
  tdb.db.withTenantTx(context, {}, fn);

const stored = async (id: string) =>
  (await tdb.postgres.sql('SELECT * FROM kernel.audit_events WHERE id = $1', [id]))[0] ?? {};

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

describe('append', () => {
  it('fills context, binds the ULID to occurred_at and stores a verifiable hash (S02-AC-016/017)', async () => {
    const context = ctx();
    const runId = ids.next('run');
    const procedureVersionId = ids.next('pv');
    const id = await inTenant(
      (tx) =>
        writer().append(tx, {
          kind: 'TRANSITION',
          action: 'runs.stepCompleted',
          aggregate: { type: 'run', id: runId, revision: 4 },
          before: { state: 'ACTIVE', revision: 3 },
          after: { state: 'COMPLETED', revision: 4 },
          refs: {
            executionId: runId,
            procedureId: ids.next('prc'),
            procedureVersionId,
            subjects: [{ type: 'decision', id: 'dec-1' }],
          },
          payload: { step: 2 },
        }),
      context,
    );
    expect(id).toMatch(/^aud_[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    expect(new Date(ulidTime(id.slice(4))).toISOString()).toBe('2026-12-11T12:30:00.250Z');

    const row = await stored(id);
    expect(row).toMatchObject({
      tenant_id: tenant,
      kind: 'TRANSITION',
      result: 'SUCCEEDED',
      error_code: null,
      principal_type: 'USER',
      principal_ref: 'acc-1',
      surface: 'UI_ISSUE_PANEL',
      correlation_id: context.correlationId,
      causation_id: 'cause-1',
      aggregate_type: 'run',
      aggregate_id: runId,
      aggregate_revision: '4',
      before_ref: { state: 'ACTIVE', revision: 3 },
      after_ref: { state: 'COMPLETED', revision: 4 },
      execution_id: runId,
      procedure_version_id: procedureVersionId,
      subject_refs: [{ type: 'decision', id: 'dec-1' }],
      payload: { step: 2 },
      payload_schema: 'runs.stepCompleted@1',
      data_origin: 'LIVE',
    });
    expect((row['occurred_at'] as Date).toISOString()).toBe('2026-12-11T12:30:00.250Z');
    expect(storedAuditEventHash(row)).toBe(row['event_hash']);
  });

  it('records agent and system-job principals', async () => {
    const agent = await inTenant(
      (tx) => writer().append(tx, { kind: 'READ', action: 'runs.viewed' }),
      ctx({
        type: 'AGENT_ON_BEHALF_OF_USER',
        accountId: 'acc-2',
        agent: 'ROVO',
        toolKey: 'runs.list',
      }),
    );
    expect(await stored(agent)).toMatchObject({
      principal_type: 'AGENT_ON_BEHALF_OF_USER',
      principal_ref: 'acc-2',
      agent: 'ROVO',
      tool_key: 'runs.list',
    });
    const job = await inTenant(
      (tx) => writer().append(tx, { kind: 'SYSTEM', action: 'runs.timerFired' }),
      ctx({ type: 'SYSTEM_JOB', jobKey: 'runs.timer', onBehalfOf: 'acc-3' }),
    );
    expect(await stored(job)).toMatchObject({
      principal_type: 'SYSTEM_JOB',
      principal_ref: 'SYSTEM_JOB:runs.timer',
      on_behalf_of: 'acc-3',
    });
  });

  it('writes batches in one statement, in order', async () => {
    const written = await inTenant((tx) =>
      writer().appendMany(
        tx,
        ['a', 'b', 'c'].map((n) => ({ kind: 'TRANSITION' as const, action: `evidence.${n}` })),
      ),
    );
    const rows = await tdb.postgres.sql<{ id: string; action: string }>(
      'SELECT id, action FROM kernel.audit_events WHERE id = ANY($1) ORDER BY seq',
      [written],
    );
    expect(rows.map((r) => r.action)).toEqual(['evidence.a', 'evidence.b', 'evidence.c']);
    expect(rows.map((r) => r.id)).toEqual(written);
  });

  it('stamps a batch with one given instant (the command’s now)', async () => {
    const at = '2026-12-11T09:15:00.000Z' as Instant;
    const written = await inTenant((tx) =>
      writer().appendMany(
        tx,
        ['a', 'b'].map((n) => ({ kind: 'TRANSITION' as const, action: `evidence.${n}` })),
        { occurredAt: at },
      ),
    );
    for (const id of written) {
      expect(await stored(id)).toMatchObject({ occurred_at: new Date(at) });
      expect(new Date(ulidTime(id.slice(4))).toISOString()).toBe(at);
    }
  });

  it('is atomic with the caller’s transaction', async () => {
    let id = '';
    await expect(
      inTenant(async (tx) => {
        id = await writer().append(tx, { kind: 'TRANSITION', action: 'runs.rolledBack' });
        throw new Error('business failure');
      }),
    ).rejects.toThrow('business failure');
    expect(await tdb.postgres.sql('SELECT 1 FROM kernel.audit_events WHERE id = $1', [id])).toEqual(
      [],
    );
  });

  it('refuses kernel-only kinds and kernel transactions', async () => {
    await expect(
      inTenant((tx) =>
        writer().append(tx, { kind: 'COMMAND' as 'TRANSITION', action: 'procedures.publish' }),
      ),
    ).rejects.toMatchObject({ invariant: 'audit.kernel_kind' });
    await expect(
      withKernelTx(tdb.db, (tx) => writer().append(tx, { kind: 'SYSTEM', action: 'kernel.x' })),
    ).rejects.toMatchObject({ invariant: 'audit.no_context' });
  });

  it('works in a lifecycle transaction once the tenant is bound', async () => {
    const base = ctx();
    const lifecycle: UnboundContext = {
      workspace: 'LIVE',
      installationId: base.installationId,
      cloudId: base.cloudId,
      environment: base.environment,
      principal: { type: 'APP', reason: 'LIFECYCLE' },
      surface: 'LIFECYCLE',
      tokens: base.tokens,
      correlationId: base.correlationId,
      locale: 'en',
      timezone: 'UTC',
      receivedAt: base.receivedAt,
    };
    const fresh = ids.next('tnt');
    const id = await tdb.db.withUnboundTx(lifecycle, async (utx) => {
      const tx = await utx.bindTenant(fresh);
      return writer().append(tx, { kind: 'SYSTEM', action: 'tenancy.installed' });
    });
    expect(await stored(id)).toMatchObject({
      tenant_id: fresh,
      principal_type: 'APP',
      principal_ref: 'APP:LIFECYCLE',
      surface: 'LIFECYCLE',
    });
  });
});

describe('payloads', () => {
  it('throws on unregistered or invalid payloads when strict', async () => {
    for (const input of [
      { action: 'runs.unknown', payload: { a: 1 } },
      { action: 'runs.stepCompleted', payload: { step: 'two' } },
    ]) {
      await expect(
        inTenant((tx) => writer().append(tx, { kind: 'TRANSITION', ...input })),
      ).rejects.toMatchObject({ invariant: 'audit.payload_rejected' });
    }
  });

  it('omits and reports rejected payloads otherwise (prod)', async () => {
    const rejected: string[] = [];
    const lenient = writer({
      strictPayloads: false,
      onPayloadRejected: (action, reason) => rejected.push(`${action}:${reason}`),
    });
    const id = await inTenant((tx) =>
      lenient.append(tx, { kind: 'TRANSITION', action: 'runs.unknown', payload: { a: 1 } }),
    );
    expect(await stored(id)).toMatchObject({ payload: null, payload_schema: null });
    expect(rejected).toEqual(['runs.unknown:UNREGISTERED']);
  });
});

describe('kernel rows', () => {
  it('appendCommand refuses a controlled command without authorization (S02-DR-079)', async () => {
    await expect(
      inTenant((tx) =>
        writer().appendCommand(tx, { action: 'procedures.publish', controlled: true }),
      ),
    ).rejects.toMatchObject({ invariant: 'audit.controlled_without_authz' });

    const id = await inTenant((tx) =>
      writer().appendCommand(tx, {
        action: 'procedures.publish',
        commandId: 'cmd-1',
        controlled: true,
        authz: { evaluatedPrincipal: 'acc-1', policyVersionId: 'pol-7', reasons: ['ROLE_OWNER'] },
        requestHash: `sha256:${'a'.repeat(64)}` as `sha256:${string}` & { __brand: 'Sha256' },
      }),
    );
    expect(await stored(id)).toMatchObject({
      kind: 'COMMAND',
      command: 'procedures.publish',
      command_id: 'cmd-1',
      controlled: true,
      evaluated_principal: 'acc-1',
      authz_policy_version_id: 'pol-7',
      authz_reasons: ['ROLE_OWNER'],
    });
  });

  it('appendRejection records the stage and field error codes', async () => {
    const id = await inTenant((tx) =>
      writer().appendRejection(tx, {
        action: 'procedures.publish',
        stage: 'S6',
        errorCode: 'VALIDATION_FAILED',
        fieldErrors: [{ path: 'title', code: 'TOO_BIG' }],
      }),
    );
    expect(await stored(id)).toMatchObject({
      kind: 'REJECTION',
      result: 'REJECTED',
      error_code: 'VALIDATION_FAILED',
      rejection_stage: 'S6',
      field_errors: [{ path: 'title', code: 'TOO_BIG' }],
    });
  });

  it('appendRejection records the target and an S9 decision (S02-AC-009)', async () => {
    const procedureId = ids.next('prc');
    const id = await inTenant((tx) =>
      writer().appendRejection(tx, {
        action: 'procedures.publish',
        stage: 'S9',
        errorCode: 'FORBIDDEN',
        aggregate: { type: 'procedure', id: procedureId },
        authz: {
          evaluatedPrincipal: 'user:acc-1',
          policyVersionId: 'pol-7',
          reasons: ['NO_GRANT'],
        },
        authzReasons: ['IGNORED'],
      }),
    );
    const row = await stored(id);
    expect(row).toMatchObject({
      aggregate_type: 'procedure',
      aggregate_id: procedureId,
      aggregate_revision: null,
      evaluated_principal: 'user:acc-1',
      authz_policy_version_id: 'pol-7',
      authz_reasons: ['NO_GRANT'],
      controlled: false,
    });
    expect(storedAuditEventHash(row)).toBe(row['event_hash']);
  });

  it('appendSystem writes tenant rows from kernel transactions and logs platform events', async () => {
    const platform: string[] = [];
    const system = writer({ onPlatformEvent: (action) => platform.push(action) });
    const correlationId = ids.next('cor');
    const id = await withKernelTx(tdb.db, (tx) =>
      system.appendSystem(tx, {
        tenantId: tenant,
        action: 'kernel.job.deadLettered',
        result: 'ERROR',
        errorCode: 'DEPENDENCY_UNAVAILABLE',
        jobKey: 'integration.dispatch',
        correlationId,
      }),
    );
    expect(await stored(id ?? '')).toMatchObject({
      kind: 'SYSTEM',
      principal_type: 'SYSTEM_JOB',
      principal_ref: 'SYSTEM_JOB:integration.dispatch',
      surface: 'WORKER',
      correlation_id: correlationId,
    });
    const none = await withKernelTx(tdb.db, (tx) =>
      system.appendSystem(tx, { action: 'kernel.partitions.ensured', jobKey: 'p', correlationId }),
    );
    expect(none).toBeNull();
    expect(platform).toEqual(['kernel.partitions.ensured']);
  });
});

describe('raw access', () => {
  it('the app role cannot rewrite what the writer stored', async () => {
    const id = await inTenant((tx) => writer().append(tx, { kind: 'ADMIN', action: 'flags.set' }));
    await expect(
      inTenant((tx) =>
        txClient(tx).query("UPDATE kernel.audit_events SET action = 'x' WHERE id = $1", [id]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
