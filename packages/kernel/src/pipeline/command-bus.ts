import { performance } from 'node:perf_hooks';
import { CommandRejected, ERROR_CATALOG } from '@procedureos/contracts';
import type {
  AuthorizationService,
  Clock,
  CommandEnvelope,
  CorrelationId,
  ErrorCode,
  EventRegistry,
  IdGenerator,
  Instant,
  Ok,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { AuditPayloadRegistry } from '../audit/payload-registry.js';
import type { KernelAuditWriter } from '../audit/writer.js';
import type { Secret } from '../config/secret.js';
import type { AggregateLockRegistry } from '../db/aggregate-locks.js';
import { mapPgError } from '../db/pg-errors.js';
import { isRetryable, txBoundTenant, withSavepoint } from '../db/tx.js';
import type { Database } from '../db/tx.js';
import { KernelInvariantError } from '../errors/invariant.js';
import { KernelError } from '../errors/kernel-error.js';
import type { FlagReader } from '../flags/snapshot.js';
import type { StoredResponse } from '../idempotency/store.js';
import type { KernelJobScheduler } from '../jobs/scheduler.js';
import type { KernelOutboxWriter } from '../outbox/writer.js';
import { inSpan } from '../telemetry/tracing.js';
import type { KernelSpan } from '../telemetry/tracing.js';
import { admitCommand } from './admission.js';
import type { AdmissionProgress } from './admission.js';
import { isAuthenticatedOnly } from './define-command.js';
import { DomainRejection } from './domain-rejection.js';
import { runPreflight } from './preflight.js';
import type { Preflight } from './preflight.js';
import { RejectionRecorder } from './rejection-recorder.js';
import type { RejectionWriteFailure } from './rejection-recorder.js';
import { StageRejection } from './rejection.js';
import type { PipelineStage } from './rejection.js';
import type { CommandRegistry } from './registry.js';
import { commandTxOptions } from './stages/s07-transaction.js';
import { STALE_REVISION_REMEDIATION } from './stages/s11-occ.js';
import { runHandler } from './stages/s12-handler.js';
import { persistCommand } from './stages/s13-persist.js';
import { StageTimer } from './stage-timer.js';
import type { StageDurations } from './stage-timer.js';
import { commandTarget } from './target.js';

/** Attempts of a command transaction failing with `40001`/`40P01` (S02-DR-024). */
export const MAX_COMMAND_ATTEMPTS = 3;

/** The `action` of rejections before a registered command was named (S02 design §5.5). */
export const UNKNOWN_COMMAND = 'unknown';

export type TxRetryReason = 'serialization' | 'deadlock';

/** One finished command, for `pos_command_total`, the `command.*` logs and usage counters. */
export type CommandSummary = {
  readonly command: string;
  readonly result: 'SUCCEEDED' | 'REPLAYED' | 'REJECTED';
  readonly correlationId: CorrelationId;
  /** For per-tenant usage (S02-DR-126) only: never a metric label or span attribute. */
  readonly tenantId: TenantId;
  /** Audit rows the command wrote: its S13 rows, the `REJECTION` row, or none for a replay. */
  readonly auditRows: number;
  readonly durationMs: number;
  /** Rejections only. */
  readonly code?: ErrorCode;
  readonly stage?: PipelineStage;
  /** Milliseconds per stage the command reached, unrounded. */
  readonly stages?: StageDurations;
};

/** Telemetry of the bus; every hook is optional and must not throw. */
export type CommandBusHooks = {
  readonly onCompleted?: (summary: CommandSummary) => void;
  /** `pos_tx_retries_total{reason}` (S02-DR-024). */
  readonly onTxRetry?: (reason: TxRetryReason) => void;
  /** `pos_kernel_invariant_violations_total{invariant}`; `security` also logs it. */
  readonly onInvariant?: (invariant: string, security: boolean) => void;
  /** `audit.rejection_write_failed` and its counter (E-16). */
  readonly onRejectionWriteFailed?: (failure: RejectionWriteFailure) => void;
};

export type CommandBusOptions = {
  readonly registry: Pick<CommandRegistry, 'get' | 'names'>;
  readonly db: Pick<Database, 'withTenantTx'>;
  readonly flags: FlagReader;
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  readonly locks: Pick<AggregateLockRegistry, 'has' | 'lock'>;
  /** The bus registers each command's `auditPayload` with the writer's payload registry. */
  readonly audit: Pick<
    KernelAuditWriter,
    'appendCommand' | 'appendMany' | 'appendRejection' | 'payloads'
  >;
  readonly outbox: Pick<KernelOutboxWriter, 'enqueue' | 'enqueueMany'>;
  /**
   * The outbox writer's event registry; handler events are checked against it when emitted. It
   * must hold `CommandRejected@1`.
   */
  readonly events: EventRegistry;
  readonly jobs: Pick<KernelJobScheduler, 'prepare' | 'schedule'>;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** `TELEMETRY_PSEUDONYM_SALT`: `CommandRejected` names the principal by its pseudonym. */
  readonly pseudonymSalt: Secret<Uint8Array>;
  readonly authorizeTimeoutMs?: number;
  readonly hooks?: CommandBusHooks;
};

/** A command from the HTTP route (`POST /v1/cmd/:name`). */
export type CommandRequest = {
  readonly routeName: string;
  /** The parsed JSON body; S0 already enforced size and structure limits. */
  readonly body: unknown;
  readonly ctx: TrustedContext;
  /** The request deadline (S02-DR-029): aborts the handler and ends the transaction. */
  readonly signal?: AbortSignal;
  /** Paths of client identity fields S3 discarded, for the security signal (S02-DR-008). */
  readonly onIdentityFieldsStripped?: (paths: readonly string[]) => void;
};

/** A committed or replayed success (S02-DR-025, S02-DR-042). */
export type CommandResponse = {
  readonly status: 200 | 202;
  /** For a replay, the stored body with the original `correlationId`. */
  readonly body: Ok<unknown>;
  readonly replayed: boolean;
};

export type CommandOutcome =
  | ({ readonly ok: true } & CommandResponse)
  | { readonly ok: false; readonly rejection: StageRejection };

export type DispatchOptions = {
  /**
   * Joined mode (S02 design §5.3): run inside a savepoint of this open transaction, bound to the
   * caller's tenant. A rejection rolls back to the savepoint and is recorded in the transaction;
   * contention (`40001`/`40P01`) and an aborted `signal` are thrown for the caller to retry.
   */
  readonly tx?: Tx;
  readonly signal?: AbortSignal;
};

/** Rolls the transaction back and answers with a stored response (S02-DR-042). */
class Replay extends Error {
  readonly response: StoredResponse;

  constructor(response: StoredResponse) {
    super('idempotent replay');
    this.name = 'Replay';
    this.response = response;
  }
}

const NOT_ABORTED = new AbortController().signal;

/** What the attempt that committed wrote, for the summary. */
type Written = { auditRows: number };

function retryReason(error: unknown): TxRetryReason {
  return (error as { code?: unknown }).code === '40P01' ? 'deadlock' : 'serialization';
}

/** Registers `<name>@1` for each command declaring an audit payload, once per registry. */
function registerAuditPayloads(
  registry: Pick<CommandRegistry, 'get' | 'names'>,
  payloads: AuditPayloadRegistry,
): void {
  const registered = payloads.entries();
  for (const name of registry.names()) {
    const schema = registry.get(name)?.auditPayload;
    if (schema === undefined) continue;
    if (registered.some(([key, known]) => known === schema && key.startsWith(`${name}@`))) continue;
    payloads.register(name, schema);
  }
}

/**
 * The command bus (S02 design §5.3, IF-05): stages S3–S15 for every command. S3–S6 run before
 * the transaction; S7 opens it (or a savepoint in joined mode); S8–S11 admit the command; S12 runs
 * the handler; S13 writes its audit rows, events, jobs and idempotency record; S14 commits,
 * retrying the whole transaction from S7 on `40001`/`40P01` up to three attempts; S15 answers.
 * Every rejection rolls back and is recorded separately as a `REJECTION` audit row and a
 * `CommandRejected` event (AUD-004, S02-DR-026).
 */
export class CommandBus {
  readonly #options: CommandBusOptions;
  readonly #hooks: CommandBusHooks;
  readonly #rejections: RejectionRecorder;

  constructor(options: CommandBusOptions) {
    if (!options.events.has(CommandRejected.key)) {
      throw new KernelInvariantError(
        'pipeline.command_rejected_unregistered',
        `the event registry must hold ${CommandRejected.key}`,
      );
    }
    this.#options = options;
    this.#hooks = options.hooks ?? {};
    const { onRejectionWriteFailed } = this.#hooks;
    this.#rejections = new RejectionRecorder({
      db: options.db,
      audit: options.audit,
      outbox: options.outbox,
      clock: options.clock,
      pseudonymSalt: options.pseudonymSalt,
      ...(onRejectionWriteFailed === undefined ? {} : { onWriteFailed: onRejectionWriteFailed }),
    });
    registerAuditPayloads(options.registry, options.audit.payloads);
  }

  /** The HTTP path: answers or throws the recorded {@link StageRejection}. */
  async execute(request: CommandRequest): Promise<CommandResponse> {
    const outcome = await this.#run(request, undefined);
    if (!outcome.ok) throw outcome.rejection;
    return { status: outcome.status, body: outcome.body, replayed: outcome.replayed };
  }

  /**
   * Internal callers (`APP`, `SYSTEM_JOB`; S02-DR-027): the same stages from S3, with the outcome
   * returned instead of thrown so the caller decides whether to continue. Job-originated commands
   * use idempotency keys `job:<jobKey>:<chainId>`, delivery-originated ones
   * `evt:<consumerKey>:<eventId>:<ordinal>`.
   */
  async dispatch(
    ctx: TrustedContext,
    envelope: CommandEnvelope,
    options: DispatchOptions = {},
  ): Promise<CommandOutcome> {
    if (options.tx !== undefined && txBoundTenant(options.tx) !== ctx.tenantId) {
      throw new KernelInvariantError(
        'pipeline.dispatch_tenant',
        'joined dispatch needs a transaction bound to the command tenant',
      );
    }
    return this.#run(
      {
        routeName: envelope.command,
        body: envelope,
        ctx,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
      },
      options.tx,
    );
  }

  async #run(request: CommandRequest, joined: Tx | undefined): Promise<CommandOutcome> {
    const { ctx } = request;
    const command =
      this.#options.registry.get(request.routeName) === undefined
        ? UNKNOWN_COMMAND
        : request.routeName;
    return inSpan(
      'pos.command',
      {
        attributes: {
          'pos.command': command,
          'pos.correlation_id': ctx.correlationId,
          'pos.surface': ctx.surface,
          'pos.principal_type': ctx.principal.type,
        },
      },
      (span) => this.#runInSpan(request, joined, command, span),
    );
  }

  async #runInSpan(
    request: CommandRequest,
    joined: Tx | undefined,
    command: string,
    span: KernelSpan,
  ): Promise<CommandOutcome> {
    const started = performance.now();
    const { ctx, signal } = request;
    const progress = new StageTimer('S3');
    const written: Written = { auditRows: 0 };
    let preflight: Preflight | undefined;
    try {
      preflight = await runPreflight(
        {
          registry: this.#options.registry,
          routeName: request.routeName,
          body: request.body,
          ctx,
          flags: this.#options.flags,
          ...(request.onIdentityFieldsStripped === undefined
            ? {}
            : { onIdentityFieldsStripped: request.onIdentityFieldsStripped }),
        },
        progress,
      );
      progress.stage = 'S7';
      const response = await this.#transact(preflight, request, progress, joined, written);
      const result = response.replayed ? 'REPLAYED' : 'SUCCEEDED';
      span.set({ 'pos.result': result });
      this.#completed(ctx, command, started, progress, result, written.auditRows);
      return { ok: true, ...response };
    } catch (error) {
      if (joined !== undefined && (isRetryable(error) || signal?.aborted === true)) throw error;
      const rejection = this.#classify(error, progress.stage, signal, preflight);
      const target = commandTarget(progress.resource, rejection.request?.expected ?? []);
      const payloadSchema =
        command === UNKNOWN_COMMAND ? undefined : this.#options.registry.get(command)?.payload;
      const recorded = await this.#rejections.record(
        ctx,
        { command, rejection, target, ...(payloadSchema === undefined ? {} : { payloadSchema }) },
        joined === undefined ? {} : { tx: joined },
      );
      span.set({
        'pos.result': 'REJECTED',
        'pos.code': rejection.code,
        'pos.stage.failed': rejection.stage,
      });
      if (ERROR_CATALOG[rejection.code].httpStatus >= 500) span.fail(rejection.code);
      this.#completed(ctx, command, started, progress, 'REJECTED', recorded ? 1 : 0, rejection);
      return { ok: false, rejection };
    }
  }

  /** S7 and S14: the command's own transaction with retries, or a savepoint of the caller's. */
  async #transact(
    preflight: Preflight,
    request: CommandRequest,
    progress: AdmissionProgress,
    joined: Tx | undefined,
    written: Written,
  ): Promise<CommandResponse> {
    // The command's single clock reading (S02-DR-113), kept across retries.
    const now = this.#options.clock.now();
    const attempt = (tx: Tx) => this.#attempt(tx, preflight, request, progress, now, written);
    try {
      if (joined !== undefined) return await withSavepoint(joined, request.ctx, attempt);
      return await this.#options.db.withTenantTx(
        request.ctx,
        {
          ...commandTxOptions(preflight.definition),
          retries: MAX_COMMAND_ATTEMPTS - 1,
          onRetry: (_attempt, error) => {
            progress.stage = 'S7';
            progress.resource = undefined;
            this.#hooks.onTxRetry?.(retryReason(error));
          },
          ...(request.signal === undefined ? {} : { signal: request.signal }),
        },
        attempt,
      );
    } catch (error) {
      if (error instanceof Replay) {
        return { status: error.response.status, body: error.response.body, replayed: true };
      }
      throw error;
    }
  }

  /** S8–S13 in `tx`; resolving lets the transaction commit (S14). */
  async #attempt(
    tx: Tx,
    preflight: Preflight,
    request: CommandRequest,
    progress: AdmissionProgress,
    now: Instant,
    written: Written,
  ): Promise<CommandResponse> {
    // A retried attempt counts afresh; a replay writes nothing.
    written.auditRows = 0;
    const { definition, envelope, payload, requestHash, flags } = preflight;
    const { ctx } = request;
    const { authorizeTimeoutMs } = this.#options;
    const admission = await admitCommand(
      tx,
      {
        preflight,
        ctx,
        authz: this.#options.authz,
        locks: this.#options.locks,
        now,
        ...(authorizeTimeoutMs === undefined ? {} : { authorizeTimeoutMs }),
      },
      progress,
    );
    if (admission.kind === 'REPLAY') throw new Replay(admission.response);

    progress.stage = 'S12';
    const { output, effects } = await runHandler(definition, payload, {
      command: {
        name: definition.name,
        permission: isAuthenticatedOnly(definition.permission) ? undefined : definition.permission,
        controlled: definition.controlled,
      },
      trusted: ctx,
      tx,
      now,
      ids: this.#options.ids,
      flags,
      signal: request.signal ?? NOT_ABORTED,
      authz: admission.decision,
      locked: admission.revisions,
      locks: this.#options.locks,
      events: this.#options.events,
      jobs: this.#options.jobs,
    });

    progress.stage = 'S13';
    const stored = await persistCommand(
      tx,
      {
        definition,
        ctx,
        envelope,
        payload,
        requestHash,
        decision: admission.decision,
        target: commandTarget(admission.resource, envelope.expected ?? []),
        now,
        output,
        effects,
      },
      { audit: this.#options.audit, outbox: this.#options.outbox, jobs: this.#options.jobs },
    );
    // The COMMAND row, a TRANSITION row per transition and the handler's own rows.
    written.auditRows = 1 + effects.transitions.length + effects.audits.length;
    progress.stage = 'S14';
    return { status: stored.status, body: stored.body, replayed: false };
  }

  /** Any failure as the rejection the caller sees, tied to the parsed request when there is one. */
  #classify(
    error: unknown,
    stage: PipelineStage,
    signal: AbortSignal | undefined,
    preflight: Preflight | undefined,
  ): StageRejection {
    const rejection = this.#rejectionFor(error, stage, signal);
    if (rejection.request !== undefined || preflight === undefined) return rejection;
    const { envelope, requestHash } = preflight;
    return rejection.withRequest({
      command: envelope.command,
      commandId: envelope.commandId,
      requestHash,
      expected: envelope.expected ?? [],
    });
  }

  #rejectionFor(
    error: unknown,
    stage: PipelineStage,
    signal: AbortSignal | undefined,
  ): StageRejection {
    if (error instanceof StageRejection) return error;
    const stale = (code: ErrorCode) =>
      code === 'CONFLICT_STALE_REVISION' ? { remediation: STALE_REVISION_REMEDIATION } : {};
    if (error instanceof DomainRejection) {
      return new StageRejection(stage, error.code, {
        fieldErrors: error.fieldErrors,
        messageKey: error.messageKey,
        ...(error.remediation === undefined
          ? stale(error.code)
          : { remediation: error.remediation }),
        reason: error.reason ?? 'DOMAIN_REJECTION',
        cause: error,
      });
    }
    if (signal?.aborted === true) {
      return new StageRejection(stage, 'DEPENDENCY_UNAVAILABLE', {
        messageKey: 'pos.error.timeout',
        reason: 'DEADLINE',
        cause: error,
      });
    }
    if (isRetryable(error)) {
      return new StageRejection('S14', 'DEPENDENCY_UNAVAILABLE', {
        messageKey: 'pos.error.contention',
        reason: 'CONTENTION',
        cause: error,
      });
    }
    if (error instanceof KernelError) {
      return new StageRejection(stage, error.code, {
        messageKey: error.messageKey,
        ...stale(error.code),
        reason: 'KERNEL_ERROR',
        cause: error,
      });
    }
    const mapped = mapPgError(error);
    if (mapped.invariant !== undefined) {
      this.#hooks.onInvariant?.(mapped.invariant, mapped.security);
    }
    return new StageRejection(stage, mapped.code, {
      reason: mapped.invariant ?? mapped.sqlstate ?? 'UNCLASSIFIED',
      cause: error,
    });
  }

  #completed(
    ctx: TrustedContext,
    command: string,
    started: number,
    progress: StageTimer,
    result: CommandSummary['result'],
    auditRows: number,
    rejection?: StageRejection,
  ): void {
    const stages = progress.finish();
    this.#hooks.onCompleted?.({
      command,
      result,
      correlationId: ctx.correlationId,
      tenantId: ctx.tenantId,
      auditRows,
      durationMs: Math.round(performance.now() - started),
      stages,
      ...(rejection === undefined ? {} : { code: rejection.code, stage: rejection.stage }),
    });
  }
}
