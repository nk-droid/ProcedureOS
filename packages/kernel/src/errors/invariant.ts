/**
 * A kernel invariant was violated: a code defect, never a user error (S02 design §4.5). Mapped to
 * `INTERNAL_ERROR` and counted in `pos_kernel_invariant_violations_total{invariant}`.
 */
export class KernelInvariantError extends Error {
  /** Stable metric label, e.g. `tx.bind_tenant_twice`. */
  readonly invariant: string;

  constructor(invariant: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'KernelInvariantError';
    this.invariant = invariant;
  }
}
