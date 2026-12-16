import { canonicalize, sha256Canonical } from '@procedureos/contracts';
import type {
  ContextSnapshot,
  JsonValue,
  ObservedObject,
  Sha256,
  SourceCoverage,
} from '@procedureos/contracts';

/**
 * The snapshot hash (S05-DR-131) and the change list of run-linked snapshots (S05-DR-132).
 * `sha256(JCS({contractHash, scopeHash, checkpoint, purpose, accessContext, evaluationTime, facts,
 * coverage[{sourceKey, coverage, reasons, observedObjects[{key, version}], checkedAt}],
 * appliedDefaults, versions}))`. Lists whose order carries no meaning are sorted first, so equal
 * inputs give equal hashes whatever order the sources answered in.
 */

export type HashableSnapshot = Pick<
  ContextSnapshot,
  'purpose' | 'checkpoint' | 'facts' | 'appliedDefaults' | 'versions'
> & {
  readonly contract: Pick<ContextSnapshot['contract'], 'hash'>;
  readonly scope: Pick<ContextSnapshot['scope'], 'hash'>;
  readonly evaluation: Pick<ContextSnapshot['evaluation'], 'accessContext' | 'evaluationTime'>;
  readonly sources: readonly Pick<
    SourceCoverage,
    'sourceKey' | 'coverage' | 'reasons' | 'checkedAt'
  >[];
};

const byKey =
  <T>(key: (t: T) => string) =>
  (a: T, b: T) =>
    key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;

export function hashInput(
  snapshot: HashableSnapshot,
  observed: Readonly<Record<string, readonly ObservedObject[]>>,
): JsonValue {
  const coverage = [...snapshot.sources].sort(byKey((s) => s.sourceKey)).map((s) => ({
    sourceKey: s.sourceKey,
    coverage: s.coverage,
    reasons: [...s.reasons],
    observedObjects: [...(observed[s.sourceKey] ?? [])]
      .map((o) => ({ key: o.key, version: o.version }))
      .sort(byKey((o) => o.key)),
    checkedAt: s.checkedAt,
  }));
  return withoutUndefined({
    contractHash: snapshot.contract.hash,
    scopeHash: snapshot.scope.hash,
    checkpoint: snapshot.checkpoint ?? null,
    purpose: snapshot.purpose,
    accessContext: snapshot.evaluation.accessContext,
    evaluationTime: snapshot.evaluation.evaluationTime,
    facts: snapshot.facts,
    coverage,
    appliedDefaults: [...snapshot.appliedDefaults].sort(byKey((d) => `${d.fact}.${d.field}`)),
    versions: snapshot.versions,
  });
}

/** Drops `undefined` object members, which JCS cannot encode (optional fields left unset). */
function withoutUndefined(value: unknown): JsonValue {
  if (Array.isArray(value)) return value.map(withoutUndefined);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, withoutUndefined(v)]),
    );
  }
  return value as JsonValue;
}

export function snapshotHash(
  snapshot: HashableSnapshot,
  observed: Readonly<Record<string, readonly ObservedObject[]>>,
): Sha256 {
  return sha256Canonical(hashInput(snapshot, observed));
}

/**
 * Fact paths (`<fact>.<field>`) whose value or value state differs from the previous snapshot.
 * A field holding each snapshot's own ID (the SNAPSHOT_ID rule) is not a change.
 */
export function changedFieldPaths(
  previous: { readonly id: string; readonly facts: ContextSnapshot['facts'] } | null,
  next: { readonly id: string; readonly facts: ContextSnapshot['facts'] },
): string[] {
  if (previous === null) return [];
  const paths = new Set<string>();
  for (const fact of new Set([...Object.keys(previous.facts), ...Object.keys(next.facts)])) {
    const before = previous.facts[fact]?.fields ?? {};
    const after = next.facts[fact]?.fields ?? {};
    for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const a = before[field];
      const b = after[field];
      const ownIds = a?.value === previous.id && b?.value === next.id;
      const same =
        ownIds ||
        (a !== undefined &&
          a.valueState === b?.valueState &&
          canonicalize(a.value) === canonicalize(b.value));
      if (!same) paths.add(`${fact}.${field}`);
    }
  }
  return [...paths].sort();
}
