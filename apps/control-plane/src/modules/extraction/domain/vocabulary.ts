/*
 * The vocabulary a draft may use (pure types): what the installed industry package offers. The
 * module never imports the package (S07 §2.2, D-24); composition hands it over through the
 * `DraftingVocabularySource` port, and the prompt lists it so the model picks and does not invent.
 */

export type VocabularyContract = {
  /** `evidence:<key>@<version>` */
  readonly ref: string;
  readonly title: string;
  readonly description: string;
  /** The first package version that exports the contract. */
  readonly sincePackageVersion: string;
};

export type VocabularyRoleMapping = {
  /** Bound as `role-mapping:<key>`. */
  readonly key: string;
  readonly label: string;
  readonly description: string;
};

export type DraftingVocabulary = {
  /** PDL `domain`. */
  readonly domain: string;
  readonly package: { readonly name: string; readonly versions: readonly string[] };
  readonly evidenceContracts: readonly VocabularyContract[];
  readonly roleMappings: readonly VocabularyRoleMapping[];
  /** Schemas and policies of the package, listed for context only. */
  readonly schemas: readonly { readonly ref: string; readonly title: string }[];
  readonly policies: readonly { readonly ref: string; readonly title: string }[];
};

/** Semver order of `a.b.c` strings. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The lowest package version that exports every contract in `refs` (or the lowest version). */
export function packageVersionFor(vocabulary: DraftingVocabulary, refs: Iterable<string>): string {
  const versions = [...vocabulary.package.versions].sort(compareVersions);
  let needed = versions[0] ?? '1.0.0';
  for (const ref of refs) {
    const contract = vocabulary.evidenceContracts.find((c) => c.ref === ref);
    if (contract !== undefined && compareVersions(contract.sincePackageVersion, needed) > 0) {
      needed = contract.sincePackageVersion;
    }
  }
  return needed;
}
