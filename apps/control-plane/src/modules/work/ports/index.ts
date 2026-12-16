import type {
  AuthorizationService,
  Clock,
  IdGenerator,
  Instant,
  OutboxWriter,
  ResolvedPrincipals,
  TenantId,
  Tx,
} from '@procedureos/contracts';
import type { HumanStepView } from '@procedureos/contracts';
import type { HumanIrContext } from '../domain/ir-types.js';

/**
 * Ports S11 defines for what it consumes. They are DB-only: the gateway runs inside S10's
 * transaction, so no implementation may make a network call (the contract suite checks it).
 */

/** The slice of the step's pinned IR that S11 adapts (T11-003). Fails when the IR is unavailable. */
export type IrContextSource = {
  load(tx: Tx, step: HumanStepView): Promise<HumanIrContext>;
};

/** Resolves a role mapping from the cached directory (S03 `resolveRoleMapping`, no group expansion). */
export type RoleMappingLookup = {
  resolve(tx: Tx, tenantId: TenantId, mappingKey: string, at: Instant): Promise<ResolvedPrincipals>;
};

export type WorkGatewayDeps = {
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly outbox: OutboxWriter;
  readonly iam: Pick<AuthorizationService, 'authorize'>;
  readonly ir: IrContextSource;
  readonly roles: RoleMappingLookup;
};
