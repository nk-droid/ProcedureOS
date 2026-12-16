import { z } from 'zod';
import { DataOrigin } from '../enums.js';
import { zId, zInstant } from '../validation/index.js';
import { ApplicabilityCondition } from './applicability.js';
import { PublicationGateTestsPolicy } from './gates.js';
import { zAccountId, zHashString, zSemver } from './shared.js';

/**
 * The release manifest hashed into `artifact_hash` (S09 design §3.13; INV-02). Every key is
 * required unless marked optional so the canonical form is unambiguous. R1 publishes with no test
 * evidence (sandbox deferred, PRG-DEC-02): `tests` carries empty runs and zero coverage.
 */
export const ReleaseManifest = z.strictObject({
  manifestVersion: z.literal('1'),
  tenantId: zId('tnt'),
  procedureId: zId('prc'),
  procedureKey: z.string().min(1).max(128),
  versionId: zId('pv'),
  semver: zSemver,
  pdl: z.strictObject({ schemaVersion: z.string().min(1).max(32), hash: zHashString }),
  ir: z.strictObject({
    compilationId: z.string().min(1).max(64),
    hash: zHashString,
    irSchemaVersion: z.string().min(1).max(32),
    compilerVersion: z.string().min(1).max(64),
    optionsHash: zHashString,
  }),
  dependencies: z
    .array(
      z.strictObject({
        kind: z.string().min(1).max(64),
        key: z.string().min(1).max(128),
        version: z.string().min(1).max(32).optional(),
        hash: zHashString.optional(),
      }),
    )
    .max(500),
  sources: z
    .array(
      z.strictObject({
        sourceId: zId('src'),
        snapshotId: zId('snp'),
        versionLabel: z.string().min(1).max(64).optional(),
        mappingHash: zHashString,
      }),
    )
    .max(200),
  coverageLedger: z.strictObject({
    digest: zHashString,
    unresolvedMaterial: z.literal(0),
    counts: z.record(z.string().max(64), z.number().int().min(0)),
  }),
  tests: z.strictObject({
    definitionsHash: zHashString,
    runIds: z.array(zId('trn')).max(500),
    resultsHash: zHashString,
    coverage: z.strictObject({ node: z.number().min(0).max(1), branch: z.number().min(0).max(1) }),
    policy: PublicationGateTestsPolicy,
  }),
  approvals: z
    .array(
      z.strictObject({
        reviewerAccountId: zAccountId,
        outcome: z.literal('APPROVE'),
        independence: z.string().min(1).max(32),
        decidedAt: zInstant,
      }),
    )
    .max(50),
  contributors: z.array(zAccountId).max(200),
  submittedBy: zAccountId,
  publishedBy: zAccountId,
  publishedAt: zInstant,
  effectivity: z.strictObject({
    effectiveFrom: zInstant,
    effectiveUntil: zInstant.optional(),
    applicability: ApplicabilityCondition,
    applicabilityHash: zHashString,
  }),
  changeReviewId: zId('chg').optional(),
  baseVersionId: zId('pv').optional(),
  releaseNotesHash: zHashString,
  candidateHash: zHashString,
  dataOrigin: DataOrigin,
  namespace: z.string().min(1).max(64).optional(),
});
export type ReleaseManifest = z.output<typeof ReleaseManifest>;
