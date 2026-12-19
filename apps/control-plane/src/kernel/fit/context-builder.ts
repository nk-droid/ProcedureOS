import type {
  Clock,
  CorrelationId,
  Principal,
  TenantId,
  TenantResolutionRequest,
  TenantResolver,
  TenantResolverKey,
  TrustedContext,
  UnboundContext,
} from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import {
  AGENT_SAMPLE_PERSONA,
  SampleRoutingError,
  parseWorkspaceHeaders,
} from './sample-routing.js';
import type { SampleWorkspaceRouting, WorkspaceHeaders } from './sample-routing.js';
import type { SurfaceEntry, SurfaceRegistry } from './surface-registry.js';
import { TokenVault } from './token-vault.js';
import { FitVerificationError } from './types.js';
import type { FitDerivedContext } from './types.js';

/** A request context whose installation is not (yet) bound to a tenant. */
export type UnboundRequestContext = Omit<TrustedContext, 'tenantId'>;

export type BuiltContext =
  | { readonly bound: true; readonly context: TrustedContext; readonly tokens: TokenVault }
  | { readonly bound: false; readonly context: UnboundRequestContext; readonly tokens: TokenVault };

export type BuildContextInput = {
  readonly fit: FitDerivedContext;
  readonly correlationId: CorrelationId;
  /** Tokens taken from the request headers (`takeForwardedTokens`). */
  readonly tokens: TokenVault;
  /**
   * `REQUIRED`: an unbound installation is refused (401 `FIT_INSTALLATION_UNKNOWN`). `OPTIONAL`:
   * kernel diagnostics only; the caller gets an unbound context. `NONE`: lifecycle ingress only;
   * the installation is not resolved (so not lazily provisioned either) and the caller gets an
   * unbound context: the lifecycle handler finds or creates the tenant itself (T02-038).
   */
  readonly tenantBinding: TenantBindingMode;
  /** The workspace and persona headers (judge path A2); absent means LIVE. */
  readonly workspace?: WorkspaceHeaders;
};

/** How a route binds its request to a tenant (see {@link BuildContextInput.tenantBinding}). */
export type TenantBindingMode = 'REQUIRED' | 'OPTIONAL' | 'NONE';

export type ContextBuilderOptions = {
  surfaces: SurfaceRegistry;
  tenants: TenantResolver;
  clock: Clock;
  /** Resolver deadline (2 s); a timeout or error fails closed with 503. */
  resolverTimeoutMs?: number;
  /** Cache lifetimes: 60 s for a tenant, 10 s for "not bound". */
  positiveTtlMs?: number;
  negativeTtlMs?: number;
  maxCacheEntries?: number;
  /** Called after each answered resolution, for `pos_tenant_resolution_duration_seconds{cache}`. */
  onResolved?: (event: TenantResolutionTiming) => void;
  /** Sample-workspace routing; without it every sample request is refused as not found. */
  sample?: SampleWorkspaceRouting;
};

export type TenantResolutionTiming = {
  /** `hit`: answered from the cache; `miss`: the resolver ran or was already running. */
  readonly cache: 'hit' | 'miss';
  readonly durationMs: number;
};

type CacheEntry = { readonly tenantId: TenantId | null; readonly expiresAtMs: number };

const keyOf = (k: TenantResolverKey): string =>
  `${k.cloudId}\u0000${k.environmentId}\u0000${k.installationId}`;

/** Lifecycle handlers receive an `UnboundContext`; only a LIFECYCLE surface can produce one. */
export function asLifecycleContext(context: UnboundRequestContext): UnboundContext {
  if (context.surface !== 'LIFECYCLE') {
    throw new KernelInvariantError(
      'context.unbound_not_lifecycle',
      'an unbound context outside lifecycle ingress',
    );
  }
  return { ...context, surface: 'LIFECYCLE' };
}

function principalFor(entry: SurfaceEntry, fit: FitDerivedContext): Principal {
  const accountId = fit.principal.kind === 'USER' ? fit.principal.accountId : null;
  switch (entry.principal) {
    case 'USER':
      if (accountId === null) throw new FitVerificationError('FIT_MISSING_CLAIM');
      return { type: 'USER', accountId };
    case 'AGENT':
      if (accountId === null) throw new FitVerificationError('FIT_MISSING_CLAIM');
      return {
        type: 'AGENT_ON_BEHALF_OF_USER',
        accountId,
        agent: entry.agent,
        toolKey: entry.toolKey,
      };
    case 'APP':
      return { type: 'APP', reason: entry.appReason };
  }
}

