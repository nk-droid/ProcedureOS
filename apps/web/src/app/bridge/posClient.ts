import type { ExpectedRevision, Ok, PageRequest } from '@procedureos/contracts';
import { CORRELATION_HEADER, newCorrelationId } from './correlation.js';
import { buildCommandEnvelope, buildQueryEnvelope, parseResponse } from './envelopes.js';
import { PosError, isPosError } from './errors.js';
import type {
  CommandName,
  CommandPayload,
  CommandResult,
  QueryName,
  QueryParams,
  QueryResult,
} from './operations.js';
import { PayloadGuardError, guardPayload } from './payloadGuard.js';
import type { ForbiddenPayloadField, PayloadGuardMode } from './payloadGuard.js';
import type { Transport, TransportRequest, TransportResponse } from './transport.js';
import { ulid } from './ulid.js';
import type { UlidSource } from './ulid.js';

/**
 * The only gateway from the UI to the control plane (S17-DR-003, design §4.2). Queries make one
 * attempt (TanStack Query applies the S17-DR-008 retry policy); commands retry once, with the same
 * idempotency key and a fresh `commandId`, only when the transport produced no response.
 */

/**
 * The envelope's `idempotencyKey` format (contracts `IDEMPOTENCY_KEY_PATTERN`, equality tested). Kept
 * local because importing values from the contracts envelope module would bundle Zod.
 */
export const INTENT_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;

/** S17-DR-009 client timeouts. */
export const QUERY_TIMEOUT_MS = 10_000;
export const COMMAND_TIMEOUT_MS = 15_000;

export type OperationRef = { readonly kind: 'query' | 'command'; readonly name: string };

export type PosClientOptions = {
  readonly transport: Transport;
  /** `throw` in development/test builds, `strip` in production (S17-DR-007). */
  readonly guardMode: PayloadGuardMode;
  readonly ulidSource?: UlidSource;
  readonly timeoutsMs?: { readonly query?: number; readonly command?: number };
  /** Owner result-schema check; development and test builds only (design §4.2). */
  readonly validateResult?: (name: string, result: unknown) => void | Promise<void>;
  /** Observes every failure, e.g. to refetch capabilities after `FORBIDDEN` (S17-DR-020). */
  readonly onError?: (error: PosError, operation: OperationRef) => void;
  /** Runs after a command succeeds, e.g. to invalidate the queries it declares (S17-DR-010). */
  readonly onCommandSuccess?: (name: CommandName, ok: Ok<unknown>) => void;
  /** Extra headers per operation, read at send time (the sample workspace headers). */
  readonly requestHeaders?: (operation: OperationRef) => Readonly<Record<string, string>>;
};

export type QueryCallOptions = {
  readonly signal?: AbortSignal;
  readonly correlationId?: string;
};

export type CommandCallOptions = {
  /** `idempotencyKey`: one per user intent, reused for every retry of it (S17-DR-004). */
  readonly intentKey: string;
  /** Revisions copied from the read model the user acted on (S17-DR-005). */
  readonly expected?: readonly ExpectedRevision[];
  readonly correlationId?: string;
  /** Identity-named fields the command schema itself declares (e.g. an assignee `accountId`). */
  readonly allowFields?: readonly ForbiddenPayloadField[];
};

export type PosClient = {
  query<Q extends QueryName>(
    name: Q,
    params: QueryParams<Q>,
    page?: PageRequest,
    options?: QueryCallOptions,
  ): Promise<Ok<QueryResult<Q>>>;
  command<C extends CommandName>(
    name: C,
    payload: CommandPayload<C>,
    options: CommandCallOptions,
  ): Promise<Ok<CommandResult<C>>>;
};

function clientValidation(error: unknown, correlationId: string): PosError {
  return new PosError({
    code: 'CLIENT_VALIDATION',
    message: error instanceof Error ? error.message : 'Invalid request',
    retryable: false,
    correlationId,
    cause: error,
  });
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  return reason instanceof Error
    ? reason
    : new DOMException('The operation was aborted.', 'AbortError');
}

/**
 * Sends one request. Resolves with the response; rejects with `NETWORK` when the transport gave
 * no response, `TIMEOUT` after `timeoutMs`, or the signal's reason when aborted.
 */
