import { CommandRejected, buildEventRegistry, defineEvent } from '@procedureos/contracts';
import type {
  CommandEnvelope,
  Instant,
  PrefixedId,
  TenantId,
  TrustedContext,
} from '@procedureos/contracts';
import { z } from 'zod';
import { AuditPayloadRegistry } from '../../../src/audit/payload-registry.js';
import { KernelAuditWriter } from '../../../src/audit/writer.js';
import { Secret } from '../../../src/config/secret.js';
import { AggregateLockRegistry } from '../../../src/db/aggregate-locks.js';
import { TenantRepository } from '../../../src/db/tenant-repository.js';
import { UlidGenerator } from '../../../src/ids/ulid-generator.js';
import { TaskRegistry, defineTask } from '../../../src/jobs/define-task.js';
import { KernelJobScheduler } from '../../../src/jobs/scheduler.js';
import { KernelOutboxWriter } from '../../../src/outbox/writer.js';
import { CommandBus } from '../../../src/pipeline/command-bus.js';
import type {
  CommandBusOptions,
  CommandSummary,
  TxRetryReason,
} from '../../../src/pipeline/command-bus.js';
import type { RejectionWriteFailure } from '../../../src/pipeline/rejection-recorder.js';
import type { CommandRegistry } from '../../../src/pipeline/registry.js';
import { FakeAuthorizationService } from '../../../src/testing/authorization.js';
import { FixedClock } from '../../../src/testing/clock.js';
import { trustedContext } from '../../../src/testing/context.js';
import type { TestDatabase } from '../../../src/testing/db.js';
import { FakeFlagReader } from '../../../src/testing/flags.js';

/** Shared set-up for the command bus suites (T02-018, T02-019). */
export const ids = new UlidGenerator();
export const NOW = '2026-12-11T10:00:00.000Z' as Instant;

/** A tenant aggregate with a state, for handlers that write. */
export const PROCEDURE_SQL = `
  CREATE TABLE public.it_bus_procedures (
    id text PRIMARY KEY, tenant_id text NOT NULL, state text NOT NULL, title text NOT NULL,
    revision bigint NOT NULL DEFAULT 1, updated_at timestamptz NOT NULL);
  SELECT kernel.apply_tenant_rls('public.it_bus_procedures');
  SELECT kernel.apply_mutable('public.it_bus_procedures');`;

export type ProcedureRow = {
  id: string;
  state: string;
  title: string;
  revision: number;
  updated_at: string;
};

export const ProcedureCreated = defineEvent({
  type: 'ProcedureCreated',
  schemaVersion: 1,
  producer: 'S09',
  data: z.strictObject({ procedureId: z.string().max(64) }),
});

export const EVENTS = buildEventRegistry([ProcedureCreated, CommandRejected]);

export const TASKS = new TaskRegistry()
  .register(
    defineTask({
      key: 'procedures.index',
      payload: z.strictObject({ procedureId: z.string().max(64) }),
      scope: 'TENANT',
      handler: () => Promise.resolve(),
    }),
  )
  .seal();

/** `TELEMETRY_PSEUDONYM_SALT` of the suites. */
export const SALT = new Secret(new Uint8Array(32).fill(7));

export type BusHarness = {
  readonly bus: CommandBus;
  readonly authz: FakeAuthorizationService;
  readonly flags: FakeFlagReader;
  readonly clock: FixedClock;
  readonly scheduler: KernelJobScheduler;
  readonly completed: CommandSummary[];
  readonly retries: TxRetryReason[];
  readonly invariants: string[];
  readonly writeFailures: RejectionWriteFailure[];
};

export const procedureRepository = (clock: FixedClock = new FixedClock(NOW)) =>
  new TenantRepository<ProcedureRow>(
    {
      aggregate: 'procedure',
      table: 'public.it_bus_procedures',
      columns: ['id', 'state', 'title', 'revision', 'updated_at'],
    },
    clock,
  );

/** Collaborators a test replaces, built from the harness's own scheduler. */
export type BusOverrides = (parts: {
  readonly scheduler: KernelJobScheduler;
}) => Partial<CommandBusOptions>;

/** A command bus over `tdb` with recording hooks; `overrides` replace any collaborator. */
export function commandBus(
  tdb: TestDatabase,
  registry: CommandRegistry,
  overrides: BusOverrides = () => ({}),
): BusHarness {
  const clock = new FixedClock(NOW);
  const locks = new AggregateLockRegistry();
  locks.register(procedureRepository(clock).aggregateLock);
  const authz = new FakeAuthorizationService().allow('procedure.author').allow('migration.approve');
  const flags = new FakeFlagReader();
  const scheduler = new KernelJobScheduler({ tasks: TASKS, ids });
  const completed: CommandSummary[] = [];
  const retries: TxRetryReason[] = [];
  const invariants: string[] = [];
  const writeFailures: RejectionWriteFailure[] = [];
  const bus = new CommandBus({
    registry,
    db: tdb.db,
    flags,
    authz,
    locks,
    audit: new KernelAuditWriter({
      clock,
      ids,
      payloads: new AuditPayloadRegistry(),
      strictPayloads: true,
    }),
    outbox: new KernelOutboxWriter({ ids, events: EVENTS }),
    events: EVENTS,
    jobs: scheduler,
    clock,
    ids,
    pseudonymSalt: SALT,
    hooks: {
      onCompleted: (summary) => completed.push(summary),
      onTxRetry: (reason) => retries.push(reason),
      onInvariant: (invariant) => invariants.push(invariant),
      onRejectionWriteFailed: (failure) => writeFailures.push(failure),
    },
    ...overrides({ scheduler }),
  });
  return { bus, authz, flags, clock, scheduler, completed, retries, invariants, writeFailures };
}

