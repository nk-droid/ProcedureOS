import { z } from 'zod';

/**
 * S07 design §4.3 pass output schemas (flat, `additionalProperties: false`). SPK-06 Q01 checks
 * that `output_config.format` accepts each wire schema as generated here, constraints included.
 */
const citation = z.strictObject({
  ref: z.string().regex(/^c\d{3,4}$/),
  quote: z.string().max(300),
  start: z.number().int().nullable(),
  end: z.number().int().nullable(),
});
const grounding = z.enum(['EXPLICIT_SOURCE', 'INFERRED_INTERPRETATION', 'UNGROUNDED_SUGGESTION']);
const itemBase = {
  localKey: z.string().regex(/^[a-z][a-zA-Z0-9]{0,47}$/),
  citations: z.array(citation),
  grounding,
  uncertainty: z.enum(['LOW', 'MEDIUM', 'HIGH']),
  rationale: z.string().max(500),
};
const issue = z.strictObject({
  kind: z.enum([
    'AMBIGUITY',
    'MISSING_ROLE',
    'UNDEFINED_TERM',
    'CONFLICTING_INSTRUCTION',
    'UNSUPPORTED_ASSUMPTION',
    'EMBEDDED_INSTRUCTION',
  ]),
  refs: z.array(z.string()),
  quote: z.string().nullable(),
  description: z.string().max(1000),
});
const issues = z.array(issue);

export const OutlineOutput = z.strictObject({
  sections: z.array(
    z.strictObject({ ref: z.string(), title: z.string(), order: z.number().int() }),
  ),
  steps: z.array(
    z.strictObject({
      ...itemBase,
      title: z.string(),
      instructionSummary: z.string(),
      order: z.number().int(),
      sectionRef: z.string(),
      actorRoleName: z.string().nullable(),
      stepType: z.enum([
        'HUMAN_TASK',
        'APPROVAL',
        'EVIDENCE_COLLECTION',
        'EXTERNAL_ACTION',
        'DECISION_POINT',
      ]),
    }),
  ),
  issues,
});
export const RolesOutput = z.strictObject({
  roles: z.array(
    z.strictObject({
      ...itemBase,
      name: z.string(),
      responsibilities: z.array(z.string()),
      approves: z.boolean(),
    }),
  ),
  issues,
});
export const ConditionsOutput = z.strictObject({
  decisions: z.array(
    z.strictObject({
      ...itemBase,
      atStepKey: z.string(),
      question: z.string(),
      branches: z.array(
        z.strictObject({
          label: z.string(),
          conditionText: z.string(),
          nextStepKey: z.string().nullable(),
        }),
      ),
      hasDefault: z.boolean(),
    }),
  ),
  obligations: z.array(
    z.strictObject({
      ...itemBase,
      name: z.string(),
      triggerText: z.string(),
      satisfiedByStepKey: z.string().nullable(),
      waivable: z.enum(['YES', 'NO', 'UNSTATED']),
    }),
  ),
  terms: z.array(
    z.strictObject({ ...itemBase, term: z.string(), definitionText: z.string().nullable() }),
  ),
  issues,
});
export const EvidenceOutput = z.strictObject({
  evidence: z.array(
    z.strictObject({
      ...itemBase,
      atStepKey: z.string(),
      description: z.string(),
      forObligationKey: z.string().nullable(),
      verification: z.enum(['ATTESTATION', 'DOCUMENT', 'RECORD_REFERENCE', 'UNSTATED']),
    }),
  ),
  issues,
});
export const ExceptionsOutput = z.strictObject({
  exceptions: z.array(
    z.strictObject({
      ...itemBase,
      atStepKey: z.string().nullable(),
      trigger: z.string(),
      handling: z.string(),
      deviationRequired: z.boolean(),
      approverRoleName: z.string().nullable(),
    }),
  ),
  issues,
});
export const SourceMappingOutput = z.strictObject({
  mappings: z.array(
    z.strictObject({
      ref: z.string(),
      itemKeys: z.array(z.string()),
      proposedStatus: z.enum(['MAPPED_RULE', 'MAPPED_OBLIGATION', 'MAPPED_INSTRUCTION']),
    }),
  ),
  unmapped: z.array(
    z.strictObject({
      ref: z.string(),
      reason: z.enum(['NOT_OPERATIVE', 'NOT_MODELED', 'UNCLEAR']),
    }),
  ),
  outOfScopeCandidates: z.array(z.strictObject({ ref: z.string(), reason: z.string() })),
  issues,
});

export const PASS_KEYS = [
  'OUTLINE',
  'ROLES',
  'CONDITIONS',
  'EVIDENCE',
  'EXCEPTIONS',
  'SOURCE_MAPPING',
] as const;
export type PassKey = (typeof PASS_KEYS)[number];

export const PASS_SCHEMAS = {
  OUTLINE: OutlineOutput,
  ROLES: RolesOutput,
  CONDITIONS: ConditionsOutput,
  EVIDENCE: EvidenceOutput,
  EXCEPTIONS: ExceptionsOutput,
  SOURCE_MAPPING: SourceMappingOutput,
} as const satisfies Record<PassKey, z.ZodType>;

/** COMBINED fallback (S07 §5.6 note): one schema for every pass; the instruction names the pass. */
export const CombinedOutput = z.strictObject({
  pass: z.enum(PASS_KEYS),
  outline: OutlineOutput.nullable(),
  roles: RolesOutput.nullable(),
  conditions: ConditionsOutput.nullable(),
  evidence: EvidenceOutput.nullable(),
  exceptions: ExceptionsOutput.nullable(),
  sourceMapping: SourceMappingOutput.nullable(),
});

export type SchemaKey = PassKey | 'COMBINED';
export const ALL_SCHEMAS: Record<SchemaKey, z.ZodType> = {
  ...PASS_SCHEMAS,
  COMBINED: CombinedOutput,
};

export function wireSchema(key: SchemaKey): Record<string, unknown> {
  return z.toJSONSchema(ALL_SCHEMAS[key]);
}

/** Size/complexity figures recorded for Q01 alongside the API's verdict. */
export function schemaStats(schema: unknown): {
  bytes: number;
  objects: number;
  maxDepth: number;
  enums: number;
} {
  let objects = 0;
  let enums = 0;
  let maxDepth = 0;
  const walk = (node: unknown, depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    maxDepth = Math.max(maxDepth, depth);
    const rec = node as Record<string, unknown>;
    if (rec['type'] === 'object') objects++;
    if (Array.isArray(rec['enum'])) enums++;
    for (const v of Object.values(rec)) walk(v, depth + 1);
  };
  walk(schema, 0);
  return { bytes: JSON.stringify(schema).length, objects, maxDepth, enums };
}
