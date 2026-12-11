import { z } from 'zod';
import { ERROR_CODES, MAX_FIELD_ERRORS, REMEDIATION_KINDS, isFieldErrorCode } from './errors.js';
import type { ErrorCode, FieldErrorCode } from './errors.js';
import { ROLE_TEMPLATE_KEYS } from './iam/permissions.js';
import { CORRELATION_ID_PATTERN, ULID_PATTERN } from './ids.js';
import { zAnyId, zKey } from './validation/index.js';

/**
 * Command, query and response envelopes (S00 §8.5–8.7, S02-DR-013/014/030). Envelopes are strict:
 * unknown top-level keys fail validation. Command payloads and query params are validated by the
 * operation's own strict schema via `commandEnvelope()` / `queryEnvelope()`.
 */

export const OPERATION_NAME_PATTERN = /^[a-z][a-zA-Z0-9]{1,63}$/;
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;
export const AGGREGATE_NAME_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
export const MAX_EXPECTED_REVISIONS = 16;
export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;

const SchemaVersion = z.literal('1');
const OperationName = z.string().max(64).regex(OPERATION_NAME_PATTERN);
const JsonObject = z.record(z.string().max(128), z.unknown());

export const ExpectedRevision = z.strictObject({
  aggregate: z.string().max(64).regex(AGGREGATE_NAME_PATTERN),
  id: zAnyId,
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});
export type ExpectedRevision = z.infer<typeof ExpectedRevision>;

const ExpectedRevisions = z
  .array(ExpectedRevision)
  .max(MAX_EXPECTED_REVISIONS)
  .refine(
    (items) =>
      new Set(items.map((item) => `${item.aggregate}\u0000${item.id}`)).size === items.length,
    'Duplicate (aggregate, id) in expected',
  );

/** Command envelope (S00 §8.5). `payload` is any object until the command schema narrows it. */
export const CommandEnvelope = z.strictObject({
  command: OperationName,
  schemaVersion: SchemaVersion,
  commandId: z.string().length(26).regex(ULID_PATTERN),
  idempotencyKey: z.string().max(128).regex(IDEMPOTENCY_KEY_PATTERN),
  expected: ExpectedRevisions.optional(),
  payload: JsonObject,
});
export type CommandEnvelope<TPayload = Record<string, unknown>> = Omit<
  z.infer<typeof CommandEnvelope>,
  'payload'
> & { payload: TPayload };

export function commandEnvelope<P extends z.ZodType<Record<string, unknown>>>(payload: P) {
  return CommandEnvelope.extend({ payload });
}

export const PageRequest = z.strictObject({
  /** Opaque, tenant-bound, signed (S00 §8.6). */
  cursor: z.string().min(1).max(2048).optional(),
  limit: z.number().int().min(1).max(MAX_PAGE_LIMIT).optional(),
});
export type PageRequest = z.infer<typeof PageRequest>;

/** Query envelope (S00 §8.6). */
export const QueryEnvelope = z.strictObject({
  query: OperationName,
  schemaVersion: SchemaVersion,
  params: JsonObject,
  page: PageRequest.optional(),
});
export type QueryEnvelope<TParams = Record<string, unknown>> = Omit<
  z.infer<typeof QueryEnvelope>,
  'params'
> & { params: TParams };

export function queryEnvelope<P extends z.ZodType<Record<string, unknown>>>(params: P) {
  return QueryEnvelope.extend({ params });
}

/** Paged query result (S00 §8.6). `coverage` is operation-specific (e.g. audit `archivedBefore`). */
export type Page<T> = {
  items: T[];
  nextCursor?: string;
  totalEstimate?: number;
  coverage?: Record<string, unknown>;
};

export const FieldError = z.strictObject({
  /**
   * Dot/bracket path from the envelope root, e.g. `payload.items[2].name`; empty when the error is
   * about the whole body (too large, not JSON).
   */
  path: z.string().max(512),
  code: z.custom<FieldErrorCode>(
    (value) => typeof value === 'string' && isFieldErrorCode(value),
    'Unknown field error code',
  ),
  /** Default text; submitted values are never echoed. */
  message: z.string().min(1).max(500),
});
export type FieldError = z.infer<typeof FieldError>;

export const Remediation = z.strictObject({
  kind: z.enum(REMEDIATION_KINDS),
  messageKey: z
    .string()
    .max(128)
    .regex(/^pos\./),
  /** Whom to contact: a role-mapping or permission key, or a role template key (S03-DR-050). */
  roleKey: z.union([zKey, z.enum(ROLE_TEMPLATE_KEYS)]).optional(),
  deepLink: z.string().max(2048).optional(),
});
export type Remediation = z.infer<typeof Remediation>;

/** Error envelope (S00 §8.7 plus additive `messageKey` and `retryAfterSeconds`, PA-S02-02). */
export const Err = z.strictObject({
  ok: z.literal(false),
  error: z.strictObject({
    code: z.enum(ERROR_CODES as [ErrorCode, ...ErrorCode[]]),
    /** Default English text for `messageKey`; never restricted content. */
    message: z.string().min(1).max(1000),
    messageKey: z
      .string()
      .max(128)
      .regex(/^pos\./),
    fieldErrors: z.array(FieldError).max(MAX_FIELD_ERRORS).optional(),
    retryable: z.boolean(),
    retryAfterSeconds: z.number().int().min(0).optional(),
    correlationId: z.string().length(30).regex(CORRELATION_ID_PATTERN),
    remediation: Remediation.optional(),
  }),
});
export type Err = z.infer<typeof Err>;

/** Success envelope (S00 §8.7). */
export type Ok<T> = {
  ok: true;
  result: T;
  correlationId: string;
  revisions?: Record<string, number>;
};

export function okEnvelope<R extends z.ZodType>(result: R) {
  return z.strictObject({
    ok: z.literal(true),
    result,
    correlationId: z.string().length(30).regex(CORRELATION_ID_PATTERN),
    revisions: z.record(z.string().max(64), z.number().int().min(1)).optional(),
  });
}

export type Result<T> = Ok<T> | Err;
