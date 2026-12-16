import type {
  ApplicabilityCondition,
  ApplicabilityScope,
  Instant,
  ProcedureVersionSelector,
  SelectionReason,
  TrustedContext,
  Tx,
  VersionSelection,
} from '@procedureos/contracts';
import { semverSort } from '@procedureos/contracts';
import { refuseOutsideDevelopment, trackFake } from './guard.js';

type VersionId = `pv_${string}`;

/** A published version the fake can select. */
export type FakePublishedVersion = {
  readonly versionId: VersionId;
  readonly procedureKey: string;
  readonly semver: string;
  readonly artifactHash: string;
  readonly irHash: string;
  readonly effectiveFrom: Instant;
  readonly effectiveUntil?: Instant;
  readonly applicability?: ApplicabilityCondition;
  readonly applicabilityHash?: string;
  readonly state?: 'PUBLISHED' | 'SUSPENDED' | 'RETIRED';
};

function applicable(
  condition: ApplicabilityCondition,
  scope: ApplicabilityScope,
): 'MATCH' | 'NO_MATCH' | 'MISSING_DIMENSION' {
  if (condition.kind === 'ALL_SCOPES') return 'MATCH';
  if (condition.scopeKind !== undefined && condition.scopeKind !== scope.scopeKind) {
    return 'NO_MATCH';
  }
  for (const { dimension, anyOf } of condition.constraints) {
    const value = scope.dimensions[dimension];
    if (value === undefined) return 'MISSING_DIMENSION';
    if (!anyOf.includes(value)) return 'NO_MATCH';
  }
  return 'MATCH';
}

/**
 * In-memory {@link ProcedureVersionSelector} for S10, S13 and S14 tests, following design §5.7 for
 * the cases a consumer meets: the newest effective applicable version wins; a suspended or retired
 * governing version blocks selection with its reason. Holds are not modelled.
 */
export class FakeProcedureVersionSelector implements ProcedureVersionSelector {
  readonly #versions: FakePublishedVersion[] = [];
  readonly #archived = new Set<string>();

  constructor() {
    trackFake('FakeProcedureVersionSelector');
  }

  publish(version: FakePublishedVersion): this {
    this.#versions.push(version);
    return this;
  }

  archive(procedureKey: string): this {
    this.#archived.add(procedureKey);
    return this;
  }

  selectEligibleVersion(
    _tx: Tx,
    ctx: TrustedContext,
    req: Parameters<ProcedureVersionSelector['selectEligibleVersion']>[2],
  ): Promise<VersionSelection> {
    refuseOutsideDevelopment('FakeProcedureVersionSelector', ctx.environment);
    const all = this.#versions.filter((v) => v.procedureKey === req.procedureKey);
    const reasons: SelectionReason[] = [];
    if (this.#archived.has(req.procedureKey)) {
      return Promise.resolve({
        outcome: 'NO_ELIGIBLE_VERSION',
        reasons: [{ code: 'PROCEDURE_ARCHIVED' }],
      });
    }
    if (all.length === 0) {
      return Promise.resolve({
        outcome: 'NO_ELIGIBLE_VERSION',
        reasons: [{ code: 'NO_PUBLISHED_VERSION' }],
      });
    }
    const newestFirst = [...all].sort((a, b) => {
      if (a.effectiveFrom !== b.effectiveFrom) return a.effectiveFrom < b.effectiveFrom ? 1 : -1;
      const sa = semverSort(a.semver) ?? [0, 0, 0];
      const sb = semverSort(b.semver) ?? [0, 0, 0];
      return sb[0] - sa[0] || sb[1] - sa[1] || sb[2] - sa[2];
    });
    for (const v of newestFirst) {
      if (v.effectiveFrom > req.at) {
        reasons.push({ code: 'NOT_YET_EFFECTIVE', versionId: v.versionId });
        continue;
      }
      const match = applicable(v.applicability ?? { kind: 'ALL_SCOPES' }, req.scope);
      if (match !== 'MATCH') {
        reasons.push({
          code: match === 'NO_MATCH' ? 'APPLICABILITY_NOT_MATCHED' : 'SCOPE_DIMENSION_MISSING',
          versionId: v.versionId,
        });
        continue;
      }
      if (v.effectiveUntil !== undefined && v.effectiveUntil <= req.at) {
        reasons.push({ code: 'GOVERNING_VERSION_EXPIRED', versionId: v.versionId });
        continue;
      }
      if (v.state === 'SUSPENDED' || v.state === 'RETIRED') {
        reasons.push({
          code:
            v.state === 'SUSPENDED' ? 'GOVERNING_VERSION_SUSPENDED' : 'GOVERNING_VERSION_RETIRED',
          versionId: v.versionId,
        });
        return Promise.resolve({ outcome: 'NO_ELIGIBLE_VERSION', reasons });
      }
      return Promise.resolve({
        outcome: 'SELECTED',
        versionId: v.versionId,
        semver: v.semver,
        artifactHash: v.artifactHash,
        irHash: v.irHash,
        effectiveFrom: v.effectiveFrom,
        ...(v.effectiveUntil === undefined ? {} : { effectiveUntil: v.effectiveUntil }),
        applicabilityHash: v.applicabilityHash ?? 'sha256:all-scopes',
      });
    }
    return Promise.resolve({ outcome: 'NO_ELIGIBLE_VERSION', reasons });
  }
}
