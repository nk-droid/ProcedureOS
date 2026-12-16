import type { Diagnostic, NodeType, RangeResolver } from '@procedureos/pdl';
import { compilerDiagnostic } from '../diagnostics.js';
import type { NormalizedProcedure } from '../normalize/normalize.js';
import type { Resolution } from '../resolve/resolve.js';

/**
 * Evidence satisfiability (CMP-008, S06-DR-041, T06-024): a requirement must sit on a node type
 * that can collect evidence, and its contract must accept a method that can actually verify it.
 * Unresolved contracts are reported by the resolver.
 */

/** Node types where a person or an adapter can supply evidence. */
export const EVIDENCE_CAPABLE: ReadonlySet<NodeType> = new Set<NodeType>([
  'human_task',
  'approval',
  'evidence_collection',
  'service_action',
]);

/** Methods that need a declared verifier (S12). */
const VERIFIER_METHODS = new Set(['SOURCE_CONFIRMED']);

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

export function analyzeEvidence(
  model: NormalizedProcedure,
  resolution: Resolution,
  sourceMap?: RangeResolver,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const node of model.nodes) {
    (node.source.evidence ?? []).forEach((requirement, index) => {
      const pointer = `${node.pointer}/evidence/${String(index)}`;
      const report = (reason: string) =>
        diagnostics.push(
          compilerDiagnostic('EVIDENCE_UNSATISFIABLE', {
            pointer,
            ...(sourceMap === undefined ? {} : { sourceMap }),
            params: { node: node.id, contract: requirement.contract, reason },
            nodeId: node.id,
          }),
        );
      if (!EVIDENCE_CAPABLE.has(node.type)) {
        report(`a ${node.type} node cannot collect evidence`);
        return;
      }
      const contract = resolution.entry(requirement.contract)?.content;
      if (!isRecord(contract)) return;
      const methods = strings(contract['acceptableVerificationMethods']);
      const verifiers = strings(contract['verifiers']);
      const usable = methods.filter((m) => !VERIFIER_METHODS.has(m) || verifiers.length > 0);
      if (methods.length > 0 && usable.length === 0) {
        report(`${methods.join(', ')} needs a verifier and the contract declares none`);
      }
    });
  }
  return diagnostics;
}
