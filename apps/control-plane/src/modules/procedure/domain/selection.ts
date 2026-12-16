import type {
  ApplicabilityCondition,
  ApplicabilityScope,
  Instant,
  SelectionReason,
} from '@procedureos/contracts';
import { matchApplicability } from './applicability.js';

/**
 * The governing-version algorithm (S09 design §5.7, T09-022; VER-004, VER-007), pure over rows.
 * There is no fallback: if the version that governs a scope cannot start an execution, the answer
 * is `NO_ELIGIBLE_VERSION`, not the one before it.
 */
export type SelectableVersion = {
  readonly id: string;
  readonly state: string;
  readonly semverSort: readonly [number, number, number];
  readonly effectiveFrom: Date;
  readonly effectiveUntil: Date | null;
  readonly applicability: ApplicabilityCondition;
};

export type Selected<V extends SelectableVersion> =
  | { readonly outcome: 'GOVERNING'; readonly version: V }
  | { readonly outcome: 'NO_ELIGIBLE_VERSION'; readonly reasons: SelectionReason[] };

const PUBLISHED_STATES = ['PUBLISHED', 'SUPERSEDED', 'SUSPENDED', 'RETIRED'];

const newestFirst = (a: SelectableVersion, b: SelectableVersion): number =>
  b.effectiveFrom.getTime() - a.effectiveFrom.getTime() ||
  b.semverSort[0] - a.semverSort[0] ||
  b.semverSort[1] - a.semverSort[1] ||
  b.semverSort[2] - a.semverSort[2];

export function governingVersion<V extends SelectableVersion>(
  versions: readonly V[],
  scope: Pick<ApplicabilityScope, 'scopeKind' | 'dimensions'>,
  at: Instant,
): Selected<V> {
  const atMs = Date.parse(at);
  const published = versions.filter((v) => PUBLISHED_STATES.includes(v.state));
  const effective = published.filter((v) => v.effectiveFrom.getTime() <= atMs).sort(newestFirst);
  const reasons: SelectionReason[] = [];
  let governing: V | undefined;
  for (const v of effective) {
    const match = matchApplicability(v.applicability, scope);
    if (match === 'MATCH') {
      governing = v;
      break;
    }
    reasons.push({
      code: match === 'DIMENSION_MISSING' ? 'SCOPE_DIMENSION_MISSING' : 'APPLICABILITY_NOT_MATCHED',
      versionId: v.id as SelectionReason['versionId'] & string,
    });
  }
  if (governing === undefined) {
    const later = published.some(
      (v) =>
        v.effectiveFrom.getTime() > atMs && matchApplicability(v.applicability, scope) === 'MATCH',
    );
    if (later) reasons.push({ code: 'NOT_YET_EFFECTIVE' });
    if (reasons.length === 0) reasons.push({ code: 'NO_PUBLISHED_VERSION' });
    return { outcome: 'NO_ELIGIBLE_VERSION', reasons };
  }
  const id = governing.id as NonNullable<SelectionReason['versionId']>;
  if (governing.state === 'SUSPENDED') {
    return {
      outcome: 'NO_ELIGIBLE_VERSION',
      reasons: [{ code: 'GOVERNING_VERSION_SUSPENDED', versionId: id }],
    };
  }
  if (governing.state === 'RETIRED') {
    return {
      outcome: 'NO_ELIGIBLE_VERSION',
      reasons: [{ code: 'GOVERNING_VERSION_RETIRED', versionId: id }],
    };
  }
  if (governing.effectiveUntil !== null && governing.effectiveUntil.getTime() <= atMs) {
    return {
      outcome: 'NO_ELIGIBLE_VERSION',
      reasons: [{ code: 'GOVERNING_VERSION_EXPIRED', versionId: id }],
    };
  }
  return { outcome: 'GOVERNING', version: governing };
}
