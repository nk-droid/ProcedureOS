import type { Clock, TenantId, TenantStatus, Tx } from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import { compilePolicy } from '../domain/evaluator/compiled-policy.js';
import type { CompiledPolicy } from '../domain/evaluator/compiled-policy.js';
import { buildPolicySnapshot, digestPolicySnapshot } from '../domain/policy-snapshot.js';
import { loadPolicyRows, readPolicyPointer, versionHash } from '../infra/policy-repository.js';
import type { PolicyPointer } from '../infra/policy-repository.js';

export type TenantPolicy = {
  readonly status: TenantStatus;
  /** `null` while the tenant has no policy version. */
  readonly policy: CompiledPolicy | null;
};

export type PolicyStoreOptions = {
  readonly clock: Clock;
  /** How long a non-controlled evaluation may use a loaded policy (S03-DR-048: ≤ 5 s). */
  readonly ttlMs?: number;
  readonly maxTenants?: number;
};

type Entry = {
  readonly state: TenantPolicy;
  readonly versionNo: number;
  readonly loadedAtMs: number;
};

/** Unlocked loads re-read the pointer while bumps keep landing, this many times at most. */
const MAX_ATTEMPTS = 3;

/**
 * Compiled authorization policies per tenant (S03 design §5.5, §9). A policy is compiled from the
 * live IAM rows, which every IAM write changes together with the version pointer under the tenant
 * row lock, and is checked against the stored version hash: a mismatch means a write skipped the
 * version bump and fails closed (`iam.policy_drift`). Entries live at most `ttlMs`; the
 * `pos_policy_changed` listener (`infra/policy-cache.ts`) evicts them sooner.
 */
export class PolicyStore {
  readonly #clock: Clock;
  readonly #ttlMs: number;
  readonly #maxTenants: number;
  readonly #entries = new Map<TenantId, Entry>();
  /**
   * Counts invalidations. A load that overlaps one may have read the version that invalidation
   * retired: its result serves the one evaluation that asked and is not kept.
   */
  #generation = 0;

  constructor(options: PolicyStoreOptions) {
    this.#clock = options.clock;
    this.#ttlMs = options.ttlMs ?? 5_000;
    this.#maxTenants = options.maxTenants ?? 1_000;
  }

  /**
   * The current policy, read under `FOR SHARE` in the caller's read-write transaction: no bump
   * can commit before the caller does (controlled evaluations, S03-DR-048).
   */
  async locked(tx: Tx, tenantId: TenantId): Promise<TenantPolicy> {
    const generation = this.#generation;
    const pointer = await readPolicyPointer(tx, tenantId, 'SHARE');
    const loaded = await this.#load(tx, tenantId, pointer);
    if (!loaded.consistent) throw drift(tenantId, pointer);
    return this.#remember(tenantId, pointer, loaded.policy, generation);
  }

  /** A policy at most `ttlMs` old; a refresh reads without locks, so `tx` may be read-only. */
  async cached(tx: Tx, tenantId: TenantId): Promise<TenantPolicy> {
    const entry = this.#entries.get(tenantId);
    if (entry !== undefined && this.#nowMs() - entry.loadedAtMs < this.#ttlMs) return entry.state;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const generation = this.#generation;
      const before = await readPolicyPointer(tx, tenantId, 'NONE');
      const loaded = await this.#load(tx, tenantId, before);
      const after = await readPolicyPointer(tx, tenantId, 'NONE');
      // A bump committed while the rows were read: they may belong to either version.
      if (after.versionNo !== before.versionNo) continue;
      if (!loaded.consistent) throw drift(tenantId, before);
      return this.#remember(tenantId, before, loaded.policy, generation);
    }
    throw new KernelInvariantError(
      'iam.policy_unstable',
      `the policy of ${tenantId} changed during ${String(MAX_ATTEMPTS)} loads`,
    );
  }

  /** Drops one tenant's policy, or all; loads in flight are not kept either. */
  invalidate(tenantId?: TenantId): void {
    this.#generation += 1;
    if (tenantId === undefined) this.#entries.clear();
    else this.#entries.delete(tenantId);
  }

  async #load(
    tx: Tx,
    tenantId: TenantId,
    pointer: PolicyPointer,
  ): Promise<{ readonly policy: CompiledPolicy | null; readonly consistent: boolean }> {
    if (pointer.versionId === null) return { policy: null, consistent: true };
    const known = this.#entries.get(tenantId);
    // Version numbers are never reused and versions never change: reuse the compiled form.
    if (known?.versionNo === pointer.versionNo && known.state.policy !== null) {
      return { policy: known.state.policy, consistent: true };
    }
    const snapshot = buildPolicySnapshot(
      await loadPolicyRows(tx, tenantId, pointer.templateVersion),
    );
    const stored = await versionHash(tx, tenantId, pointer.versionId);
    return {
      policy: compilePolicy(snapshot, { id: pointer.versionId, no: pointer.versionNo }),
      consistent: digestPolicySnapshot(snapshot).hash === stored,
    };
  }

  #remember(
    tenantId: TenantId,
    pointer: PolicyPointer,
    policy: CompiledPolicy | null,
    generation: number,
  ) {
    const state: TenantPolicy = { status: pointer.status, policy };
    if (generation !== this.#generation) return state;
    this.#entries.delete(tenantId);
    this.#entries.set(tenantId, {
      state,
      versionNo: pointer.versionNo,
      loadedAtMs: this.#nowMs(),
    });
    if (this.#entries.size > this.#maxTenants) {
      const oldest = this.#entries.keys().next();
      if (oldest.done !== true) this.#entries.delete(oldest.value);
    }
    return state;
  }

  #nowMs(): number {
    return Date.parse(this.#clock.now());
  }
}

function drift(tenantId: TenantId, pointer: PolicyPointer): KernelInvariantError {
  return new KernelInvariantError(
    'iam.policy_drift',
    `IAM rows of ${tenantId} do not match policy version ${String(pointer.versionNo)}`,
  );
}
