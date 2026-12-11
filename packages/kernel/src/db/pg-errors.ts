import type { ErrorCode } from '@procedureos/contracts';
import { KernelInvariantError } from '../errors/invariant.js';
import { KernelError } from '../errors/kernel-error.js';

/**
 * How a failure from the database layer surfaces to clients (S02-DR-032). `invariant` marks a code
 * defect: the caller counts it in `pos_kernel_invariant_violations_total{invariant}` and, when
 * `security` is set, logs `security.invariant_violation`.
 */
export type PgErrorMapping = {
  readonly code: ErrorCode;
  readonly sqlstate: string | undefined;
  readonly invariant: string | undefined;
  readonly security: boolean;
};

export type MapPgErrorOptions = {
  /**
   * Handler opt-in for unique violations (`23505`): return the catalog code for a constraint, or
   * `undefined` to leave it a defect (`INTERNAL_ERROR`).
   */
  readonly uniqueViolation?: (constraint: string | undefined) => ErrorCode | undefined;
};

/** Transient: lock or serialization failures, timeouts, lost or refused connections. */
const UNAVAILABLE_SQLSTATES: ReadonlySet<string> = new Set([
  '40001', // serialization_failure (after retries)
  '40P01', // deadlock_detected (after retries)
  '57014', // query_canceled: statement_timeout
  '55P03', // lock_not_available: lock_timeout
  '25P03', // idle_in_transaction_session_timeout
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
]);

/** SQLSTATE classes that are transient as a whole: 08 connection exception, 53 insufficient resources. */
const UNAVAILABLE_CLASSES: ReadonlySet<string> = new Set(['08', '53']);

const NETWORK_ERRNOS: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

/** Messages node-postgres uses for a dropped connection; these errors carry no code. */
const CONNECTION_MESSAGES = [
  'Connection terminated',
  'connection timeout',
  'Client has encountered a connection error',
];

const IMMUTABLE_INVARIANTS: Readonly<Record<string, string>> = {
  POS_IMMUTABLE_ROW: 'pg.immutable_row',
  POS_IMMUTABLE_COLUMN: 'pg.immutable_column',
};

/** Code defects caught by a database backstop that are not security relevant. */
const DEFECT_INVARIANTS: Readonly<Record<string, string>> = {
  POS_IDEMPOTENCY_INCOMPLETE: 'pg.idempotency_incomplete',
};

type PgLikeError = { code?: unknown; message?: unknown; constraint?: unknown };

function fields(error: unknown): {
  code: string | undefined;
  message: string;
  constraint: string | undefined;
} {
  if (typeof error !== 'object' || error === null)
    return { code: undefined, message: '', constraint: undefined };
  const e = error as PgLikeError;
  return {
    code: typeof e.code === 'string' ? e.code : undefined,
    message: typeof e.message === 'string' ? e.message : '',
    constraint: typeof e.constraint === 'string' ? e.constraint : undefined,
  };
}

function mapped(
  code: ErrorCode,
  sqlstate: string | undefined,
  invariant?: string,
  security = false,
): PgErrorMapping {
  return { code, sqlstate, invariant, security };
}

/** Maps an error thrown inside a kernel transaction to its catalog code (S02-DR-032). */
export function mapPgError(error: unknown, options: MapPgErrorOptions = {}): PgErrorMapping {
  if (error instanceof KernelError) return mapped(error.code, undefined);
  if (error instanceof KernelInvariantError)
    return mapped('INTERNAL_ERROR', undefined, error.invariant);

  const { code, message, constraint } = fields(error);
  const sqlstate = code !== undefined && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;

  if (sqlstate !== undefined) {
    if (UNAVAILABLE_SQLSTATES.has(sqlstate) || UNAVAILABLE_CLASSES.has(sqlstate.slice(0, 2))) {
      return mapped('DEPENDENCY_UNAVAILABLE', sqlstate);
    }
    switch (sqlstate) {
      case '23505': {
        const opted = options.uniqueViolation?.(constraint);
        return mapped(opted ?? 'INTERNAL_ERROR', sqlstate);
      }
      case '42501':
        return mapped(
          'INTERNAL_ERROR',
          sqlstate,
          message.includes('row-level security') ? 'pg.rls_violation' : 'pg.insufficient_privilege',
          true,
        );
      case '25006':
        return mapped('INTERNAL_ERROR', sqlstate, 'pg.read_only_write', true);
      case 'P0001': {
        const invariant = IMMUTABLE_INVARIANTS[message];
        if (invariant !== undefined) return mapped('INTERNAL_ERROR', sqlstate, invariant, true);
        return mapped('INTERNAL_ERROR', sqlstate, DEFECT_INVARIANTS[message]);
      }
      default:
        return mapped('INTERNAL_ERROR', sqlstate);
    }
  }

  if (code !== undefined && NETWORK_ERRNOS.has(code))
    return mapped('DEPENDENCY_UNAVAILABLE', undefined);
  if (CONNECTION_MESSAGES.some((text) => message.includes(text))) {
    return mapped('DEPENDENCY_UNAVAILABLE', undefined);
  }
  return mapped('INTERNAL_ERROR', undefined);
}

/** {@link mapPgError} as a `KernelError` carrying the original error as `cause`. */
export function toKernelError(error: unknown, options: MapPgErrorOptions = {}): KernelError {
  if (error instanceof KernelError) return error;
  const { code, sqlstate, invariant } = mapPgError(error, options);
  const detail = invariant ?? sqlstate ?? 'unclassified';
  return new KernelError(code, `database error (${detail})`, { cause: error });
}
