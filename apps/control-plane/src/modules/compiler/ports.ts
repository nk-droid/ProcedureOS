import type { FactSchemaV1, Instant, TenantId, Tx } from '@procedureos/contracts';
import type { ActionContent, Resolved, ResolvedPackage } from '@procedureos/compiler';
import type { ResolvedResource } from '@procedureos/kernel';

/**
 * Ports the compiler module consumes (S06 design §4.11.3; R1 cut of T06-034). Each is injected
 * at composition; a throw is `DEPENDENCY_UNAVAILABLE`, a `null` a not-found diagnostic.
 */

/** IF-14 fact schemas by `schema:key@version` ref; `ContextRegistry` satisfies it. */
export type FactSchemaSource = {
  getFactSchema(tx: Tx, tenantId: TenantId, ref: string): Promise<FactSchemaV1 | null>;
};

/** A draft as `validateProcedure` compiles it, with the resource the caller is authorized on. */
export type DraftDocument = {
  readonly draftId: string;
  readonly procedureId: string;
  readonly revision: number;
  readonly document: unknown;
  readonly resource: ResolvedResource;
};

/** S09's drafts (IF-24), read in the command's transaction; `null` when absent in the tenant. */
export type DraftDocumentReader = {
  readDraftDocument(
    tx: Tx,
    tenantId: TenantId,
    draftId: string,
    loadedAt: Instant,
  ): Promise<DraftDocument | null>;
};

/**
 * Installed industry packages and action descriptors the compiler resolves imports and
 * `action:` refs against (S06 §5.3.2). Static for the process: R1 installs packages with the
 * deployment, not per tenant (T19-001 replaces this with the tenant's package lock).
 */
export type CompileCatalog = {
  package(name: string, version: string): ResolvedPackage | null;
  action(ref: string): Resolved<ActionContent> | null;
};
