import { TenantInstalled, evaluatedPrincipalOf } from '@procedureos/contracts';
import type {
  AtlassianProduct,
  Environment,
  IdGenerator,
  Instant,
  OutboxWriter,
  PrefixedId,
  ProvisioningSource,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { seedTenantAuthorization } from '../../iam/index.js';
import { activateTenant, ensureTenantSettings } from '../infra/tenancy-repository.js';

export type ProvisioningDeps = {
  readonly ids: IdGenerator;
  readonly outbox: OutboxWriter;
};

export type CompleteProvisioning = {
  readonly tenantId: TenantId;
  readonly installationId: PrefixedId<'ins'>;
  readonly cloudId: string;
  readonly environment: Environment;
  readonly product: AtlassianProduct;
  readonly provisionedVia: ProvisioningSource;
  /** The request that triggered provisioning: correlation and evaluated principal. */
  readonly context: Omit<TrustedContext, 'tenantId'>;
  readonly now: Instant;
};

/**
 * Finishes a `PROVISIONING` tenant in the bound transaction (S03 design §5.1–5.2): settings with
 * the environment's defaults, the template roles, SoD defaults and policy version 1, then
 * `ACTIVE` and `TenantInstalled`. Idempotent, so a retry after a failure finishes the job; returns
 * whether this call activated the tenant.
 */
export async function completeProvisioning(
  tx: Tx,
  deps: ProvisioningDeps,
  input: CompleteProvisioning,
): Promise<boolean> {
  await ensureTenantSettings(tx, input.tenantId, input.environment);
  await seedTenantAuthorization(tx, deps, {
    tenantId: input.tenantId,
    command: 'provisionTenant',
    correlationId: input.context.correlationId,
    createdBy: evaluatedPrincipalOf(input.context.principal),
    now: input.now,
  });
  if (!(await activateTenant(tx, input.tenantId, input.now))) return false;
  await announceInstallation(tx, deps, input);
  return true;
}

/** `TenantInstalled` for a new installation (S03 design §4.7): one per installation. */
export async function announceInstallation(
  tx: Tx,
  deps: Pick<ProvisioningDeps, 'outbox'>,
  input: Omit<CompleteProvisioning, 'context'>,
): Promise<void> {
  await deps.outbox.enqueue(tx, {
    eventType: TenantInstalled.type,
    schemaVersion: TenantInstalled.schemaVersion,
    aggregate: { type: 'tenant', id: input.tenantId, revision: 0 },
    data: {
      installationId: input.installationId,
      cloudId: input.cloudId,
      environment: input.environment,
      product: input.product,
      provisionedVia: input.provisionedVia,
      reinstall: false,
    },
    occurredAt: input.now,
    tenantId: input.tenantId,
  });
}

/**
 * Finishes a `PROVISIONING` sample tenant in a transaction bound to it (judge path A1): settings,
 * the template roles, SoD defaults and policy version 1, then `ACTIVE`. No installation and no
 * `TenantInstalled`: a sample tenant is reached only through its live tenant. Idempotent.
 */
export async function completeSampleProvisioning(
  tx: Tx,
  deps: ProvisioningDeps,
  input: {
    readonly tenantId: TenantId;
    readonly environment: Environment;
    readonly context: Omit<TrustedContext, 'tenantId'>;
    readonly now: Instant;
  },
): Promise<boolean> {
  await ensureTenantSettings(tx, input.tenantId, input.environment);
  await seedTenantAuthorization(tx, deps, {
    tenantId: input.tenantId,
    command: 'loadSampleWorkspace',
    correlationId: input.context.correlationId,
    createdBy: evaluatedPrincipalOf(input.context.principal),
    now: input.now,
  });
  return activateTenant(tx, input.tenantId, input.now);
}
