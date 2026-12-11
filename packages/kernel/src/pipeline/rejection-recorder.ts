import { createHmac } from 'node:crypto';
import {
  COMMAND_REJECTION_STAGES,
  CommandRejected,
  commandRejectedAggregate,
  zAnyId,
} from '@procedureos/contracts';
import type {
  Clock,
  CommandRejectionStage,
  CorrelationId,
  ErrorCode,
  Principal,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { KernelAuditWriter } from '../audit/writer.js';
import type { Secret } from '../config/secret.js';
import { withSavepoint } from '../db/tx.js';
import type { Database } from '../db/tx.js';
import { principalKey } from '../idempotency/principal-key.js';
import type { KernelOutboxWriter } from '../outbox/writer.js';
import type { PipelineStage, StageRejection } from './rejection.js';
import type { CommandTarget } from './target.js';

/** Statement timeout of the rejection's own transaction (S02 design §5.5). */
export const REJECTION_TX_TIMEOUT_MS = 2_000;

/** Codes that report a failure (a defect or an outage) rather than a refusal: result `ERROR`. */
const FAILURE_CODES: ReadonlySet<ErrorCode> = new Set(['INTERNAL_ERROR', 'DEPENDENCY_UNAVAILABLE']);

/** Stages `CommandRejected` names; S7 (opening the transaction) is audited only. */
const EVENT_STAGES: ReadonlySet<string> = new Set(COMMAND_REJECTION_STAGES);

const isEventStage = (stage: PipelineStage): stage is CommandRejectionStage =>
  EVENT_STAGES.has(stage);

/** Length of `principalPseudonym` in hex characters (S02-DR-103). */
const PSEUDONYM_LENGTH = 16;

/**
 * The `principalPseudonym` of `CommandRejected` (S02-DR-103): HMAC-SHA-256 of the principal's
 * idempotency key with `TELEMETRY_PSEUDONYM_SALT`, first 16 hex characters. Stable per salt, so
 * repeated rejections of one principal correlate without naming it.
 */
export function principalPseudonym(salt: Secret<Uint8Array>, principal: Principal): string {
  return createHmac('sha256', salt.reveal())
    .update(principalKey(principal))
    .digest('hex')
    .slice(0, PSEUDONYM_LENGTH);
}

/** A rejection that could not be recorded (E-16); the response is unchanged. */
export type RejectionWriteFailure = {
  readonly command: string;
  readonly stage: PipelineStage;
  readonly code: ErrorCode;
  readonly correlationId: CorrelationId;
  readonly error: unknown;
};

export type RejectionRecorderOptions = {
  readonly db: Pick<Database, 'withTenantTx'>;
  readonly audit: Pick<KernelAuditWriter, 'appendRejection'>;
  /** Its event registry must hold `CommandRejected@1`. */
  readonly outbox: Pick<KernelOutboxWriter, 'enqueue'>;
  readonly clock: Clock;
  /** `TELEMETRY_PSEUDONYM_SALT`, for `principalPseudonym`. */
  readonly pseudonymSalt: Secret<Uint8Array>;
  /** Logs `audit.rejection_write_failed` and counts `pos_audit_rejection_write_failures_total`. */
  readonly onWriteFailed?: (failure: RejectionWriteFailure) => void;
};

/** One refused command, as the command bus classified it. */
export type CommandRejection = {
  /** The command name; `unknown` when the request named no registered command. */
  readonly command: string;
  readonly rejection: StageRejection;
  /** The command's resource or first `expected` aggregate, when known. */
  readonly target: CommandTarget | undefined;
};

/**
 * Records refused commands (AUD-004, S02-DR-026) after the command's transaction rolled back: a
 * `REJECTION` audit row and a `CommandRejected` event in a new short transaction, or, for joined
 * dispatch, in a savepoint of the caller's transaction. Only paths, codes and identifiers are
 * recorded, never payload values. S2 rate-limit rejections are aggregated by the HTTP layer and
 * not recorded here. Recording never throws: a failed write is reported and the caller's response
 * stays as it was (E-16).
 */
export class RejectionRecorder {
  readonly #options: RejectionRecorderOptions;

  constructor(options: RejectionRecorderOptions) {
    this.#options = options;
  }

  async record(
    ctx: TrustedContext,
    refused: CommandRejection,
    options: { readonly tx?: Tx } = {},
  ): Promise<void> {
    const { rejection } = refused;
    if (rejection.stage === 'S2') return;
    const write = (tx: Tx) => this.#write(tx, ctx, refused);
    try {
      if (options.tx === undefined) {
        await this.#options.db.withTenantTx(ctx, { timeoutMs: REJECTION_TX_TIMEOUT_MS }, write);
      } else {
        await withSavepoint(options.tx, ctx, write);
      }
    } catch (error) {
      this.#options.onWriteFailed?.({
        command: refused.command,
        stage: rejection.stage,
        code: rejection.code,
        correlationId: ctx.correlationId,
        error,
      });
    }
  }

  async #write(tx: Tx, ctx: TrustedContext, refused: CommandRejection): Promise<void> {
    const { rejection, target, command } = refused;
    const { stage, code } = rejection;
    const request = rejection.request;
    const occurredAt = this.#options.clock.now();
    await this.#options.audit.appendRejection(tx, {
      action: command,
      ...(request?.commandId === undefined ? {} : { commandId: request.commandId }),
      stage,
      errorCode: code,
      result: FAILURE_CODES.has(code) ? 'ERROR' : 'REJECTED',
      ...(request === undefined ? {} : { requestHash: request.requestHash }),
      ...(target === undefined ? {} : { aggregate: target }),
      ...(rejection.fieldErrors.length === 0
        ? {}
        : { fieldErrors: rejection.fieldErrors.map(({ path, code }) => ({ path, code })) }),
      ...(rejection.authz === undefined ? {} : { authz: rejection.authz }),
      occurredAt,
    });
    if (!isEventStage(stage)) return;
    // The event names only prefixed IDs; other targets stay in the audit row.
    const eventTarget =
      target !== undefined && zAnyId.safeParse(target.id).success ? target : undefined;
    await this.#options.outbox.enqueue(tx, {
      eventType: CommandRejected.type,
      schemaVersion: CommandRejected.schemaVersion,
      aggregate: commandRejectedAggregate(ctx.tenantId, eventTarget),
      occurredAt,
      data: {
        command,
        code,
        stage,
        ...(eventTarget === undefined
          ? {}
          : { target: { type: eventTarget.type, id: eventTarget.id } }),
        principalPseudonym: principalPseudonym(this.#options.pseudonymSalt, ctx.principal),
        surface: ctx.surface,
      },
    });
  }
}
