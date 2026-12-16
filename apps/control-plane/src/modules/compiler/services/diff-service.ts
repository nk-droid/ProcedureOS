import { ProcedureIRSchema, semanticDiff, type SemanticDiff } from '@procedureos/compiler';
import { DomainRejection, fieldError } from '@procedureos/kernel';

/**
 * IF-22 at the service boundary (design §4.11.2; T06-039): the stored IRs are checked against the
 * IR schema and the hashes the caller holds before the pure diff runs. Anything that cannot be
 * compared is `VALIDATION_FAILED`.
 */
export function diffStoredIRs(
  left: { readonly irHash: string; readonly ir: unknown },
  right: { readonly irHash: string; readonly ir: unknown },
): SemanticDiff {
  const sides = [
    ['left', left],
    ['right', right],
  ] as const;
  const irs = sides.map(([side, value]) => {
    const parsed = ProcedureIRSchema.safeParse(value.ir);
    if (!parsed.success || parsed.data.hashes.irHash !== value.irHash) {
      throw new DomainRejection('VALIDATION_FAILED', {
        fieldErrors: [
          fieldError(
            [side, 'ir'],
            parsed.success ? 'CUSTOM:IR_HASH_MISMATCH' : 'CUSTOM:IR_INVALID',
          ),
        ],
        reason: parsed.success ? 'IR_HASH_MISMATCH' : 'IR_INVALID',
      });
    }
    return parsed.data;
  });
  const [from, to] = irs;
  if (from === undefined || to === undefined) throw new Error('two IRs expected');
  const result = semanticDiff(from, to);
  if (!result.ok) {
    throw new DomainRejection('VALIDATION_FAILED', {
      fieldErrors: [fieldError(['right', 'ir'], `CUSTOM:${result.reason}`)],
      reason: result.reason,
    });
  }
  return result.diff;
}
