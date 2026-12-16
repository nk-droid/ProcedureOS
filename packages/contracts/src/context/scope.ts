import { z } from 'zod';
import { SHA256_PATTERN } from '../hash.js';
import type { Sha256 } from '../hash.js';
import { zId } from '../validation/index.js';
import { CanonicalKind, MappingResolutionState } from './enums.js';
import { zCanonicalKey, zFactName, zSmpId } from './ids.js';

/**
 * Scopes a resolution runs for (P-05-02, with S13) and how their dimensions resolved
 * (design §3.13 `ScopeResolution`).
 */

export const zSha256 = z.string().max(71).regex(SHA256_PATTERN) as unknown as z.ZodType<
  Sha256,
  string
>;

/**
 * A canonical subject ID (design §3.4): ≤ 128 characters; `COMPONENT_REVISION` IDs read
 * `<component>/<rev>`, e.g. `BRK-17/C`.
 */
export const CANONICAL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;
export const zCanonicalId = z.string().max(128).regex(CANONICAL_ID_PATTERN);

/** Most dimensions and discovery anchors of one scope. */
export const MAX_SCOPE_DIMENSIONS = 16;
export const MAX_DISCOVERY_ANCHORS = 20;

export const ScopeDimension = z.strictObject({
  /** The contract's dimension name, e.g. `supplierSite`. */
  dimension: zFactName,
  canonicalKind: CanonicalKind,
  canonicalId: zCanonicalId,
});
export type ScopeDimension = z.output<typeof ScopeDimension>;

const dimensions = z.array(ScopeDimension).max(MAX_SCOPE_DIMENSIONS);
/** Graph discovery anchors, e.g. `jira:issue:10231` for a qualification request. */
const discoveryAnchors = z.array(zCanonicalKey).max(MAX_DISCOVERY_ANCHORS);

export const ScopeRef = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('QUALIFICATION_SCOPE'),
    scopeVersionId: zId('qsc'),
    scopeHash: zSha256,
    dimensions,
    discoveryAnchors,
  }),
  z.strictObject({ kind: z.literal('GENERIC'), dimensions, discoveryAnchors }),
]);
export type ScopeRef = z.output<typeof ScopeRef>;

export const DimensionResolution = z.strictObject({
  dimension: zFactName,
  state: MappingResolutionState,
  canonicalId: zCanonicalId.nullable(),
  /** Every mapping consulted, with its version (S05-DR-056). */
  mappingIds: z.array(zSmpId).max(100),
  mappingVersions: z.array(z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)).max(100),
});
export type DimensionResolution = z.output<typeof DimensionResolution>;

export const ScopeResolution = z.strictObject({
  dimensions: z.array(DimensionResolution).max(MAX_SCOPE_DIMENSIONS),
  /** Every dimension `RESOLVED`. */
  resolved: z.boolean(),
});
export type ScopeResolution = z.output<typeof ScopeResolution>;
