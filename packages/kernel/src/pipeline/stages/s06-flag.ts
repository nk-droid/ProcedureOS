import type { Remediation, TrustedContext } from '@procedureos/contracts';
import { EMPTY_FLAG_SNAPSHOT } from '../../flags/snapshot.js';
import type { FlagReader, FlagSnapshot } from '../../flags/snapshot.js';
import type { CommandDefinition } from '../define-command.js';
import { StageRejection } from '../rejection.js';

/** Who can turn a disabled feature on (S02-DR-016). */
export const FEATURE_DISABLED_REMEDIATION: Remediation = Object.freeze({
  kind: 'CONTACT_ROLE',
  messageKey: 'pos.remediation.contactRole',
  roleKey: 'tenant.admin',
});

/**
 * S6 (S02-DR-016, 110): takes the command's flag snapshot; a gating flag that is off for the
 * tenant → `PRECONDITION_FAILED` (`pos.error.featureDisabled`). Flags never switch off
 * authorization, auditing or tenant isolation: those stages do not consult flags.
 */
export async function gateFlag(
  definition: Pick<CommandDefinition, 'flag'>,
  ctx: TrustedContext,
  flags: FlagReader,
): Promise<FlagSnapshot> {
  if (definition.flag === undefined) return EMPTY_FLAG_SNAPSHOT;
  const snapshot = await flags.snapshot(ctx, [definition.flag]);
  if (!snapshot.isEnabled(definition.flag)) {
    throw new StageRejection('S6', 'PRECONDITION_FAILED', {
      messageKey: 'pos.error.featureDisabled',
      remediation: FEATURE_DISABLED_REMEDIATION,
      reason: 'FEATURE_DISABLED',
    });
  }
  return snapshot;
}