function send(
  transport: Transport,
  request: TransportRequest,
  correlationId: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<TransportResponse> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(abortReason(signal));
      return;
    }
    let settled = false;
    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      settle();
    };
    const onAbort = (event: Event): void => {
      const target = event.target;
      finish(() => {
        reject(
          target instanceof AbortSignal
            ? abortReason(target)
            : new DOMException('The operation was aborted.', 'AbortError'),
        );
      });
    };
    const timer = setTimeout(() => {
      finish(() => {
        reject(
          new PosError({
            code: 'TIMEOUT',
            message: `No response within ${String(timeoutMs)} ms`,
            retryable: true,
            correlationId,
          }),
        );
      });
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    transport(request).then(
      (response) => {
        finish(() => {
          resolve(response);
        });
      },
      (error: unknown) => {
        finish(() => {
          reject(
            new PosError({
              code: 'NETWORK',
              message: 'The control plane could not be reached',
              retryable: true,
              correlationId,
              cause: error,
            }),
          );
        });
      },
    );
  });
}

export function createPosClient(options: PosClientOptions): PosClient {
  const { transport, guardMode, ulidSource, validateResult, onError, onCommandSuccess } = options;
  const extraHeaders = (operation: OperationRef): Readonly<Record<string, string>> =>
    options.requestHeaders?.(operation) ?? {};
  const queryTimeout = options.timeoutsMs?.query ?? QUERY_TIMEOUT_MS;
  const commandTimeout = options.timeoutsMs?.command ?? COMMAND_TIMEOUT_MS;

  const report = (error: unknown, operation: OperationRef): never => {
    if (isPosError(error)) onError?.(error, operation);
    throw error;
  };

  // An observer failure must not turn a committed command into a reported failure.
  const notifySuccess = (name: CommandName, ok: Ok<unknown>): void => {
    try {
      onCommandSuccess?.(name, ok);
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  };

  const finish = async <T>(name: string, ok: Ok<unknown>): Promise<Ok<T>> => {
    if (validateResult !== undefined) await validateResult(name, ok.result);
    return ok as Ok<T>;
  };

  return {
    async query(name, params, page, callOptions) {
      const operation: OperationRef = { kind: 'query', name };
      const correlationId = callOptions?.correlationId ?? newCorrelationId(ulidSource);
      try {
        let safeParams: Record<string, unknown>;
        try {
          safeParams = guardPayload(params, guardMode);
        } catch (error) {
          throw error instanceof PayloadGuardError ? clientValidation(error, correlationId) : error;
        }
        const response = await send(
          transport,
          {
            path: `/v1/query/${name}`,
            headers: { ...extraHeaders(operation), [CORRELATION_HEADER]: correlationId },
            body: buildQueryEnvelope(name, safeParams, page),
          },
          correlationId,
          queryTimeout,
          callOptions?.signal,
        );
        return await finish(name, parseResponse(response, correlationId));
      } catch (error) {
        return report(error, operation);
      }
    },

    async command(name, payload, callOptions) {
      const operation: OperationRef = { kind: 'command', name };
      const correlationId = callOptions.correlationId ?? newCorrelationId(ulidSource);
      try {
        if (!INTENT_KEY_PATTERN.test(callOptions.intentKey)) {
          throw clientValidation(
            new Error('intentKey is not a valid idempotency key'),
            correlationId,
          );
        }
        let safePayload: Record<string, unknown>;
        try {
          safePayload = guardPayload(payload, guardMode, callOptions.allowFields);
        } catch (error) {
          throw error instanceof PayloadGuardError ? clientValidation(error, correlationId) : error;
        }
        for (let attempt = 0; ; attempt += 1) {
          const envelope = buildCommandEnvelope(name, safePayload, {
            commandId: ulid(ulidSource),
            idempotencyKey: callOptions.intentKey,
            ...(callOptions.expected === undefined ? {} : { expected: callOptions.expected }),
          });
          try {
            const response = await send(
              transport,
              {
                path: `/v1/cmd/${name}`,
                headers: { ...extraHeaders(operation), [CORRELATION_HEADER]: correlationId },
                body: envelope,
              },
              correlationId,
              commandTimeout,
              undefined,
            );
            const ok = await finish<CommandResult<typeof name>>(
              name,
              parseResponse(response, correlationId),
            );
            notifySuccess(name, ok);
            return ok;
          } catch (error) {
            // S17-DR-008: one retry, same key, only when no response arrived.
            if (attempt === 0 && isPosError(error) && error.code === 'NETWORK') continue;
            throw error;
          }
        }
      } catch (error) {
        return report(error, operation);
      }
    },
  };
}
