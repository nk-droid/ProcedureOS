import type { TrustedContext } from '../context.js';
import type { PrefixedId } from '../ids.js';
import type { Tx } from '../ports.js';
import type { Instant } from '../time.js';
import type { ApplicabilityScope } from './applicability.js';
import type {
  CreateProcedureDraftPayload,
  JsonPatchOp,
  ProcedureDraftView,
  SaveProcedureDraftResult,
} from './draft.js';
import type { SaveKind } from './enums.js';
import type { ReleaseManifest } from './manifest.js';

/*
 * Ports the procedure module PROVIDES (S09 design §4.4), typed here so consumers (S07, S08, S10,
 * S14, S16) and the test-kit fakes depend on contracts alone. The module implements them from its
 * `index.ts`; consumers inject them and never import module internals.
 */

type DraftId = PrefixedId<'drf'>;
type ProcedureId = PrefixedId<'prc'>;
type VersionId = PrefixedId<'pv'>;

/** IF-24 (S07, S08, S14, S16). */
export type ProcedureDraftService = {
  createDraft(
    tx: Tx,
    ctx: TrustedContext,
    p: CreateProcedureDraftPayload,
  ): Promise<{ draftId: DraftId; revision: number }>;
  getDraft(tx: Tx, ctx: TrustedContext, draftId: DraftId): Promise<ProcedureDraftView>;
  applyDraftPatch(
    tx: Tx,
    ctx: TrustedContext,
    p: {
      draftId: DraftId;
      expectedRevision: number;
      ops: readonly JsonPatchOp[];
      saveKind: SaveKind;
      reason: string;
    },
  ): Promise<SaveProcedureDraftResult>;
};

export type SelectionReasonCode =
  | 'NO_PUBLISHED_VERSION'
  | 'NOT_YET_EFFECTIVE'
  | 'APPLICABILITY_NOT_MATCHED'
  | 'SCOPE_DIMENSION_MISSING'
  | 'GOVERNING_VERSION_SUSPENDED'
  | 'GOVERNING_VERSION_RETIRED'
  | 'GOVERNING_VERSION_EXPIRED'
  | 'PROCEDURE_ARCHIVED'
  | 'PROCEDURE_NOT_FOUND';

export type SelectionReason = {
  readonly code: SelectionReasonCode;
  readonly versionId?: VersionId;
  readonly detail?: string;
};

export type VersionSelection =
  | {
      readonly outcome: 'SELECTED';
      readonly versionId: VersionId;
      readonly semver: string;
      readonly artifactHash: string;
      readonly irHash: string;
      readonly effectiveFrom: Instant;
      readonly effectiveUntil?: Instant;
      readonly applicabilityHash: string;
    }
  | { readonly outcome: 'NO_ELIGIBLE_VERSION'; readonly reasons: readonly SelectionReason[] }
  | {
      readonly outcome: 'BLOCKED';
      readonly code: 'HOLD_ACTIVE';
      readonly versionId: VersionId;
      readonly holds: readonly { readonly holdId: string }[];
    };

/** IF-25 (S10, S13, S14, S16). */
export type ProcedureVersionSelector = {
  selectEligibleVersion(
    tx: Tx,
    ctx: TrustedContext,
    req: {
      procedureKey: string;
      scope: ApplicabilityScope;
      at: Instant;
      purpose: 'NEW_EXECUTION';
    },
  ): Promise<VersionSelection>;
};

/** IF-25 (S10, S12, S14, S16, S19). */
export type ProcedureVersionReader = {
  getArtifact(
    tx: Tx,
    ctx: TrustedContext,
    id: VersionId,
  ): Promise<{
    manifest: ReleaseManifest;
    ir: unknown;
    artifactHash: string;
    signatureStatus: string;
    integrityStatus: string;
  }>;
  listDependents(
    tx: Tx,
    ctx: TrustedContext,
    dep: { kind: string; key: string; version?: string },
  ): Promise<VersionId[]>;
};

export type { ProcedureId };
