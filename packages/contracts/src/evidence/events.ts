import { z } from 'zod';
import { EvidenceAcceptance, EvidenceVerificationMethod } from '../enums.js';
import { defineEvent } from '../events.js';
import { zId, zKey } from '../validation/index.js';
import { EvidenceChecks } from './commands.js';
import { EvidenceAssessmentKind, EvidenceRecordKind, EvidenceType } from './enums.js';

/*
 * Events S12 produces (design §4.3). IDs, codes, revisions and booleans only; never evidence
 * field values or statements. `EvidenceInvalidated` is published so consumers compile; its
 * producer (the invalidation engine) is deferred (PRG-DEC-02).
 */

export const EvidenceSubmitted = defineEvent({
  type: 'EvidenceSubmitted',
  schemaVersion: 1,
  producer: 'S12',
  data: z.strictObject({
    runId: zId('run'),
    obligationId: zId('obl'),
    obligationKey: zKey,
    evidenceId: zId('evd'),
    lineageId: zId('evd'),
    versionNo: z.number().int().min(1),
    evidenceType: EvidenceType,
    recordKind: EvidenceRecordKind,
    contractRef: z.string().max(160),
    intakeAcceptance: EvidenceAcceptance,
  }),
});

export const EvidenceAssessmentRecorded = defineEvent({
  type: 'EvidenceAssessmentRecorded',
  schemaVersion: 1,
  producer: 'S12',
  data: z.strictObject({
    runId: zId('run'),
    obligationId: zId('obl'),
    evidenceId: zId('evd'),
    assessmentId: zId('eva'),
    assessmentKind: EvidenceAssessmentKind,
    acceptance: EvidenceAcceptance,
    method: EvidenceVerificationMethod,
    checks: EvidenceChecks,
    decisionRevision: z.number().int().min(0),
    obligationRevision: z.number().int().min(0),
    gateSatisfied: z.boolean(),
  }),
});

export const EvidenceInvalidated = defineEvent({
  type: 'EvidenceInvalidated',
  schemaVersion: 1,
  producer: 'S12',
  data: z.strictObject({
    runId: zId('run'),
    obligationId: zId('obl'),
    evidenceId: zId('evd'),
    assessmentId: zId('eva'),
    trigger: z.enum([
      'REPLACED',
      'WITHDRAWN',
      'SOURCE_REVOKED',
      'APPLICABILITY_CHANGED',
      'EXPIRED',
    ]),
    action: z.enum(['INVALIDATE', 'REQUIRE_RENEWED_REVIEW']),
    affectedApprovalIds: z.array(z.string().max(64)).max(50),
  }),
});

export const EVIDENCE_EVENTS = [
  EvidenceSubmitted,
  EvidenceAssessmentRecorded,
  EvidenceInvalidated,
] as const;
