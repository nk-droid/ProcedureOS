import type { RuntimeTypedValue } from '@procedureos/contracts';
import { evaluate, toTypedValue } from '@procedureos/pdl';
import type { RuntimeEvaluator } from './types/env.js';
import type { RuntimeIr } from './types/ir-view.js';

/** The S06 reference evaluator (IF-20), for shells that do not inject their own. */
export const PDL_EVALUATOR: RuntimeEvaluator = { evaluate };

export type TypedRunInputs =
  | { readonly ok: true; readonly values: Readonly<Record<string, RuntimeTypedValue>> }
  | {
      readonly ok: false;
      readonly errors: readonly { readonly name: string; readonly code: string }[];
    };

/**
 * Types `startExecution` inputs against the pinned IR (S10-DR-001): every name is declared, every
 * required input is present and non-null, every value converts to its declared type.
 */
export function typeRunInputs(
  ir: RuntimeIr,
  raw: Readonly<Record<string, unknown>>,
): TypedRunInputs {
  const errors: { name: string; code: string }[] = [];
  const values: Record<string, RuntimeTypedValue> = {};
  for (const name of Object.keys(raw)) {
    if (!ir.inputs.some((d) => d.name === name)) errors.push({ name, code: 'UNDECLARED' });
  }
  for (const decl of ir.inputs) {
    const json = raw[decl.name];
    if (json === undefined || json === null) {
      if (decl.required) errors.push({ name: decl.name, code: 'REQUIRED' });
      continue;
    }
    const typed = toTypedValue(decl.type, json);
    if ('error' in typed) errors.push({ name: decl.name, code: 'TYPE_MISMATCH' });
    else values[decl.name] = typed;
  }
  return errors.length === 0 ? { ok: true, values } : { ok: false, errors };
}
