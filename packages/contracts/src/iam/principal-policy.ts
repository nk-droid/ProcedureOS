import { z } from 'zod';

/**
 * Principal policy vocabulary (S00 §7.4, ratified list in S00 §19.3). Owned by S03; S03 adds
 * `AtlassianOperationClass`, `PRINCIPAL_POLICY` and `CONTINUATIONS` here with IF-09.
 */

/** Why an `APP` principal is acting. S02's former `SCHEDULED_TRIGGER` is `SCHEDULED_RECONCILIATION`. */
export const AppPrincipalReason = z.enum([
  'LIFECYCLE',
  'PRODUCT_TRIGGER',
  'SCHEDULED_RECONCILIATION',
  'BACKGROUND_CONTEXT_REFRESH',
  'CONFIGURED_AUTOMATION',
  'SOURCE_CHANGE_PROCESSING',
]);
export type AppPrincipalReason = z.infer<typeof AppPrincipalReason>;
