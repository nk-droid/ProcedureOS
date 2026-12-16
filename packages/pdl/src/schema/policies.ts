import { z } from '../common/zod.js';
import { addPdlIssue, checkUnique, closedObject, IdSchema } from './refine.js';

/** Policies (design §4.1.7, T06-005); node and role references are resolved later. */

const FIXED_DURATION =
  /^P(?!$)(?:(\d+)W)?(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/;
const UNIT_SECONDS = [604_800, 86_400, 3_600, 60, 1] as const;

/** Seconds in an ISO-8601 duration of weeks, days, hours, minutes and seconds; else null. */
export function fixedDurationSeconds(value: string): number | null {
  const match = FIXED_DURATION.exec(value);
  if (match === null) return null;
  return UNIT_SECONDS.reduce((total, unit, index) => {
    const part = match[index + 1];
    return part === undefined ? total : total + Number(part) * unit;
  }, 0);
}

export const WAIVER_MAX_DURATION_SECONDS = 365 * 86_400;

const WaiverDurationSchema = z.string().check(
  z.superRefine<string>((value, ctx) => {
    const seconds = fixedDurationSeconds(value);
    if (seconds === null) {
      addPdlIssue(
        ctx,
        'INVALID_FIELD_TYPE',
        `"${value}" is not a duration in weeks, days, hours, minutes or seconds, such as "P30D".`,
      );
    } else if (seconds > WAIVER_MAX_DURATION_SECONDS) {
      addPdlIssue(ctx, 'VALUE_OUT_OF_RANGE', 'A waiver lasts at most P365D.', [], {
        limit: 'P365D',
      });
    }
  }),
);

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
    maxDuration: WaiverDurationSchema.optional(),
    approverRole: IdSchema.optional(),
  }).optional(),
  separationOfDuties: z
    .array(SeparationOfDutiesSchema)
    .max(100)
    .check(
      z.superRefine((policies, ctx) => {
        checkUnique(ctx, policies, (policy) => policy.id, 'id');
      }),
    )
    .optional(),
});
export type Policies = z.output<typeof PoliciesSchema>;
