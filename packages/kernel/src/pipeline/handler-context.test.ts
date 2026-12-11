import { buildEventRegistry, defineEvent } from '@procedureos/contracts';
import type { Instant, Tx } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EMPTY_FLAG_SNAPSHOT } from '../flags/snapshot.js';
import { UlidGenerator } from '../ids/ulid-generator.js';
import { TaskRegistry, defineTask } from '../jobs/define-task.js';
import { KernelJobScheduler } from '../jobs/scheduler.js';
import { TEST_TENANT_ID, trustedContext } from '../testing/context.js';
import { openHandlerContext } from './handler-context.js';
import type { HandlerContextInput } from './handler-context.js';
import { StageRejection } from './rejection.js';
import { commandResponse } from './stages/s13-persist.js';

const NOW = '2026-12-11T10:00:00.000Z' as Instant;
const TX = Object.freeze({}) as Tx;
const ids = new UlidGenerator();
const procedureId = ids.next('prc');

const ProcedureCreated = defineEvent({
  type: 'ProcedureCreated',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({ procedureId: z.string().max(64) }),
});

const scheduler = new KernelJobScheduler({
  tasks: new TaskRegistry()
    .register(
      defineTask({
        key: 'procedures.index',
        payload: z.strictObject({ procedureId: z.string().max(64) }),
        scope: 'TENANT',
        handler: () => Promise.resolve(),
      }),
    )
    .seal(),
  ids,
});

const lockCalls: string[] = [];
const input = (overrides: Partial<HandlerContextInput> = {}): HandlerContextInput => ({
  command: { name: 'approveMigration', permission: 'migration.approve', controlled: true },
  trusted: trustedContext(),
  tx: TX,
  now: NOW,
  ids,
  flags: EMPTY_FLAG_SNAPSHOT,
  signal: new AbortController().signal,
  authz: null,
  locked: new Map([['procedure:prc_1', 3]]),
  locks: {
    lock: (_tx, aggregate, id) => {
      lockCalls.push(`${aggregate}:${id}`);
      return Promise.resolve(id === 'missing' ? null : { revision: 7 });
    },
  },
  events: buildEventRegistry([ProcedureCreated]),
  jobs: scheduler,
  ...overrides,
});

const invariantOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
    return undefined;
  } catch (error) {
    return (error as { invariant?: string }).invariant;
  }
};

