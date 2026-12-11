import type { TenantId, TrustedContext } from '@procedureos/contracts';
import type { FlagReader, FlagSnapshot } from '../flags/snapshot.js';

/**
 * Scripted {@link FlagReader}: tenant value → global value → `false`. Records every snapshot
 * request; `fail()` makes snapshots reject.
 */
export class FakeFlagReader implements FlagReader {
  readonly calls: { readonly tenantId: TenantId; readonly keys: readonly string[] }[] = [];
  readonly #global = new Map<string, boolean>();
  readonly #tenants = new Map<string, boolean>();
  #error: Error | null = null;

  set(key: string, value: boolean, tenantId?: TenantId): this {
    if (tenantId === undefined) this.#global.set(key, value);
    else this.#tenants.set(`${tenantId}\u0000${key}`, value);
    return this;
  }

  fail(error: Error | null): this {
    this.#error = error;
    return this;
  }

  snapshot(ctx: TrustedContext, keys: readonly string[]): Promise<FlagSnapshot> {
    this.calls.push({ tenantId: ctx.tenantId, keys: [...keys] });
    if (this.#error !== null) return Promise.reject(this.#error);
    const values = new Map(
      keys.map((key) => [
        key,
        this.#tenants.get(`${ctx.tenantId}\u0000${key}`) ?? this.#global.get(key) ?? false,
      ]),
    );
    return Promise.resolve({
      isEnabled: (key: string): boolean => {
        const value = values.get(key);
        if (value === undefined) throw new RangeError(`flag ${key} is not in this snapshot`);
        return value;
      },
    });
  }
}
