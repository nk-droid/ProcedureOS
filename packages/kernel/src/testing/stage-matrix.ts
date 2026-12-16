import assert from 'node:assert/strict';
import {
  COMMAND_REJECTION_STAGES,
  CommandRejected,
  PRINCIPAL_TYPES,
  SURFACES,
  isIdPrefix,
} from '@procedureos/contracts';
import type {
  CommandEnvelope,
  ExpectedRevision,
  Ok,
  Principal,
  PrincipalType,
  Surface,
  TenantId,
  TrustedContext,
} from '@procedureos/contracts';
import type { Database } from '../db/tx.js';
import { UlidGenerator } from '../ids/ulid-generator.js';
import { CommandBus } from '../pipeline/command-bus.js';
import type { CommandBusOptions, CommandOutcome, TxRetryReason } from '../pipeline/command-bus.js';
import { defineCommand, isAuthenticatedOnly } from '../pipeline/define-command.js';
import type { CommandSpec, StrictPayload } from '../pipeline/define-command.js';
import { recordedFieldErrors } from '../pipeline/recorded-field-errors.js';
import { StageRejection } from '../pipeline/rejection.js';
import type { PipelineStage } from '../pipeline/rejection.js';
import { CommandRegistry } from '../pipeline/registry.js';
import type { AnyCommandDefinition } from '../pipeline/registry.js';
import { FakeAuthorizationService } from './authorization.js';
import { trustedContext } from './context.js';
import type { TestDatabase } from './db.js';
import { FakeFlagReader } from './flags.js';

/**
 * Stage-matrix conformance suite (IF-05, S02-AC-050; S02 design §2.3): one scenario per pipeline
 * behavior of S02-DR-012–026, applied to any command. A module hands {@link stageMatrix} its
 * command as composed for production and a way to arrange one successful request; each returned
 * case runs the command through a real {@link CommandBus} on a migrated database and checks the
 * response, the audit rows, events, jobs, idempotency record and the module's own state.
 *
 * The suite drives authorization and flags with {@link FakeAuthorizationService} and
 * {@link FakeFlagReader}, and wraps the handler to count its calls and inject failures after it
 * wrote (handler error, `40001`/`40P01` contention). Every rejection is expected to leave exactly
 * one `REJECTION` audit row, a `CommandRejected` event and no other trace (S02-DR-026).
 */

export const STAGE_MATRIX_SCENARIOS = [
  'validation',
  'principalPolicy',
  'flagGate',
  'deny',
  'concealment',
  'replay',
  'reuse',
  'stale',
  'handlerError',
  'contention',
  'success',
] as const;
export type StageMatrixScenario = (typeof STAGE_MATRIX_SCENARIOS)[number];

/** One request of the command under test, valid for the world `arrange` prepared. */
export type StageMatrixRequest = {
  readonly payload: Record<string, unknown>;
  /** The aggregates the request names, at their current revisions (S11). */
  readonly expected?: readonly ExpectedRevision[];
  /**
   * Another valid payload for the same world. Key reuse sends it under the first request's key
   * (S02-AC-012); without it the reuse request adds an `expected` entry, which `request_hash` also
   * covers (S02-DR-041).
   */
  readonly variant?: Record<string, unknown>;
};

/** A fresh tenant for one scenario. */
export type StageMatrixWorld = {
  readonly tenantId: TenantId;
  /** The subject's caller in this tenant, with a new correlation ID per call. */
  context(): TrustedContext;
  readonly db: TestDatabase;
  readonly ids: UlidGenerator;
};

/** The bus collaborators a module composes its command with; the matrix supplies the rest. */
export type StageMatrixBusParts = Omit<
  CommandBusOptions,
  'registry' | 'db' | 'flags' | 'authz' | 'hooks'
>;

/** What a module provides to run the matrix against one of its commands. */
export type StageMatrixSubject = {
  /** The command as the module composes it for production. */
  readonly definition: AnyCommandDefinition;
  /** Migrated with the module's tables. */
  readonly db: TestDatabase;
  /**
   * `audit` must be the writer whose payload registry holds the command's own audit payloads;
   * `events` must hold `CommandRejected@1` and every event the handler emits; `locks` every
   * aggregate the command names in `expected`.
   */
  readonly bus: StageMatrixBusParts;
  /** An allowed caller; default a `USER` on the global page. */
  readonly caller?: { readonly principal?: Principal; readonly surface?: Surface };
  /**
   * Whether requests name `expected` aggregates (optimistic concurrency, S02-DR-020). Without it
   * the stale-revision scenario is skipped with an explicit marker. Default: `requireExpected`.
   */
  readonly expectsRevisions?: boolean;
  /**
   * Tenant tables (`schema.table`, with `tenant_id`) the command writes: compared before and after
   * every refusal, so a rejected command provably changed nothing.
   */
  readonly stateTables?: readonly string[];
  /** Prepares one successful request in a fresh tenant: rows it needs, then the request. */
  arrange(world: StageMatrixWorld): Promise<StageMatrixRequest>;
};

/** One scenario, ready to register as a test. */
export type StageMatrixCase = {
  readonly scenario: StageMatrixScenario;
  readonly title: string;
  /** Why the scenario does not apply to this command; register the case as skipped. */
  readonly notApplicable: string | undefined;
  run(): Promise<void>;
};

/** Thrown into the handler's transaction after the real handler wrote (S02-AC-015). */
export class InjectedHandlerFailure extends Error {
  constructor() {
    super('stage-matrix: failure injected after the handler wrote');
    this.name = 'InjectedHandlerFailure';
  }
}

/** A serialization failure or deadlock, as node-postgres reports it (S02-DR-024). */
export function contentionError(code: '40001' | '40P01'): Error {
  return Object.assign(new Error(`stage-matrix: injected sqlstate ${code}`), { code });
}

/** An unknown payload key carrying this value must never reach audit rows or events. */
export const STAGE_MATRIX_CANARY = 'canary-7f3a-stage-matrix-must-not-leak';
const PROBE_KEY = 'stageMatrixProbe';

const AUTHZ_POLICY_VERSION = FakeAuthorizationService.POLICY_VERSION_ID;
const EVENT_STAGES: ReadonlySet<string> = new Set(COMMAND_REJECTION_STAGES);
const TABLE_NAME = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*$/;

type Instrument = {
  calls: number;
  readonly failures: (() => unknown)[];
};

