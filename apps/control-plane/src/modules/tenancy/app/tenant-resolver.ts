import type {
  Clock,
  Environment,
  IdGenerator,
  OutboxWriter,
  TenantId,
  TenantResolutionRequest,
  TenantResolver,
  TenantResolverKey,
} from '@procedureos/contracts';
import type { Database } from '@procedureos/kernel';
import { productOfModuleType, resolutionOutcome, siteContextAri } from '../domain/installation.js';
import {
  provisionInstallation,
  resolveInstallation,
  touchLastSeen,
} from '../infra/tenancy-repository.js';
import { announceInstallation, completeProvisioning } from './provisioning.js';

/** How a resolution ended, for `pos_tenant_resolution_duration_seconds{outcome}`. */
export type ResolutionOutcome = 'BOUND' | 'PROVISIONED' | 'REFUSED' | 'NOT_ACCEPTED';

export type ResolutionEvent = {
  readonly outcome: ResolutionOutcome;
  readonly durationMs: number;
  /** Set when the installation maps to a tenant, bound or not. */
  readonly tenantId?: TenantId;
};

export type TenancyTenantResolverOptions = {
  readonly db: Pick<Database, 'withProvisioningTx'>;
  readonly ids: IdGenerator;
  readonly outbox: OutboxWriter;
  readonly clock: Clock;
  /** The deployment's Forge app ARI and environment type (S03-DR-004). */
  readonly appId: string;
  readonly environment: Environment;
  /** Recorded on new tenants (`POS_DATA_REGION`). */
  readonly dataRegion: string;
  readonly onResolved?: (event: ResolutionEvent) => void;
};

/**
 * S03's `TenantResolver` (IF-08, S03 design §5.2). The kernel's context builder caches answers;
 * a miss looks the installation up through the resolver function and, for an unknown
 * installation, provisions the tenant and installation in the same transaction (S03-DR-005).
 * Only `ACTIVE` tenants with an active installation bind a request.
 */
export class TenancyTenantResolver implements TenantResolver {
  readonly #options: TenancyTenantResolverOptions;

  constructor(options: TenancyTenantResolverOptions) {
    this.#options = options;
  }

  async resolve(
    key: TenantResolverKey,
    request: TenantResolutionRequest,
  ): Promise<TenantId | null> {
    const started = performance.now();
    const report = (outcome: ResolutionOutcome, tenantId?: TenantId) => {
      this.#options.onResolved?.({
        outcome,
        durationMs: performance.now() - started,
        ...(tenantId === undefined ? {} : { tenantId }),
      });
    };

    // The FIT verifier enforces both already; never provision for another app or environment.
    const { context } = request;
    if (
      request.appId !== this.#options.appId ||
      context.environment !== this.#options.environment
    ) {
      report('NOT_ACCEPTED');
      return null;
    }

    const { db, ids, outbox, clock, dataRegion } = this.#options;
    const installationContext = siteContextAri(key.cloudId);
    const result = await db.withProvisioningTx(context, async (ptx) => {
      const now = clock.now();
      const product = productOfModuleType(request.moduleType);
      let installationCreated = false;
      let row = await resolveInstallation(ptx.unbound, key.installationId, installationContext);
      if (row === null) {
        const created = await provisionInstallation(ptx.unbound, {
          tenantId: ids.next('tnt'),
          cloudId: key.cloudId,
          environment: context.environment,
          dataRegion,
          siteUrl: null,
          installationRowId: ids.next('ins'),
          installationId: key.installationId,
          installationContext,
          product,
          appId: request.appId,
          environmentId: key.environmentId,
          appVersion: null,
          apiBaseUrl: null,
          provisionedVia: 'FIRST_INVOCATION',
        });
        installationCreated = created.installationCreated;
        row = { ...created, installationStatus: 'ACTIVE' as const };
      }

      const outcome = resolutionOutcome(row);
      if (outcome === 'REFUSED') return { outcome: 'REFUSED' as const, tenantId: row.tenantId };
      const tx = await ptx.bindTenant(row.tenantId);
      const installation = {
        tenantId: row.tenantId,
        installationId: row.installationId,
        cloudId: key.cloudId,
        environment: context.environment,
        product,
        provisionedVia: 'FIRST_INVOCATION' as const,
        now,
      };
      let provisioned = false;
      if (outcome === 'RESEED') {
        provisioned = await completeProvisioning(tx, { ids, outbox }, { ...installation, context });
      } else if (installationCreated) {
        // Another product's installation on a tenant that is already active.
        await announceInstallation(tx, { outbox }, installation);
        provisioned = true;
      }
      await touchLastSeen(tx, row.tenantId, row.installationId, now);
      return {
        outcome: provisioned ? ('PROVISIONED' as const) : ('BOUND' as const),
        tenantId: row.tenantId,
      };
    });

    report(result.outcome, result.tenantId);
    return result.outcome === 'REFUSED' ? null : result.tenantId;
  }
}
