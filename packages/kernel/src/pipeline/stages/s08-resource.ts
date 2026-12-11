import { ResourceRef } from '@procedureos/contracts';
import type { TrustedContext, Tx } from '@procedureos/contracts';
import { KernelInvariantError } from '../../errors/invariant.js';
import type { AnyCommandDefinition } from '../registry.js';
import type { ResolvedResource } from '../define-command.js';
import { StageRejection } from '../rejection.js';

/** The target of commands without a `resource` hook: the caller's tenant. */
export function tenantResource(ctx: TrustedContext): ResolvedResource {
  return { ref: { kind: 'TENANT', id: ctx.tenantId } };
}

/**
 * S8 (S02-DR-018): resolves the command's target through its `resource` hook, read-only within
 * the transaction. A missing target → `NOT_FOUND`, the same response a concealed S9 denial gives.
 */
export async function resolveResource(
  definition: Pick<AnyCommandDefinition, 'name' | 'resource'>,
  tx: Tx,
  payload: Record<string, unknown>,
  ctx: TrustedContext,
): Promise<ResolvedResource> {
  if (definition.resource === undefined) return tenantResource(ctx);
  const resolved = await definition.resource(tx, payload, ctx);
  if (resolved === null) {
    throw new StageRejection('S8', 'NOT_FOUND', { reason: 'RESOURCE_NOT_FOUND' });
  }
  if (!ResourceRef.safeParse(resolved.ref).success) {
    throw new KernelInvariantError(
      'pipeline.invalid_resource_ref',
      `${definition.name} resolved an invalid resource ref`,
    );
  }
  return resolved;
}