/** The definition with a counting handler that may fail after the real one wrote. */
function instrumented(definition: AnyCommandDefinition, instrument: Instrument) {
  const d = definition;
  const spec: CommandSpec<StrictPayload, unknown> = {
    name: d.name,
    payload: d.payload,
    result: d.result,
    permission: d.permission,
    allowedPrincipals: d.allowedPrincipals,
    controlled: d.controlled,
    requireExpected: d.requireExpected,
    isolation: d.isolation,
    timeoutMs: d.timeoutMs,
    identityFieldAllowList: d.identityFieldAllowList,
    idempotencyRetention: d.idempotencyRetention,
    ...(d.readPermission === undefined ? {} : { readPermission: d.readPermission }),
    ...(d.allowedSurfaces === undefined ? {} : { allowedSurfaces: d.allowedSurfaces }),
    ...(d.maxBodyBytes === undefined ? {} : { maxBodyBytes: d.maxBodyBytes }),
    ...(d.flag === undefined ? {} : { flag: d.flag }),
    ...(d.auditPayload === undefined ? {} : { auditPayload: d.auditPayload }),
    ...(d.resource === undefined ? {} : { resource: d.resource.bind(d) }),
    ...(d.auditRefs === undefined ? {} : { auditRefs: d.auditRefs.bind(d) }),
    async handler(ctx, payload) {
      instrument.calls += 1;
      const output = await d.handler(ctx, payload);
      const failure = instrument.failures.shift();
      if (failure !== undefined) throw failure();
      return output;
    },
  };
  return defineCommand(spec);
}

function registryOf(definition: AnyCommandDefinition): CommandRegistry {
  const registry = new CommandRegistry();
  if (isAuthenticatedOnly(definition.permission)) registry.registerKernel(definition);
  else registry.register(definition);
  return registry.seal();
}

const SURFACE_OF: Readonly<Record<PrincipalType, Surface>> = {
  USER: 'UI_GLOBAL_PAGE',
  AGENT_ON_BEHALF_OF_USER: 'ROVO_ACTION',
  APP: 'PRODUCT_TRIGGER',
  SYSTEM_JOB: 'WORKER',
};

function principalOf(type: PrincipalType): Principal {
  switch (type) {
    case 'USER':
      return { type, accountId: 'stage-matrix-user' };
    case 'AGENT_ON_BEHALF_OF_USER':
      return { type, accountId: 'stage-matrix-user', agent: 'ROVO', toolKey: 'stage-matrix' };
    case 'APP':
      return { type, reason: 'PRODUCT_TRIGGER' };
    case 'SYSTEM_JOB':
      return { type, jobKey: 'stage-matrix' };
  }
}

/** A caller S5 refuses, or `undefined` when the command admits every principal and surface. */
export function refusedCaller(
  definition: Pick<AnyCommandDefinition, 'allowedPrincipals' | 'allowedSurfaces' | 'controlled'>,
): { readonly principal: Principal; readonly surface: Surface } | undefined {
  const type = PRINCIPAL_TYPES.find(
    (t) => !definition.allowedPrincipals.includes(t) || (definition.controlled && t !== 'USER'),
  );
  if (type !== undefined) return { principal: principalOf(type), surface: SURFACE_OF[type] };
  const { allowedSurfaces } = definition;
  const surface = SURFACES.find(
    (s) => allowedSurfaces !== undefined && !allowedSurfaces.includes(s),
  );
  const allowed = definition.allowedPrincipals[0];
  if (surface === undefined || allowed === undefined) return undefined;
  return { principal: principalOf(allowed), surface };
}

type AuditRow = {
  kind: string;
  action: string;
  result: string;
  error_code: string | null;
  rejection_stage: string | null;
  command: string | null;
  command_id: string | null;
  controlled: boolean;
  principal_type: string;
  surface: string;
  evaluated_principal: string | null;
  authz_policy_version_id: string | null;
  authz_reasons: string[] | null;
  aggregate_type: string | null;
  aggregate_id: string | null;
  request_hash: string | null;
  field_errors: { path: string; code: string }[] | null;
  payload: unknown;
  payload_schema: string | null;
};

type OutboxRow = { event_type: string; envelope: { data: Record<string, unknown> } };
type IdempotencyRow = {
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
  version: string;
};

/** Everything a command may leave behind, read as the superuser past RLS. */
type Trace = {
  readonly audit: AuditRow[];
  readonly outbox: OutboxRow[];
  readonly jobs: number;
};

async function traceOf(db: TestDatabase, correlationIds: readonly string[]): Promise<Trace> {
  const ids = [...correlationIds];
  const audit = await db.postgres.sql<AuditRow>(
    `SELECT kind, action, result, error_code, rejection_stage, command, command_id, controlled,
            principal_type, surface, evaluated_principal, authz_policy_version_id, authz_reasons,
            aggregate_type, aggregate_id, request_hash, field_errors, payload, payload_schema
       FROM kernel.audit_events WHERE correlation_id = ANY($1::text[]) ORDER BY seq`,
    [ids],
  );
  const outbox = await db.postgres.sql<OutboxRow>(
    `SELECT event_type, envelope FROM kernel.outbox_events
      WHERE correlation_id = ANY($1::text[]) ORDER BY id`,
    [ids],
  );
  const [jobs] = await db.postgres.sql<{ n: number }>(
    `SELECT count(*)::int AS n FROM graphile_worker._private_jobs
      WHERE payload->'__pos'->>'correlationId' = ANY($1::text[])`,
    [ids],
  );
  return { audit, outbox, jobs: jobs?.n ?? 0 };
}

async function idempotencyOf(
  db: TestDatabase,
  tenantId: TenantId,
  key: string,
): Promise<IdempotencyRow[]> {
  return db.postgres.sql<IdempotencyRow>(
    `SELECT request_hash, response_status, response_body, xmin::text AS version
       FROM kernel.idempotency_records WHERE tenant_id = $1 AND idempotency_key = $2`,
    [tenantId, key],
  );
}

/** Row count and content digest of each state table for one tenant. */
async function stateOf(
  db: TestDatabase,
  tables: readonly string[],
  tenantId: TenantId,
): Promise<Record<string, { rows: number; digest: string }>> {
  const state: Record<string, { rows: number; digest: string }> = {};
  for (const table of tables) {
    if (!TABLE_NAME.test(table)) throw new Error(`stage-matrix: invalid state table ${table}`);
    const [row] = await db.postgres.sql<{ rows: number; digest: string }>(
      `SELECT count(*)::int AS rows,
              coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS digest
         FROM ${table} t WHERE t.tenant_id = $1`,
      [tenantId],
    );
    state[table] = row ?? { rows: 0, digest: '' };
  }
  return state;
}

