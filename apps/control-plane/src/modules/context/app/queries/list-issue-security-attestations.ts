import {
  IssueSecurityAttestations,
  ListIssueSecurityAttestationsParams,
} from '@procedureos/contracts';
import type { RegisterAttestationStatus } from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { listRegisterAttestations } from '../../infra/attestation-repository.js';
import type { AttestedRegister } from '../../ports/issue-security.port.js';

/**
 * `listIssueSecurityAttestations` (T05-016 thin): every bound register with its attestation, or
 * `NOT_VERIFIED` when no admin has attested it (its coverage then stays `UNKNOWN`). Requires
 * `integrations.manage`; users only.
 */
export function listIssueSecurityAttestationsQuery(deps: {
  readonly registers: readonly AttestedRegister[];
}) {
  return defineQuery({
    name: 'listIssueSecurityAttestations',
    params: ListIssueSecurityAttestationsParams,
    kind: 'GET',
    result: IssueSecurityAttestations,
    permission: 'integrations.manage',
    allowedPrincipals: ['USER'],
    async handler({ trusted, tx }) {
      const stored = new Map(
        (await listRegisterAttestations(tx, trusted.tenantId)).map((a) => [a.registerKey, a]),
      );
      const keys = [...new Set(deps.registers.map((r) => r.registerKey))].sort();
      const registers: RegisterAttestationStatus[] = keys.map(
        (registerKey) => stored.get(registerKey) ?? { registerKey, status: 'NOT_VERIFIED' },
      );
      return { registers };
    },
  });
}
