import type { ProcedureVersionSelector, VersionSelection } from '@procedureos/contracts';
import { formatInstant } from '@procedureos/contracts';
import { governingVersion } from '../domain/selection.js';
import { readProcedureByKey } from '../infra/procedure-repository.js';
import { listPublishedVersions, lockVersionShared } from '../infra/version-repository.js';
import type { HoldQuery } from '../ports/hold-query.js';

/**
 * IF-25 `selectEligibleVersion` (S09 design §5.7, T09-022; VER-004, VER-007): the version that
 * governs a scope at an instant, with no fallback. The governing row is locked `FOR SHARE`, so a
 * suspension that commits first is seen and one that follows waits for the caller's transaction;
 * operational holds (IF-30) are read live and answer `BLOCKED`. Without a `HoldQuery` there are no
 * holds (stub until S14 delivers IF-30). A read-only caller such as the preview query passes
 * `lock: false`: a read-only transaction cannot take the lock.
 */
export function createVersionSelector(
  deps: { readonly holds?: HoldQuery; readonly lock?: boolean } = {},
): ProcedureVersionSelector {
  return {
    async selectEligibleVersion(tx, ctx, req): Promise<VersionSelection> {
      const none = (code: 'PROCEDURE_NOT_FOUND' | 'PROCEDURE_ARCHIVED'): VersionSelection => ({
        outcome: 'NO_ELIGIBLE_VERSION',
        reasons: [{ code }],
      });
      const procedure = await readProcedureByKey(tx, ctx.tenantId, req.procedureKey);
      if (procedure === null) return none('PROCEDURE_NOT_FOUND');
      if (procedure.status === 'ARCHIVED') return none('PROCEDURE_ARCHIVED');
      const versions = await listPublishedVersions(tx, ctx.tenantId, procedure.id);
      const governing = governingVersion(versions, req.scope, req.at);
      if (governing.outcome === 'NO_ELIGIBLE_VERSION') {
        return { outcome: 'NO_ELIGIBLE_VERSION', reasons: governing.reasons };
      }
      const v = governing.version;
      if (deps.lock !== false) await lockVersionShared(tx, ctx.tenantId, v.id);
      const holds =
        (await deps.holds?.activeHolds(
          tx,
          { kind: 'PROCEDURE_VERSION', id: v.id },
          'EXECUTION_START',
          req.at,
        )) ?? [];
      const versionId = v.id as Extract<VersionSelection, { outcome: 'SELECTED' }>['versionId'];
      if (holds.length > 0) {
        return {
          outcome: 'BLOCKED',
          code: 'HOLD_ACTIVE',
          versionId,
          holds: holds.map((h) => ({ holdId: h.holdId })),
        };
      }
      return {
        outcome: 'SELECTED',
        versionId,
        semver: v.semver,
        artifactHash: v.artifactHash,
        irHash: v.irHash,
        effectiveFrom: formatInstant(v.effectiveFrom),
        ...(v.effectiveUntil === null ? {} : { effectiveUntil: formatInstant(v.effectiveUntil) }),
        applicabilityHash: v.applicabilityHash,
      };
    },
  };
}
