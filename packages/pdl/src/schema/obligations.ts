import { DOCUMENT_LIMITS } from '../common/limits.js';
import { z } from '../common/zod.js';
import { durationSchema } from './duration.js';
import { ProvenanceRefSchema } from './metadata.js';
import { OBLIGATION_LIFECYCLES } from './qualification.js';
import {
  addPdlIssue,
  DescriptionSchema,
  ExprSchema,
  extensibleObject,
  idRecord,
  IdSchema,
  LabelSchema,
  versionedRefSchema,
} from './refine.js';

/** Obligations (design §4.1.10, T06-007); node, role and rule references are resolved later. */

export const OBLIGATION_APPLICABILITY = [
  'always',
  'always_before_qualification',
  'activated_by_rule',
  'conditional',
] as const;

export const ObligationDeclSchema = extensibleObject({
  applicability: z.enum(OBLIGATION_APPLICABILITY),
  when: ExprSchema.optional(),
  lifecycle: z.enum(OBLIGATION_LIFECYCLES).optional(),
  node: IdSchema,
  evidenceContract: versionedRefSchema(['evidence']).optional(),
  approvalRole: IdSchema.optional(),
  waivable: z.boolean().optional(),
  owner: IdSchema.optional(),
  dueWithin: durationSchema('P3650D').optional(),
  breachPolicy: z.enum(['hold_qualification', 'open_requalification', 'notify_owner']).optional(),
  label: LabelSchema.optional(),
  description: DescriptionSchema.optional(),
  provenance: z.array(ProvenanceRefSchema).max(50).optional(),
}).check(
  z.superRefine((obligation, ctx) => {
    const conditional = obligation.applicability === 'conditional';
    if (conditional && obligation.when === undefined) {
      addPdlIssue(ctx, 'REQUIRED_FIELD_MISSING', 'A conditional obligation needs "when".', [
        'when',
      ]);
    }
    if (!conditional && obligation.when !== undefined) {
      addPdlIssue(
        ctx,
        'INVALID_FIELD_TYPE',
        '"when" applies only to conditional obligations.',
        ['when'],
        {
          expected: 'no "when" (applicability is not conditional)',
        },
      );
    }
  }),
);
export type ObligationDecl = z.output<typeof ObligationDeclSchema>;

export const ObligationsSchema = idRecord(ObligationDeclSchema, DOCUMENT_LIMITS.obligations);
