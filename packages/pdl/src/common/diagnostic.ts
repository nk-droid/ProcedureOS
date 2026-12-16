import { DiagnosticSeverity } from '@procedureos/contracts';
import { POINTER_PATTERN } from './pointer.js';
import { z } from './zod.js';

/**
 * Diagnostics shared by every S06 stage (CMP-011, S06-DR-051, design §4.8). Positions are 0-based
 * UTF-16 offsets with 1-based line and column in UTF-16 code units, as CodeMirror 6 counts them
 * (requirements §4, D-16). Ranges are half-open: `end` is the first position after the range.
 */

export const DIAGNOSTIC_STAGES = [
  'PARSE',
  'SCHEMA',
  'RESOLVE',
  'TYPECHECK',
  'GRAPH',
  'POLICY',
  'CONTEXT',
  'IR',
] as const;
export const DiagnosticStageSchema = z.enum(DIAGNOSTIC_STAGES);
export type DiagnosticStage = z.infer<typeof DiagnosticStageSchema>;

export const DIAGNOSTIC_CODE_PATTERN = /^[A-Z][A-Z0-9_]*$/;
export const MESSAGE_KEY_PREFIX = 'pos.compiler.';

const offset = z.int().min(0);

export const SourcePositionSchema = z.strictObject({
  offset,
  line: z.int().min(1),
  column: z.int().min(1),
});
export type SourcePosition = z.infer<typeof SourcePositionSchema>;

export const SourceRangeSchema = z
  .strictObject({ start: SourcePositionSchema, end: SourcePositionSchema })
  .refine((range) => range.end.offset >= range.start.offset, 'range ends before it starts');
export type SourceRange = z.infer<typeof SourceRangeSchema>;

const PointerSchema = z.string().regex(POINTER_PATTERN, 'not an RFC 6901 JSON Pointer');

export const DiagnosticLocationSchema = z.strictObject({
  pointer: PointerSchema,
  range: SourceRangeSchema.nullable(),
  /** Offsets inside an expression string (TYPECHECK). */
  exprRange: z
    .strictObject({ start: offset, end: offset })
    .refine((r) => r.end >= r.start, 'range ends before it starts')
    .optional(),
  nodeId: z.string().optional(),
  edgeId: z.string().optional(),
  ruleId: z.string().optional(),
  obligationId: z.string().optional(),
});
export type DiagnosticLocation = z.infer<typeof DiagnosticLocationSchema>;

export const DiagnosticEditSchema = z.strictObject({
  pointer: PointerSchema,
  op: z.enum(['add', 'replace', 'remove']),
  value: z.unknown().optional(),
});
export type DiagnosticEdit = z.infer<typeof DiagnosticEditSchema>;

export const DiagnosticSchema = z
  .strictObject({
    code: z.string().regex(DIAGNOSTIC_CODE_PATTERN),
    severity: DiagnosticSeverity,
    stage: DiagnosticStageSchema,
    messageKey: z.string(),
    message: z.string().min(1),
    params: z.record(z.string(), z.union([z.string(), z.number()])),
    location: DiagnosticLocationSchema,
    related: z.array(z.strictObject({ location: DiagnosticLocationSchema, message: z.string() })),
    suggestedFix: z
      .strictObject({ description: z.string().min(1), edits: z.array(DiagnosticEditSchema) })
      .nullable(),
    requirementRefs: z.array(z.string().min(1)),
    docsAnchor: z.string().min(1),
    suppressible: z.boolean(),
  })
  .refine((d) => d.messageKey === `${MESSAGE_KEY_PREFIX}${d.code}`, {
    error: 'messageKey must be pos.compiler.<code>',
    path: ['messageKey'],
  })
  .refine((d) => d.severity !== 'ERROR' || !d.suppressible, {
    error: 'ERROR diagnostics are never suppressible (S06-DR-052)',
    path: ['suppressible'],
  });
export type Diagnostic = z.infer<typeof DiagnosticSchema>;

/** A catalogue entry (design §4.8). Templates use `{name}` placeholders filled from params. */
export type DiagnosticDefinition = {
  readonly code: string;
  readonly severity: DiagnosticSeverity;
  readonly stage: DiagnosticStage;
  readonly requirementRefs: readonly string[];
  readonly message: string;
  /** Suggested-fix description; every ERROR code has one (S06-AC-019). */
  readonly fix: string | null;
  readonly suppressible: boolean;
};

