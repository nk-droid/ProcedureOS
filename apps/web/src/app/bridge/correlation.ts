import type { CorrelationId } from '@procedureos/contracts';
import { ulid } from './ulid.js';
import type { UlidSource } from './ulid.js';

/**
 * Client-proposed correlation IDs (S17-DR-006, PA-17-06): every user action sends a `cor_` ULID in
 * `x-pos-correlation-id`; the control plane adopts a well-formed one, else mints its own, and the
 * response envelope carries the effective ID, which error states show.
 */
export const CORRELATION_HEADER = 'x-pos-correlation-id';

export function newCorrelationId(source?: UlidSource): CorrelationId {
  return `cor_${ulid(source)}`;
}

/** An idempotency key for one user intent (S17-DR-004): reused for every retry of that intent. */
export function newIntentKey(source?: UlidSource): string {
  return ulid(source);
}
