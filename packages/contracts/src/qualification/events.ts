import { z } from 'zod';
import { defineEvent } from '../events.js';
import { zId, zInstant } from '../validation/index.js';

/*
 * S13 events (design §4.3). Payloads carry IDs, enum values and times only. R1 publishes the
 * decision event; the application, lifecycle and requalification events land with their tasks.
 */

export const QualificationDecisionRecorded = defineEvent({
  type: 'QualificationDecisionRecorded',
  schemaVersion: 1,
  producer: 'S13',
  data: z.strictObject({
    qualificationRecordId: zId('qlr'),
    runId: zId('run'),
    scopeVersionId: zId('qsc'),
    disposition: z.enum(['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS']),
    validFrom: zInstant,
    validUntil: zInstant.nullable(),
    authorityMode: z.enum(['INTERNAL_RECORD', 'EXTERNAL_SYSTEM']),
    supersededRecordId: zId('qlr').optional(),
  }),
});

/** Every event S13 emits in R1. */
export const QUALIFICATION_EVENTS = [QualificationDecisionRecorded] as const;
