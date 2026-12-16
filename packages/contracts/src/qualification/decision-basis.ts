import { z } from 'zod';
import {
  DecisionAuthorityMode,
  ExternalApplicationStatus,
  FindingApplicability,
} from '../enums.js';
import { zId, zInstant } from '../validation/index.js';
import { QualificationPrincipalRef } from './policy.js';

/*
 * NFR-AUD-007 decision basis (design §3.10 `DecisionBasisV1`, S13-DR-041): stored on the record and
 * attached to the audit event of every final action. IDs, hashes, codes and times only.
 */

const zHash = z
  .string()
  .max(71)
  .regex(/^sha256:[0-9a-f]{64}$/);
const zText = (max: number) => z.string().min(1).max(max);

export const DecisionBasisV1 = z.strictObject({
  schema: z.literal('qualification-decision-basis@1'),
  scope: z.strictObject({
    scopeVersionId: zId('qsc'),
    scopeHash: zHash,
    resolution: z.literal('RESOLVED'),
  }),
  decision: z.strictObject({
    decisionId: zId('dec'),
    decisionRevision: z.int().min(0),
    obligationRevision: z.int().min(0),
    route: zText(64),
    matchedRuleIds: z.array(zText(128)).max(64),
    contextSnapshotId: zId('css').nullable(),
    evaluationTime: zInstant,
    checkpoint: z.literal('qualification_decision'),
    checkpointId: zId('chk'),
  }),
  evidence: z.strictObject({
    bundleHash: zHash,
    assessmentIds: z.array(zText(64)).max(256),
    /** Where the bundle came from: S12's bundle, or S10's cleared gates until S12 is wired. */
    source: z.enum(['EVIDENCE_BUNDLE', 'RUNTIME_GATES']),
  }),
  approvals: z
    .array(z.strictObject({ approvalId: zText(64), roleKey: zText(128), decidedAt: zInstant }))
    .max(64),
  findings: z
    .array(
      z.strictObject({
        findingKey: zText(128),
        applicability: FindingApplicability,
      }),
    )
    .max(100),
  holds: z.strictObject({
    evaluatedAt: zInstant,
    actionKind: z.literal('QUALIFICATION_DECISION'),
    activeHoldIds: z.array(zText(64)).max(100),
    result: z.enum(['CLEAR', 'BLOCKED']),
  }),
  authority: z.strictObject({
    mode: DecisionAuthorityMode,
    actionRef: zText(200),
    externalStatus: ExternalApplicationStatus,
    boundaryLabel: zText(200),
  }),
  policy: z.strictObject({
    procedureVersionId: zId('pv'),
    restrictionPolicyRef: zText(200).nullable(),
  }),
  action: z.strictObject({
    kind: z.literal('DECIDE'),
    at: zInstant,
    principal: QualificationPrincipalRef,
  }),
});
export type DecisionBasisV1 = z.output<typeof DecisionBasisV1>;
