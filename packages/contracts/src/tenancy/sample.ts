import { z } from 'zod';
import { zId, zInstant } from '../validation/index.js';

/*
 * The sample workspace (judge path A1–A3, plans/specs/00-program/judge-path-and-ai-drafter.md §3):
 * a separate tenant per live tenant, filled with synthetic data and acted in by fixed personas.
 * The Custom UI selects it per request with two headers; the server alone decides what they mean
 * (S03; threat model in docs/security/sample-workspace-threat-model.md).
 */

/** `x-pos-workspace: sample` moves a request to the caller's sample workspace. */
export const SAMPLE_WORKSPACE_HEADER = 'x-pos-workspace';
/** `x-pos-persona: <key>` names the persona acting there; refused without the workspace header. */
export const SAMPLE_PERSONA_HEADER = 'x-pos-persona';

/** The personas a person can act as in a sample workspace, following the COMPACT_3 seed. */
export const SAMPLE_PERSONA_KEYS = [
  'requester-author',
  'quality-reviewer',
  'control-owner',
] as const;
export const SamplePersonaKey = z.enum(SAMPLE_PERSONA_KEYS);
export type SamplePersonaKey = z.output<typeof SamplePersonaKey>;

/** Labels the UI shows on sample screens and on context that came from fixtures. */
export const SAMPLE_WORKSPACE_LABEL = 'Sample · synthetic data';
export const SAMPLE_CONTEXT_LABEL = 'Sample context, not from your Jira';

export const SAMPLE_WORKSPACE_STATUSES = ['NONE', 'LOADING', 'READY', 'FAILED'] as const;
export const SampleWorkspaceStatus = z.enum(SAMPLE_WORKSPACE_STATUSES);
export type SampleWorkspaceStatus = z.output<typeof SampleWorkspaceStatus>;

const zText = z.string().min(1).max(200);

/** A persona as the persona switcher lists it. */
export const SamplePersonaView = z.strictObject({
  key: SamplePersonaKey,
  displayName: zText,
  /** Persona labels from the role profiles, e.g. `Procurement Requester`. */
  roles: z.array(zText).min(1).max(10),
});
export type SamplePersonaView = z.output<typeof SamplePersonaView>;

/** `loadSampleWorkspace` and `resetSampleWorkspace`: no input; any user who can open the app. */
export const LoadSampleWorkspacePayload = z.strictObject({});
export const ResetSampleWorkspacePayload = z.strictObject({});
export const SampleWorkspaceLoadResult = z.strictObject({
  status: z.enum(['LOADING', 'READY']),
  sampleTenantId: zId('tnt'),
  /** `false` when the workspace already existed (load is idempotent) or is still loading. */
  created: z.boolean(),
});
export type SampleWorkspaceLoadResult = z.output<typeof SampleWorkspaceLoadResult>;

/** `publishSampleSopRevision`: the fixture SOP's next page version (v1.1) becomes current. */
export const PublishSampleSopRevisionPayload = z.strictObject({});
export const PublishSampleSopRevisionResult = z.strictObject({
  sopPageVersion: z.literal(2),
  /** `false` when v1.1 was already current. */
  changed: z.boolean(),
});
export type PublishSampleSopRevisionResult = z.output<typeof PublishSampleSopRevisionResult>;

/** `getSampleWorkspace`: in LIVE the pointer; in SAMPLE also the counts and the SOP revision. */
export const GetSampleWorkspaceParams = z.strictObject({});
export const SampleWorkspaceCounts = z.strictObject({
  sources: z.number().int().min(0),
  procedures: z.number().int().min(0),
  procedureVersions: z.number().int().min(0),
  drafts: z.number().int().min(0),
  runs: z.number().int().min(0),
  qualificationRecords: z.number().int().min(0),
});
export const SampleWorkspaceView = z.strictObject({
  workspace: z.enum(['LIVE', 'SAMPLE']),
  status: SampleWorkspaceStatus,
  sampleTenantId: zId('tnt').optional(),
  loadedAt: zInstant.optional(),
  label: z.literal(SAMPLE_WORKSPACE_LABEL),
  contextLabel: z.literal(SAMPLE_CONTEXT_LABEL),
  personas: z.array(SamplePersonaView).max(10),
  /** SAMPLE only. */
  counts: SampleWorkspaceCounts.optional(),
  /** SAMPLE only: the fixture SOP's current page version, 1 (v1.0) or 2 (v1.1). */
  sopPageVersion: z.union([z.literal(1), z.literal(2)]).optional(),
});
export type SampleWorkspaceView = z.output<typeof SampleWorkspaceView>;

/** The guided tour's steps (A3), in order; progress comes from server state, never clicks. */
export const SAMPLE_TOUR_STEPS = [
  'SEE_SOP_CLAUSES',
  'WATCH_COMPILER_REFUSE',
  'TRY_EARLY_DECISION',
  'RECORD_RESTRICTED_DECISION',
  'IMPORT_SOP_REVISION',
  'DRAFT_WITH_AI',
] as const;
export const SampleTourStep = z.enum(SAMPLE_TOUR_STEPS);
export type SampleTourStep = z.output<typeof SampleTourStep>;

/** `getSampleTourProgress`: SAMPLE only. */
export const GetSampleTourProgressParams = z.strictObject({});
export const SampleTourProgress = z.strictObject({
  steps: z.array(z.strictObject({ key: SampleTourStep, done: z.boolean() })).length(6),
  completed: z.number().int().min(0).max(6),
});
export type SampleTourProgress = z.output<typeof SampleTourProgress>;
