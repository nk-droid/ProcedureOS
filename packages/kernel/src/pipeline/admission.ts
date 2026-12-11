import type {
  AuthorizationService,
  AuthzDecision,
  Instant,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { AggregateLockRegistry } from '../db/aggregate-locks.js';
import type { StoredResponse } from '../idempotency/store.js';
import type { ResolvedResource } from './define-command.js';
import type { Preflight } from './preflight.js';
import { StageRejection } from './rejection.js';
import type { PipelineStage } from './rejection.js';
import { resolveResource } from './stages/s08-resource.js';
import { authorizeCommand } from './stages/s09-authorize.js';
import { claimCommand } from './stages/s10-idempotency.js';
import { lockExpected } from './stages/s11-occ.js';
import type { LockedRevisions } from './stages/s11-occ.js';

export type AdmissionInput = {
  readonly preflight: Pick<Preflight, 'definition' | 'envelope' | 'payload' | 'requestHash'>;
  readonly ctx: TrustedContext;
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  readonly locks: Pick<AggregateLockRegistry, 'has' | 'lock'>;
  /** The command's single clock reading (S02-DR-113). */
  readonly now: Instant;
  readonly authorizeTimeoutMs?: number;
};

export type Admission =
  /** A committed success with this request; roll back and return it (S02-DR-042). */
  | { readonly kind: 'REPLAY'; readonly response: StoredResponse }
  | {
      readonly kind: 'ADMITTED';
      readonly resource: ResolvedResource;
      /** `null` for `AUTHENTICATED_ONLY` commands. */
      readonly decision: AuthzDecision | null;
      readonly revisions: LockedRevisions;
    };

/**
 * How far an admission got: the stage running and the S8 resource once resolved. The command bus
 * reads it to attribute failures that are not {@link StageRejection}s, e.g. database errors.
 */
export type AdmissionProgress = {
  stage: PipelineStage;
  resource: ResolvedResource | undefined;
};

/**
 * Stages S8–S11 inside the S7 transaction (S02-DR-012): resource, authorization, idempotency
 * claim, then locks. Authorization precedes the claim, so a replay is re-authorized and a denied
 * caller learns nothing about stored responses (S02-DR-046). Throws {@link StageRejection} with
 * the parsed request attached.
 */
export async function admitCommand(
  tx: Tx,
  input: AdmissionInput,
  progress: AdmissionProgress = { stage: 'S8', resource: undefined },
): Promise<Admission> {
  const { definition, envelope, payload, requestHash } = input.preflight;
  try {
    progress.stage = 'S8';
    const resource = await resolveResource(definition, tx, payload, input.ctx);
    progress.resource = resource;
    progress.stage = 'S9';
    const decision = await authorizeCommand({
      definition,
      ctx: input.ctx,
      resource,
      authz: input.authz,
      tx,
      ...(input.authorizeTimeoutMs === undefined ? {} : { timeoutMs: input.authorizeTimeoutMs }),
    });
    progress.stage = 'S10';
    const replay = await claimCommand(tx, input.ctx, {
      definition,
      envelope,
      requestHash,
      now: input.now,
    });
    if (replay !== null) return { kind: 'REPLAY', response: replay };
    progress.stage = 'S11';
    const revisions = await lockExpected(tx, envelope.expected ?? [], input.locks);
    return { kind: 'ADMITTED', resource, decision, revisions };
  } catch (error) {
    if (!(error instanceof StageRejection)) throw error;
    throw error.withRequest({
      command: envelope.command,
      commandId: envelope.commandId,
      requestHash,
      expected: envelope.expected ?? [],
    });
  }
}
