import type { TenantId, TrustedContext, Tx } from '@procedureos/contracts';

/*
 * What the procedure module needs of the compiler (S06, IF-21/IF-22), defined here by the consumer
 * (S09 design §4.4). The composition root adapts the compiler module to these types; the module
 * imports no compiler code. R1 gates read `errorCount` and the presence of the IR (PRG-DEC-02).
 */

export type CompilerDiagnostic = {
  readonly code: string;
  readonly severity: 'ERROR' | 'WARNING' | 'INFO';
  readonly path?: string;
};

export type ResolvedDependency = {
  readonly kind: string;
  readonly key: string;
  readonly version?: string;
  readonly hash?: string;
  readonly refId?: string;
};

export type CompileResult = {
  readonly compilationId: string;
  readonly irHash: string;
  readonly irSchemaVersion: string;
  readonly compilerVersion: string;
  readonly optionsHash: string;
  readonly ir: unknown;
  readonly diagnostics: readonly CompilerDiagnostic[];
  readonly errorCount: number;
  readonly resolvedDependencies: readonly ResolvedDependency[];
};

export type CompilationView = {
  readonly compilationId: string;
  readonly documentHash: string;
  readonly irHash: string | null;
  readonly errorCount: number;
};

/** A stored IR with the hash the compiler recomputed over it (not the hash recorded beside it). */
export type StoredIr = {
  readonly compilationId: string;
  readonly ir: unknown;
  /** `irHash` of the stored IR as read now; S09 compares it with the version's `irHash`. */
  readonly computedIrHash: string;
};

export type CompilerPort = {
  compile(
    ctx: TrustedContext,
    req: { document: unknown; target: 'DRAFT' | 'CANDIDATE' },
  ): Promise<CompileResult>;
  getCompilation(tx: Tx, ctx: TrustedContext, id: string): Promise<CompilationView | null>;
  /** The IR of a succeeded compilation (IF-25 `getArtifact`); `null` when there is none. */
  getCompiledIr(tx: Tx, tenantId: TenantId, id: string): Promise<StoredIr | null>;
  supportedIrSchemaVersions(): readonly string[];
};

export type SemanticDiffPort = {
  diff(
    ctx: TrustedContext,
    left: { irHash: string; ir: unknown },
    right: { irHash: string; ir: unknown },
  ): Promise<unknown>;
};
