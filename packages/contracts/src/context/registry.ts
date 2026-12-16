import { z } from 'zod';
import { canonicalize } from '../canonical-json.js';
import { DataOrigin } from '../enums.js';
import { sha256Of } from '../hash.js';
import type { Sha256 } from '../hash.js';
import { AdapterCapabilities } from './adapter.js';
import { ContextContractV1 } from './contract.js';
import { ContextAdapterKind, ContextObjectType, FactSchemaOrigin } from './enums.js';
import { FactSchemaV1 } from './fact-schema.js';
import {
  zCctId,
  zContextRef,
  zFactName,
  zFieldMappingRef,
  zJqlTemplateRef,
  zSourceKey,
} from './ids.js';
import { zSha256 } from './scope.js';

/**
 * The registry export the compiler compiles against (S05-DR-047; IF-14 for S06): fact schemas,
 * adapter capability declarations, source declarations and published contracts, in a canonical
 * order, with the JCS hash of the document. Identical registries export identical bytes.
 */

/** A logical source a profile declares (P-05-09), e.g. `qualityFindingRegister`. */
export const ContextSourceDeclaration = z.strictObject({
  key: zSourceKey,
  adapterRef: zContextRef('adapter'),
  objectType: ContextObjectType,
  /** Domain fields records of this source carry after field mapping. */
  domainFields: z.array(zFactName).max(64),
  /** Scope dimensions records of this source carry, e.g. `supplierSite`. */
  scopeFields: z.array(zFactName).max(16),
  fieldMappingsRef: zFieldMappingRef.optional(),
  /** Registered JQL templates bindings of this source may use (S05-DR-071). */
  jqlTemplateRefs: z.array(zJqlTemplateRef).max(10),
});
export type ContextSourceDeclaration = z.output<typeof ContextSourceDeclaration>;

/** A registered adapter as the registry exposes it (S05-DR-063). */
export const RegisteredAdapter = z.strictObject({
  ref: zContextRef('adapter'),
  kind: ContextAdapterKind,
  capabilities: AdapterCapabilities,
});
export type RegisteredAdapter = z.output<typeof RegisteredAdapter>;

export const RegistryFactSchemaEntry = z.strictObject({
  ref: zContextRef('schema'),
  hash: zSha256,
  origin: FactSchemaOrigin,
  providedBy: zContextRef('profile').nullable(),
  body: FactSchemaV1,
});
export type RegistryFactSchemaEntry = z.output<typeof RegistryFactSchemaEntry>;

export const RegistryContractEntry = z.strictObject({
  ref: zContextRef('context-contract'),
  id: zCctId,
  hash: zSha256,
  dataOrigin: DataOrigin,
  body: ContextContractV1,
});
export type RegistryContractEntry = z.output<typeof RegistryContractEntry>;

export const ContextRegistrySnapshotV1 = z.strictObject({
  schemaVersion: z.literal(1),
  factSchemas: z.array(RegistryFactSchemaEntry).max(500),
  adapters: z.array(RegisteredAdapter).max(100),
  sources: z.array(ContextSourceDeclaration).max(200),
  /** Published (non-sandbox) contracts; sandbox drafts are not addressable by ref. */
  contracts: z.array(RegistryContractEntry).max(5000),
});
export type ContextRegistrySnapshotV1 = z.output<typeof ContextRegistrySnapshotV1>;

export type ExportedRegistrySnapshot = {
  readonly snapshot: ContextRegistrySnapshotV1;
  /** RFC 8785 form of `snapshot`: the bytes consumers compare and hash. */
  readonly canonical: string;
  readonly hash: Sha256;
};

const byKey =
  <T>(key: (item: T) => string) =>
  (a: T, b: T): number => {
    const x = key(a);
    const y = key(b);
    return x < y ? -1 : x > y ? 1 : 0;
  };

/**
 * Builds the export from unordered parts: every list sorted by its identifying key (UTF-16 code
 * units, as JCS sorts object keys), then canonicalized and hashed. Pure and deterministic.
 */
export function buildRegistrySnapshot(parts: {
  readonly factSchemas: readonly RegistryFactSchemaEntry[];
  readonly adapters: readonly RegisteredAdapter[];
  readonly sources: readonly ContextSourceDeclaration[];
  readonly contracts: readonly RegistryContractEntry[];
}): ExportedRegistrySnapshot {
  const snapshot: ContextRegistrySnapshotV1 = {
    schemaVersion: 1,
    factSchemas: [...parts.factSchemas].sort(byKey((s) => s.ref)),
    adapters: [...parts.adapters].sort(byKey((a) => a.ref)),
    sources: [...parts.sources].sort(byKey((s) => `${s.key}\u0000${s.adapterRef}`)),
    contracts: [...parts.contracts].sort(byKey((c) => `${c.ref}\u0000${c.hash}`)),
  };
  const canonical = canonicalize(snapshot);
  return { snapshot, canonical, hash: sha256Of(canonical) };
}
