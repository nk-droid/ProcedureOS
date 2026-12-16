import type { Diagnostic, RangeResolver } from '../common/diagnostic.js';
import { sortDiagnostics } from '../common/diagnostic.js';
import { MAX_DIAGNOSTICS } from '../common/limits.js';
import {
  pdlDocumentSchema,
  type PdlDocument,
  type PdlFragment,
  type PdlSchemaMode,
} from './document.js';
import { issuesToDiagnostics } from './issues-to-diagnostics.js';

/** Schema validation entry point (design §11 `validatePdlSchema`, T06-009). */

export type ValidatePdlOptions = {
  /** `FULL` (default) for procedures; `FRAGMENT` for excerpts and templates (S06-DR-007). */
  readonly mode?: PdlSchemaMode;
};

export type ValidatePdlResult =
  | {
      readonly ok: true;
      readonly document: PdlDocument | PdlFragment;
      readonly diagnostics: readonly Diagnostic[];
      readonly invalidPointers: readonly string[];
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly Diagnostic[];
      /** Roots of the subtrees later stages must skip (S06-DR-050). */
      readonly invalidPointers: readonly string[];
    };

const STOP_CODES: ReadonlySet<string> = new Set([
  'SCHEMA_VERSION_MISSING',
  'SCHEMA_VERSION_UNSUPPORTED',
]);

function dedupe(diagnostics: readonly Diagnostic[]): Diagnostic[] {
  const seen = new Set<string>();
  return diagnostics.filter((diagnostic) => {
    const key = `${diagnostic.code}\u0000${diagnostic.location.pointer}\u0000${diagnostic.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Error pointers without those already covered by an ancestor. */
function subtreeRoots(diagnostics: readonly Diagnostic[]): string[] {
  const pointers = [
    ...new Set(diagnostics.filter((d) => d.severity === 'ERROR').map((d) => d.location.pointer)),
  ].sort();
  const roots: string[] = [];
  for (const pointer of pointers) {
    const covered = roots.some((root) => pointer === root || pointer.startsWith(`${root}/`));
    if (!covered) roots.push(pointer);
  }
  return roots;
}

/**
 * Validates a parsed PDL value. A missing or unsupported `schemaVersion` stops validation with
 * that diagnostic alone (S06-DR-006); otherwise every issue is reported once, sorted.
 */
export function validatePdlSchema(
  value: unknown,
  sourceMap?: RangeResolver,
  options: ValidatePdlOptions = {},
): ValidatePdlResult {
  const result = pdlDocumentSchema(options.mode ?? 'FULL').safeParse(value);
  if (result.success) {
    return { ok: true, document: result.data, diagnostics: [], invalidPointers: [] };
  }
  let diagnostics = dedupe(issuesToDiagnostics(result.error.issues, value, sourceMap));
  const stop = diagnostics.filter((diagnostic) => STOP_CODES.has(diagnostic.code));
  if (stop.length > 0) diagnostics = stop;
  diagnostics = sortDiagnostics(diagnostics).slice(0, MAX_DIAGNOSTICS);
  return { ok: false, diagnostics, invalidPointers: subtreeRoots(diagnostics) };
}
