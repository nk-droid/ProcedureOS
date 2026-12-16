import type { DomainValue } from '@procedureos/contracts';
import type { Predicate, PredicatePrimitive } from '@procedureos/extension-sdk';

/**
 * Three-valued record filters (S05 design §5.4, Kleene logic). A null or missing domain value —
 * unmapped, or absent from the record — makes a comparison UNKNOWN, never FALSE (CDR-005).
 */
export type Tri = 'TRUE' | 'FALSE' | 'UNKNOWN';

const not = (t: Tri): Tri => (t === 'TRUE' ? 'FALSE' : t === 'FALSE' ? 'TRUE' : 'UNKNOWN');
const of = (b: boolean): Tri => (b ? 'TRUE' : 'FALSE');

export function evaluatePredicate(
  predicate: Predicate,
  fields: Readonly<Record<string, DomainValue>>,
): Tri {
  if ('all' in predicate) {
    const results = predicate.all.map((p) => evaluatePredicate(p, fields));
    if (results.includes('FALSE')) return 'FALSE';
    return results.every((r) => r === 'TRUE') ? 'TRUE' : 'UNKNOWN';
  }
  if ('any' in predicate) {
    const results = predicate.any.map((p) => evaluatePredicate(p, fields));
    if (results.includes('TRUE')) return 'TRUE';
    return results.every((r) => r === 'FALSE') ? 'FALSE' : 'UNKNOWN';
  }
  if ('not' in predicate) return not(evaluatePredicate(predicate.not, fields));
  const value = Object.hasOwn(fields, predicate.field) ? fields[predicate.field] : undefined;
  if (value === undefined) return 'UNKNOWN';
  if (predicate.op === 'IS_NULL') return of(value === null);
  if (value === null) return 'UNKNOWN';
  const operand = predicate.value;
  switch (predicate.op) {
    case 'IS_TRUE':
      return of(value === true);
    case 'EQ':
    case 'NEQ': {
      if (operand === null || operand === undefined || Array.isArray(operand)) return 'UNKNOWN';
      const eq = of(value === operand);
      return predicate.op === 'EQ' ? eq : not(eq);
    }
    case 'IN':
    case 'NOT_IN': {
      const list: readonly PredicatePrimitive[] = Array.isArray(operand) ? operand : [];
      const member = of(list.includes(value));
      return predicate.op === 'IN' ? member : not(member);
    }
  }
}
