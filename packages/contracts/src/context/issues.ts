import type { z } from 'zod';
import type { ContextValidationDetailCode } from './enums.js';

/**
 * Validation findings of the context registry (design §4.3). `code` is the detail code carried
 * under `VALIDATION_FAILED` (as `CUSTOM:<code>` field errors or `details.code`); `null` marks a
 * structural problem without a specific detail code. Messages never echo submitted values.
 */
export type ContextIssue = {
  /** Dot/bracket path from the validated value's root, e.g. `sources.required[0].adapterRef`. */
  readonly path: string;
  readonly code: ContextValidationDetailCode | null;
  readonly message: string;
};

/** Zod issue `params` key that carries a detail code. */
const DETAIL = 'detailCode';

/** The part of a Zod refinement context that `addDetailIssue` uses. */
export type ContextRefinementContext = {
  addIssue(issue: {
    code: 'custom';
    message: string;
    path: PropertyKey[];
    params: Record<string, unknown>;
  }): void;
};

/** Reports a detail-coded issue from a Zod refinement. */
export function addDetailIssue(
  ctx: ContextRefinementContext,
  path: PropertyKey[],
  code: ContextValidationDetailCode | null,
  message: string,
): void {
  ctx.addIssue({ code: 'custom', message, path, params: code === null ? {} : { [DETAIL]: code } });
}

/** Refinement options that tag a failed check with a detail code. */
export function detailCheck(code: ContextValidationDetailCode, message: string) {
  return { error: message, params: { [DETAIL]: code } };
}

export function formatIssuePath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const segment of path) {
    if (typeof segment === 'number') out += `[${String(segment)}]`;
    else out += out === '' ? String(segment) : `.${String(segment)}`;
  }
  return out;
}

/** Context issues for a failed parse; `prefix` is prepended to every path. */
export function contextIssuesOf(
  error: z.ZodError,
  prefix: readonly PropertyKey[] = [],
): ContextIssue[] {
  return error.issues.map((issue) => {
    const params = (issue as { params?: Record<string, unknown> }).params;
    const code = params?.[DETAIL];
    return {
      path: formatIssuePath([...prefix, ...issue.path]),
      code: typeof code === 'string' ? (code as ContextValidationDetailCode) : null,
      message: issue.message,
    };
  });
}

/** Thrown where a caller needs a value that failed validation. */
export class ContextValidationError extends Error {
  readonly issues: readonly ContextIssue[];

  constructor(what: string, issues: readonly ContextIssue[]) {
    const codes = [...new Set(issues.map((i) => i.code ?? 'INVALID'))].join(', ');
    super(`${what} is invalid: ${codes}`);
    this.name = 'ContextValidationError';
    this.issues = issues;
  }
}