/** What the HTTP layer would send for a rejection (S02-DR-014, S02-DR-030). */
const visible = (r: StageRejection) => ({
  code: r.code,
  messageKey: r.messageKey,
  fieldErrors: r.fieldErrors,
  remediation: r.remediation,
});

/** One scenario's tenant, bus and fakes. */
type Run = {
  readonly world: StageMatrixWorld;
  readonly request: StageMatrixRequest;
  readonly bus: CommandBus;
  readonly authz: FakeAuthorizationService;
  readonly flags: FakeFlagReader;
  readonly retries: TxRetryReason[];
  readonly invariants: string[];
  readonly writeFailures: unknown[];
};

type Sent = {
  readonly ctx: TrustedContext;
  readonly envelope: CommandEnvelope;
  readonly outcome: CommandOutcome;
};

class Matrix {
  readonly #subject: StageMatrixSubject;
  readonly #ids = new UlidGenerator();
  readonly #instrument: Instrument = { calls: 0, failures: [] };
  readonly #definition: AnyCommandDefinition;
  readonly #registry: CommandRegistry;
  readonly #database: Pick<Database, 'withTenantTx'> | undefined;

  constructor(subject: StageMatrixSubject, database?: Pick<Database, 'withTenantTx'>) {
    this.#subject = subject;
    this.#definition = instrumented(subject.definition, this.#instrument);
    this.#registry = registryOf(this.#definition);
    this.#database = database;
  }

  get definition(): AnyCommandDefinition {
    return this.#subject.definition;
  }

  get handlerCalls(): number {
    return this.#instrument.calls;
  }

  get name(): string {
    return this.#definition.name;
  }

  get stateTables(): readonly string[] {
    return this.#subject.stateTables ?? [];
  }

  get db(): TestDatabase {
    return this.#subject.db;
  }

  get expectsRevisions(): boolean {
    return this.#subject.expectsRevisions ?? this.#definition.requireExpected;
  }

  failNextHandlerCalls(...failures: (() => unknown)[]): void {
    this.#instrument.failures.push(...failures);
  }

  /** A fresh tenant arranged for one success, with its own bus and fakes. */
  async open(): Promise<Run> {
    this.#instrument.calls = 0;
    this.#instrument.failures.length = 0;
    const { permission, readPermission, flag } = this.#definition;
    const authz = new FakeAuthorizationService();
    if (!isAuthenticatedOnly(permission)) authz.allow(permission);
    if (readPermission !== undefined) authz.allow(readPermission);
    const flags = new FakeFlagReader();
    if (flag !== undefined) flags.set(flag, true);
    const retries: TxRetryReason[] = [];
    const invariants: string[] = [];
    const writeFailures: unknown[] = [];
    const bus = new CommandBus({
      ...this.#subject.bus,
      registry: this.#registry,
      db: this.#database ?? this.#subject.db.db,
      flags,
      authz,
      hooks: {
        onTxRetry: (reason) => retries.push(reason),
        onInvariant: (invariant) => invariants.push(invariant),
        onRejectionWriteFailed: (failure) => writeFailures.push(failure),
      },
    });
    const tenantId = this.#ids.next('tnt');
    const caller = this.#subject.caller ?? {};
    const world: StageMatrixWorld = {
      tenantId,
      context: () =>
        trustedContext({
          tenantId,
          correlationId: this.#ids.next('cor'),
          ...(caller.principal === undefined ? {} : { principal: caller.principal }),
          ...(caller.surface === undefined ? {} : { surface: caller.surface }),
        }),
      db: this.#subject.db,
      ids: this.#ids,
    };
    const request = await this.#subject.arrange(world);
    if (this.expectsRevisions && (request.expected ?? []).length === 0) {
      throw new Error(`stage-matrix: ${this.name} expects revisions but arrange named none`);
    }
    if (!this.expectsRevisions && (request.expected ?? []).length > 0) {
      throw new Error(`stage-matrix: ${this.name} named expected aggregates; set expectsRevisions`);
    }
    return { world, request, bus, authz, flags, retries, invariants, writeFailures };
  }

  envelope(request: StageMatrixRequest, overrides: Partial<CommandEnvelope> = {}): CommandEnvelope {
    return {
      command: this.name,
      schemaVersion: '1',
      commandId: this.#ids.next('cor').slice(4),
      idempotencyKey: `stage-matrix-${this.#ids.next('cor').slice(4)}`,
      payload: request.payload,
      ...(request.expected === undefined || request.expected.length === 0
        ? {}
        : { expected: [...request.expected] }),
      ...overrides,
    };
  }

  /** The HTTP path: answers or throws the recorded rejection, here as an outcome. */
  async send(
    run: Run,
    envelope: CommandEnvelope,
    ctx: TrustedContext = run.world.context(),
  ): Promise<Sent> {
    try {
      const response = await run.bus.execute({ routeName: this.name, body: envelope, ctx });
      return { ctx, envelope, outcome: { ok: true, ...response } };
    } catch (error) {
      if (!(error instanceof StageRejection)) throw error;
      return { ctx, envelope, outcome: { ok: false, rejection: error } };
    }
  }

  async state(run: Run): Promise<Record<string, { rows: number; digest: string }>> {
    return stateOf(this.db, this.stateTables, run.world.tenantId);
  }