let keys = 0;

/** A command envelope with a fresh idempotency key. */
export function envelope(
  command: string,
  payload: Record<string, unknown>,
  overrides: Partial<CommandEnvelope> = {},
): CommandEnvelope {
  keys += 1;
  return {
    command,
    schemaVersion: '1',
    commandId: ids.next('cor').slice(4),
    idempotencyKey: `bus-key-${String(keys).padStart(6, '0')}`,
    payload,
    ...overrides,
  };
}

export const userContext = (
  tenantId: TenantId,
  overrides: Partial<TrustedContext> = {},
): TrustedContext => trustedContext({ tenantId, correlationId: ids.next('cor'), ...overrides });

export type AuditRow = {
  id: string;
  kind: string;
  action: string;
  result: string;
  error_code: string | null;
  rejection_stage: string | null;
  command: string | null;
  command_id: string | null;
  controlled: boolean;
  evaluated_principal: string | null;
  authz_policy_version_id: string | null;
  authz_reasons: string[] | null;
  aggregate_type: string | null;
  aggregate_id: string | null;
  aggregate_revision: string | null;
  before_ref: unknown;
  after_ref: unknown;
  execution_id: string | null;
  procedure_id: string | null;
  principal_type: string;
  principal_ref: string;
  surface: string;
  correlation_id: string;
  request_hash: string | null;
  field_errors: unknown;
  payload: unknown;
  payload_schema: string | null;
  occurred_at: Date;
  xmin: string;
};

/** Audit rows of a correlation in insert order (as the superuser, past RLS). */
export const auditRows = (tdb: TestDatabase, correlationId: string) =>
  tdb.postgres.sql<AuditRow>(
    'SELECT *, xmin::text AS xmin FROM kernel.audit_events WHERE correlation_id = $1 ORDER BY seq',
    [correlationId],
  );

export type OutboxRow = {
  id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  envelope: { data: Record<string, unknown> } & Record<string, unknown>;
  xmin: string;
};

export const outboxRows = (tdb: TestDatabase, correlationId: string) =>
  tdb.postgres.sql<OutboxRow>(
    `SELECT id, event_type, aggregate_type, aggregate_id, envelope, xmin::text AS xmin
       FROM kernel.outbox_events WHERE correlation_id = $1 ORDER BY id`,
    [correlationId],
  );

export const idempotencyRows = (tdb: TestDatabase, idempotencyKey: string) =>
  tdb.postgres.sql<{ response_status: number | null; response_body: unknown; xmin: string }>(
    `SELECT response_status, response_body, xmin::text AS xmin
       FROM kernel.idempotency_records WHERE idempotency_key = $1`,
    [idempotencyKey],
  );

export type JobRow = {
  task: string;
  payload: { data: unknown; __pos: Record<string, unknown> };
  xmin: string;
};

export const jobRows = (tdb: TestDatabase, correlationId: string) =>
  tdb.postgres.sql<JobRow>(
    `SELECT t.identifier AS task, j.payload, j.xmin::text AS xmin
       FROM graphile_worker._private_jobs j
       JOIN graphile_worker._private_tasks t ON t.id = j.task_id
      WHERE j.payload->'__pos'->>'correlationId' = $1 ORDER BY j.id`,
    [correlationId],
  );

export const procedureRows = (tdb: TestDatabase, tenantId: TenantId) =>
  tdb.postgres.sql<ProcedureRow & { xmin: string }>(
    `SELECT id, state, title, revision::int AS revision, xmin::text AS xmin
       FROM public.it_bus_procedures WHERE tenant_id = $1 ORDER BY id`,
    [tenantId],
  );

/** Inserts a `DRAFT` procedure at `revision` and returns its ID. */
export async function seedProcedure(
  tdb: TestDatabase,
  tenantId: TenantId,
  revision = 1,
): Promise<PrefixedId<'prc'>> {
  const id = ids.next('prc');
  await tdb.postgres.sql(
    `INSERT INTO public.it_bus_procedures (id, tenant_id, state, title, revision, updated_at)
     VALUES ($1, $2, 'DRAFT', 'Line clearance', $3, $4)`,
    [id, tenantId, revision, NOW],
  );
  return id;
}
