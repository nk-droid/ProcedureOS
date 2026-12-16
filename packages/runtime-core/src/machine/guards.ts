import { firstRuntimeRejection } from '@procedureos/contracts';
import type { ErrorCode } from '@procedureos/contracts';

/** A guard fact the shell did not supply. The core fails closed (S10 design §5.5.1). */
export const GUARD_FACT_MISSING = 'CUSTOM:GUARD_FACT_MISSING';

export type GuardFailure = { readonly code: ErrorCode; readonly detail?: string };
export type GuardOutcome = { readonly ok: true } | ({ readonly ok: false } & GuardFailure);

/** `cond` must be `true`; `undefined` means the fact is missing and fails closed. */
export function need(
  cond: boolean | undefined,
  code: ErrorCode,
  detail?: string,
): GuardFailure | null {
  if (cond === undefined) return { code: 'INTERNAL_ERROR', detail: GUARD_FACT_MISSING };
  if (cond) return null;
  return detail === undefined ? { code } : { code, detail };
}

/** Passes when every check passes; otherwise reports the highest-precedence failure (S10-DR-064). */
export function all(...checks: readonly (GuardFailure | null)[]): GuardOutcome {
  const failures = checks.filter((c): c is GuardFailure => c !== null);
  if (failures.length === 0) return { ok: true };
  const code = firstRuntimeRejection(failures.map((f) => f.code));
  const chosen = failures.find((f) => f.code === code) ?? failures[0];
  return chosen === undefined ? { ok: true } : { ok: false, ...chosen };
}

export const PASS: GuardOutcome = { ok: true };
