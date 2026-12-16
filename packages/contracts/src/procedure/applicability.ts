import { z } from 'zod';
import { zKey } from '../validation/index.js';

/** Stable dimension value IDs, 1..200 per constraint (design §3.13). */
const zConstraint = z.strictObject({
  dimension: zKey,
  anyOf: z.array(z.string().min(1).max(128)).min(1).max(200),
});

/** Where a version applies; `ALL_SCOPES` is the default. Constraints are conjunctive. */
export const ApplicabilityCondition = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ALL_SCOPES') }),
  z.strictObject({
    kind: z.literal('DIMENSIONS'),
    scopeKind: z.string().min(1).max(64).optional(),
    constraints: z.array(zConstraint).min(1).max(10),
  }),
]);
export type ApplicabilityCondition = z.output<typeof ApplicabilityCondition>;

export const ApplicabilityScope = z.strictObject({
  scopeKind: z.string().min(1).max(64).optional(),
  dimensions: z.record(z.string().max(128), z.string().max(128)),
  scopeVersionId: z.string().min(1).max(64).optional(),
});
export type ApplicabilityScope = z.output<typeof ApplicabilityScope>;
