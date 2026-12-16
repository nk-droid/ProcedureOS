import { DOCUMENT_LIMITS } from '../common/limits.js';
import { z } from '../common/zod.js';
import { ProvenanceRefSchema } from './metadata.js';
import {
  addPdlIssue,
  checkUnique,
  ExprSchema,
  extensibleObject,
  IdSchema,
  LabelSchema,
} from './refine.js';

/**
 * Transitions (design §4.3, T06-006). Loops (`loop`) are not in R1 (PRG-DEC-02 cut), so a
 * transition with `loop` is an unknown field. Source-dependent rules (`when` only from decision
 * nodes, one transition per outcome) belong to the graph stage.
 */

/** `TOKEN`, `ROUTE:<R>` or `route:<R>` (normalized to `ROUTE:<R>`). */
export const TRANSITION_ON_PATTERN = /^(?:(?:ROUTE|route):)?[A-Z][A-Z0-9_]{0,63}$/;

export function normalizeOn(on: string): string {
  return on.startsWith('route:') ? `ROUTE:${on.slice('route:'.length)}` : on;
}

export const TransitionSchema = extensibleObject({
  id: IdSchema,
  from: IdSchema,
  to: IdSchema,
  on: z
    .string()
    .check(
      z.superRefine<string>((value, ctx) => {
        if (!TRANSITION_ON_PATTERN.test(value)) {
          addPdlIssue(ctx, 'INVALID_FIELD_TYPE', `"${value}" is not an outcome token.`, [], {
            expected: 'an outcome token such as APPROVE or ROUTE:STANDARD',
          });
        }
      }),
    )
    .optional(),
  when: ExprSchema.optional(),
  priority: z.int().min(0).max(100_000).optional(),
  default: z.boolean().optional(),
  label: LabelSchema.optional(),
  provenance: z.array(ProvenanceRefSchema).max(50).optional(),
}).check(
  z.superRefine((transition, ctx) => {
    if (transition.on !== undefined && transition.when !== undefined) {
      addPdlIssue(
        ctx,
        'INVALID_TRANSITION',
        'A transition takes "on" or "when", not both.',
        ['when'],
        {
          id: transition.id,
          reason: 'it has both "on" and "when".',
        },
      );
    }
    if (transition.default === true && transition.when !== undefined) {
      addPdlIssue(ctx, 'INVALID_TRANSITION', 'A default transition has no "when".', ['when'], {
        id: transition.id,
        reason: 'a default transition has no "when".',
      });
    }
  }),
);
export type Transition = z.output<typeof TransitionSchema>;

export const TransitionsSchema = z
  .array(TransitionSchema)
  .max(DOCUMENT_LIMITS.transitions)
  .check(
    z.superRefine((transitions, ctx) => {
      checkUnique(ctx, transitions, (transition) => transition.id, 'id', 'transitions');
    }),
  );
