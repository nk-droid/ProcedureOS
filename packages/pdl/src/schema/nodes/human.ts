import { CANONICAL_ENUMS } from '@procedureos/contracts';
import { z } from '../../common/zod.js';
import { addPdlIssue, closedObject, extensibleObject, IdSchema } from '../refine.js';
import {
  AssignmentSchema,
  EvidenceRequirementSchema,
  FormRefSchema,
  HUMAN_BASE,
  NODE_BASE,
  OutcomeTokenSchema,
} from './common.js';

/** `human_task`, `approval` and `evidence_collection` nodes (design §4.2, S06-DR-016). */

export const HumanTaskNodeSchema = extensibleObject({
  type: z.literal('human_task'),
  ...NODE_BASE,
  ...HUMAN_BASE,
  assignment: AssignmentSchema,
  form: FormRefSchema.optional(),
  outcomes: z
    .array(OutcomeTokenSchema)
    .min(1)
    .max(20)
    .check(
      z.superRefine((outcomes, ctx) => {
        outcomes.forEach((token, index) => {
          if (outcomes.indexOf(token) !== index) {
            addPdlIssue(ctx, 'DUPLICATE_IDENTIFIER', `"${token}" is listed twice.`, [index], {
              id: token,
              namespace: 'outcomes',
            });
          }
          if (token === 'TIMED_OUT') {
            addPdlIssue(ctx, 'INVALID_ENUM_VALUE', 'TIMED_OUT comes from "timeout".', [index]);
          }
        });
      }),
    )
    .optional(),
});

export const APPROVAL_MODES = ['single', 'quorum', 'sequential'] as const;
const CommentOutcomeSchema = z.enum(['REJECT', 'REQUEST_CHANGES']);

export const ApprovalNodeSchema = extensibleObject({
  type: z.literal('approval'),
  ...NODE_BASE,
  ...HUMAN_BASE,
  approverRole: IdSchema,
  mode: z.enum(APPROVAL_MODES).optional(),
  quorum: z.int().min(1).max(100).optional(),
  sod: closedObject({
    forbidRequester: z.boolean().optional(),
    forbidPerformersOf: z.array(IdSchema).max(50).optional(),
  }).optional(),
  form: FormRefSchema.optional(),
  requireCommentOn: z.array(CommentOutcomeSchema).max(2).optional(),
}).check(
  z.superRefine((node, ctx) => {
    const quorum = node.mode === 'quorum';
    if (quorum && node.quorum === undefined) {
      addPdlIssue(ctx, 'REQUIRED_FIELD_MISSING', 'Mode quorum needs "quorum".', ['quorum']);
    }
    if (!quorum && node.quorum !== undefined) {
      addPdlIssue(ctx, 'INVALID_FIELD_TYPE', '"quorum" applies only to mode quorum.', ['quorum'], {
        expected: 'no "quorum" (mode is not quorum)',
      });
    }
  }),
);

/** Canonical approval outcomes (S00 §9 `ApprovalOutcome`). */
export const APPROVAL_OUTCOMES = CANONICAL_ENUMS.ApprovalOutcome;

export const EvidenceCollectionNodeSchema = extensibleObject({
  type: z.literal('evidence_collection'),
  ...NODE_BASE,
  ...HUMAN_BASE,
  assignment: AssignmentSchema,
  evidence: z.array(EvidenceRequirementSchema).min(1).max(50),
  form: FormRefSchema.optional(),
});
