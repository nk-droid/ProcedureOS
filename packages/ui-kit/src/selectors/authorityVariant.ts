import type { DecisionAuthorityMode, ExternalApplicationStatus } from '@procedureos/contracts';
import type { AuthorityVariant } from '../tokens/statusTones.js';
import type { ExternalApplicationView } from '../views/qualification.js';

const EXTERNAL_VARIANTS: Readonly<Record<ExternalApplicationStatus, AuthorityVariant>> = {
  NOT_APPLICABLE: 'NOT_APPLICABLE',
  PENDING: 'EXTERNAL_PENDING',
  ACKNOWLEDGED: 'EXTERNAL_CONFIRMED',
  FAILED: 'EXTERNAL_FAILED',
  UNKNOWN: 'EXTERNAL_UNKNOWN',
};

/**
 * Exactly one authority copy variant (S17-DR-045). An external authority without a loaded or
 * recognized application status is "unknown", never "confirmed" or "internal only".
 */
export function selectAuthorityVariant(
  authority: DecisionAuthorityMode,
  external: ExternalApplicationView | undefined,
): AuthorityVariant {
  if (authority === 'INTERNAL_RECORD') return 'INTERNAL_ONLY';
  if (external === undefined) return 'EXTERNAL_UNKNOWN';
  const table: Readonly<Record<string, AuthorityVariant>> = EXTERNAL_VARIANTS;
  return (
    (Object.hasOwn(table, external.status) ? table[external.status] : undefined) ??
    'EXTERNAL_UNKNOWN'
  );
}