  /** The success of `sent`, with the checks every committed command must pass. */
  async succeeded(run: Run, sent: Sent): Promise<Ok<unknown>> {
    const { outcome, ctx, envelope } = sent;
    if (!outcome.ok) {
      const r = outcome.rejection;
      assert.fail(`${this.name} was refused at ${r.stage} with ${r.code} (${String(r.reason)})`);
    }
    assert.equal(outcome.replayed, false, 'a first request is not a replay');
    assert.equal(outcome.body.ok, true);
    assert.equal(outcome.body.correlationId, ctx.correlationId, 'Ok carries the correlation ID');
    assert.ok(this.definition.result.safeParse(outcome.body.result).success, 'result schema');
    const trace = await traceOf(this.db, [ctx.correlationId]);
    const commands = trace.audit.filter((row) => row.kind === 'COMMAND');
    assert.equal(commands.length, 1, 'exactly one COMMAND audit row (S02-DR-023, AUD-001)');
    const [row] = commands;
    assert.ok(row !== undefined);
    assert.deepEqual(
      [row.action, row.command, row.result, row.error_code, row.command_id, row.controlled],
      [this.name, this.name, 'SUCCEEDED', null, envelope.commandId, this.definition.controlled],
    );
    assert.equal(row.principal_type, ctx.principal.type);
    assert.equal(row.surface, ctx.surface);
    assert.match(row.request_hash ?? '', /^sha256:[0-9a-f]{64}$/, 'COMMAND row carries the hash');
    if (!isAuthenticatedOnly(this.definition.permission)) {
      assert.equal(row.authz_policy_version_id, AUTHZ_POLICY_VERSION, 'authz record (IAM-007)');
      assert.ok(row.evaluated_principal !== null, 'evaluated principal (IAM-007)');
    }
    if (this.definition.auditPayload !== undefined) {
      assert.match(row.payload_schema ?? '', new RegExp(`^${this.name}@\\d+$`));
    }
    assert.deepEqual(
      trace.audit.filter((r) => r.kind === 'REJECTION'),
      [],
      'no REJECTION row for a success',
    );
    assert.deepEqual(
      trace.outbox.filter((r) => r.event_type === CommandRejected.type),
      [],
      'no CommandRejected event for a success',
    );
    const stored = await idempotencyOf(this.db, run.world.tenantId, envelope.idempotencyKey);
    assert.equal(stored.length, 1, 'one idempotency record');
    const [record] = stored;
    assert.ok(record !== undefined);
    assert.equal(record.response_status, outcome.status, 'the response is stored');
    assert.deepEqual(record.response_body, outcome.body, 'the stored body is the response');
    return outcome.body;
  }

  /**
   * The refusal of `sent` at `stage` with `code`, and its only trace: one `REJECTION` row, a
   * `CommandRejected` event for stages it names, no other audit row, event, job or idempotency
   * record (S02-DR-026, AUD-004).
   */
  async refused(
    run: Run,
    sent: Sent,
    stage: PipelineStage,
    code: StageRejection['code'],
  ): Promise<StageRejection> {
    const { outcome, ctx, envelope } = sent;
    if (outcome.ok) assert.fail(`${this.name} succeeded where ${stage} should refuse ${code}`);
    const rejection = outcome.rejection;
    assert.deepEqual([rejection.stage, rejection.code], [stage, code], 'stage and code');
    const trace = await traceOf(this.db, [ctx.correlationId]);
    assert.equal(trace.audit.length, 1, 'exactly one audit row: the REJECTION (S02-DR-026)');
    const [row] = trace.audit;
    assert.ok(row !== undefined);
    const failure = code === 'INTERNAL_ERROR' || code === 'DEPENDENCY_UNAVAILABLE';
    assert.deepEqual(
      [row.kind, row.action, row.rejection_stage, row.error_code, row.result],
      ['REJECTION', this.name, stage, code, failure ? 'ERROR' : 'REJECTED'],
    );
    assert.equal(row.principal_type, ctx.principal.type);
    // S3 refuses before the envelope is tied to the request; later stages name the attempt.
    assert.equal(row.command_id, stage === 'S3' ? null : envelope.commandId);
    assert.equal(row.payload, null, 'a REJECTION row carries no payload (AUD-004)');
    assert.deepEqual(
      row.field_errors ?? [],
      recordedFieldErrors(rejection.fieldErrors, this.definition.payload),
      'field errors as paths and codes only, client-chosen keys masked',
    );
    assert.deepEqual(
      trace.outbox.map((r) => r.event_type),
      EVENT_STAGES.has(stage) ? [CommandRejected.type] : [],
      'only CommandRejected (S02-AC-047)',
    );
    const event = trace.outbox[0];
    if (event !== undefined) {
      assert.deepEqual(
        [event.envelope.data['command'], event.envelope.data['stage']],
        [this.name, stage],
      );
    }
    assert.equal(trace.jobs, 0, 'no job of a refused command');
    const stored = await idempotencyOf(this.db, run.world.tenantId, envelope.idempotencyKey);
    if (code !== 'IDEMPOTENCY_KEY_REUSED') {
      assert.deepEqual(stored, [], 'no idempotency record for a refused command (S02-DR-043)');
    }
    assert.deepEqual(run.writeFailures, [], 'the rejection was recorded');
    return rejection;
  }

  async unchanged(
    run: Run,
    before: Record<string, { rows: number; digest: string }>,
  ): Promise<void> {
    assert.deepEqual(await this.state(run), before, 'the refused command changed no state');
  }
}

function scenario(
  scenario: StageMatrixScenario,
  title: string,
  notApplicable: string | undefined,
  run: () => Promise<void>,
): StageMatrixCase {
  return { scenario, title, notApplicable, run };
}

function validation(m: Matrix): StageMatrixCase {
  return scenario(
    'validation',
    'S3/S4 validation: a malformed envelope or an unknown payload key is VALIDATION_FAILED with paths and codes only, before authorization and the handler',
    undefined,
    async () => {
      const run = await m.open();
      const before = await m.state(run);

      const envelope = m.envelope(run.request, { idempotencyKey: 'short' });
      const s3 = await m.refused(run, await m.send(run, envelope), 'S3', 'VALIDATION_FAILED');
      assert.deepEqual(
        s3.fieldErrors.map((e) => [e.path, e.code]),
        [['idempotencyKey', 'INVALID_FORMAT']],
      );

      const probe = m.envelope({
        ...run.request,
        payload: { ...run.request.payload, [PROBE_KEY]: STAGE_MATRIX_CANARY },
      });
      const sent = await m.send(run, probe);
      const s4 = await m.refused(run, sent, 'S4', 'VALIDATION_FAILED');
      assert.deepEqual(
        s4.fieldErrors.map((e) => [e.path, e.code]),
        [[`payload.${PROBE_KEY}`, 'UNRECOGNIZED_KEY']],
      );
      assert.ok(!JSON.stringify(visible(s4)).includes(STAGE_MATRIX_CANARY), 'values never echo');
      const trace = await traceOf(m.db, [sent.ctx.correlationId]);
      assert.ok(!JSON.stringify(trace).includes(STAGE_MATRIX_CANARY), 'no canary in audit/events');

      assert.equal(run.authz.calls.length, 0, 'S9 never ran');
      assert.equal(m.handlerCalls, 0, 'the handler never ran');
      await m.unchanged(run, before);
    },
  );
}

