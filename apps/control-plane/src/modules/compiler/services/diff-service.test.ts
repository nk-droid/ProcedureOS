import { EMPTY_ENVIRONMENT, compile } from '@procedureos/compiler';
import { DomainRejection } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import { diffStoredIRs } from './diff-service.js';

/** T06-039: `CompilerService.diff` (IF-22) at the service boundary. */
const DOCUMENT = {
  schemaVersion: '1.1',
  key: 'supplier.qualification',
  releaseVersion: '1.0.0',
  name: 'Supplier qualification',
  description: 'Qualifies a supplier.',
  domain: 'manufacturing',
  steps: [
    { id: 'start', type: 'start', name: 'Start' },
    { id: 'done', type: 'end', name: 'Done', outcome: 'success' },
  ],
  transitions: [{ id: 't01', from: 'start', to: 'done' }],
  completion: {
    requireAllApplicableExecutionGateObligations: true,
    exceptionGrantsQualification: false,
  },
};

function stored(document: Record<string, unknown>) {
  const output = compile({ text: JSON.stringify(document) }, EMPTY_ENVIRONMENT, {
    purpose: 'PUBLICATION',
    features: [],
    strictness: 'PUBLICATION',
  });
  if (output.ir === null) throw new Error('the fixture does not compile');
  return { irHash: output.ir.hashes.irHash, ir: structuredClone(output.ir) as unknown };
}

const reasonOf = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainRejection) return `${error.code}:${String(error.reason)}`;
    throw error;
  }
  return undefined;
};

describe('diffStoredIRs', () => {
  it('diffs two stored IRs and refuses what it cannot compare', () => {
    const v10 = stored(DOCUMENT);
    const v11 = stored({
      ...DOCUMENT,
      releaseVersion: '1.1.0',
      inputs: { supplierId: { type: 'string', required: true } },
    });
    expect(diffStoredIRs(v10, v10).changes).toEqual([]);
    expect(diffStoredIRs(v10, v11)).toMatchObject({ identical: false, material: true });
    const problems = [
      reasonOf(() => diffStoredIRs(v10, { ...v11, irHash: v10.irHash })),
      reasonOf(() => diffStoredIRs(v10, { irHash: v10.irHash, ir: {} })),
      reasonOf(() => diffStoredIRs(v10, stored({ ...DOCUMENT, key: 'other.procedure' }))),
    ];
    expect(problems).toEqual([
      'VALIDATION_FAILED:IR_HASH_MISMATCH',
      'VALIDATION_FAILED:IR_INVALID',
      'VALIDATION_FAILED:KEY_MISMATCH',
    ]);
  });
});
