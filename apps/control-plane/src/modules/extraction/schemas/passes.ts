import { z } from 'zod';

/*
 * What the model may return, per pass (S07 design §4.3, trimmed to OUTLINE, RULES and
 * COMPILE_REPAIR). The model never writes PDL, IDs of system objects, expressions or contract
 * names outside the vocabulary it is given: it proposes items, and deterministic code assembles,
 * verifies and places them. Keys are the model's own local names; clause references are the local
 * refs (`c001`) of the source block. Unknown properties are dropped, not rejected: cloud models
 * have no structured outputs, and a stray field is no reason to spend a repair turn.
 */

/** A local name the assembler turns into a PDL ID: camelCase ASCII. */
export const ItemKey = z.string().regex(/^[a-z][a-zA-Z0-9]{0,47}$/);

export const ClauseLocalRef = z.string().regex(/^c\d{3,4}$/);

export const Citation = z.object({
  ref: ClauseLocalRef,
  /** Verbatim from the clause, at least 12 characters unless the clause is shorter. */
  quote: z.string().min(1).max(300),
});
export type Citation = z.output<typeof Citation>;

/** `UNGROUNDED_SUGGESTION` is not offered: an item without a source is not drafted. */
export const ModelGrounding = z.enum(['EXPLICIT_SOURCE', 'INFERRED_INTERPRETATION']);

const cited = {
  citations: z.array(Citation).min(1).max(8),
  grounding: ModelGrounding,
};

export const ISSUE_KINDS = [
  'AMBIGUITY',
  'CONFLICTING_INSTRUCTION',
  'MISSING_ROLE',
  'UNDEFINED_TERM',
  'EMBEDDED_INSTRUCTION',
] as const;

export const Issue = z.object({
  kind: z.enum(ISSUE_KINDS),
  refs: z.array(ClauseLocalRef).max(10),
  description: z.string().min(1).max(500),
});
export type Issue = z.output<typeof Issue>;

export const STEP_KINDS = ['HUMAN_TASK', 'APPROVAL', 'EVIDENCE_COLLECTION', 'DECISION'] as const;
export type StepKind = (typeof STEP_KINDS)[number];

export const RoleItem = z.object({
  key: ItemKey,
  label: z.string().min(1).max(120),
  /** A role-mapping key of the vocabulary, or `null` when none fits. */
  mappingKey: z.string().min(1).max(64).nullable(),
  ...cited,
});
export type RoleItem = z.output<typeof RoleItem>;

export const Branch = z.object({
  label: z.string().min(1).max(80),
  /** The condition in the source's words; a person writes it as an expression. */
  conditionText: z.string().min(1).max(300),
  /** The step the branch leads to; `null` for the next step in order. */
  toStepKey: ItemKey.nullable(),
});

export const StepItem = z.object({
  key: ItemKey,
  name: z.string().min(1).max(120),
  instructions: z.string().max(1_000).nullable(),
  kind: z.enum(STEP_KINDS),
  /** The role that performs (or, for an approval, approves) the step. */
  roleKey: ItemKey.nullable(),
  /** Patch runs: the existing or new step this one follows; `null` keeps the listed order. */
  after: ItemKey.nullable(),
  /** `DECISION` steps only; empty otherwise. */
  branches: z.array(Branch).max(6),
  ...cited,
});
export type StepItem = z.output<typeof StepItem>;

export const EndItem = z.object({
  key: ItemKey,
  name: z.string().min(1).max(120),
  outcome: z.enum(['success', 'exception']),
  ...cited,
});
export type EndItem = z.output<typeof EndItem>;

export const OutlineOutput = z.object({
  roles: z.array(RoleItem).max(30),
  steps: z.array(StepItem).max(60),
  ends: z.array(EndItem).max(6),
  issues: z.array(Issue).max(50),
});
export type OutlineOutput = z.output<typeof OutlineOutput>;

export const ObligationItem = z.object({
  key: ItemKey,
  label: z.string().min(1).max(120),
  /** `BY_RULE` only with a `ruleId` of the base version (patch runs). */
  applicability: z.enum(['ALWAYS', 'CONDITIONAL', 'BY_RULE']),
  conditionText: z.string().max(300).nullable(),
  ruleId: ItemKey.nullable(),
  /** The step that satisfies the obligation. */
  stepKey: ItemKey.nullable(),
  /** An evidence-contract ref of the vocabulary, or `null`. */
  evidenceContract: z.string().max(128).nullable(),
  approvalRoleKey: ItemKey.nullable(),
  waivable: z.enum(['YES', 'NO', 'UNSTATED']),
  ...cited,
});
export type ObligationItem = z.output<typeof ObligationItem>;

export const EvidenceItem = z.object({
  stepKey: ItemKey,
  /** An evidence-contract ref of the vocabulary, or `null` when none fits. */
  contract: z.string().max(128).nullable(),
  obligationKey: ItemKey.nullable(),
  description: z.string().min(1).max(300),
  ...cited,
});
export type EvidenceItem = z.output<typeof EvidenceItem>;

export const APPROVAL_POLICY_KEYS = [
  'requesterSelfApproval',
  'evidencePerformerSoleApproval',
  'authorPublisherSeparation',
] as const;

export const PolicyItem = z.object({
  policy: z.enum(APPROVAL_POLICY_KEYS),
  ...cited,
});
export type PolicyItem = z.output<typeof PolicyItem>;

export const SeparationItem = z.object({
  key: ItemKey,
  /** Steps that must be done by different people. */
  stepKeys: z.array(ItemKey).min(2).max(10),
  ...cited,
});
export type SeparationItem = z.output<typeof SeparationItem>;

export const RulesOutput = z.object({
  obligations: z.array(ObligationItem).max(60),
  evidence: z.array(EvidenceItem).max(60),
  policies: z.array(PolicyItem).max(3),
  separations: z.array(SeparationItem).max(20),
  issues: z.array(Issue).max(50),
});
export type RulesOutput = z.output<typeof RulesOutput>;

/**
 * A compile-repair patch: the model changes or removes items, never PDL. `fields` is checked
 * against the item kind's schema when applied; a patch that does not fit is ignored.
 */
export const ItemPatch = z.object({
  op: z.enum(['update', 'remove']),
  itemKind: z.enum(['role', 'step', 'end', 'obligation', 'evidence', 'separation']),
  /** The item's key; evidence items are named `<stepKey>#<n>` (n from 1, in listed order). */
  key: z.string().min(1).max(64),
  fields: z.record(z.string().max(64), z.unknown()).nullable(),
});
export type ItemPatch = z.output<typeof ItemPatch>;

export const RepairOutput = z.object({
  patches: z.array(ItemPatch).max(40),
});
export type RepairOutput = z.output<typeof RepairOutput>;

/** Schema IDs and versions, recorded with each call. */
export const PASS_SCHEMAS = {
  OUTLINE: { id: 'drafter.outline', version: '1.0.0', zod: OutlineOutput },
  RULES: { id: 'drafter.rules', version: '1.0.0', zod: RulesOutput },
  COMPILE_REPAIR: { id: 'drafter.repair', version: '1.0.0', zod: RepairOutput },
} as const;

/** The JSON Schema of a pass, for the prompt (cloud) or `format` (local hosts). */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  return z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'output' });
}