function principalPolicy(m: Matrix): StageMatrixCase {
  const refused = refusedCaller(m.definition);
  return scenario(
    'principalPolicy',
    'S5 principal policy: a principal or surface the command does not allow is FORBIDDEN before authorization',
    refused === undefined ? 'the command admits every principal type on every surface' : undefined,
    async () => {
      assert.ok(refused !== undefined);
      const run = await m.open();
      const before = await m.state(run);
      const ctx = { ...run.world.context(), ...refused };
      const rejection = await m.refused(
        run,
        await m.send(run, m.envelope(run.request), ctx),
        'S5',
        'FORBIDDEN',
      );
      assert.ok(
        ['PRINCIPAL_NOT_ALLOWED', 'CONTROLLED_REQUIRES_USER', 'SURFACE_NOT_ALLOWED'].includes(
          rejection.reason ?? '',
        ),
      );
      assert.equal(run.authz.calls.length, 0, 'S9 never ran');
      assert.equal(m.handlerCalls, 0, 'the handler never ran');
      await m.unchanged(run, before);
    },
  );
}

function flagGate(m: Matrix): StageMatrixCase {
  const { flag } = m.definition;
  if (flag === undefined) {
    return scenario(
      'flagGate',
      'S6 flag gate: an ungated command never consults flags, so even a failing flag store cannot refuse it',
      undefined,
      async () => {
        const run = await m.open();
        run.flags.fail(new Error('stage-matrix: flag store unavailable'));
        await m.succeeded(run, await m.send(run, m.envelope(run.request)));
        assert.deepEqual(run.flags.calls, [], 'no flag snapshot was taken');
      },
    );
  }
  return scenario(
    'flagGate',
    `S6 flag gate: with ${flag} off for the tenant the command is PRECONDITION_FAILED (featureDisabled, CONTACT_ROLE tenant.admin)`,
    undefined,
    async () => {
      const run = await m.open();
      const before = await m.state(run);
      run.flags.set(flag, false, run.world.tenantId);
      const rejection = await m.refused(
        run,
        await m.send(run, m.envelope(run.request)),
        'S6',
        'PRECONDITION_FAILED',
      );
      assert.equal(rejection.messageKey, 'pos.error.featureDisabled');
      assert.deepEqual(rejection.remediation, {
        kind: 'CONTACT_ROLE',
        messageKey: 'pos.remediation.contactRole',
        roleKey: 'tenant.admin',
      });
      assert.equal(run.authz.calls.length, 0, 'S9 never ran');
      assert.equal(m.handlerCalls, 0, 'the handler never ran');
      await m.unchanged(run, before);

      run.flags.set(flag, true, run.world.tenantId);
      await m.succeeded(run, await m.send(run, m.envelope(run.request)));
    },
  );
}

function deny(m: Matrix): StageMatrixCase {
  const { permission, readPermission } = m.definition;
  return scenario(
    'deny',
    'S9 deny: a denied permission is FORBIDDEN (or the decision code) with the authz summary audited; an erring service fails closed',
    isAuthenticatedOnly(permission)
      ? 'AUTHENTICATED_ONLY: the command checks no permission at S9'
      : undefined,
    async () => {
      if (isAuthenticatedOnly(permission)) return;
      const run = await m.open();
      const before = await m.state(run);

      run.authz.deny(permission, { reasons: ['NO_GRANT'] });
      const sent = await m.send(run, m.envelope(run.request));
      const denied = await m.refused(run, sent, 'S9', 'FORBIDDEN');
      assert.equal(denied.reason, 'DENIED');
      const [row] = (await traceOf(m.db, [sent.ctx.correlationId])).audit;
      assert.deepEqual(
        [row?.authz_policy_version_id, row?.authz_reasons],
        [AUTHZ_POLICY_VERSION, ['NO_GRANT']],
        'policy version and reason codes (S02-AC-009)',
      );
      assert.ok(row?.evaluated_principal !== null, 'evaluated principal (S02-AC-009)');
      assert.deepEqual(
        run.authz.calls.map((c) => [c.action, c.inTx, c.controlled]),
        [
          [permission, true, m.definition.controlled],
          // A denial is concealed only when the read permission is denied too (IAM-009).
          ...(readPermission === undefined ? [] : [[readPermission, true, false]]),
        ],
        'the permission checked in the transaction',
      );

      run.authz.deny(permission, {
        code: 'SOD_VIOLATION',
        reasons: ['SOD_REQUESTER_SELF_APPROVAL'],
      });
      await m.refused(run, await m.send(run, m.envelope(run.request)), 'S9', 'SOD_VIOLATION');

      run.authz.allow(permission).fail(new Error('stage-matrix: policy store unavailable'));
      const failed = await m.refused(
        run,
        await m.send(run, m.envelope(run.request)),
        'S9',
        'DEPENDENCY_UNAVAILABLE',
      );
      assert.equal(failed.reason, 'AUTHZ_FAILED');
      assert.equal(m.handlerCalls, 0, 'the handler never ran');
      await m.unchanged(run, before);
    },
  );
}

function concealment(m: Matrix): StageMatrixCase {
  const { permission, readPermission } = m.definition;
  const conceals = readPermission !== undefined && !isAuthenticatedOnly(permission);
  return scenario(
    'concealment',
    'concealment: a caller who may not read the target, or names another tenant’s aggregate, gets NOT_FOUND exactly like a missing one',
    !conceals && !m.expectsRevisions
      ? 'the command declares no readPermission and names no aggregate: it acts on the caller’s own tenant'
      : undefined,
    async () => {
      const missing = {
        code: 'NOT_FOUND',
        messageKey: 'pos.error.notFound',
        fieldErrors: [],
        remediation: undefined,
      };
      if (readPermission !== undefined && !isAuthenticatedOnly(permission)) {
        const run = await m.open();
        const before = await m.state(run);
        run.authz.deny(permission).deny(readPermission);
        const hidden = await m.refused(
          run,
          await m.send(run, m.envelope(run.request)),
          'S9',
          'NOT_FOUND',
        );
        assert.equal(hidden.reason, 'CONCEALED');
        assert.deepEqual(visible(hidden), missing, 'indistinguishable from a missing target');
        await m.unchanged(run, before);
      }
      if (m.expectsRevisions) {
        const theirs = await m.open();
        const theirsBefore = await m.state(theirs);
        const mine = await m.open();
        const mineBefore = await m.state(mine);
        const sent = await m.send(mine, m.envelope(theirs.request));
        const { outcome } = sent;
        if (outcome.ok) assert.fail('another tenant’s aggregate was found (INV-01)');
        const stage = outcome.rejection.stage;
        assert.ok(stage === 'S8' || stage === 'S11', `concealed at S8 or S11, not ${stage}`);
        await m.refused(mine, sent, stage, 'NOT_FOUND');
        assert.deepEqual(visible(outcome.rejection), missing, 'indistinguishable from missing');
        assert.equal(m.handlerCalls, 0, 'the handler never ran');
        await m.unchanged(theirs, theirsBefore);
        await m.unchanged(mine, mineBefore);
      }
    },
  );
}

