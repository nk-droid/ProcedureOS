import type { ContextSnapshot } from '@procedureos/contracts';

export type ContextBlockingCode =
  'CONTEXT_INCOMPLETE' | 'CONTEXT_STALE' | 'CONTEXT_CONFLICT' | 'SCOPE_AMBIGUOUS';

export type ContextBlockingError = {
  readonly code: ContextBlockingCode;
  readonly remediationKey: string;
};

const REMEDIATION: Readonly<Record<ContextBlockingCode, string>> = {
  SCOPE_AMBIGUOUS: 'pos.context.remediation.resolveScope',
  CONTEXT_CONFLICT: 'pos.context.remediation.reviewConflict',
  CONTEXT_INCOMPLETE: 'pos.context.remediation.reviewIncomplete',
  CONTEXT_STALE: 'pos.context.remediation.refresh',
};

const block = (code: ContextBlockingCode): ContextBlockingError => ({
  code,
  remediationKey: REMEDIATION[code],
});

/**
 * The error a controlled action raises for a snapshot that is not `known` (S05-DR-146, design
 * §4.3), or `null`. An ambiguous or conflicting scope is `SCOPE_AMBIGUOUS` (S13's code); otherwise
 * the snapshot state maps in fold precedence: conflict, unknown, stale. The caller applies the
 * contract's `onIncomplete`/`onConflict`/`onStale` policy; S05 never routes.
 */
export function contextBlockingError(snapshot: ContextSnapshot): ContextBlockingError | null {
  const ambiguous = snapshot.scope.resolution.dimensions.some(
    (d) => d.state === 'AMBIGUOUS' || d.state === 'CONFLICT',
  );
  if (ambiguous) return block('SCOPE_AMBIGUOUS');
  switch (snapshot.state) {
    case 'conflict':
      return block('CONTEXT_CONFLICT');
    case 'unknown':
      return block('CONTEXT_INCOMPLETE');
    case 'stale':
      return block('CONTEXT_STALE');
    case 'known':
      return null;
  }
}
