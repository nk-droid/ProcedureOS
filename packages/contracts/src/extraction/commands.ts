import { z } from 'zod';
import { zId } from '../validation/index.js';
import { DraftingKind, DraftingMode } from './enums.js';

/**
 * `startProcedureDrafting` (`procedure.author` on the procedure): queues a drafting run over one
 * snapshot of an imported source. The draft is saved by a job as the requester, so its author is
 * the requester and separation of duties is unchanged. Without `snapshotId` the source's latest
 * snapshot is used; with `baseVersionId` (a published version of the procedure) the run drafts the
 * next version from the clauses that changed since the snapshot that version cites.
 */
export const StartProcedureDraftingPayload = z.strictObject({
  sourceId: zId('src'),
  snapshotId: zId('snp').optional(),
  /** The procedure the draft belongs to (`createProcedureDraft`). */
  procedureId: zId('prc'),
  mode: DraftingMode,
  baseVersionId: zId('pv').optional(),
});
export type StartProcedureDraftingPayload = z.output<typeof StartProcedureDraftingPayload>;

export const StartProcedureDraftingResult = z.strictObject({
  runId: zId('exr'),
  status: z.literal('QUEUED'),
  kind: DraftingKind,
  snapshotId: zId('snp'),
});
export type StartProcedureDraftingResult = z.output<typeof StartProcedureDraftingResult>;
