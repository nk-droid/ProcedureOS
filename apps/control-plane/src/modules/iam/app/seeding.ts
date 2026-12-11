import { ROLE_TEMPLATE_VERSION } from '@procedureos/contracts';
import type { Tx } from '@procedureos/contracts';
import { DEFAULT_SOD_POLICIES, TEMPLATE_ROLE_SEEDS } from '../domain/seed-defaults.js';
import {
  existingRoleKeys,
  existingTenantSodRules,
  insertTemplateRoles,
  insertTenantSodPolicies,
  lockTenantPolicy,
} from '../infra/policy-repository.js';
import { bumpPolicyVersion } from './policy-versioning.js';
import type { PolicyChange, PolicyVersionRef, PolicyVersioningDeps } from './policy-versioning.js';

/**
 * Seeds a tenant's authorization at provisioning (S03 design §5.1, S03-DR-032): the 11 template
 * roles, the tenant-wide SoD defaults and policy version 1. Idempotent: rows that exist are kept,
 * and an unchanged policy writes no new version. Runs under the tenant row lock, so concurrent
 * provisioning of one tenant seeds once.
 */
export async function seedTenantAuthorization(
  tx: Tx,
  deps: PolicyVersioningDeps,
  change: Omit<PolicyChange, 'cause'>,
): Promise<PolicyVersionRef> {
  const { tenantId, now } = change;
  await lockTenantPolicy(tx, tenantId);

  const roleKeys = await existingRoleKeys(tx, tenantId);
  await insertTemplateRoles(
    tx,
    TEMPLATE_ROLE_SEEDS.filter((seed) => !roleKeys.has(seed.key)).map((seed) => ({
      id: deps.ids.next('rol'),
      tenantId,
      seed,
      templateVersion: ROLE_TEMPLATE_VERSION,
      createdBy: change.createdBy,
      now,
    })),
  );

  const sodRules = await existingTenantSodRules(tx, tenantId);
  await insertTenantSodPolicies(
    tx,
    DEFAULT_SOD_POLICIES.filter((seed) => !sodRules.has(seed.ruleKey)).map((seed) => ({
      id: deps.ids.next('sod'),
      tenantId,
      seed,
      now,
    })),
  );

  return bumpPolicyVersion(tx, deps, { ...change, cause: 'TENANT_PROVISIONED' });
}
