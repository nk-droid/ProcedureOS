import { z } from 'zod';

/*
 * AI drafter enums (S07 trimmed; judge-path plan §4 B2–B4). A drafting run turns one source
 * snapshot into a procedure draft: by the AI passes, or by the deterministic skeleton.
 */

/** What the requester asked for; `AI` falls back to `SKELETON` and records why. */
export const DRAFTING_MODES = ['AI', 'SKELETON'] as const;
export const DraftingMode = z.enum(DRAFTING_MODES);
export type DraftingMode = z.infer<typeof DraftingMode>;

/** `FULL`: a draft from the whole snapshot; `PATCH`: the next version of a published one. */
export const DRAFTING_KINDS = ['FULL', 'PATCH'] as const;
export const DraftingKind = z.enum(DRAFTING_KINDS);
export type DraftingKind = z.infer<typeof DraftingKind>;

export const DRAFTING_RUN_STATUSES = ['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED'] as const;
export const DraftingRunStatus = z.enum(DRAFTING_RUN_STATUSES);
export type DraftingRunStatus = z.infer<typeof DraftingRunStatus>;

/** Where a run is, for the progress view. */
export const DRAFTING_STAGES = [
  'QUEUED',
  'PREPARING',
  'PASS_OUTLINE',
  'PASS_RULES',
  'GROUNDING',
  'ASSEMBLING',
  'COMPILING',
  'REPAIRING',
  'SAVING',
  'DONE',
] as const;
export const DraftingStage = z.enum(DRAFTING_STAGES);
export type DraftingStage = z.infer<typeof DraftingStage>;

/** Why a run produced a skeleton instead of an AI draft (plan §4 B4). */
export const DRAFTING_FALLBACK_REASONS = [
  'REQUESTED',
  'AI_NOT_CONFIGURED',
  'DAILY_CAP_REACHED',
  'PROVIDER_FAILED',
  'OUTPUT_REJECTED',
  'DEADLINE_EXCEEDED',
] as const;
export const DraftingFallbackReason = z.enum(DRAFTING_FALLBACK_REASONS);
export type DraftingFallbackReason = z.infer<typeof DraftingFallbackReason>;

export const DRAFTING_PASS_KEYS = ['OUTLINE', 'RULES', 'COMPILE_REPAIR'] as const;
export const DraftingPassKey = z.enum(DRAFTING_PASS_KEYS);
export type DraftingPassKey = z.infer<typeof DraftingPassKey>;

export const DRAFTING_PASS_STATUSES = ['SUCCEEDED', 'FAILED', 'SKIPPED'] as const;
export const DraftingPassStatus = z.enum(DRAFTING_PASS_STATUSES);
export type DraftingPassStatus = z.infer<typeof DraftingPassStatus>;

/** What a person must look at before the draft can be trusted (S07 §3.3, trimmed). */
export const DRAFTING_REVIEW_ITEM_KINDS = [
  /** Source text that reads as instructions to the model (S07 §5.5). */
  'EMBEDDED_INSTRUCTION',
  /** An item without a verified citation: left out of the draft. */
  'UNGROUNDED_ITEM',
  /** A quote that matched another clause than the one cited. */
  'GROUNDING_MISMATCH',
  /** A role without a role mapping from the package vocabulary. */
  'UNBOUND_ROLE',
  /** Evidence without a contract from the package vocabulary. */
  'UNBOUND_EVIDENCE_CONTRACT',
  /** A condition in words that a person must write as an expression. */
  'UNBOUND_CONDITION',
  /** A step without an actor. */
  'MISSING_ROLE',
  /** The model reported the source as ambiguous or conflicting. */
  'AMBIGUITY',
  /** An operative clause no item cites. */
  'UNMAPPED_CLAUSE',
  /** A clause of the base version's snapshot that the new snapshot no longer has. */
  'CLAUSE_REMOVED',
  /** A base-version element whose cited clause changed wording. */
  'CLAUSE_CHANGED',
  /** An item that refers to a step, role or rule that does not exist. */
  'UNKNOWN_REFERENCE',
  /** A compiler diagnostic the repair rounds did not resolve. */
  'REMAINING_DIAGNOSTIC',
  /** A skeleton step to be written by a person. */
  'SKELETON_PLACEHOLDER',
] as const;
export const DraftingReviewItemKind = z.enum(DRAFTING_REVIEW_ITEM_KINDS);
export type DraftingReviewItemKind = z.infer<typeof DraftingReviewItemKind>;

export const DRAFTING_REVIEW_SEVERITIES = ['BLOCKING', 'ADVISORY'] as const;
export const DraftingReviewSeverity = z.enum(DRAFTING_REVIEW_SEVERITIES);
export type DraftingReviewSeverity = z.infer<typeof DraftingReviewSeverity>;