/**
 * Derives `TrustedContext` from a verified FIT (S02 design §5.2, S02-DR-007/009). Identity comes
 * only from the FIT, the surface registry and the tenant resolver; `SYSTEM_JOB` is never derived
 * from HTTP.
 */
export class ContextBuilder {
  readonly #surfaces: SurfaceRegistry;
  readonly #tenants: TenantResolver;
  readonly #clock: Clock;
  readonly #timeoutMs: number;
  readonly #positiveTtlMs: number;
  readonly #negativeTtlMs: number;
  readonly #maxEntries: number;
  readonly #onResolved: ((event: TenantResolutionTiming) => void) | undefined;
  readonly #sample: SampleWorkspaceRouting | undefined;
  readonly #cache = new Map<string, CacheEntry>();
  readonly #inflight = new Map<string, Promise<TenantId | null>>();

  constructor(options: ContextBuilderOptions) {
    this.#surfaces = options.surfaces;
    this.#tenants = options.tenants;
    this.#clock = options.clock;
    this.#timeoutMs = options.resolverTimeoutMs ?? 2_000;
    this.#positiveTtlMs = options.positiveTtlMs ?? 60_000;
    this.#negativeTtlMs = options.negativeTtlMs ?? 10_000;
    this.#maxEntries = options.maxCacheEntries ?? 10_000;
    this.#onResolved = options.onResolved;
    this.#sample = options.sample;
  }

