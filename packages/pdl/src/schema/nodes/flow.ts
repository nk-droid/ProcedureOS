import { CANONICAL_ENUMS } from '@procedureos/contracts';
import { z } from '../../common/zod.js';
import { RouteSchema } from '../decision-rules.js';
import { durationSchema } from '../duration.js';
import { addPdlIssue, closedObject, ExprSchema, extensibleObject, IdSchema } from '../refine.js';
import { NODE_BASE, TimeoutSchema } from './common.js';

/** Control-flow nodes: start, end, decision, parallel split/join, wait (design §4.2). */

export const StartNodeSchema = extensibleObject({
  type: z.literal('start'),
  ...NODE_BASE,
  initiatorRoles: z.array(IdSchema).max(20).optional(),
});

export const END_OUTCOMES = ['success', 'exception', 'failure', 'cancelled'] as const;

export const EndNodeSchema = extensibleObject({
  type: z.literal('end'),
  ...NODE_BASE,
  outcome: z.enum(END_OUTCOMES),
  disposition: RouteSchema.optional(),
}).check(
  z.superRefine((node, ctx) => {
    if (node.disposition !== undefined && node.outcome !== 'success') {
      addPdlIssue(
        ctx,
        'INVALID_FIELD_TYPE',
        '"disposition" applies only to outcome success.',
        ['disposition'],
        {
          expected: 'no "disposition" (outcome is not success)',
        },
      );
    }
  }),
);

export const DecisionNodeSchema = extensibleObject({
  type: z.literal('decision'),
  ...NODE_BASE,
  evaluate: z.enum(['conditions', 'decisionRules']).optional(),
  evaluation: z.enum(['first_match', 'exclusive']).optional(),
}).check(
  z.superRefine((node, ctx) => {
    if (node.evaluate === 'decisionRules' && node.evaluation !== undefined) {
      addPdlIssue(
        ctx,
        'INVALID_FIELD_TYPE',
        '"evaluation" applies only to evaluate: conditions.',
        ['evaluation'],
        {
          expected: 'no "evaluation" (rules are evaluated in declared order)',
        },
      );
    }
  }),
);

export const ParallelSplitNodeSchema = extensibleObject({
  type: z.literal('parallel_split'),
  ...NODE_BASE,
});

export const ParallelJoinNodeSchema = extensibleObject({
  type: z.literal('parallel_join'),
  ...NODE_BASE,
  split: IdSchema,
  policy: z.enum(CANONICAL_ENUMS.JoinPolicy),
  n: z.int().min(1).max(100).optional(),
  onRemaining: z.enum(['cancel', 'continue']).optional(),
  failurePolicy: z.enum(['fail_fast', 'wait_all']).optional(),
}).check(
  z.superRefine((node, ctx) => {
    if (node.policy === 'n_of_m' && node.n === undefined) {
      addPdlIssue(ctx, 'REQUIRED_FIELD_MISSING', 'Policy n_of_m needs "n".', ['n']);
    }
    if (node.policy !== 'n_of_m' && node.n !== undefined) {
      addPdlIssue(ctx, 'INVALID_FIELD_TYPE', '"n" applies only to policy n_of_m.', ['n'], {
        expected: 'no "n" (policy is not n_of_m)',
      });
    }
    if (node.policy !== 'all' && node.onRemaining === undefined) {
      addPdlIssue(ctx, 'REQUIRED_FIELD_MISSING', `Policy ${node.policy} needs "onRemaining".`, [
        'onRemaining',
      ]);
    }
    if (node.policy === 'all' && node.onRemaining !== undefined) {
      addPdlIssue(
        ctx,
        'INVALID_FIELD_TYPE',
        '"onRemaining" does not apply to policy all.',
        ['onRemaining'],
        {
          expected: 'no "onRemaining" (policy is all)',
        },
      );
    }
  }),
);

/** R2 (`pdl.timers`). */
export const WaitNodeSchema = extensibleObject({
  type: z.literal('wait'),
  ...NODE_BASE,
  for: z.enum(['timer', 'event', 'condition']),
  timer: z
    .union([
      closedObject({ after: durationSchema('P365D', 'PT1S') }),
      closedObject({ until: ExprSchema }),
    ])
    .optional(),
  event: closedObject({ kind: z.string().min(1).max(128), correlate: ExprSchema }).optional(),
  condition: ExprSchema.optional(),
  timeout: TimeoutSchema.optional(),
}).check(
  z.superRefine((node, ctx) => {
    if (node[node.for] === undefined) {
      addPdlIssue(ctx, 'REQUIRED_FIELD_MISSING', `A wait for ${node.for} needs "${node.for}".`, [
        node.for,
      ]);
    }
  }),
);
