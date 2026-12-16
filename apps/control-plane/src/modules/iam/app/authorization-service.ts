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
import type { SodEvaluator } from '../domain/evaluator/sod.js';
import type { ContinuationSource } from './continuations.js';
import { EvaluationSession } from './evaluation-session.js';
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
  /** Finds what a `SYSTEM_JOB` continues; without it every job is denied (S03-DR-044). */
  readonly continuations?: Pick<ContinuationSource, 'evidence'>;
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
    const controlled =
      scope?.advisory !== true &&
      (scope?.controlled === true || (known && permissionMeta(action).controlled));
    let groupRefresh = false;
    let decision: AuthzDecision | undefined;

    const decideIn = async (tx: Tx): Promise<AuthzDecision> => {
      const session = await EvaluationSession.open(
        tx,
        ctx,
        this.#options,
        controlled ? 'LOCKED' : 'CACHED',
      );
      try {
        return await session.decide(action, resource, facts, controlled);
      } finally {
        groupRefresh = session.groupRefresh;
      }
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