function replay(m: Matrix): StageMatrixCase {
  return scenario(
    'replay',
    'S10 replay: the same key and request return the stored response, re-authorized, with no new audit, event, job or state',
    undefined,
    async () => {
      const run = await m.open();
      const envelope = m.envelope(run.request);
      const first = await m.send(run, envelope);
      const body = await m.succeeded(run, first);
      const state = await m.state(run);
      const stored = await idempotencyOf(m.db, run.world.tenantId, envelope.idempotencyKey);
      const firstTrace = await traceOf(m.db, [first.ctx.correlationId]);
      const checks = run.authz.calls.length;

      const again = await m.send(run, envelope);
      if (!again.outcome.ok)
        assert.fail(`the replay was refused with ${again.outcome.rejection.code}`);
      assert.equal(again.outcome.replayed, true, 'x-pos-idempotent-replay');
      assert.deepEqual(again.outcome.body, body, 'the stored body, original correlation ID');
      assert.equal(m.handlerCalls, 1, 'the handler ran once');
      if (!isAuthenticatedOnly(m.definition.permission)) {
        assert.ok(run.authz.calls.length > checks, 'S9 re-ran before the replay (S02-DR-046)');
      }
      assert.deepEqual(
        await traceOf(m.db, [again.ctx.correlationId]),
        { audit: [], outbox: [], jobs: 0 },
        'the replay wrote nothing',
      );
      assert.deepEqual(await traceOf(m.db, [first.ctx.correlationId]), firstTrace);
      assert.deepEqual(
        await idempotencyOf(m.db, run.world.tenantId, envelope.idempotencyKey),
        stored,
        'the record was not rewritten',
      );
      assert.deepEqual(await m.state(run), state, 'state unchanged by the replay');
    },
  );
}

function reuse(m: Matrix): StageMatrixCase {
  return scenario(
    'reuse',
    'S10 key reuse: the same key with a different request is IDEMPOTENCY_KEY_REUSED and audited; the stored response stays',
    undefined,
    async () => {
      const run = await m.open();
      const envelope = m.envelope(run.request);
      await m.succeeded(run, await m.send(run, envelope));
      const state = await m.state(run);
      const stored = await idempotencyOf(m.db, run.world.tenantId, envelope.idempotencyKey);

      const different: CommandEnvelope =
        run.request.variant === undefined
          ? {
              ...envelope,
              expected: [
                ...(envelope.expected ?? []),
                { aggregate: 'stage_matrix_probe', id: run.world.ids.next('prc'), revision: 1 },
              ],
            }
          : { ...envelope, payload: run.request.variant };
      await m.refused(
        run,
        await m.send(run, { ...different, commandId: run.world.ids.next('cor').slice(4) }),
        'S10',
        'IDEMPOTENCY_KEY_REUSED',
      );
      assert.equal(m.handlerCalls, 1, 'the handler ran for the first request only');
      assert.deepEqual(
        await idempotencyOf(m.db, run.world.tenantId, envelope.idempotencyKey),
        stored,
        'the stored response stays',
      );
      assert.deepEqual(await m.state(run), state);
    },
  );
}

function stale(m: Matrix): StageMatrixCase {
  return scenario(
    'stale',
    'S11 optimistic concurrency: a stale expected revision is CONFLICT_STALE_REVISION (REFRESH, retryable); a missing aggregate is NOT_FOUND',
    m.expectsRevisions
      ? undefined
      : 'OCC skipped: the command names no expected aggregates (expectsRevisions false)',
    async () => {
      const run = await m.open();
      const before = await m.state(run);
      const expected = run.request.expected ?? [];
      const [first, ...rest] = expected;
      assert.ok(first !== undefined);

      const bumped = [{ ...first, revision: first.revision + 1 }, ...rest];
      const conflict = await m.refused(
        run,
        await m.send(run, m.envelope({ ...run.request, expected: bumped })),
        'S11',
        'CONFLICT_STALE_REVISION',
      );
      assert.deepEqual(
        conflict.fieldErrors.map((e) => [e.path, e.code]),
        [['expected[0]', 'STALE']],
      );
      assert.equal(conflict.remediation?.kind, 'REFRESH');
      assert.equal(conflict.retryable, true);

      const prefix = first.id.slice(0, first.id.indexOf('_'));
      assert.ok(isIdPrefix(prefix), `expected[0].id has a known prefix`);
      const absent = [{ ...first, id: run.world.ids.next(prefix) }, ...rest];
      await m.refused(
        run,
        await m.send(run, m.envelope({ ...run.request, expected: absent })),
        'S11',
        'NOT_FOUND',
      );

      if (m.definition.requireExpected) {
        const required = await m.refused(
          run,
          await m.send(run, m.envelope({ payload: run.request.payload })),
          'S3',
          'VALIDATION_FAILED',
        );
        assert.deepEqual(
          required.fieldErrors.map((e) => [e.path, e.code]),
          [['expected', 'REQUIRED']],
        );
      }
      assert.equal(m.handlerCalls, 0, 'the handler never ran');
      await m.unchanged(run, before);
      await m.succeeded(run, await m.send(run, m.envelope(run.request)));
    },
  );
}

function handlerError(m: Matrix): StageMatrixCase {
  return scenario(
    'handlerError',
    'S12 handler error: a handler that fails after writing leaves no state, COMMAND row, event, job or idempotency record; one REJECTION (ERROR) row',
    undefined,
    async () => {
      const run = await m.open();
      const before = await m.state(run);
      const envelope = m.envelope(run.request);
      m.failNextHandlerCalls(() => new InjectedHandlerFailure());
      await m.refused(run, await m.send(run, envelope), 'S12', 'INTERNAL_ERROR');
      assert.equal(m.handlerCalls, 1, 'the handler ran and wrote');
      await m.unchanged(run, before);

      // The key was never stored, so the same request now runs.
      await m.succeeded(run, await m.send(run, envelope));
    },
  );
}

