import { z } from 'zod';
import { defineEvent } from '../events.js';
import { zId, zInstant } from '../validation/index.js';

/*
 * Compiler contracts (S06 design §4.9, §4.10; T06-036). R1 cut: `validateProcedure`,
 * `getCompilationResult`, `getDiagnosticCatalog` and `DraftCompiled`; the IR itself is IF-21 and
 * stays typed in `@procedureos/compiler`.
 */

const zCompilerHash = z
  .string()
  .max(71)
  .regex(/^sha256:[0-9a-f]{64}$/);
const zDiagnosticCode = z
  .string()
  .max(64)
  .regex(/^[A-Z][A-Z0-9_]*$/);

export const CompilePurpose = z.enum(['DRAFT', 'PUBLICATION', 'TEST', 'EXTRACTION_CANDIDATE']);
export type CompilePurpose = z.output<typeof CompilePurpose>;

export const CompilationOutcome = z.enum(['SUCCEEDED', 'FAILED']);
export type CompilationOutcome = z.output<typeof CompilationOutcome>;

export const CompilerSeverity = z.enum(['ERROR', 'WARNING', 'INFO', 'HINT']);
export type CompilerSeverity = z.output<typeof CompilerSeverity>;

/** A diagnostic as clients see it: located by JSON Pointer, with its fix and docs anchor. */
export const CompilerDiagnosticView = z.strictObject({
  code: zDiagnosticCode,
  severity: CompilerSeverity,
  stage: z.string().min(1).max(32),
  message: z.string().min(1).max(2_000),
  pointer: z.string().max(2_048),
  fixHint: z.string().max(2_000).nullable(),
  docsAnchor: z.string().min(1).max(200),
});
export type CompilerDiagnosticView = z.output<typeof CompilerDiagnosticView>;

export const CompilationSummary = z.strictObject({
  compilationId: zId('cmp'),
  procedureId: zId('prc').nullable(),
  draftId: zId('drf').nullable(),
  draftRevision: z.int().min(1).nullable(),
  purpose: CompilePurpose,
  status: CompilationOutcome,
  counts: z.strictObject({
    error: z.int().min(0),
    warning: z.int().min(0),
    info: z.int().min(0),
    hint: z.int().min(0),
  }),
  hashes: z.strictObject({
    sourceHash: zCompilerHash.nullable(),
    semanticHash: zCompilerHash.nullable(),
    irHash: zCompilerHash.nullable(),
    artifactHash: zCompilerHash.nullable(),
  }),
  compilerVersion: z.string().min(1).max(32),
  irVersion: z.string().min(1).max(32).nullable(),
  durationMs: z.int().min(0),
  createdAt: zInstant,
  semanticBoundaryNotice: z.literal('pos.compiler.semanticBoundary'),
  deduplicated: z.boolean(),
});
export type CompilationSummary = z.output<typeof CompilationSummary>;

/** Diagnostics a command or a query returns at most (the full list stays stored). */
export const COMPILER_DIAGNOSTICS_PAGE = 200;

export const ValidateProcedurePayload = z.strictObject({
  draftId: zId('drf'),
  expectedDraftRevision: z.int().min(1),
  options: z
    .strictObject({ features: z.array(z.string().min(1).max(64)).max(16).optional() })
    .optional(),
});
export type ValidateProcedurePayload = z.output<typeof ValidateProcedurePayload>;

export const ValidateProcedureResult = CompilationSummary.extend({
  diagnostics: z.array(CompilerDiagnosticView).max(COMPILER_DIAGNOSTICS_PAGE),
  diagnosticsTotal: z.int().min(0),
});
export type ValidateProcedureResult = z.output<typeof ValidateProcedureResult>;

export const GetCompilationResultParams = z.strictObject({
  compilationId: zId('cmp'),
  include: z
    .array(z.enum(['diagnostics', 'ir']))
    .max(2)
    .optional(),
});
export type GetCompilationResultParams = z.output<typeof GetCompilationResultParams>;

export const CompilationResultView = CompilationSummary.extend({
  diagnostics: z.array(CompilerDiagnosticView).max(COMPILER_DIAGNOSTICS_PAGE).optional(),
  /** The canonical IR (IF-21) when asked for and the compilation succeeded. */
  ir: z.record(z.string().max(64), z.unknown()).optional(),
  diagnosticsTotal: z.int().min(0),
  diagnosticsTruncated: z.boolean(),
});
export type CompilationResultView = z.output<typeof CompilationResultView>;

export const GetDiagnosticCatalogParams = z.strictObject({});
export type GetDiagnosticCatalogParams = z.output<typeof GetDiagnosticCatalogParams>;

export const DiagnosticCatalogEntry = z.strictObject({
  code: zDiagnosticCode,
  severity: CompilerSeverity,
  stage: z.string().min(1).max(32),
  suppressible: z.boolean(),
  requirementRefs: z.array(z.string().min(1).max(64)).max(16),
  messageKey: z.string().min(1).max(100),
  defaultMessage: z.string().min(1).max(2_000),
  fixHint: z.string().max(2_000).nullable(),
  docsAnchor: z.string().min(1).max(200),
});
export type DiagnosticCatalogEntry = z.output<typeof DiagnosticCatalogEntry>;

export const DiagnosticCatalogView = z.strictObject({
  compilerVersion: z.string().min(1).max(32),
  entries: z.array(DiagnosticCatalogEntry).max(500),
});
export type DiagnosticCatalogView = z.output<typeof DiagnosticCatalogView>;

/** Emitted in the `validateProcedure` transaction (S06 design §4.10). IDs, counts and hashes only. */
export const DraftCompiled = defineEvent({
  type: 'DraftCompiled',
  schemaVersion: 1,
  producer: 'S06',
  data: z.strictObject({
    draftId: zId('drf'),
    compilationId: zId('cmp'),
    errorCount: z.int().min(0),
    hash: zCompilerHash.nullable(),
    draftRevision: z.int().min(1),
    procedureId: zId('prc'),
    purpose: z.enum(['DRAFT', 'EXTRACTION_CANDIDATE']),
    status: CompilationOutcome,
    warningCount: z.int().min(0),
    semanticHash: zCompilerHash.nullable(),
    compilerVersion: z.string().min(1).max(32),
    extractionRunId: zId('exr').nullable(),
  }),
});

export const COMPILER_EVENTS = [DraftCompiled] as const;