  async build(input: BuildContextInput): Promise<BuiltContext> {
    const { fit } = input;
    const entry = this.#surfaces.lookup(fit.moduleKey);
    if (entry === undefined) {
      throw new FitVerificationError('FIT_MODULE_UNKNOWN', { moduleKey: fit.moduleKey });
    }
    const principal = principalFor(entry, fit);
    // Header shape first: a malformed or persona-only request is refused before any lookup.
    const requested = parseWorkspaceHeaders(input.workspace ?? {});
    if (
      requested.workspace === 'SAMPLE' &&
      (principal.type !== 'USER' ||
        input.tenantBinding !== 'REQUIRED' ||
        entry.surface === 'UI_ISSUE_PANEL')
    ) {
      // Personas stand in for a person on a tenant route; apps and unbound routes never. An agent
      // gets there only through `sampleForAgent`, never by naming a persona.
      // An issue panel is open on a real issue, which no sample workspace holds.
      throw new SampleRoutingError('SAMPLE_WORKSPACE_NOT_ALLOWED');
    }

    const { tokens } = input;
    // A user token is kept only when the surface acts for a user.
    if (principal.type === 'APP') tokens.dropUserToken();
    const context: UnboundRequestContext = {
      workspace: 'LIVE',
      installationId: fit.installationId,
      cloudId: fit.cloudId,
      environment: fit.environment.type,
      principal,
      surface: entry.surface,
      tokens: tokens.available,
      correlationId: input.correlationId,
      // No FIT claim is known for either value [VERIFY: SPK-01 Q04]; presentation only.
      locale: 'en',
      timezone: 'UTC',
      receivedAt: this.#clock.now(),
    };

    if (input.tenantBinding === 'NONE') return { bound: false, context, tokens };
    const tenantId = await this.#resolve(
      {
        cloudId: fit.cloudId,
        environmentId: fit.environment.id,
        installationId: fit.installationId,
      },
      { context, appId: fit.appId, moduleType: fit.moduleType },
    );
    if (tenantId === null && input.tenantBinding === 'REQUIRED') {
      throw new FitVerificationError('FIT_INSTALLATION_UNKNOWN');
    }
    if (tenantId === null) return { bound: false, context, tokens };
    const live: TrustedContext = { ...context, tenantId };
    if (requested.workspace === 'LIVE') return { bound: true, context: live, tokens };
    const sample = await this.#sampleContext(live, requested.persona);
    tokens.clear();
    return { bound: true, context: sample, tokens };
  }

  /**
   * The same agent call in the tenant's sample workspace (platform depth #5), or `null` when there
   * is none ready. The agent acts for the fixed `AGENT_SAMPLE_PERSONA` with the real account as
   * operator, and holds no token; the live context and its tokens are left as they were. The agent
   * route gives the result a read-only bus.
   */
  async sampleForAgent(built: BuiltContext): Promise<BuiltContext | null> {
    if (
      !built.bound ||
      built.context.workspace !== 'LIVE' ||
      built.context.principal.type !== 'AGENT_ON_BEHALF_OF_USER'
    ) {
      throw new SampleRoutingError('SAMPLE_WORKSPACE_NOT_ALLOWED');
    }
    try {
      const context = await this.#sampleContext(built.context, AGENT_SAMPLE_PERSONA);
      return { bound: true, context, tokens: TokenVault.empty() };
    } catch (error) {
      if (error instanceof SampleRoutingError && error.reason === 'SAMPLE_WORKSPACE_NOT_FOUND') {
        return null;
      }
      throw error;
    }
  }

  /**
   * The live context moved to the live tenant's current sample tenant, acted as the persona, with
   * the real account as operator. The forwarded tokens are cleared: sample ports are fixtures and
   * the gateway refuses sample calls. `tokens` then says what the fixtures grant the persona (user
   * and app access to the sample site), never that a real token is held.
   */
  async #sampleContext(live: TrustedContext, personaKey: string): Promise<TrustedContext> {
    const persona = this.#sample?.persona(personaKey);
    if (this.#sample === undefined) throw new SampleRoutingError('SAMPLE_WORKSPACE_NOT_FOUND');
    if (persona === undefined) throw new SampleRoutingError('SAMPLE_PERSONA_UNKNOWN');
    const { principal } = live;
    if (
      persona.type !== 'USER' ||
      (principal.type !== 'USER' && principal.type !== 'AGENT_ON_BEHALF_OF_USER')
    ) {
      throw new SampleRoutingError('SAMPLE_WORKSPACE_NOT_ALLOWED');
    }
    const sampleTenantId = await this.#sample.currentSampleTenant(live);
    if (sampleTenantId === null) throw new SampleRoutingError('SAMPLE_WORKSPACE_NOT_FOUND');
    return {
      ...live,
      tenantId: sampleTenantId,
      workspace: 'SAMPLE',
      principal:
        principal.type === 'USER' ? persona : { ...principal, accountId: persona.accountId },
      operator: { accountId: principal.accountId },
      tokens: { user: true, app: true },
    };
  }

  /** Drops cached resolutions (all, or one installation); S03 calls this on tenant changes. */
  invalidate(key?: TenantResolverKey): void {
    if (key === undefined) this.#cache.clear();
    else this.#cache.delete(keyOf(key));
  }

  async #resolve(
    key: TenantResolverKey,
    request: TenantResolutionRequest,
  ): Promise<TenantId | null> {
    const started = performance.now();
    const cacheKey = keyOf(key);
    const now = Date.parse(this.#clock.now());
    const cached = this.#cache.get(cacheKey);
    if (cached !== undefined && cached.expiresAtMs > now) {
      this.#onResolved?.({ cache: 'hit', durationMs: performance.now() - started });
      return cached.tenantId;
    }

    let pending = this.#inflight.get(cacheKey);
    if (pending === undefined) {
      pending = this.#resolveWithDeadline(key, request).finally(() => {
        this.#inflight.delete(cacheKey);
      });
      this.#inflight.set(cacheKey, pending);
    }
    const tenantId = await pending;
    const ttl = tenantId === null ? this.#negativeTtlMs : this.#positiveTtlMs;
    this.#cache.delete(cacheKey);
    this.#cache.set(cacheKey, { tenantId, expiresAtMs: Date.parse(this.#clock.now()) + ttl });
    if (this.#cache.size > this.#maxEntries) {
      const oldest = this.#cache.keys().next();
      if (oldest.done !== true) this.#cache.delete(oldest.value);
    }
    this.#onResolved?.({ cache: 'miss', durationMs: performance.now() - started });
    return tenantId;
  }

  async #resolveWithDeadline(
    key: TenantResolverKey,
    request: TenantResolutionRequest,
  ): Promise<TenantId | null> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new FitVerificationError('FIT_RESOLVER_UNAVAILABLE'));
      }, this.#timeoutMs);
    });
    try {
      return await Promise.race([this.#tenants.resolve(key, request), deadline]);
    } catch (error) {
      if (error instanceof FitVerificationError) throw error;
      throw new FitVerificationError('FIT_RESOLVER_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
    }
  }
}
