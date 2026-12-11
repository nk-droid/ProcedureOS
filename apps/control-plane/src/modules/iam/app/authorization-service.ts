import { isPermissionKey, permissionMeta } from '@procedureos/contracts';
import type {
  AuthorizationScope,
  AuthorizationService,
  AuthzDecision,
  AuthzFacts,
  Clock,
  PermissionKey,
  PrincipalType,
  ResourceRef,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { KernelInvariantError } from '@procedureos/kernel';
import type { Database } from '@procedureos/kernel';
import { evaluate } from '../domain/evaluator/evaluate.js';
import type { EvaluationInput } from '../domain/evaluator/evaluate.js';
import type { SodEvaluator } from '../domain/evaluator/sod.js';
import type { IdentityDirectory } from './identity-directory.js';
import type { PolicyStore } from './policy-store.js';

/** One `authorize` call, for `pos_authz_decisions_total` and `pos_authz_duration_seconds`. */
export type AuthzDecisionEvent = {
  readonly permission: string;
  /** `ERROR`: the call threw (the kernel answers `DEPENDENCY_UNAVAILABLE`). */
  readonly decision: 'ALLOW' | 'DENY' | 'ERROR';
  readonly code: string | null;
  readonly principalType: PrincipalType;
  readonly controlled: boolean;
  readonly groupRefresh: boolean;
  readonly durationMs: number;
};

export type IamAuthorizationOptions = {
  readonly db: Pick<Database, 'withReadTx'>;
  readonly clock: Clock;
  readonly policies: PolicyStore;
  readonly directory: IdentityDirectory;
  readonly sod: SodEvaluator;
  readonly onDecision?: (event: AuthzDecisionEvent) => void;
};

/**
 * `authorize` (IF-09 base, S03 design §5.3): loads the policy (locked in the caller's transaction
 * when controlled, else the ≤ 5 s cache), the acting account's directory entry and, when a group
 * could matter, its groups; the pure evaluator decides. Denials are decisions; only
 * infrastructure failures throw (S03-DR-041).
 */
export class IamAuthorizationService implements Pick<AuthorizationService, 'authorize'> {
  readonly #options: IamAuthorizationOptions;

  constructor(options: IamAuthorizationOptions) {
    this.#options = options;
  }

  async authorize(
    ctx: TrustedContext,
    action: PermissionKey,
    resource: ResourceRef,
    facts?: AuthzFacts,
    scope?: AuthorizationScope,
  ): Promise<AuthzDecision> {
    const started = performance.now();
    const known = isPermissionKey(action);
    const controlled = scope?.controlled === true || (known && permissionMeta(action).controlled);
    let groupRefresh = false;
    let decision: AuthzDecision | undefined;

    const decideIn = async (tx: Tx): Promise<AuthzDecision> => {
      const { policies, directory, clock, sod } = this.#options;
      const { tenantId, principal } = ctx;
      const tenant = controlled
        ? await policies.locked(tx, tenantId)
        : await policies.cached(tx, tenantId);
      const accountId =
        principal.type === 'USER' || principal.type === 'AGENT_ON_BEHALF_OF_USER'
          ? principal.accountId
          : null;
      const entry = accountId === null ? null : await directory.lookup(tx, tenantId, accountId);
      const input: EvaluationInput = {
        tenantId,
        tenantStatus: tenant.status,
        policy: tenant.policy,
        principal,
        standing: entry?.standing ?? null,
        permission: action,
        controlled,
        resource,
        facts,
        sod,
        now: clock.now(),
      };
      const first = evaluate(input);
      if (first.kind === 'DECIDED') return first.decision;
      if (accountId === null || entry === null) {
        throw new KernelInvariantError('iam.groups_without_account', 'groups asked without a user');
      }
      const groups = await directory.groupsFor(tx, tenantId, accountId, entry.groups, controlled);
      groupRefresh = groups.refreshed;
      const second = evaluate({ ...input, groups: groups.view });
      if (second.kind === 'DECIDED') return second.decision;
      throw new KernelInvariantError('iam.groups_loop', 'groups asked twice');
    };

    try {
      if (scope !== undefined) {
        decision = await decideIn(scope.tx);
      } else if (controlled) {
        throw new KernelInvariantError(
          'iam.controlled_without_tx',
          `controlled ${action} evaluated outside a command transaction`,
        );
      } else {
        decision = await this.#options.db.withReadTx(ctx, decideIn);
      }
      return decision;
    } finally {
      this.#options.onDecision?.({
        permission: known ? action : 'unknown',
        decision: decision === undefined ? 'ERROR' : decision.allowed ? 'ALLOW' : 'DENY',
        code: decision?.code ?? null,
        principalType: ctx.principal.type,
        controlled,
        groupRefresh,
        durationMs: performance.now() - started,
      });
    }
  }
}
