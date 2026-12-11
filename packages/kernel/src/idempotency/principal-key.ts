import type { Principal } from '@procedureos/contracts';
import { KernelInvariantError } from '../errors/invariant.js';

/** Longest `principal_key` the table accepts (S02 design §3.1). */
export const MAX_PRINCIPAL_KEY_LENGTH = 200;

/**
 * The principal part of the idempotency scope (S02-DR-040): `USER:<accountId>`,
 * `AGENT:<ROVO|MCP>:<accountId>`, `APP:<reason>` or `SYSTEM_JOB:<jobKey>`. An agent acting for a
 * user gets its own scope, so a key the user sent directly never replays for the agent (E-03).
 */
export function principalKey(principal: Principal): string {
  const key = unboundedPrincipalKey(principal);
  if (key.length > MAX_PRINCIPAL_KEY_LENGTH) {
    throw new KernelInvariantError(
      'idempotency.principal_key_too_long',
      `principal key exceeds ${String(MAX_PRINCIPAL_KEY_LENGTH)} characters`,
    );
  }
  return key;
}

/** {@link principalKey} of any length: what telemetry pseudonyms hash, which must never throw. */
export function unboundedPrincipalKey(principal: Principal): string {
  switch (principal.type) {
    case 'USER':
      return `USER:${principal.accountId}`;
    case 'AGENT_ON_BEHALF_OF_USER':
      return `AGENT:${principal.agent}:${principal.accountId}`;
    case 'APP':
      return `APP:${principal.reason}`;
    case 'SYSTEM_JOB':
      return `SYSTEM_JOB:${principal.jobKey}`;
  }
}
