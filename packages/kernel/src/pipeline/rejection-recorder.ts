import type { CorrelationId, ErrorCode, TrustedContext, Tx } from '@procedureos/contracts';
import type { KernelAuditWriter } from '../audit/writer.js';
import { withSavepoint } from '../db/tx.js';
import type { Database } from '../db/tx.js';
import type { PipelineStage, StageRejection } from './rejection.js';
import type { CommandTarget } from './target.js';

/** Statement timeout of the rejection's own transaction (S02 design §5.5). */
export const REJECTION_TX_TIMEOUT_MS = 2_000;

/** Codes that report a failure (a defect or an outage) rather than a refusal: result `ERROR`. */
const FAILURE_CODES: ReadonlySet<ErrorCode> = new Set(['INTERNAL_ERROR', 'DEPENDENCY_UNAVAILABLE']);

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
 * `REJECTION` audit row in a new short transaction, or, for joined dispatch, in a savepoint of the
 * caller's transaction. Only paths, codes and identifiers are recorded, never payload values.
 * Recording never throws: a failed write is reported and the caller's response stays as it was.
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
    const write = (tx: Tx) => this.#write(tx, refused);
    try {
      if (options.tx === undefined) {
        await this.#options.db.withTenantTx(ctx, { timeoutMs: REJECTION_TX_TIMEOUT_MS }, write);
      } else {
        await withSavepoint(options.tx, ctx, write);
      }
    } catch (error) {
      const { rejection } = refused;
      this.#options.onWriteFailed?.({
        command: refused.command,
        stage: rejection.stage,
        code: rejection.code,
        correlationId: ctx.correlationId,
        error,
      });
    }
  }

  async #write(tx: Tx, refused: CommandRejection): Promise<void> {
    const { rejection, target } = refused;
    const request = rejection.request;
    await this.#options.audit.appendRejection(tx, {
      action: refused.command,
      ...(request?.commandId === undefined ? {} : { commandId: request.commandId }),
      stage: rejection.stage,
      errorCode: rejection.code,
      result: FAILURE_CODES.has(rejection.code) ? 'ERROR' : 'REJECTED',
      ...(request === undefined ? {} : { requestHash: request.requestHash }),
      ...(target === undefined ? {} : { aggregate: target }),
      ...(rejection.fieldErrors.length === 0
        ? {}
        : { fieldErrors: rejection.fieldErrors.map(({ path, code }) => ({ path, code })) }),
      ...(rejection.authz === undefined ? {} : { authz: rejection.authz }),
    });
  }
}
