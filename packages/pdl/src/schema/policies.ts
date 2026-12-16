import { z } from '../common/zod.js';
import { durationSchema } from './duration.js';
import { checkUnique, closedObject, IdSchema } from './refine.js';

/** Policies (design §4.1.7, T06-005); node and role references are resolved later. */

export const WAIVER_MAX_DURATION = 'P365D';

export const SeparationOfDutiesSchema = closedObject({
  id: IdSchema,
  kind: z.literal('distinct_performers'),
  nodes: z.array(IdSchema).min(2).max(50),
});

export const PoliciesSchema = closedObject({
  approvalAuthority: closedObject({
    requesterSelfApproval: z.enum(['forbidden', 'allowed']).optional(),
    evidencePerformerSoleApproval: z.enum(['forbidden', 'allowed']).optional(),
    authorPublisherSeparation: z.enum(['required', 'tenant_default']).optional(),
  }).optional(),
  activatedObligations: closedObject({
    retirement: z.literal('explicit_authorized_disposition').optional(),
    preserveOriginalDecision: z.literal(true).optional(),
    defaultLifecycle: z.enum(['execution_gate', 'qualification_condition']).optional(),
  }).optional(),
  waivers: closedObject({
    requireExpiry: z.literal(true).optional(),
    maxDuration: durationSchema(WAIVER_MAX_DURATION).optional(),
    approverRole: IdSchema.optional(),
  }).optional(),
  separationOfDuties: z
    .array(SeparationOfDutiesSchema)
    .max(100)
    .check(
      z.superRefine((policies, ctx) => {
        checkUnique(ctx, policies, (policy) => policy.id, 'id', 'separationOfDuties');
      }),
    )
    .optional(),
});
export type Policies = z.output<typeof PoliciesSchema>;
