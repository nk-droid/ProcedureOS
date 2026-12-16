import { z } from 'zod';
import { ProcedureLifecycleState } from '../enums.js';
import { zId, zInstant } from '../validation/index.js';
import { SignatureStatus } from './enums.js';
import { GateResult } from './gates.js';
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
