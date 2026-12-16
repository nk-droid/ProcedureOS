import { z } from 'zod';
import { ProcedureLifecycleState } from '../enums.js';
import { zId, zInstant } from '../validation/index.js';
import { SignatureStatus } from './enums.js';
import { GateResult } from './gates.js';
import { ApplicabilityScope } from './applicability.js';
import { zHashString, zReason } from './shared.js';

export const PublishProcedureVersionPayload = z.strictObject({
  versionId: zId('pv'),
  candidateHash: zHashString,
});
export type PublishProcedureVersionPayload = z.output<typeof PublishProcedureVersionPayload>;

export const PublishProcedureVersionResult = z.strictObject({
  versionId: zId('pv'),
  state: z.literal('PUBLISHED'),
  artifactHash: zHashString,
  signatureStatus: SignatureStatus,
  effectiveFrom: zInstant,
  publishedAt: zInstant,
  gateResults: z.array(GateResult).max(32),
});
export type PublishProcedureVersionResult = z.output<typeof PublishProcedureVersionResult>;

export const SuspendProcedureVersionPayload = z.strictObject({
  versionId: zId('pv'),
  reason: zReason,
  /** R2. */
  severity: z.enum(['STANDARD', 'EMERGENCY']).optional(),
  /** R2: delegates to S14. */
  placeHoldOnActiveExecutions: z.boolean().optional(),
});
export type SuspendProcedureVersionPayload = z.output<typeof SuspendProcedureVersionPayload>;

export const RetireProcedureVersionPayload = z.strictObject({
  versionId: zId('pv'),
  reason: zReason,
});
export type RetireProcedureVersionPayload = z.output<typeof RetireProcedureVersionPayload>;

export const VersionStateChangeResult = z.strictObject({
  versionId: zId('pv'),
  state: ProcedureLifecycleState,
});
export type VersionStateChangeResult = z.output<typeof VersionStateChangeResult>;

/** `getEligibleVersionPreview` (S09 design §4.3): what a new execution would be pinned to. */
export const GetEligibleVersionPreviewParams = z.strictObject({
  procedureKey: z.string().min(1).max(128),
  scope: ApplicabilityScope,
  at: zInstant.optional(),
});
export type GetEligibleVersionPreviewParams = z.output<typeof GetEligibleVersionPreviewParams>;

export const EligibleVersionPreview = z.strictObject({
  outcome: z.enum(['SELECTED', 'NO_ELIGIBLE_VERSION', 'BLOCKED']),
  versionId: zId('pv').optional(),
  semver: z.string().min(1).max(32).optional(),
  artifactHash: zHashString.optional(),
  effectiveFrom: zInstant.optional(),
  reasons: z
    .array(
      z.strictObject({
        code: z.string().min(1).max(64),
        versionId: zId('pv').optional(),
      }),
    )
    .max(100)
    .optional(),
  holdIds: z.array(z.string().min(1).max(64)).max(50).optional(),
});
export type EligibleVersionPreview = z.output<typeof EligibleVersionPreview>;