/** Anything that maps a pointer to a source range, such as the parser's source map. */
export type RangeResolver = {
  readonly resolveRange: (pointer: string, part?: 'key' | 'value') => SourceRange | null;
};

export type DiagnosticParams = Readonly<Record<string, string | number>>;

export type DiagnosticInput = {
  readonly pointer: string;
  readonly params?: DiagnosticParams;
  /** Explicit range; otherwise resolved from `sourceMap`, else `null`. */
  readonly range?: SourceRange | null;
  readonly sourceMap?: RangeResolver;
  /** Which side of an object member `sourceMap` resolves (default `value`). */
  readonly part?: 'key' | 'value';
  /** For codes whose severity depends on purpose or context (W/E rows in design §4.8). */
  readonly severity?: DiagnosticSeverity;
  readonly exprRange?: { readonly start: number; readonly end: number };
  readonly nodeId?: string;
  readonly edgeId?: string;
  readonly ruleId?: string;
  readonly obligationId?: string;
  readonly related?: readonly { readonly location: DiagnosticLocation; readonly message: string }[];
  readonly fixEdits?: readonly DiagnosticEdit[];
};

/** Fills `{name}` placeholders; unknown names stay verbatim so a missing param is visible. */
export function formatMessage(template: string, params: DiagnosticParams = {}): string {
  return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (placeholder, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    return value === undefined ? placeholder : String(value);
  });
}

export function docsAnchorFor(code: string): string {
  return `docs/COMPILER.md#${code.toLowerCase()}`;
}

export function buildDiagnostic(
  definition: DiagnosticDefinition,
  input: DiagnosticInput,
): Diagnostic {
  const params: Record<string, string | number> = { ...input.params };
  const range =
    input.range !== undefined
      ? input.range
      : (input.sourceMap?.resolveRange(input.pointer, input.part ?? 'value') ?? null);
  const location: DiagnosticLocation = { pointer: input.pointer, range };
  if (input.exprRange !== undefined) location.exprRange = { ...input.exprRange };
  if (input.nodeId !== undefined) location.nodeId = input.nodeId;
  if (input.edgeId !== undefined) location.edgeId = input.edgeId;
  if (input.ruleId !== undefined) location.ruleId = input.ruleId;
  if (input.obligationId !== undefined) location.obligationId = input.obligationId;
  const severity = input.severity ?? definition.severity;
  return {
    code: definition.code,
    severity,
    stage: definition.stage,
    messageKey: `${MESSAGE_KEY_PREFIX}${definition.code}`,
    message: formatMessage(definition.message, params),
    params,
    location,
    related: (input.related ?? []).map((r) => ({ location: r.location, message: r.message })),
    suggestedFix:
      definition.fix === null
        ? null
        : {
            description: formatMessage(definition.fix, params),
            edits: [...(input.fixEdits ?? [])],
          },
    requirementRefs: [...definition.requirementRefs],
    docsAnchor: docsAnchorFor(definition.code),
    suppressible: severity === 'ERROR' ? false : definition.suppressible,
  };
}

const SEVERITY_RANK: Readonly<Record<DiagnosticSeverity, number>> = {
  ERROR: 0,
  WARNING: 1,
  INFO: 2,
  HINT: 3,
};

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function relatedId(location: DiagnosticLocation): string {
  return [location.nodeId, location.edgeId, location.ruleId, location.obligationId]
    .map((id) => id ?? '')
    .join('\u0000');
}

/**
 * Deterministic order (S06-DR-051): severity rank, pointer, code, related entity IDs, then source
 * offset and message as tie-breakers. Strings compare by UTF-16 code units, never by locale.
 */
export function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    compareText(a.location.pointer, b.location.pointer) ||
    compareText(a.code, b.code) ||
    compareText(relatedId(a.location), relatedId(b.location)) ||
    (a.location.range?.start.offset ?? -1) - (b.location.range?.start.offset ?? -1) ||
    compareText(a.message, b.message)
  );
}

export function sortDiagnostics(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  return [...diagnostics].sort(compareDiagnostics);
}

export function hasErrors(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === 'ERROR');
}
