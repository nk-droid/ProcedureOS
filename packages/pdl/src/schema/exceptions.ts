import { CANONICAL_ENUMS } from '@procedureos/contracts';
import { DOCUMENT_LIMITS } from '../common/limits.js';
import { z } from '../common/zod.js';
import { durationSchema } from './duration.js';
import { PDL_FEATURES } from './nodes/index.js';
import { WAIVER_MAX_DURATION } from './policies.js';
import { closedObject, extensibleObject, idRecord, IdSchema, LabelSchema } from './refine.js';

/** Exceptions, SLA and feature declarations (design §4.1.18, S06-DR-021/022, T06-008). */

export const ExceptionDeclSchema = extensibleObject({
  classification: z.enum(CANONICAL_ENUMS.DeviationClassification),
  severity: z.enum(['minor', 'major', 'critical']),
  handler: IdSchema,
  raiseDeviation: z.boolean().optional(),
  waivable: z.boolean().optional(),
  waiver: closedObject({
    permits: z.array(IdSchema).min(1).max(50),
    approverRole: IdSchema,
    maxDuration: durationSchema(WAIVER_MAX_DURATION),
  }).optional(),
  label: LabelSchema.optional(),
});
export type ExceptionDecl = z.output<typeof ExceptionDeclSchema>;

export const ExceptionsSchema = idRecord(ExceptionDeclSchema, DOCUMENT_LIMITS.exceptions);

/**
 * SLA container (R1 cut): `target` is checked; `escalations` is R2 (`pdl.timers`) and only its
 * container shape is checked until timers ship.
 */
export const SlaSchema = closedObject({
  target: durationSchema('P3650D').optional(),
  escalations: z.array(z.unknown()).max(50).optional(),
});

/** Runtime features a document opts into (S06-DR-021). */
export const FeaturesSchema = z.array(z.enum(PDL_FEATURES)).max(PDL_FEATURES.length);
