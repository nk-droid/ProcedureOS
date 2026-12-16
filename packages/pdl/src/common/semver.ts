/**
 * SemVer 2.0.0 (semver.org regular expression). PDL versions never carry build metadata
 * (`releaseVersion`, `@version` in refs, imports; S06-DR-010, S06-DR-011, S06-DR-025): build
 * metadata does not affect precedence, so two pins could name different content.
 */

const CORE = String.raw`(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)`;
const IDENT = String.raw`(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)`;
const PRERELEASE = String.raw`(?:-(${IDENT}(?:\.${IDENT})*))?`;

export const SEMVER_PATTERN = new RegExp(
  String.raw`^${CORE}${PRERELEASE}(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$`,
);
export const SEMVER_NO_BUILD_PATTERN = new RegExp(`^${CORE}${PRERELEASE}$`);

export type SemVer = {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly string[];
};

/** Parses a version without build metadata; `null` if malformed or a part exceeds 2^53 − 1. */
export function parseSemver(value: string): SemVer | null {
  const match = SEMVER_NO_BUILD_PATTERN.exec(value);
  if (match === null) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every((part) => Number.isSafeInteger(part))) return null;
  return { major, minor, patch, prerelease: match[4]?.split('.') ?? [] };
}

export function isSemver(value: string): boolean {
  return parseSemver(value) !== null;
}
