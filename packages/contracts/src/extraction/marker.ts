import { z } from 'zod';
import { GroundingClass, ProvenanceClass } from '../enums.js';
import { zId } from '../validation/index.js';

/**
 * The `x-pos-extraction` marker (S07 §5.8) on every element a drafting run made: the UI shows an
 * *AI suggestion* marker until a person edits or accepts the element. `placeholder` names what a
 * person must still supply (a role mapping, an evidence contract, a condition).
 */
export const DRAFTING_PLACEHOLDERS = [
  'ROLE_MAPPING',
  'EVIDENCE_CONTRACT',
  'CONDITION',
  'STEP',
] as const;
export const DraftingPlaceholder = z.enum(DRAFTING_PLACEHOLDERS);
export type DraftingPlaceholder = z.infer<typeof DraftingPlaceholder>;

export const DraftingExtractionMarker = z.strictObject({
  provenanceClass: ProvenanceClass,
  runId: zId('exr'),
  /** The item the element was assembled from (`step:collectIdentity`, `obligation:…`). */
  item: z.string().min(1).max(120),
  grounding: GroundingClass.optional(),
  status: z.literal('PROPOSED'),
  placeholder: DraftingPlaceholder.optional(),
  /** The condition in the source's words, for a person to write as an expression. */
  conditionText: z.string().max(500).optional(),
});
export type DraftingExtractionMarker = z.output<typeof DraftingExtractionMarker>;

/** The document-level marker: which run drafted the document, how, and with which prompts. */
export const DraftingDocumentMarker = z.strictObject({
  provenanceClass: ProvenanceClass,
  runId: zId('exr'),
  mode: z.enum(['AI', 'SKELETON']),
  kind: z.enum(['FULL', 'PATCH']),
  snapshotId: zId('snp'),
  model: z.string().max(128).nullable(),
  promptHash: z.string().max(71).nullable(),
});
export type DraftingDocumentMarker = z.output<typeof DraftingDocumentMarker>;
