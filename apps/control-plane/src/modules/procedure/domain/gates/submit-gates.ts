import type { GateResult, Instant, PublicationGateCode } from '@procedureos/contracts';

/**
 * The gates evaluated at submission (S09 design §5.5, T09-013). R1 reads `errorCount` and the
 * presence of the IR from the compiler (PRG-DEC-02). Each gate answers PASS or FAIL with details
 * naming identifiers and counts only; a dependency that cannot answer is not a gate result but a
 * `DEPENDENCY_UNAVAILABLE` raised by the caller.
 */
export type SubmitGateInput = {
  readonly now: Instant;
  readonly compilation: {
    readonly errorCount: number;
    readonly hasIr: boolean;
    readonly irSchemaVersion: string;
    readonly supportedIrSchemaVersions: readonly string[];
    readonly resolvedDependencies: readonly {
      readonly kind: string;
      readonly key: string;
      readonly version?: string | undefined;
      readonly hash?: string | undefined;
    }[];
  };
  readonly yamlValid: boolean;
  readonly unresolvedMaterialClauseIds: readonly string[];
  readonly effectivity: {
    readonly mode: 'AT_PUBLICATION' | 'FIXED';
    readonly at?: string | undefined;
    readonly until?: string | undefined;
  };
};

const result = (
  gate: PublicationGateCode,
  pass: boolean,
  details: GateResult['details'],
  now: Instant,
): GateResult => ({ gate, status: pass ? 'PASS' : 'FAIL', details, evaluatedAt: now });

export function evaluateSubmitGates(input: SubmitGateInput): GateResult[] {
  const { compilation: c, now } = input;
  const unresolved = c.resolvedDependencies.filter(
    (d) => d.version === undefined || d.hash === undefined,
  );
  const from = input.effectivity.mode === 'FIXED' ? input.effectivity.at : undefined;
  const effectivityOk =
    (from === undefined || Date.parse(from) >= Date.parse(now)) &&
    (input.effectivity.until === undefined ||
      Date.parse(input.effectivity.until) > Date.parse(from ?? now));
  return [
    result(
      'GATE_DIAGNOSTICS_ERRORS',
      c.errorCount === 0 && c.hasIr && input.yamlValid,
      { errorCount: c.errorCount, hasIr: c.hasIr, yamlValid: input.yamlValid },
      now,
    ),
    result(
      'GATE_IR_SCHEMA_UNSUPPORTED',
      c.supportedIrSchemaVersions.includes(c.irSchemaVersion),
      { irSchemaVersion: c.irSchemaVersion },
      now,
    ),
    result(
      'GATE_DEPENDENCY_UNRESOLVED',
      unresolved.length === 0,
      { unresolved: unresolved.map((d) => `${d.kind}:${d.key}`) },
      now,
    ),
    result(
      'GATE_UNRESOLVED_MATERIAL_CLAUSES',
      input.unresolvedMaterialClauseIds.length === 0,
      { clauseIds: [...input.unresolvedMaterialClauseIds] },
      now,
    ),
    result('GATE_EFFECTIVITY_INVALID', effectivityOk, {}, now),
  ];
}

export const failedGates = (gates: readonly GateResult[]): GateResult[] =>
  gates.filter((g) => g.status === 'FAIL');
