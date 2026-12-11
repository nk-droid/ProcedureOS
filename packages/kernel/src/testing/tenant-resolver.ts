import type {
  TenantId,
  TenantResolutionRequest,
  TenantResolver,
  TenantResolverKey,
} from '@procedureos/contracts';

const keyOf = (k: TenantResolverKey): string =>
  `${k.cloudId}\u0000${k.environmentId}\u0000${k.installationId}`;

/**
 * Scripted `TenantResolver` (S02 design §2.3). Unbound installations resolve to `null`; `fail()`
 * makes calls throw; `delay()` makes them slow. `calls` counts every `resolve`; `lastRequest`
 * holds the request of the latest one.
 */
export class FakeTenantResolver implements TenantResolver {
  readonly #bindings = new Map<string, TenantId>();
  #failure: Error | null = null;
  #delayMs = 0;
  calls = 0;
  lastRequest: TenantResolutionRequest | null = null;

  bind(key: TenantResolverKey, tenantId: TenantId): this {
    this.#bindings.set(keyOf(key), tenantId);
    return this;
  }

  unbind(key: TenantResolverKey): this {
    this.#bindings.delete(keyOf(key));
    return this;
  }

  /** Every call throws `error` until `fail(null)`. */
  fail(error: Error | null = new Error('tenant resolver unavailable')): this {
    this.#failure = error;
    return this;
  }

  /** Every call waits `ms` before answering. */
  delay(ms: number): this {
    this.#delayMs = ms;
    return this;
  }

  async resolve(
    key: TenantResolverKey,
    request: TenantResolutionRequest,
  ): Promise<TenantId | null> {
    this.calls += 1;
    this.lastRequest = request;
    if (this.#delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.#delayMs));
    }
    if (this.#failure !== null) throw this.#failure;
    return this.#bindings.get(keyOf(key)) ?? null;
  }
}