function contention(m: Matrix): StageMatrixCase {
  return scenario(
    'contention',
    'S14 contention: 40001/40P01 retry the transaction from S7 and commit once; after three attempts DEPENDENCY_UNAVAILABLE (contention)',
    undefined,
    async () => {
      const retried = await m.open();
      m.failNextHandlerCalls(
        () => contentionError('40001'),
        () => contentionError('40P01'),
      );
      await m.succeeded(retried, await m.send(retried, m.envelope(retried.request)));
      assert.equal(m.handlerCalls, 3, 'two attempts rolled back, the third committed');
      assert.deepEqual(retried.retries, ['serialization', 'deadlock']);

      const exhausted = await m.open();
      const before = await m.state(exhausted);
      m.failNextHandlerCalls(
        () => contentionError('40001'),
        () => contentionError('40001'),
        () => contentionError('40001'),
      );
      const rejection = await m.refused(
        exhausted,
        await m.send(exhausted, m.envelope(exhausted.request)),
        'S14',
        'DEPENDENCY_UNAVAILABLE',
      );
      assert.deepEqual(
        [rejection.messageKey, rejection.reason, rejection.retryable],
        ['pos.error.contention', 'CONTENTION', true],
      );
      assert.equal(m.handlerCalls, 3, 'three attempts (S02-DR-024)');
      assert.deepEqual(exhausted.retries, ['serialization', 'serialization']);
      await m.unchanged(exhausted, before);
    },
  );
}

function success(m: Matrix): StageMatrixCase {
  return scenario(
    'success',
    'success: Ok with the correlation ID and revisions; one COMMAND row with the authz record; the response stored once',
    undefined,
    async () => {
      const run = await m.open();
      const sent = await m.send(run, m.envelope(run.request));
      const body = await m.succeeded(run, sent);
      assert.equal(typeof body.revisions, 'object', 'revisions map (S02-DR-025)');
      assert.equal(m.handlerCalls, 1);
      const { permission } = m.definition;
      if (!isAuthenticatedOnly(permission)) {
        assert.deepEqual(
          run.authz.calls.map((c) => [c.action, c.inTx, c.controlled]),
          [[permission, true, m.definition.controlled]],
          'authorized once, in the transaction',
        );
      }
      assert.deepEqual(run.retries, []);
      assert.deepEqual(run.invariants, []);
    },
  );
}

/**
 * The stage matrix for one command: a case per {@link StageMatrixScenario}, in pipeline order.
 * Cases that do not apply carry `notApplicable`; register them as skipped tests so the report
 * shows the marker:
 *
 * ```ts
 * for (const c of stageMatrix(subject)) {
 *   const marker = c.notApplicable === undefined ? '' : ` [not applicable: ${c.notApplicable}]`;
 *   it.skipIf(c.notApplicable !== undefined)(`${c.title}${marker}`, () => c.run());
 * }
 * ```
 */
export function stageMatrix(subject: StageMatrixSubject): readonly StageMatrixCase[] {
  const m = new Matrix(subject);
  return [
    validation(m),
    principalPolicy(m),
    flagGate(m),
    deny(m),
    concealment(m),
    replay(m),
    reuse(m),
    stale(m),
    handlerError(m),
    contention(m),
    success(m),
  ];
}

/** The outcomes an audit coverage case proves: a success, or a refusal at a stage. */
export const AUDIT_COVERAGE_OUTCOMES = [
  'COMMAND',
  'S3',
  'S4',
  'S5',
  'S6',
  'S9',
  'S10',
  'S11',
  'S12',
  'S14',
] as const;
export type AuditCoverageOutcome = (typeof AUDIT_COVERAGE_OUTCOMES)[number];

/** One audit coverage check, ready to register as a test. */
export type AuditCoverageCase = {
  readonly outcome: AuditCoverageOutcome;
  readonly title: string;
  readonly notApplicable: string | undefined;
  run(): Promise<void>;
};

/**
 * Audit coverage of one command (AUD-001, AUD-004; S02-DR-023, S02-DR-026; T02-028): a success
 * writes exactly one `COMMAND` row, and a refusal at each post-authentication stage the suite can
 * provoke for any command writes exactly one `REJECTION` row and nothing else. S7, S8 and S13
 * need command-specific failures (a missing target, a broken writer) and are left to the
 * command's own tests. Run it for every registered command ({@link uncoveredCommands}).
 */
