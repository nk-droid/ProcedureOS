/** Runtime values and results of the expression evaluator (design §4.4.6). */

export type TypedValue =
  | { readonly t: 'null' }
  | { readonly t: 'boolean'; readonly v: boolean }
  | { readonly t: 'string'; readonly v: string }
  | { readonly t: 'enum'; readonly v: string }
  /** A safe integer. */
  | { readonly t: 'integer'; readonly v: number }
  /** Canonical decimal text. */
  | { readonly t: 'decimal'; readonly v: string }
  /** Canonical UTC instant, `YYYY-MM-DDTHH:MM:SS.sssZ`. */
  | { readonly t: 'datetime'; readonly v: string }
  /** Canonical `PnDTnHnMnS`. */
  | { readonly t: 'duration'; readonly v: string }
  | { readonly t: 'array'; readonly v: readonly TypedValue[] }
  /** A null-prototype record. */
  | { readonly t: 'object'; readonly v: Readonly<Record<string, TypedValue>> };

export type EvalErrorCode =
  | 'STEP_LIMIT'
  | 'COLLECTION_LIMIT'
  | 'STRING_LIMIT'
  | 'REGEX_LIMIT'
  | 'DIVISION_BY_ZERO'
  | 'INTEGER_OVERFLOW'
  | 'PARSE'
  | 'TYPE_RUNTIME';

export type Tri = 'TRUE' | 'FALSE' | 'UNKNOWN';

export type EvalResult =
  | {
      readonly ok: true;
      readonly value: TypedValue;
      /** Truth of a logical expression; `null` for non-logical values. */
      readonly tri: Tri | null;
      readonly steps: number;
      /** Errors absorbed as UNKNOWN inside boolean operands, in first-occurrence order. */
      readonly errors: readonly EvalErrorCode[];
    }
  | {
      readonly ok: false;
      /** `at` is the canonical print of the failing sub-expression. */
      readonly error: { readonly code: EvalErrorCode; readonly at: string };
      readonly steps: number;
    };

/** Runtime limits (S06-DR-028), mirrored in the IR evaluator profile. */
export const EVAL_LIMITS = { steps: 10_000, collectionItems: 1_000, stringChars: 4_096 } as const;

export const NULL_VALUE: TypedValue = { t: 'null' };
export const TRUE_VALUE: TypedValue = { t: 'boolean', v: true };
export const FALSE_VALUE: TypedValue = { t: 'boolean', v: false };

/** The only match predicate for guards: TRUE, never UNKNOWN or an error (S06-DR-029). */
export function guardMatches(result: EvalResult): boolean {
  return result.ok && result.tri === 'TRUE';
}
