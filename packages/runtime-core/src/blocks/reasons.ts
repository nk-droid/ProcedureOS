import type { BlockReason, BlockReasonCode, NextActionKind } from '@procedureos/contracts';

/*
 * Block reasons (T10-013, design §5.6, S10-DR-014): IDs only, never restricted titles. Each code
 * has a default next action; the caller names the responsible role when it knows it.
 */

export const DEFAULT_NEXT_ACTION: Readonly<Record<BlockReasonCode, NextActionKind>> = {
  PREREQUISITE_INCOMPLETE: 'COMPLETE_PREREQUISITE',
  CONTEXT_INCOMPLETE: 'REFRESH_CONTEXT',
  CONTEXT_STALE: 'REFRESH_CONTEXT',
  CONTEXT_CONFLICT: 'CONTACT_ROLE',
  SCOPE_AMBIGUOUS: 'RESOLVE_SCOPE',
  EVIDENCE_MISSING: 'SUBMIT_EVIDENCE',
  EVIDENCE_NOT_ACCEPTED: 'AWAIT_ASSESSMENT',
  APPROVAL_PENDING: 'AWAIT_APPROVAL',
  HOLD_ACTIVE: 'AWAIT_HOLD_RELEASE',
  NON_WAIVABLE_BLOCKER: 'CONTACT_ROLE',
  EXTERNAL_PENDING: 'AWAIT_EXTERNAL',
  INTEGRATION_FAILED: 'RETRY_ACTION',
  OBLIGATION_REQUIRES_REVIEW: 'RESOLVE_OBLIGATION_REVIEW',
  MIGRATION_PENDING: 'AWAIT_MIGRATION',
};

/** Codes a checkpoint raises and a later successful checkpoint clears (E3/E4). */
export const CONTEXT_BLOCK_CODES: readonly BlockReasonCode[] = [
  'CONTEXT_INCOMPLETE',
  'CONTEXT_STALE',
  'CONTEXT_CONFLICT',
  'SCOPE_AMBIGUOUS',
];

const camel = (code: string) =>
  code.toLowerCase().replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());

export type BlockReasonOptions = {
  readonly nextAction?: NextActionKind;
  readonly responsibleRoleKey?: string | null;
  readonly refs?: BlockReason['refs'];
  readonly resumeState?: BlockReason['resumeState'];
};

export function blockReason(code: BlockReasonCode, options: BlockReasonOptions = {}): BlockReason {
  const role = options.responsibleRoleKey ?? null;
  return {
    code,
    messageKey: `pos.runtime.block.${camel(code)}`,
    ...(role === null ? {} : { responsibleRoleKey: role }),
    nextAction: options.nextAction ?? DEFAULT_NEXT_ACTION[code],
    refs: options.refs ?? {},
    ...(options.resumeState === undefined ? {} : { resumeState: options.resumeState }),
  };
}

/** `reasons` with `added` merged in by code: one reason per code, refs unioned. */
export function mergeBlockReasons(
  reasons: readonly BlockReason[],
  added: readonly BlockReason[],
): BlockReason[] {
  const out = [...reasons];
  for (const reason of added) {
    const at = out.findIndex((r) => r.code === reason.code);
    if (at === -1) out.push(reason);
    else out[at] = reason;
  }
  return out;
}

export function withoutCodes(
  reasons: readonly BlockReason[],
  codes: readonly BlockReasonCode[],
): BlockReason[] {
  return reasons.filter((reason) => !codes.includes(reason.code));
}
