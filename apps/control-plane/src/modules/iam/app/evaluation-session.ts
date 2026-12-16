import type {
  AuthzDecision,
  AuthzFacts,
  Clock,
  Instant,
  PermissionKey,
  ResourceRef,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import { NO_POLICY_VERSION, evaluate, evaluateReach } from '../domain/evaluator/evaluate.js';
import type {
  EvaluationInput,
  GroupMembershipView,
  Reach,
  ReachInput,
} from '../domain/evaluator/evaluate.js';
import type { ContinuationEvidence } from '../domain/evaluator/principal-gate.js';
import type { SodEvaluator } from '../domain/evaluator/sod.js';
import type { ContinuationSource } from './continuations.js';
import type { DirectoryEntry, IdentityDirectory } from './identity-directory.js';
import type { PolicyStore, TenantPolicy } from './policy-store.js';

export type EvaluationDeps = {
  readonly clock: Clock;
  readonly policies: Pick<PolicyStore, 'locked' | 'cached'>;
  readonly directory: Pick<IdentityDirectory, 'lookup' | 'groupsFor'>;
  readonly sod: SodEvaluator;
  /** Without it no continuation is found, so every `SYSTEM_JOB` is denied. */
  readonly continuations?: Pick<ContinuationSource, 'evidence'>;
};

/** A job's continuation and its originating command as the tenant's audit holds it. */
async function continuationOf(
  tx: Tx,
  ctx: TrustedContext,
  deps: EvaluationDeps,
): Promise<ContinuationEvidence | undefined> {
  const ref = ctx.continuationOf;
  if (ref === undefined) return undefined;
  if (deps.continuations === undefined) return { ref, origin: null, originPermission: null };
  return deps.continuations.evidence(tx, ref);
}

/**
 * How the session reads the policy: `LOCKED` under `FOR SHARE` in the caller's read-write
 * transaction (controlled checks, S03-DR-048), `CACHED` from the ≤ 5 s cache.
 */
export type PolicyRead = 'LOCKED' | 'CACHED';

/**
 * One caller's evaluations in one transaction (S03 design §5.3): the tenant policy and the acting
 * account's directory entry are read once and the clock once; the account's groups only when an
 * evaluation asks for them, once per freshness class. `authorize` decides once and
 * `getMyCapabilities` many times, through the same path, and asks how far grants reach for its
 * tenant-level answer.
 */
export class EvaluationSession {
  readonly #ctx: TrustedContext;
  readonly #deps: EvaluationDeps;
  readonly #tenant: TenantPolicy;
  readonly #accountId: string | null;
  readonly #entry: DirectoryEntry | null;
  readonly #continuation: ContinuationEvidence | undefined;
  readonly #now: Instant;
  /** Pending group loads by freshness class (`true`: controlled). */
  readonly #groups = new Map<boolean, Promise<GroupMembershipView>>();
  #latest: GroupMembershipView | null;
  #refreshed = false;

  private constructor(
    ctx: TrustedContext,
    deps: EvaluationDeps,
    tenant: TenantPolicy,
    accountId: string | null,
    entry: DirectoryEntry | null,
    continuation: ContinuationEvidence | undefined,
  ) {
    this.#ctx = ctx;
    this.#deps = deps;
    this.#tenant = tenant;
    this.#accountId = accountId;
    this.#entry = entry;
    this.#continuation = continuation;
    this.#latest = entry?.groups ?? null;
    this.#now = deps.clock.now();
  }

  static async open(
    tx: Tx,
    ctx: TrustedContext,
    deps: EvaluationDeps,
    policy: PolicyRead,
  ): Promise<EvaluationSession> {
    const { tenantId, principal } = ctx;
    const tenant =
      policy === 'LOCKED'
        ? await deps.policies.locked(tx, tenantId)
        : await deps.policies.cached(tx, tenantId);
    const accountId =
      principal.type === 'USER' || principal.type === 'AGENT_ON_BEHALF_OF_USER'
        ? principal.accountId
        : null;
    const entry = accountId === null ? null : await deps.directory.lookup(tx, ctx, accountId);
    const continuation =
      principal.type === 'SYSTEM_JOB' ? await continuationOf(tx, ctx, deps) : undefined;
    return new EvaluationSession(ctx, deps, tenant, accountId, entry, continuation);
  }

  /** The policy version every decision of this session names. */
  get policyVersionId(): string {
    return this.#tenant.policy?.versionId ?? NO_POLICY_VERSION;
  }

  /** The session's single clock reading. */
  get now(): Instant {
    return this.#now;
  }

  /** Whether a group load refreshed the memberships from their source. */
  get groupRefresh(): boolean {
    return this.#refreshed;
  }

  /**
   * Evaluates one permission. Throws `GroupsUnavailableError` when a controlled evaluation needs
   * groups that cannot be confirmed fresh (S03-DR-025).
   */
  async decide(
    permission: PermissionKey,
    resource: ResourceRef,
    facts: AuthzFacts | undefined,
    controlled: boolean,
  ): Promise<AuthzDecision> {
    const input: EvaluationInput = {
      ...this.#input(permission, controlled),
      resource,
      facts,
      sod: this.#deps.sod,
    };
    const first = evaluate(input);
    if (first.kind === 'DECIDED') return first.decision;
    const second = evaluate({ ...input, groups: await this.#groupsFor(controlled) });
    if (second.kind === 'DECIDED') return second.decision;
    throw new KernelInvariantError('iam.groups_loop', 'groups asked twice');
  }

  /**
   * How far the caller's grants of one permission reach before any resource is named, for the
   * tenant-level capabilities. Throws `GroupsUnavailableError` like `decide`.
   */
  async reach(permission: PermissionKey, controlled: boolean): Promise<Reach> {
    const input = this.#input(permission, controlled);
    const first = evaluateReach(input);
    if (first.kind === 'DECIDED') return first.reach;
    const second = evaluateReach({ ...input, groups: await this.#groupsFor(controlled) });
    if (second.kind === 'DECIDED') return second.reach;
    throw new KernelInvariantError('iam.groups_loop', 'groups asked twice');
  }

  #input(permission: PermissionKey, controlled: boolean): ReachInput {
    return {
      tenantId: this.#ctx.tenantId,
      tenantStatus: this.#tenant.status,
      policy: this.#tenant.policy,
      principal: this.#ctx.principal,
      standing: this.#entry?.standing ?? null,
      permission,
      controlled,
      ...(this.#continuation === undefined ? {} : { continuation: this.#continuation }),
      now: this.#now,
    };
  }

  #groupsFor(controlled: boolean): Promise<GroupMembershipView> {
    let pending = this.#groups.get(controlled);
    if (pending === undefined) {
      pending = this.#loadGroups(controlled);
      this.#groups.set(controlled, pending);
    }
    return pending;
  }

  async #loadGroups(controlled: boolean): Promise<GroupMembershipView> {
    if (this.#accountId === null || this.#entry === null) {
      throw new KernelInvariantError('iam.groups_without_account', 'groups asked without a user');
    }
    const loaded = await this.#deps.directory.groupsFor(
      this.#ctx,
      this.#accountId,
      this.#latest,
      controlled,
    );
    if (loaded.refreshed) {
      // A refresh serves the other freshness class too.
      this.#refreshed = true;
      this.#latest = loaded.view;
    }
    return loaded.view;
  }
}
