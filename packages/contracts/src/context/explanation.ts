import { z } from 'zod';
import { CoverageState, FactState, ProvenanceClass } from '../enums.js';
import { zHttpsUrl, zId, zInstant, zJsonValue } from '../validation/index.js';
import { DisclosureLevel } from './enums.js';
import { zCanonicalKey, zSourceKey } from './ids.js';

/**
 * Permission-filtered explanations (CTX-014, CDR-014, design §4.2, §5.8; IF-18). A viewer without
 * source access gets an `ACTION_ONLY` chain: no titles, keys, counts or excerpts of the records
 * behind it (CPR-04).
 */

export const EXPLANATION_NOTICES = [
  'SOURCES_LIMITED_TO_VIEWER_ACCESS',
  'VERIFIED_AT_WITH_TOLERANCE',
  'VISIBILITY_CHECK_UNAVAILABLE',
  'RETENTION_EXPIRED',
  'DIRECT_SOURCE_FALLBACK',
  'SANDBOX_DATA',
  'SYNTHETIC_DATA',
  /** The context came from sample fixtures, not the viewer's Jira (judge path A1). */
  'SAMPLE_CONTEXT',
] as const;
export const ExplanationNotice = z.enum(EXPLANATION_NOTICES);
export type ExplanationNotice = z.infer<typeof ExplanationNotice>;

/** Message keys of safe explanation texts. */
export const EXPLANATION_MESSAGE_KEY_PATTERN = /^pos\.context\.explanation\.[a-zA-Z0-9_.]{1,100}$/;

export const ExplainedFact = z.strictObject({
  path: z.string().max(129),
  value: zJsonValue({ maxDepth: 4, maxBytes: 16 * 1024 }).nullable(),
  state: FactState,
  provenanceClass: ProvenanceClass,
  graphAttributed: z.boolean(),
  fallbackLabel: z.literal('DIRECT_SOURCE_FALLBACK').optional(),
  sources: z
    .array(
      z.strictObject({
        objectKey: zCanonicalKey,
        displayKey: z.string().max(255).optional(),
        /** Only for viewers who can read the record now. */
        title: z.string().max(1024).optional(),
        url: zHttpsUrl().optional(),
        version: z.string().max(64).nullable(),
        checkedAt: zInstant,
      }),
    )
    .max(200),
  coverage: z
    .array(
      z.strictObject({
        sourceKey: zSourceKey,
        /** `INCOMPLETE` hides which limitation applied (S05-DR-097). */
        coverage: z.union([CoverageState, z.literal('INCOMPLETE')]),
        checkedAt: zInstant,
        maxAgeSeconds: z.number().int().min(1).max(86_400).optional(),
      }),
    )
    .max(40),
});
export type ExplainedFact = z.output<typeof ExplainedFact>;

/** A visible `NOT_APPLICABLE` record and why it was excluded (CPR-02). */
export const ExplainedExclusion = z.strictObject({
  objectKey: zCanonicalKey,
  displayKey: z.string().max(255).optional(),
  reasons: z.array(z.string().max(160)).max(32),
});
export type ExplainedExclusion = z.output<typeof ExplainedExclusion>;

export const ExplanationChain = z
  .strictObject({
    disclosureLevel: DisclosureLevel,
    obligation: z.strictObject({
      obligationId: z.string().max(64),
      revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
      requiredActionKey: z.string().max(128),
      responsibleRole: z.string().max(128),
      status: z.string().max(64),
    }),
    rule: z.strictObject({
      ruleId: z.string().max(128),
      ruleVersion: z.string().max(64),
      clauseRef: z
        .strictObject({
          sourceId: zId('src'),
          anchor: z.string().max(256),
          sourceVersion: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        })
        .optional(),
    }),
    /** `[]` when `ACTION_ONLY`. */
    facts: z.array(ExplainedFact).max(64),
    /** `[]` when `ACTION_ONLY`. */
    exclusions: z.array(ExplainedExclusion).max(200),
    safeMessageKey: z.string().max(130).regex(EXPLANATION_MESSAGE_KEY_PATTERN),
  })
  .superRefine((chain, ctx) => {
    if (
      chain.disclosureLevel === 'ACTION_ONLY' &&
      (chain.facts.length > 0 || chain.exclusions.length > 0)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['disclosureLevel'],
        message: 'An ACTION_ONLY chain discloses no facts or exclusions (CPR-04)',
      });
    }
  });
export type ExplanationChain = z.output<typeof ExplanationChain>;

export const ExplanationConsistency = z.strictObject({
  verifiedAt: zInstant,
  toleranceSeconds: z.number().int().min(0).max(86_400),
  atomicExternalLock: z.literal(false),
});

export const PermissionFilteredExplanation = z.strictObject({
  decisionId: zId('dec'),
  runId: zId('run').optional(),
  generatedAt: zInstant,
  chains: z.array(ExplanationChain).max(100),
  notices: z.array(ExplanationNotice).max(EXPLANATION_NOTICES.length),
  consistency: ExplanationConsistency,
});
export type PermissionFilteredExplanation = z.output<typeof PermissionFilteredExplanation>;

/** `getDecisionExplanation` (IF-18): `execution.read` on the decision's run. */
export const GetDecisionExplanationParams = z.strictObject({ decisionId: zId('dec') });
export type GetDecisionExplanationParams = z.output<typeof GetDecisionExplanationParams>;
