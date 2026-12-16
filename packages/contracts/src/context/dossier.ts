import { z } from 'zod';
import { DataOrigin, FactState } from '../enums.js';
import { zId, zInstant } from '../validation/index.js';
import { CheckpointKind, SnapshotPurpose } from './enums.js';
import { ExplainedFact, ExplanationNotice } from './explanation.js';
import { zCssId, zSourceKey } from './ids.js';
import { zSha256 } from './scope.js';
import { SnapshotConsistency, SourceCoverage } from './snapshot.js';

/**
 * The context dossier of a run (CTX-009, design §4.2; IF-18): every snapshot the run took, with
 * per-source coverage and freshness, re-checked for the viewer. A source the viewer cannot see
 * shows only as `INCOMPLETE`.
 */

export const DossierSnapshot = z.strictObject({
  id: zCssId,
  purpose: SnapshotPurpose,
  checkpoint: CheckpointKind.optional(),
  hash: zSha256,
  evaluationTime: zInstant,
  state: FactState,
  changedFields: z.array(z.string().max(129)).max(256),
  live: z.boolean(),
  dataOrigin: DataOrigin,
  sources: z
    .array(
      z.union([
        SourceCoverage,
        z.strictObject({ sourceKey: zSourceKey, coverage: z.literal('INCOMPLETE') }),
      ]),
    )
    .max(40),
  consistency: SnapshotConsistency,
  facts: z.array(ExplainedFact).max(64),
});
export type DossierSnapshot = z.output<typeof DossierSnapshot>;

export const ContextDossier = z.strictObject({
  runId: zId('run'),
  snapshots: z.array(DossierSnapshot).max(200),
  notices: z.array(ExplanationNotice).max(7),
});
export type ContextDossier = z.output<typeof ContextDossier>;
