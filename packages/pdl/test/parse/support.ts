import { expect } from 'vitest';
import { DiagnosticSchema } from '../../src/common/diagnostic.js';
import { parsePdl, type ParsePdlOptions, type ParsePdlResult } from '../../src/parse/parse-pdl.js';

/** Parses and checks the invariants every result must hold (S06-AC-019 basis, S06-DR-005). */
export function parse(text: string, options?: ParsePdlOptions): ParsePdlResult {
  const result = parsePdl(text, options);
  for (const diagnostic of result.diagnostics) {
    expect(DiagnosticSchema.safeParse(diagnostic).error).toBeUndefined();
    expect(diagnostic.stage).toBe('PARSE');
  }
  expect(result.ok).toBe(!result.diagnostics.some((d) => d.severity === 'ERROR'));
  return result;
}

export function codes(result: ParsePdlResult): string[] {
  return result.diagnostics.map((d) => d.code);
}

/** `[code, line, column]` of each diagnostic, for position assertions. */
export function where(result: ParsePdlResult): [string, number, number][] {
  return result.diagnostics.map((d) => [
    d.code,
    d.location.range?.start.line ?? 0,
    d.location.range?.start.column ?? 0,
  ]);
}

export function valueOf(result: ParsePdlResult): unknown {
  if (!result.ok) throw new Error(`parse failed: ${codes(result).join(', ')}`);
  return result.value;
}

/** The `sourceHash` of a successful parse; throws when parsing failed. */
export function hashOf(result: ParsePdlResult): string {
  if (!result.ok) throw new Error(`parse failed: ${codes(result).join(', ')}`);
  return result.sourceHash;
}

/** Deep copy with ordinary prototypes, for `toEqual` against literals. */
export function plain(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}
