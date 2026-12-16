import type {
  CompilationOutcome,
  CompilePurpose,
  CompilerDiagnosticView,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import { moduleDb } from '@procedureos/kernel';
import type { ColumnType } from 'kysely';

/*
 * `compilation_results` (migration 0028, S06 design §3.1; T06-033 folded into T06-036). Insert-
 * only: a compilation is a fact. Every statement names the tenant (S02-DR-054).
 */

type Fixed<T> = ColumnType<T, T, never>;
type FixedDefault<T> = ColumnType<T, T | undefined, never>;
type Json = ColumnType<unknown, string, never>;
type JsonDefault = ColumnType<unknown, string | undefined, never>;

export type CompilationResultsTable = {
  id: Fixed<string>;
  tenant_id: Fixed<string>;
  procedure_id: FixedDefault<string | null>;
  draft_id: FixedDefault<string | null>;
  draft_revision: ColumnType<string | null, number | null | undefined, never>;
  purpose: Fixed<CompilePurpose>;
  status: Fixed<CompilationOutcome>;
  compiler_version: Fixed<string>;
  ir_version: FixedDefault<string | null>;
  options: Json;
  options_hash: Fixed<string>;
  source_hash: FixedDefault<string | null>;
  semantic_hash: FixedDefault<string | null>;
  ir_hash: FixedDefault<string | null>;
  artifact_hash: FixedDefault<string | null>;
  error_count: FixedDefault<number>;
  warning_count: FixedDefault<number>;
  info_count: FixedDefault<number>;
  hint_count: FixedDefault<number>;
  diagnostics: JsonDefault;
  diagnostics_total: Fixed<number>;
  diagnostics_truncated: FixedDefault<boolean>;
  ir: ColumnType<unknown, string | null | undefined, never>;
  resolved_dependencies: JsonDefault;
  analysis_summary: Json;
  metrics: Json;
  data_origin: FixedDefault<string>;
  namespace: FixedDefault<string | null>;
  dedupe_key: Fixed<string>;
  created_by: Fixed<string>;
  created_at: ColumnType<Date, Date, never>;
};

export type CompilerTables = { compilation_results: CompilationResultsTable };

const db = (tx: Tx) => moduleDb<CompilerTables>(tx);

/** A dependency as S09's submit gates read it (`CompileResult.resolvedDependencies`). */
export type StoredDependency = {
  readonly kind: string;
  readonly key: string;
  readonly version?: string;
  readonly hash?: string;
};

export type StoredCompilation = {
  readonly id: string;
  readonly procedureId: string | null;
  readonly draftId: string | null;
  readonly draftRevision: number | null;
  readonly purpose: CompilePurpose;
  readonly status: CompilationOutcome;
  readonly compilerVersion: string;
  readonly irVersion: string | null;
  readonly optionsHash: string;
  readonly sourceHash: string | null;
  readonly semanticHash: string | null;
  readonly irHash: string | null;
  readonly artifactHash: string | null;
  readonly counts: {
    readonly error: number;
    readonly warning: number;
    readonly info: number;
    readonly hint: number;
  };
  readonly diagnostics: readonly CompilerDiagnosticView[];
  readonly diagnosticsTotal: number;
  readonly diagnosticsTruncated: boolean;
  readonly ir: Record<string, unknown> | null;
  readonly resolvedDependencies: readonly StoredDependency[];
  readonly durationMs: number;
  readonly createdAt: string;
};

export type NewCompilation = Omit<StoredCompilation, 'createdAt'> & {
  readonly options: Readonly<Record<string, unknown>>;
  readonly analysisSummary: unknown;
  readonly metrics: Readonly<Record<string, unknown>>;
  readonly dedupeKey: string;
  readonly createdBy: string;
  readonly createdAt: string;
};

type Row = {
  readonly id: string;
  readonly procedure_id: string | null;
  readonly draft_id: string | null;
  readonly draft_revision: string | null;
  readonly purpose: CompilePurpose;
  readonly status: CompilationOutcome;
  readonly compiler_version: string;
  readonly ir_version: string | null;
  readonly options_hash: string;
  readonly source_hash: string | null;
  readonly semantic_hash: string | null;
  readonly ir_hash: string | null;
  readonly artifact_hash: string | null;
  readonly error_count: number;
  readonly warning_count: number;
  readonly info_count: number;
  readonly hint_count: number;
  readonly diagnostics: unknown;
  readonly diagnostics_total: number;
  readonly diagnostics_truncated: boolean;
  readonly ir: unknown;
  readonly resolved_dependencies: unknown;
  readonly metrics: unknown;
  readonly created_at: Date;
};

const COLUMNS = [
  'id',
  'procedure_id',
  'draft_id',
  'draft_revision',
  'purpose',
  'status',
  'compiler_version',
  'ir_version',
  'options_hash',
  'source_hash',
  'semantic_hash',
  'ir_hash',
  'artifact_hash',
  'error_count',
  'warning_count',
  'info_count',
  'hint_count',
  'diagnostics',
  'diagnostics_total',
  'diagnostics_truncated',
  'ir',
  'resolved_dependencies',
  'metrics',
  'created_at',
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/* jsonb the module wrote itself; read back without re-validating each entry. */
const diagnosticsOf = (value: unknown): readonly CompilerDiagnosticView[] =>
  Array.isArray(value) ? (value as CompilerDiagnosticView[]) : [];
const dependenciesOf = (value: unknown): readonly StoredDependency[] =>
  Array.isArray(value) ? (value as StoredDependency[]) : [];

function compilationOf(row: Row): StoredCompilation {
  const duration = isRecord(row.metrics) ? row.metrics['durationMs'] : undefined;
  return {
    id: row.id,
    procedureId: row.procedure_id,
    draftId: row.draft_id,
    draftRevision: row.draft_revision === null ? null : Number(row.draft_revision),
    purpose: row.purpose,
    status: row.status,
    compilerVersion: row.compiler_version,
    irVersion: row.ir_version,
    optionsHash: row.options_hash,
    sourceHash: row.source_hash,
    semanticHash: row.semantic_hash,
    irHash: row.ir_hash,
    artifactHash: row.artifact_hash,
    counts: {
      error: row.error_count,
      warning: row.warning_count,
      info: row.info_count,
      hint: row.hint_count,
    },
    diagnostics: diagnosticsOf(row.diagnostics),
    diagnosticsTotal: row.diagnostics_total,
    diagnosticsTruncated: row.diagnostics_truncated,
    ir: isRecord(row.ir) ? row.ir : null,
    resolvedDependencies: dependenciesOf(row.resolved_dependencies),
    durationMs: typeof duration === 'number' ? duration : 0,
    createdAt: row.created_at.toISOString(),
  };
}

export async function readCompilation(
  tx: Tx,
  tenantId: TenantId,
  id: string,
): Promise<StoredCompilation | null> {
  const row = await db(tx)
    .selectFrom('compilation_results')
    .select(COLUMNS)
    .where('tenant_id', '=', tenantId)
    .where('id', '=', id)
    .executeTakeFirst();
  return row === undefined ? null : compilationOf(row);
}

/**
 * Inserts a compilation unless one with the same dedupe key exists, and returns the stored row
 * with whether it was already there. Concurrent identical inserts store one row.
 */
export async function insertCompilation(
  tx: Tx,
  tenantId: TenantId,
  input: NewCompilation,
): Promise<{ readonly compilation: StoredCompilation; readonly deduplicated: boolean }> {
  const inserted = await db(tx)
    .insertInto('compilation_results')
    .values({
      id: input.id,
      tenant_id: tenantId,
      procedure_id: input.procedureId,
      draft_id: input.draftId,
      draft_revision: input.draftRevision,
      purpose: input.purpose,
      status: input.status,
      compiler_version: input.compilerVersion,
      ir_version: input.irVersion,
      options: JSON.stringify(input.options),
      options_hash: input.optionsHash,
      source_hash: input.sourceHash,
      semantic_hash: input.semanticHash,
      ir_hash: input.irHash,
      artifact_hash: input.artifactHash,
      error_count: input.counts.error,
      warning_count: input.counts.warning,
      info_count: input.counts.info,
      hint_count: input.counts.hint,
      diagnostics: JSON.stringify(input.diagnostics),
      diagnostics_total: input.diagnosticsTotal,
      diagnostics_truncated: input.diagnosticsTruncated,
      ir: input.ir === null ? null : JSON.stringify(input.ir),
      resolved_dependencies: JSON.stringify(input.resolvedDependencies),
      analysis_summary: JSON.stringify(input.analysisSummary),
      metrics: JSON.stringify(input.metrics),
      dedupe_key: input.dedupeKey,
      created_by: input.createdBy,
      created_at: new Date(input.createdAt),
    })
    .onConflict((oc) => oc.columns(['tenant_id', 'dedupe_key']).doNothing())
    .returning(COLUMNS)
    .executeTakeFirst();
  if (inserted !== undefined) return { compilation: compilationOf(inserted), deduplicated: false };
  const existing = await db(tx)
    .selectFrom('compilation_results')
    .select(COLUMNS)
    .where('tenant_id', '=', tenantId)
    .where('dedupe_key', '=', input.dedupeKey)
    .executeTakeFirstOrThrow();
  return { compilation: compilationOf(existing), deduplicated: true };
}
