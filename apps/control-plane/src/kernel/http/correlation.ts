import { monotonicFactory } from 'ulid';
import { isCorrelationId } from '@procedureos/contracts';
import type { CorrelationId } from '@procedureos/contracts';

export const CORRELATION_HEADER = 'x-pos-correlation-id';

const nextUlid = monotonicFactory();

export function newCorrelationId(): CorrelationId {
  return `cor_${nextUlid()}`;
}

/** Accepts a well-formed inbound correlation ID; otherwise mints a new one. */
export function resolveCorrelationId(header: string | string[] | undefined): CorrelationId {
  const value = Array.isArray(header) ? header[0] : header;
  return value !== undefined && isCorrelationId(value) ? value : newCorrelationId();
}
