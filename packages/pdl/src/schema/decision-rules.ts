import { DOCUMENT_LIMITS } from '../common/limits.js';
import { z } from '../common/zod.js';
import { FactPathSchema } from './context.js';
import { ProvenanceRefSchema } from './metadata.js';
import {
  addPdlIssue,
  checkUnique,
  closedObject,
  DescriptionSchema,
  ExprSchema,
  extensibleObject,
  IdSchema,
  keyRefSchema,
  LabelSchema,
  versionedRefSchema,
} from './refine.js';

/** Decision rules (design §4.1.9, S06-DR-043, T06-007). Route classes are checked by POLICY. */

/** Route values and dispositions: `^[A-Z][A-Z0-9_]{0,63}$`. */
export const ROUTE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

export const RouteSchema = z.string().check(
  z.superRefine<string>((value, ctx) => {
    if (!ROUTE_PATTERN.test(value)) {
      addPdlIssue(ctx, 'INVALID_IDENTIFIER', `"${value}" is not an UPPER_SNAKE route token.`, [], {
        value,
      });
    }
  }),
);

export const ROUTE_CLASSES = ['proceed', 'review', 'hold'] as const;

const ProvenanceSchema = z.union([
  ProvenanceRefSchema,
  z.array(ProvenanceRefSchema).min(1).max(50),
]);

export const OutcomeSchema = closedObject({
  route: RouteSchema,
  permittedDispositions: z.array(RouteSchema).max(20),
  activate: z.array(IdSchema).max(200).optional(),
});
export type DecisionOutcome = z.output<typeof OutcomeSchema>;

export const RuleSchema = extensibleObject({
  id: IdSchema,
  when: ExprSchema,
  route: RouteSchema,
  permittedDispositions: z.array(RouteSchema).max(20),
  activate: z.array(IdSchema).max(200).optional(),
  onUnknown: OutcomeSchema.optional(),
  appliesTo: closedObject({
    scopeKinds: z.array(z.string().min(1).max(128)).max(20).optional(),
    when: ExprSchema.optional(),
  }).optional(),
  inputs: z.array(FactPathSchema).max(100).optional(),
  provenance: ProvenanceSchema.optional(),
  rationale: closedObject({
    reference: keyRefSchema(['config']),
    text: z.string().max(2000),
  }).optional(),
  label: LabelSchema.optional(),
  description: DescriptionSchema.optional(),
});
export type DecisionRule = z.output<typeof RuleSchema>;

export const DecisionRulesSchema = closedObject({
  evaluation: z.literal('first_match_in_declared_order'),
  provenance: ProvenanceSchema.optional(),
  routeClasses: z
    .record(z.string(), z.enum(ROUTE_CLASSES))
    .check(
      z.superRefine((classes, ctx) => {
        for (const route of Object.keys(classes)) {
          if (!ROUTE_PATTERN.test(route)) {
            addPdlIssue(
              ctx,
              'INVALID_IDENTIFIER',
              `"${route}" is not an UPPER_SNAKE route token.`,
              [route],
              {
                value: route,
                pdlPart: 'key',
              },
            );
          }
        }
      }),
    )
    .optional(),
  rules: z
    .array(RuleSchema)
    .min(1)
    .max(DOCUMENT_LIMITS.decisionRules)
    .check(
      z.superRefine((rules, ctx) => {
        checkUnique(ctx, rules, (rule) => rule.id, 'id', 'decision rules');
      }),
    ),
  otherwise: OutcomeSchema,
  output: closedObject({
    name: IdSchema,
    type: versionedRefSchema(['schema']),
    fields: z.array(IdSchema).min(1).max(50),
  }),
});
export type DecisionRules = z.output<typeof DecisionRulesSchema>;