describe('handler context (S12)', () => {
  it('exposes the S11 locks and locks more aggregates, NOT_FOUND when absent', async () => {
    const { context } = openHandlerContext(input());
    expect([...context.locked.values()]).toEqual([
      { aggregate: 'procedure', id: 'prc_1', revision: 3 },
    ]);
    await expect(context.lock('run', 'run_2')).resolves.toEqual({
      aggregate: 'run',
      id: 'run_2',
      revision: 7,
    });
    expect(context.locked.get('run:run_2')?.revision).toBe(7);
    const missing: unknown = await context.lock('run', 'missing').catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(StageRejection);
    expect(missing).toMatchObject({ stage: 'S12', code: 'NOT_FOUND', reason: 'LOCK_NOT_FOUND' });
    expect(lockCalls).toEqual(['run:run_2', 'run:missing']);
  });

  it('collects effects, checking events and jobs when they are recorded', () => {
    const { context, effects } = openHandlerContext(input());
    context.emit({
      eventType: 'ProcedureCreated',
      schemaVersion: 1,
      aggregate: { type: 'procedure', id: procedureId, revision: 1 },
      data: { procedureId },
    });
    context.transition({
      aggregate: { type: 'procedure', id: procedureId },
      before: null,
      after: { state: 'DRAFT', revision: 1 },
    });
    context.audit({ kind: 'ADMIN', action: 'kernel.flag.set' });
    context.schedule({ task: 'procedures.index', payload: { procedureId } });
    context.schedule(
      { task: 'procedures.index', payload: { procedureId } },
      { continuation: 'applyMigration' },
    );
    expect(effects.events).toEqual([
      expect.objectContaining({ eventType: 'ProcedureCreated', occurredAt: NOW }),
    ]);
    expect(effects.transitions).toHaveLength(1);
    expect(effects.audits).toEqual([{ kind: 'ADMIN', action: 'kernel.flag.set' }]);
    expect(effects.jobs.map((j) => [j.job.tenantId, j.continuation])).toEqual([
      [TEST_TENANT_ID, undefined],
      [TEST_TENANT_ID, 'applyMigration'],
    ]);
  });

  it('refuses defects as invariant violations', () => {
    const { context } = openHandlerContext(input());
    const event = {
      eventType: 'ProcedureCreated',
      schemaVersion: 1,
      aggregate: { type: 'procedure', id: procedureId, revision: 1 },
      data: { procedureId },
    };
    const job = { task: 'procedures.index', payload: { procedureId } };
    expect(
      [
        () => {
          context.emit({ ...event, eventType: 'ProcedureVanished' });
        },
        () => {
          context.emit({ ...event, data: { procedureId: 7 } });
        },
        () => {
          context.transition({
            aggregate: { type: 'Bad Type', id: 'x' },
            before: null,
            after: { state: 'A', revision: 1 },
          });
        },
        () => {
          context.audit({ kind: 'COMMAND' as 'ADMIN', action: 'forged' });
        },
        () => {
          context.schedule({ ...job, payload: {} });
        },
        () => {
          context.schedule({ ...job, tenantId: ids.next('tnt') });
        },
        () => {
          context.schedule(job, { continuation: 'publishEverything' });
        },
        () => {
          context.schedule(job, { continuation: 'applyQualificationDecision' });
        },
      ].map(invariantOf),
    ).toEqual([
      'outbox.unknown_event',
      'outbox.invalid_event',
      'pipeline.invalid_transition',
      'audit.kernel_kind',
      'jobs.invalid_payload',
      'jobs.tenant_mismatch',
      'pipeline.invalid_continuation',
      'pipeline.invalid_continuation',
    ]);
    const plain = openHandlerContext(
      input({
        command: { name: 'createDraft', permission: 'migration.approve', controlled: false },
      }),
    ).context;
    expect(
      invariantOf(() => {
        plain.schedule(job, { continuation: 'applyMigration' });
      }),
    ).toBe('pipeline.invalid_continuation');
  });

  it('closes when the handler is done', async () => {
    const scope = openHandlerContext(input());
    scope.close();
    expect(
      invariantOf(() => {
        scope.context.audit({ kind: 'ADMIN', action: 'late' });
      }),
    ).toBe('pipeline.handler_context_closed');
    await expect(scope.context.lock('run', 'run_3')).rejects.toMatchObject({
      invariant: 'pipeline.handler_context_closed',
    });
  });
});

describe('command response (S13, S02-DR-025)', () => {
  const definition = { name: 'createProcedure', result: z.strictObject({ id: z.string() }) };
  const ctx = trustedContext();

  it('answers 200 with the parsed result and revisions, 202 when accepted', () => {
    const ok = commandResponse(definition, ctx, {
      result: { id: 'prc_1' },
      revisions: { 'procedure:prc_1': 1 },
    });
    expect(ok).toEqual({
      status: 200,
      body: {
        ok: true,
        result: { id: 'prc_1' },
        correlationId: ctx.correlationId,
        revisions: { 'procedure:prc_1': 1 },
      },
    });
    expect(
      commandResponse(definition, ctx, { result: { id: 'x' }, revisions: {}, accepted: true })
        .status,
    ).toBe(202);
  });

  it('treats results outside the schema and bad revisions as defects', () => {
    const cases = [
      { result: { id: 1 }, revisions: {} },
      { result: { id: 'x' }, revisions: { procedure: 1 } },
      { result: { id: 'x' }, revisions: { 'procedure:prc_1': 0 } },
      { result: { id: 'x' }, revisions: { [`procedure:${'x'.repeat(60)}`]: 1 } },
      null,
    ];
    expect(
      cases.map((output) => invariantOf(() => commandResponse(definition, ctx, output as never))),
    ).toEqual([
      'pipeline.invalid_result',
      'pipeline.invalid_revisions',
      'pipeline.invalid_revisions',
      'pipeline.invalid_revisions',
      'pipeline.invalid_handler_result',
    ]);
  });
});
