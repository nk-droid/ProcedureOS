import type { ErrorCode } from './errors.js';

/** Success envelope (S00 §8.7). */
export type Ok<T> = {
  ok: true;
  result: T;
  correlationId: string;
  revisions?: Record<string, number>;
};

export type FieldError = { path: string; code: string; message: string };

export type Remediation = {
  kind: 'ACTION' | 'CONTACT_ROLE' | 'REFRESH' | 'WAIT';
  messageKey: string;
  roleKey?: string;
  deepLink?: string;
};

/** Error envelope (S00 §8.7 + ratified additive fields `messageKey`, `retryAfterSeconds`). */
export type Err = {
  ok: false;
  error: {
    code: ErrorCode;
    /** Safe default English text; never restricted content. */
    message: string;
    /** FormatJS message key. */
    messageKey: string;
    fieldErrors?: FieldError[];
    retryable: boolean;
    retryAfterSeconds?: number;
    correlationId: string;
    remediation?: Remediation;
  };
};

export type Result<T> = Ok<T> | Err;

/** Query envelope (S00 §8.6). */
export type QueryEnvelope<TParams> = {
  query: string;
  schemaVersion: '1';
  params: TParams;
  page?: { cursor?: string; limit?: number };
};

/** Command envelope (S00 §8.5). */
export type CommandEnvelope<TPayload> = {
  command: string;
  schemaVersion: '1';
  commandId: string;
  idempotencyKey: string;
  expected?: { aggregate: string; id: string; revision: number }[];
  payload: TPayload;
};
