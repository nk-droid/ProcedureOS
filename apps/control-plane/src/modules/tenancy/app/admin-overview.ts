import { AdminHealthOverview, OVERVIEW_MESSAGE_KEYS } from '@procedureos/contracts';
import type {
  Instant,
  OverviewSection,
  OverviewSectionData,
  TenantId,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import type { Database } from '@procedureos/kernel';
import { installationOverview } from '../domain/installation.js';
import { readInstallationDetails } from '../infra/tenancy-repository.js';

/*
 * ADM-007 overview aggregation (S03 design §5.8, S03-DR-070; T03-024). Each section comes from one
 * provider: S03 itself (installation), S15 IF-53 (scopes, adapter health, failed integration
 * jobs), S22 IF-47 (event-processing failures, background work) and T03-025 (permission gaps).
 * The providers run in parallel, each in its own read transaction bound to the caller's tenant,
 * and each gets 1.5 s. A provider that fails or is late leaves its section `UNAVAILABLE`, or
 * `DEGRADED` with the last value it gave within 10 minutes; the other sections are unaffected. A
 * section without a provider in this release is `UNAVAILABLE` and says so. Nothing is ever made
 * up for a missing value.
 */

/** What every provider is asked for: the caller's tenant, as of the overview's clock reading. */
export type ProviderScope = { readonly tenantId: TenantId; readonly now: Instant };

/** Reads one section's data in a read transaction bound to the tenant. */
export type SectionProvider<K extends OverviewSection> = (
  tx: Tx,
  scope: ProviderScope,
) => Promise<OverviewSectionData<K>>;

/** The provider of each section that has one in this process. */
export type AdminOverviewProviders = { readonly [K in OverviewSection]?: SectionProvider<K> };

/** Each provider's time budget (S03 design §5.8). */
export const PROVIDER_TIMEOUT_MS = 1_500;
/** How long a provider's last value stands in for it, as `DEGRADED` (S03 design §5.8). */
export const LAST_GOOD_MAX_AGE_MS = 10 * 60_000;
/** Bound on remembered values across tenants and sections; the oldest are forgotten first. */
export const LAST_GOOD_MAX_ENTRIES = 5_000;

export type ProviderFailureReason = 'TIMEOUT' | 'FAILED' | 'INVALID';

/** A provider that did not give its section this time; for logs and metrics. */
export type ProviderFailure = {
  readonly tenantId: TenantId;
  readonly section: OverviewSection;
  readonly reason: ProviderFailureReason;
  /** Whether the section shows a value from the last 10 minutes instead (`DEGRADED`). */
  readonly stale: boolean;
};

export type AdminOverviewOptions = {
  readonly db: Pick<Database, 'withReadTx'>;
  readonly providers: AdminOverviewProviders;
  /** Default {@link PROVIDER_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
  readonly onProviderFailed?: (failure: ProviderFailure) => void;
};

/** S03's own section: the installation table and the tenant row. */
export const installationProvider: SectionProvider<'installation'> = async (tx, { tenantId }) => {
  const facts = await readInstallationDetails(tx, tenantId);
  if (facts === null) {
    throw new KernelInvariantError('tenancy.tenant_missing', 'a bound tenant has a tenant row');
  }
  return installationOverview(facts);
};

/** The providers S03 owns; composition adds the other owners'. */
export const S03_OVERVIEW_PROVIDERS: AdminOverviewProviders = Object.freeze({
  installation: installationProvider,
});

type Section<K extends OverviewSection> = AdminHealthOverview[K];
type LastGood = { readonly asOf: Instant; readonly data: object };

class ProviderTimeout extends Error {
  constructor() {
    super('admin overview provider timed out');
    this.name = 'ProviderTimeout';
  }
}

/** Assembles `getAdminHealthOverview` and keeps each provider's last good value per tenant. */
export class AdminOverviewAggregator {
  readonly #db: Pick<Database, 'withReadTx'>;
  readonly #providers: AdminOverviewProviders;
  readonly #timeoutMs: number;
  readonly #onProviderFailed: ((failure: ProviderFailure) => void) | undefined;
  /** `<tenantId> <section>` → the last value that passed the section's schema. */
  readonly #lastGood = new Map<string, LastGood>();

  constructor(options: AdminOverviewOptions) {
    this.#db = options.db;
    this.#providers = options.providers;
    this.#timeoutMs = options.timeoutMs ?? PROVIDER_TIMEOUT_MS;
    this.#onProviderFailed = options.onProviderFailed;
  }

  /** The overview for the caller's tenant, measured at `now`. */
  async overview(ctx: TrustedContext, now: Instant): Promise<AdminHealthOverview> {
    const [
      installation,
      scopes,
      integrations,
      failedIntegrationJobs,
      eventProcessingFailures,
      backgroundJobs,
      permissionGaps,
    ] = await Promise.all([
      this.#section(ctx, now, 'installation'),
      this.#section(ctx, now, 'scopes'),
      this.#section(ctx, now, 'integrations'),
      this.#section(ctx, now, 'failedIntegrationJobs'),
      this.#section(ctx, now, 'eventProcessingFailures'),
      this.#section(ctx, now, 'backgroundJobs'),
      this.#section(ctx, now, 'permissionGaps'),
    ]);
    return {
      asOf: now,
      installation,
      scopes,
      integrations,
      failedIntegrationJobs,
      eventProcessingFailures,
      backgroundJobs,
      permissionGaps,
    };
  }

  async #section<K extends OverviewSection>(
    ctx: TrustedContext,
    now: Instant,
    section: K,
  ): Promise<Section<K>> {
    const provider = this.#providers[section];
    if (provider === undefined) {
      return {
        status: 'UNAVAILABLE',
        messageKey: OVERVIEW_MESSAGE_KEYS.providerUnavailable,
      } as Section<K>;
    }
    const key = `${ctx.tenantId} ${section}`;
    let reason: ProviderFailureReason;
    try {
      const data = await this.#read(ctx, now, provider);
      const current = AdminHealthOverview.shape[section].safeParse({
        status: 'OK',
        asOf: now,
        ...data,
      });
      if (current.success) {
        this.#remember(key, { asOf: now, data });
        return current.data as Section<K>;
      }
      reason = 'INVALID';
    } catch (error) {
      reason = error instanceof ProviderTimeout ? 'TIMEOUT' : 'FAILED';
    }
    const last = this.#recent(key, now);
    this.#onProviderFailed?.({ tenantId: ctx.tenantId, section, reason, stale: last !== null });
    if (last === null) {
      return {
        status: 'UNAVAILABLE',
        messageKey: OVERVIEW_MESSAGE_KEYS.providerFailed,
      } as Section<K>;
    }
    return {
      status: 'DEGRADED',
      asOf: last.asOf,
      messageKey: OVERVIEW_MESSAGE_KEYS.providerStale,
      ...last.data,
    } as Section<K>;
  }

  /**
   * The provider's answer within the budget. At the budget the overview stops waiting, even for a
   * connection, and the provider's transaction is ended, which returns its connection to the pool
   * even while the provider is still waiting on something.
   */
  async #read<K extends OverviewSection>(
    ctx: TrustedContext,
    now: Instant,
    provider: SectionProvider<K>,
  ): Promise<OverviewSectionData<K>> {
    const budget = new AbortController();
    const late = new Promise<never>((_, reject) => {
      budget.signal.addEventListener(
        'abort',
        () => {
          reject(new ProviderTimeout());
        },
        { once: true },
      );
    });
    const timer = setTimeout(() => {
      budget.abort(new ProviderTimeout());
    }, this.#timeoutMs);
    const work = this.#db.withReadTx(ctx, (tx) => provider(tx, { tenantId: ctx.tenantId, now }), {
      timeoutMs: this.#timeoutMs,
      signal: budget.signal,
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      clearTimeout(timer);
      // The answer of a provider given up on is dropped whenever it comes.
      work.catch(() => undefined);
    }
  }

  #remember(key: string, value: LastGood): void {
    this.#lastGood.delete(key);
    this.#lastGood.set(key, value);
    if (this.#lastGood.size > LAST_GOOD_MAX_ENTRIES) {
      const oldest = this.#lastGood.keys().next();
      if (oldest.done !== true) this.#lastGood.delete(oldest.value);
    }
  }

  /** The last good value when it is at most {@link LAST_GOOD_MAX_AGE_MS} old at `now`. */
  #recent(key: string, now: Instant): LastGood | null {
    const last = this.#lastGood.get(key);
    if (last === undefined) return null;
    if (Date.parse(now) - Date.parse(last.asOf) <= LAST_GOOD_MAX_AGE_MS) return last;
    this.#lastGood.delete(key);
    return null;
  }
}
