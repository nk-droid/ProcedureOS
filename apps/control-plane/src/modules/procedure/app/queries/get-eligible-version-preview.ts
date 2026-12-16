import { EligibleVersionPreview, GetEligibleVersionPreviewParams } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { catalogResource } from '../catalog.js';
import { createVersionSelector } from '../selector.js';
import type { HoldQuery } from '../../ports/hold-query.js';

/**
 * `getEligibleVersionPreview` (S09 design §4.3, T09-022): what `selectEligibleVersion` would answer
 * for a scope now or at a given instant; a read, so nothing is pinned. `procedure.read`.
 */
export function getEligibleVersionPreviewQuery(deps: { readonly holds?: HoldQuery } = {}) {
  const selector = createVersionSelector({ ...deps, lock: false });
  return defineQuery({
    name: 'getEligibleVersionPreview',
    params: GetEligibleVersionPreviewParams,
    kind: 'GET',
    result: EligibleVersionPreview,
    permission: 'procedure.read',

    resource: (_tx, _params, ctx) => Promise.resolve(catalogResource(ctx.receivedAt)),

    async handler({ trusted, tx, now }, params) {
      const selection = await selector.selectEligibleVersion(tx, trusted, {
        procedureKey: params.procedureKey,
        scope: params.scope,
        at: params.at ?? now,
        purpose: 'NEW_EXECUTION',
      });
      if (selection.outcome === 'SELECTED') {
        return {
          outcome: 'SELECTED' as const,
          versionId: selection.versionId,
          semver: selection.semver,
          artifactHash: selection.artifactHash,
          effectiveFrom: selection.effectiveFrom,
        };
      }
      if (selection.outcome === 'BLOCKED') {
        return {
          outcome: 'BLOCKED' as const,
          versionId: selection.versionId,
          holdIds: selection.holds.map((h) => h.holdId),
        };
      }
      return {
        outcome: 'NO_ELIGIBLE_VERSION' as const,
        reasons: selection.reasons.map((r) => ({
          code: r.code,
          ...(r.versionId === undefined ? {} : { versionId: r.versionId }),
        })),
      };
    },
  });
}
