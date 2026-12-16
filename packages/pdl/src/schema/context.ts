import type { core } from 'zod';
import { DOCUMENT_LIMITS } from '../common/limits.js';
import { z } from '../common/zod.js';
import {
  addPdlIssue,
  closedObject,
  idRecord,
  IdSchema,
  SemVerSchema,
  versionedRefSchema,
} from './refine.js';
import { FieldsSchema } from './types.js';

/**
 * Context contract and facts (design §4.1.8, T06-007). The full model is S05's (IF-14); here a
 * contract is either a reference or the SRS §8.5 inline fields, and fact schemas are referenced
 * as `schema:<key>@<version>` only.
 */

/** Expression roots a fact or decision output may not shadow (§4.4, S10 binding). */
export const EXPRESSION_ROOTS = ['inputs', 'vars', 'nodes', 'evaluationTime'] as const;
const ROOTS: ReadonlySet<string> = new Set(EXPRESSION_ROOTS);

export function checkNotRoot(ctx: core.$RefinementCtx, name: string, path: PropertyKey[]): void {
  if (ROOTS.has(name)) {
    addPdlIssue(ctx, 'INVALID_IDENTIFIER', `"${name}" is an expression root.`, path, {
      value: name,
      ...(path.length > 0 ? { pdlPart: 'key' } : {}),
    });
  }
}

/** `<field>` or `<factRoot>.<field>`. */
export const FACT_PATH_PATTERN = /^[a-z][a-zA-Z0-9_]{0,63}(?:\.[a-z][a-zA-Z0-9_]{0,63})?$/;

export const FactPathSchema = z.string().check(
  z.superRefine<string>((value, ctx) => {
    if (!FACT_PATH_PATTERN.test(value)) {
      addPdlIssue(
        ctx,
        'INVALID_IDENTIFIER',
        `"${value}" is not a fact path such as "quality.state".`,
      );
    }
  }),
);

const SourcesSchema = z.array(IdSchema).max(50);
const AdapterRefSchema = versionedRefSchema(['adapter']);
const ContextResponseSchema = z.enum(['context_review_and_hold', 'block']);

export const InlineContextContractSchema = closedObject({
  version: SemVerSchema,
  discovery: AdapterRefSchema.optional(),
  authoritativeRecords: z.union([AdapterRefSchema, z.array(AdapterRefSchema).min(1).max(20)]),
  identityMapping: z.enum(['reviewed_stable_ids', 'stable_ids_only']),
  requiredSources: SourcesSchema,
  optionalSources: SourcesSchema.optional(),
  prohibitedSources: SourcesSchema.optional(),
  requiredFacts: z.array(FactPathSchema).max(200),
  requiredCoverage: z.literal('COMPLETE_WITHIN_DECLARED_SCOPE'),
  maxAgeSeconds: z.int().min(1).max(31_536_000),
  onIncomplete: ContextResponseSchema,
  onConflict: ContextResponseSchema,
  noResultsMeansClear: z.literal(false),
  negativeFactRule: z.literal('approved_coverage_and_source_verification'),
  optionalSourceDefaults: z.record(z.string(), closedObject({ treatAs: z.unknown() })).optional(),
});

export const ContextContractRefSchema = closedObject({
  ref: versionedRefSchema(['context-contract']),
});

export const ContextContractSchema = z.union([
  ContextContractRefSchema,
  InlineContextContractSchema,
]);
export type ContextContractDecl = z.output<typeof ContextContractSchema>;

export const ContextFactDeclSchema = closedObject({
  type: versionedRefSchema(['schema']),
  fields: FieldsSchema,
  sources: SourcesSchema.optional(),
  maxAgeSeconds: z.int().min(1).max(31_536_000).optional(),
});
export type ContextFactDecl = z.output<typeof ContextFactDeclSchema>;

export const ContextFactsSchema = idRecord(ContextFactDeclSchema, DOCUMENT_LIMITS.inputs).check(
  z.superRefine((facts, ctx) => {
    for (const name of Object.keys(facts)) checkNotRoot(ctx, name, [name]);
  }),
);
