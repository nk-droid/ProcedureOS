import { RESOURCE_KINDS } from '@procedureos/contracts';
import type {
  AuthzFacts,
  Clock,
  ResourceKind,
  ResourceRef,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { KernelError, KernelInvariantError, mapPgError } from '@procedureos/kernel';
import { factsDescribe } from '../domain/evaluator/facts.js';

/**
 * Loads authorization facts for the resources a module owns (S03 design §4.2, P-02): a
 * consumer-defined port that owning modules implement and register at composition.
 */
export type AuthzFactsLoader = {
  /** The owning module, for the startup report and errors. */
  readonly module: string;
  readonly kinds: readonly ResourceKind[];
  /**
   * Facts for refs of one kind, by ref `id`, read in the caller's transaction; a missing id means
   * the resource does not exist. Called once per kind per batch.
   */
  load(
    tx: Tx,
    ctx: TrustedContext,
    refs: readonly ResourceRef[],
  ): Promise<ReadonlyMap<string, AuthzFacts>>;
};

/** Which kinds can be loaded; refs of the others are never visible. */
export type FactsLoaderReport = {
  readonly loaded: readonly ResourceKind[];
  readonly missing: readonly ResourceKind[];
};

export class FactsLoaderRegistrationError extends Error {
  constructor(module: string, problem: string) {
    super(`facts loader ${module}: ${problem}`);
    this.name = 'FactsLoaderRegistrationError';
  }
}

/** `TENANT` facts need no loader: the caller's own tenant is the only one it can see. */
const BUILT_IN: ReadonlySet<ResourceKind> = new Set<ResourceKind>(['TENANT']);

/** The map key of a ref in {@link FactsLoaderRegistry.loadMany} results. */
export const refKey = (ref: ResourceRef): string => `${ref.kind}:${ref.id}`;

/**
 * The `AuthzFactsLoader` registry (S03 design §4.2, §5.7): one loader per resource kind, filled
 * while composing the process, then sealed. Batches load one call per kind; a kind without a
 * loader yields no facts, so its resources are omitted, never shown.
 */
export class FactsLoaderRegistry {
  readonly #clock: Clock;
  readonly #loaders = new Map<ResourceKind, AuthzFactsLoader>();
  #sealed = false;

  constructor(options: { readonly clock: Clock }) {
    this.#clock = options.clock;
  }

  registerFactsLoader(loader: AuthzFactsLoader): this {
    const fail = (problem: string) => new FactsLoaderRegistrationError(loader.module, problem);
    if (this.#sealed) throw fail('the registry is sealed');
    if (loader.kinds.length === 0) throw fail('kinds must not be empty');
    for (const kind of loader.kinds) {
      if (!(RESOURCE_KINDS as readonly string[]).includes(kind)) throw fail(`unknown kind ${kind}`);
      if (BUILT_IN.has(kind)) throw fail(`${kind} facts are built in`);
      const known = this.#loaders.get(kind);
      if (known !== undefined) throw fail(`${kind} is already loaded by ${known.module}`);
    }
    for (const kind of loader.kinds) this.#loaders.set(kind, loader);
    return this;
  }

  seal(): this {
    this.#sealed = true;
    return this;
  }

  /** For the startup report: kinds that can be loaded and kinds without a loader. */
  report(): FactsLoaderReport {
    const loaded = RESOURCE_KINDS.filter((kind) => BUILT_IN.has(kind) || this.#loaders.has(kind));
    return {
      loaded,
      missing: RESOURCE_KINDS.filter((kind) => !loaded.includes(kind)),
    };
  }

  /**
   * Facts for each ref that exists, keyed by {@link refKey}. A loader failure fails the batch as
   * `DEPENDENCY_UNAVAILABLE` (S03 design §7); facts of another kind fail it as a defect.
   */
  async loadMany(
    tx: Tx,
    ctx: TrustedContext,
    refs: readonly ResourceRef[],
  ): Promise<ReadonlyMap<string, AuthzFacts>> {
    const byKind = new Map<ResourceKind, Map<string, ResourceRef>>();
    for (const ref of refs) {
      let ids = byKind.get(ref.kind);
      if (ids === undefined) {
        ids = new Map();
        byKind.set(ref.kind, ids);
      }
      ids.set(ref.id, { kind: ref.kind, id: ref.id });
    }

    const facts = new Map<string, AuthzFacts>();
    for (const [kind, ids] of byKind) {
      if (kind === 'TENANT') {
        if (ids.has(ctx.tenantId)) {
          const tenant: AuthzFacts = { kind, loadedAt: this.#clock.now(), loadedBy: 'iam' };
          facts.set(refKey({ kind, id: ctx.tenantId }), tenant);
        }
        continue;
      }
      const loader = this.#loaders.get(kind);
      if (loader === undefined) continue;
      const batch = [...ids.values()];
      for (const [id, loaded] of await this.#load(loader, tx, ctx, batch)) {
        const ref = ids.get(id);
        if (ref === undefined) continue;
        if (!factsDescribe(ref, loaded)) {
          throw new KernelInvariantError(
            'iam.facts_kind_mismatch',
            `facts loader ${loader.module} returned ${loaded.kind} facts for ${kind}`,
          );
        }
        facts.set(refKey(ref), loaded);
      }
    }
    return facts;
  }

  async #load(
    loader: AuthzFactsLoader,
    tx: Tx,
    ctx: TrustedContext,
    refs: readonly ResourceRef[],
  ): Promise<ReadonlyMap<string, AuthzFacts>> {
    try {
      return await loader.load(tx, ctx, refs);
    } catch (error) {
      // Kernel and database errors keep their own classification (and invariant metrics).
      const mapped = mapPgError(error);
      if (mapped.sqlstate !== undefined || mapped.invariant !== undefined) throw error;
      if (error instanceof KernelError) throw error;
      throw new KernelError('DEPENDENCY_UNAVAILABLE', `facts loader ${loader.module} failed`, {
        cause: error,
      });
    }
  }
}
