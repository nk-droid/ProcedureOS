import type { IdPrefix, Instant, PrefixedId, RuntimeTypedValue } from '@procedureos/contracts';
import type { ExprNode, ExprType } from '@procedureos/pdl';

/*
 * The injected environment (S10 design §2.2, S00 §6 rule 2). The core never reads a clock,
 * randomness or the process environment: the shell passes `now`, an ID source and the S06
 * evaluator (IF-20) for every reduction.
 */

/** Deterministic ID source: IDs depend only on its seed and the order of `next` calls. */
export type IdSource = {
  next<P extends IdPrefix>(prefix: P): PrefixedId<P>;
};

/** An IR expression as the evaluator receives it; the S06 `IRExpr` satisfies it. */
export type RuntimeExpr = {
  readonly src: string;
  readonly refs: readonly string[];
  readonly ast: ExprNode;
  readonly type?: ExprType;
};

export type RuntimeEvalErrorCode =
  | 'STEP_LIMIT'
  | 'COLLECTION_LIMIT'
  | 'STRING_LIMIT'
  | 'REGEX_LIMIT'
  | 'DIVISION_BY_ZERO'
  | 'INTEGER_OVERFLOW'
  | 'PARSE'
  | 'TYPE_RUNTIME';

/** The S06 `EvalResult` shape (S06 design §4.4.6). */
export type RuntimeEvalResult =
  | {
      readonly ok: true;
      readonly value: RuntimeTypedValue;
      readonly tri: 'TRUE' | 'FALSE' | 'UNKNOWN' | null;
      readonly steps: number;
      readonly errors: readonly RuntimeEvalErrorCode[];
    }
  | {
      readonly ok: false;
      readonly error: { readonly code: RuntimeEvalErrorCode; readonly at: string };
      readonly steps: number;
    };

/**
 * The S06 three-valued evaluator (IF-20). Method syntax keeps the parameter bivariant, so S06's
 * `evaluate(expr: IRExpr, …)` can be passed in directly.
 */
export type RuntimeEvaluator = {
  evaluate(
    expr: RuntimeExpr,
    bindings: ReadonlyMap<string, RuntimeTypedValue>,
    env: { readonly evaluationTime: Instant },
  ): RuntimeEvalResult;
};

/** Auto-transitions one reduction may apply before it hands over to `runtime.advance` (S10-DR-082). */
export const DEFAULT_MAX_AUTO_TRANSITIONS = 200;

export type RuntimeEnv = {
  /** Trusted time of this unit of work; the only time the core uses. */
  readonly now: Instant;
  readonly ids: IdSource;
  readonly evaluator: RuntimeEvaluator;
  /** 1–200; overflow sets `needsAdvance` (S10-DR-082). */
  readonly maxAutoTransitions: number;
};
