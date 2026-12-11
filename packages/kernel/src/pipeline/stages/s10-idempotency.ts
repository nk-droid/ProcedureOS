import type { CommandEnvelope, Instant, Sha256, TrustedContext, Tx } from '@procedureos/contracts';
import { claimIdempotency } from '../../idempotency/store.js';
import type { StoredResponse } from '../../idempotency/store.js';
import type { CommandDefinition } from '../define-command.js';
import { StageRejection } from '../rejection.js';

export type ClaimCommandInput = {
  readonly definition: Pick<CommandDefinition, 'name' | 'idempotencyRetention'>;
  readonly envelope: Pick<CommandEnvelope, 'commandId' | 'idempotencyKey'>;
  readonly requestHash: Sha256;
  readonly now: Instant;
};

/**
 * S10 (S02-DR-042): claims the idempotency key. `null` → proceed; a stored response → the caller
 * rolls back and replays it; a key used for a different request → `IDEMPOTENCY_KEY_REUSED`.
 */
export async function claimCommand(
  tx: Tx,
  ctx: TrustedContext,
  input: ClaimCommandInput,
): Promise<StoredResponse | null> {
  const outcome = await claimIdempotency(tx, ctx, {
    command: input.definition.name,
    idempotencyKey: input.envelope.idempotencyKey,
    requestHash: input.requestHash,
    commandId: input.envelope.commandId,
    retention: input.definition.idempotencyRetention,
    now: input.now,
  });
  switch (outcome.kind) {
    case 'CLAIMED':
      return null;
    case 'REPLAY':
      return outcome.response;
    case 'REUSED':
      throw new StageRejection('S10', 'IDEMPOTENCY_KEY_REUSED', { reason: 'KEY_REUSED' });
  }
}
