import type { Principal } from '@procedureos/contracts';

/**
 * Stable principal reference stored in `app.principal` and audit `principal_ref` (S02 design
 * §3.4): the Atlassian accountId for users and agents, `APP:<reason>`, `SYSTEM_JOB:<jobKey>`.
 */
export function principalRef(principal: Principal): string {
  switch (principal.type) {
    case 'USER':
    case 'AGENT_ON_BEHALF_OF_USER':
      return principal.accountId;
    case 'APP':
      return `APP:${principal.reason}`;
    case 'SYSTEM_JOB':
      return `SYSTEM_JOB:${principal.jobKey}`;
  }
}
