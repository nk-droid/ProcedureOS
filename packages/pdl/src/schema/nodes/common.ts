import { z } from '../../common/zod.js';
import { durationSchema } from '../duration.js';
import { ProvenanceRefSchema } from '../metadata.js';
import { CheckpointDeclSchema } from '../qualification.js';
import {
  addPdlIssue,
  closedObject,
  DescriptionSchema,
  ExprSchema,
  idRecord,
  IdSchema,
  LabelSchema,
  versionedRefSchema,
} from '../refine.js';

/** Fragments shared by node types (design §4.2, S06-DR-014, S06-DR-018, T06-006). */

/** Outcome tokens: `^[A-Z][A-Z0-9_]{0,63}$`. */
export const OUTCOME_TOKEN_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

export const OutcomeTokenSchema = z.string().check(
  z.superRefine<string>((value, ctx) => {
    if (!OUTCOME_TOKEN_PATTERN.test(value)) {
      addPdlIssue(
        ctx,
        'INVALID_IDENTIFIER',
        `"${value}" is not an UPPER_SNAKE outcome token.`,
        [],
        {
          value,
        },
      );
    }
  }),
);

export const EvidenceRequirementSchema = closedObject({
  contract: versionedRefSchema(['evidence']),
  requiredWhen: z.union([z.literal('always'), closedObject({ obligation: IdSchema })]).optional(),
  minItems: z.int().min(1).max(20).optional(),
  label: LabelSchema.optional(),
});
export type EvidenceRequirement = z.output<typeof EvidenceRequirementSchema>;

export const RetryPolicySchema = closedObject({
  maxAttempts: z.int().min(1).max(10),
  backoff: closedObject({
    initial: durationSchema('PT1H', 'PT1S'),
    multiplier: z.number().min(1).max(10),
    max: durationSchema('P1D'),
    jitter: z.boolean().optional(),
  }).optional(),
});

export const TimeoutSchema = closedObject({
  after: durationSchema('P365D', 'PT1S'),
  outcome: z.literal('TIMED_OUT').optional(),
});

export const AssignmentSchema = closedObject({
  role: IdSchema,
  strategy: z.enum(['role_queue', 'requester', 'from_input']).optional(),
  fromInput: ExprSchema.optional(),
}).check(
  z.superRefine((assignment, ctx) => {
    const fromInput = assignment.strategy === 'from_input';
    if (fromInput && assignment.fromInput === undefined) {
      addPdlIssue(ctx, 'REQUIRED_FIELD_MISSING', 'Strategy from_input needs "fromInput".', [
        'fromInput',
      ]);
    }
    if (!fromInput && assignment.fromInput !== undefined) {
      addPdlIssue(
        ctx,
        'INVALID_FIELD_TYPE',
        '"fromInput" applies only to strategy from_input.',
        ['fromInput'],
        {
          expected: 'no "fromInput" (strategy is not from_input)',
        },
      );
    }
  }),
);

/** A local form ID or a `form:<key>@<version>` reference. */
export const FormRefSchema = z.string().check(
  z.superRefine<string>((value, ctx) => {
    const local = IdSchema.safeParse(value).success;
    const ref = versionedRefSchema(['form']).safeParse(value).success;
    if (!local && !ref) {
      addPdlIssue(
        ctx,
        'INVALID_VERSIONED_REF',
        `"${value}" is neither a form ID nor form:key@version.`,
        [],
        {
          value,
        },
      );
    }
  }),
);

export const BindingsSchema = z.record(z.string().min(1).max(64), ExprSchema);
export const SetSchema = idRecord(ExprSchema, 200);

/** Fields every node accepts. */
export const NODE_BASE = {
  id: IdSchema,
  name: LabelSchema,
  description: DescriptionSchema.optional(),
  help: z.string().max(2_000).optional(),
  controlled: z.boolean().optional(),
  checkpoint: CheckpointDeclSchema.optional(),
  evidence: z.array(EvidenceRequirementSchema).max(50).optional(),
  onFailure: closedObject({ raise: IdSchema }).optional(),
  due: durationSchema('P3650D').optional(),
  replaces: z.array(IdSchema).max(50).optional(),
  provenance: z.array(ProvenanceRefSchema).max(50).optional(),
};

/** Extra fields of nodes people work on. */
export const HUMAN_BASE = {
  instructions: z.string().max(10_000).optional(),
  timeout: TimeoutSchema.optional(),
};
