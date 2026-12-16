import { z } from 'zod';
import { zId, zInstant } from '../validation/index.js';
import { zAccountId, zHashString } from './shared.js';

/** One clause's mapping to PDL targets, as frozen in `procedure_sources` (design §3.13). */
export const ClauseMapping = z.strictObject({
  clauseId: z.string().min(1).max(64),
  anchor: z.string().min(1).max(256),
  span: z.strictObject({
    start: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    end: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  }),
  material: z.boolean(),
  status: z.string().min(1).max(64),
  targets: z
    .array(
      z.strictObject({
        kind: z.enum(['RULE', 'OBLIGATION', 'INSTRUCTION']),
        id: z.string().min(1).max(128),
      }),
    )
    .max(50),
  interpretationHash: zHashString.optional(),
  reviewerAccountId: zAccountId.optional(),
  reviewedAt: zInstant.optional(),
  ledgerEntryId: zId('clr'),
});
export type ClauseMapping = z.output<typeof ClauseMapping>;

export const LedgerCounts = z.strictObject({
  total: z.number().int().min(0),
  mappedRule: z.number().int().min(0),
  mappedObligation: z.number().int().min(0),
  mappedInstruction: z.number().int().min(0),
  outOfScope: z.number().int().min(0),
  unresolvedMaterial: z.number().int().min(0),
  unresolvedNonMaterial: z.number().int().min(0),
});
export type LedgerCounts = z.output<typeof LedgerCounts>;
