import { z } from 'zod';
import { defineEvent } from '../events.js';
import { zId } from '../validation/index.js';
import { POLICY_CHANGE_CAUSES } from './policy.js';

/**
 * A tenant's authorization policy has a new version (S03 design §4.7, §5.5). Consumers drop
 * cached capabilities and decisions for the tenant.
 */
export const AuthorizationPolicyChanged = defineEvent({
  type: 'AuthorizationPolicyChanged',
  schemaVersion: 1,
  producer: 'S03',
  data: z.strictObject({
    policyVersionId: zId('apv'),
    versionNo: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    cause: z.enum(POLICY_CHANGE_CAUSES),
  }),
});

export const IAM_EVENTS = [AuthorizationPolicyChanged] as const;