export function auditCoverage(subject: StageMatrixSubject): readonly AuditCoverageCase[] {
  const m = new Matrix(subject);
  const { permission, flag } = m.definition;
  const refusedBy = refusedCaller(m.definition);
  const check = (
    outcome: AuditCoverageOutcome,
    title: string,
    notApplicable: string | undefined,
    run: (r: Run) => Promise<void>,
  ): AuditCoverageCase => ({
    outcome,
    title,
    notApplicable,
    run: async () => {
      await run(await m.open());
    },
  });
  const refusal = async (r: Run, stage: PipelineStage, code: StageRejection['code']) => {
    const before = await m.state(r);
    const sent = await m.send(r, m.envelope(r.request));
    await m.refused(r, sent, stage, code);
    await m.unchanged(r, before);
  };
  return [
    check('COMMAND', 'a success writes exactly one COMMAND row', undefined, async (r) => {
      await m.succeeded(r, await m.send(r, m.envelope(r.request)));
    }),
    check('S3', 'an S3 envelope refusal writes exactly one REJECTION row', undefined, async (r) => {
      const sent = await m.send(r, m.envelope(r.request, { idempotencyKey: 'short' }));
      await m.refused(r, sent, 'S3', 'VALIDATION_FAILED');
    }),
    check('S4', 'an S4 payload refusal writes exactly one REJECTION row', undefined, async (r) => {
      const payload = { ...r.request.payload, [PROBE_KEY]: STAGE_MATRIX_CANARY };
      const sent = await m.send(r, m.envelope({ ...r.request, payload }));
      await m.refused(r, sent, 'S4', 'VALIDATION_FAILED');
    }),
    check(
      'S5',
      'an S5 principal refusal writes exactly one REJECTION row',
      refusedBy === undefined
        ? 'the command admits every principal type on every surface'
        : undefined,
      async (r) => {
        assert.ok(refusedBy !== undefined);
        const ctx = { ...r.world.context(), ...refusedBy };
        await m.refused(r, await m.send(r, m.envelope(r.request), ctx), 'S5', 'FORBIDDEN');
      },
    ),
    check(
      'S6',
      'an S6 flag refusal writes exactly one REJECTION row',
      flag === undefined ? 'the command is not gated by a flag' : undefined,
      async (r) => {
        assert.ok(flag !== undefined);
        r.flags.set(flag, false, r.world.tenantId);
        await refusal(r, 'S6', 'PRECONDITION_FAILED');
      },
    ),
    check(
      'S9',
      'an S9 denial writes exactly one REJECTION row',
      isAuthenticatedOnly(permission)
        ? 'AUTHENTICATED_ONLY: the command checks no permission at S9'
        : undefined,
      async (r) => {
        assert.ok(!isAuthenticatedOnly(permission));
        r.authz.deny(permission);
        await refusal(r, 'S9', 'FORBIDDEN');
      },
    ),
    check('S10', 'an S10 key reuse writes exactly one REJECTION row', undefined, async (r) => {
      const envelope = m.envelope(r.request);
      await m.succeeded(r, await m.send(r, envelope));
      const reused: CommandEnvelope = {
        ...envelope,
        commandId: r.world.ids.next('cor').slice(4),
        expected: [
          ...(envelope.expected ?? []),
          { aggregate: 'stage_matrix_probe', id: r.world.ids.next('prc'), revision: 1 },
        ],
      };
      await m.refused(r, await m.send(r, reused), 'S10', 'IDEMPOTENCY_KEY_REUSED');
    }),
    check(
      'S11',
      'an S11 stale revision writes exactly one REJECTION row',
      m.expectsRevisions
        ? undefined
        : 'OCC skipped: the command names no expected aggregates (expectsRevisions false)',
      async (r) => {
        const [first, ...rest] = r.request.expected ?? [];
        assert.ok(first !== undefined);
        const expected = [{ ...first, revision: first.revision + 1 }, ...rest];
        const sent = await m.send(r, m.envelope({ ...r.request, expected }));
        await m.refused(r, sent, 'S11', 'CONFLICT_STALE_REVISION');
      },
    ),
    check('S12', 'an S12 handler failure writes exactly one REJECTION row', undefined, (r) => {
      m.failNextHandlerCalls(() => new InjectedHandlerFailure());
      return refusal(r, 'S12', 'INTERNAL_ERROR');
    }),
    check('S14', 'exhausted S14 retries write exactly one REJECTION row', undefined, (r) => {
      m.failNextHandlerCalls(
        () => contentionError('40001'),
        () => contentionError('40001'),
        () => contentionError('40001'),
      );
      return refusal(r, 'S14', 'DEPENDENCY_UNAVAILABLE');
    }),
  ];
}

/**
 * Registered commands without a coverage subject: a registry-wide suite fails on any, so a
 * command a module registers later cannot go unproven (T02-028).
 */
export function uncoveredCommands(
  registry: Pick<CommandRegistry, 'names'>,
  covered: Iterable<string>,
): string[] {
  const known = new Set(covered);
  return registry.names().filter((name) => !known.has(name));
}

export type ConcurrentDuplicatesOptions = {
  /** Identical requests sent at once; default 20 (S02-AC-013). */
  readonly count?: number;
  /** A database whose app pool admits every request at once; default the subject's. */
  readonly database?: Pick<Database, 'withTenantTx'>;
};

/** What a burst of identical requests left behind. */
export type ConcurrentDuplicatesResult = {
  readonly tenantId: TenantId;
  readonly body: Ok<unknown>;
  readonly handlerCalls: number;
};

/**
 * Sends `count` identical requests (one idempotency key, one principal) at once and checks they
 * had exactly one effect (S02-AC-013, NFR-REL-002): every response is the same success, one of
 * them committed and the rest replayed it, the handler committed once, and the command wrote one
 * `COMMAND` row, one idempotency record, no `REJECTION` and as many rows and events as a single
 * request does in a twin tenant.
 */
export async function concurrentDuplicates(
  subject: StageMatrixSubject,
  options: ConcurrentDuplicatesOptions = {},
): Promise<ConcurrentDuplicatesResult> {
  const count = options.count ?? 20;
  const m = new Matrix(subject, options.database);

  const twin = await m.open();
  const twinBefore = await m.state(twin);
  const single = await m.send(twin, m.envelope(twin.request));
  await m.succeeded(twin, single);
  const twinAfter = await m.state(twin);
  const twinTrace = await traceOf(m.db, [single.ctx.correlationId]);

  const run = await m.open();
  const before = await m.state(run);
  const envelope = m.envelope(run.request);
  const contexts = Array.from({ length: count }, () => run.world.context());
  const sent = await Promise.all(contexts.map((ctx) => m.send(run, envelope, ctx)));

  const bodies = sent.map(({ outcome }) => {
    if (!outcome.ok) {
      const r = outcome.rejection;
      return assert.fail(`a duplicate was refused at ${r.stage} with ${r.code}`);
    }
    return outcome;
  });
  const committed = bodies.filter((o) => !o.replayed);
  assert.equal(committed.length, 1, 'exactly one request committed; the rest replayed it');
  const [winner] = committed;
  assert.ok(winner !== undefined);
  for (const o of bodies) assert.deepEqual(o.body, winner.body, 'every response is the same');
  assert.equal(m.handlerCalls - run.retries.length, 1, 'the handler committed once');

  const trace = await traceOf(
    m.db,
    contexts.map((c) => c.correlationId),
  );
  const kinds = (t: Trace) => t.audit.map((r) => r.kind).sort();
  assert.deepEqual(kinds(trace), kinds(twinTrace), 'the audit rows of one request');
  assert.equal(trace.audit.filter((r) => r.kind === 'COMMAND').length, 1, 'one COMMAND row');
  assert.deepEqual(
    trace.outbox.map((r) => r.event_type).sort(),
    twinTrace.outbox.map((r) => r.event_type).sort(),
    'the events of one request',
  );
  assert.equal(trace.jobs, twinTrace.jobs, 'the jobs of one request');
  assert.equal(
    (await idempotencyOf(m.db, run.world.tenantId, envelope.idempotencyKey)).length,
    1,
    'one idempotency record',
  );
  const after = await m.state(run);
  for (const table of m.stateTables) {
    assert.equal(
      (after[table]?.rows ?? 0) - (before[table]?.rows ?? 0),
      (twinAfter[table]?.rows ?? 0) - (twinBefore[table]?.rows ?? 0),
      `${table}: the rows of one request`,
    );
  }
  return { tenantId: run.world.tenantId, body: winner.body, handlerCalls: m.handlerCalls };
}
