/**
 * Module `audit` public service interface (S00 §6). Owner: S12.
 * Other modules may import ONLY this file (R-DEP-01).
 */
import type { QueryRegistry } from '@procedureos/kernel';
import { auditQueries } from './queries/index.js';
import type { AuditQueryDeps } from './queries/index.js';

export type { AuditQueryDeps, AuditRunFacts } from './queries/index.js';
export { PAYLOAD_ALLOWLIST, summarizePayload } from './domain/payload-allowlist.js';

/** Registers `queryAuditEvents`, `getExecutionTimeline` and `getRejectedAttempts`. */
export function registerAuditQueries(registry: QueryRegistry, deps: AuditQueryDeps): QueryRegistry {
  let next = registry;
  for (const query of auditQueries(deps)) next = next.register(query);
  return next;
}
