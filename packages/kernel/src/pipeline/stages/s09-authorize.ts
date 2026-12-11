import type {
  AuthorizationService,
  AuthzDecision,
  PermissionKey,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { isAuthenticatedOnly } from '../define-command.js';
import type { CommandDefinition, ResolvedResource } from '../define-command.js';
import { StageRejection } from '../rejection.js';
import type { AuthzSummary } from '../rejection.js';

/** Budget for each `authorize` call (S02-DR-019). */
export const AUTHORIZE_TIMEOUT_MS = 2_000;

export type AuthorizeInput = {
  /** Queries have no `controlled` flag; their checks are never controlled decisions. */
  readonly definition: Pick<CommandDefinition, 'permission' | 'readPermission'> & {
    readonly controlled?: boolean;
  };
  readonly ctx: TrustedContext;
  readonly resource: ResolvedResource;
  readonly authz: Pick<AuthorizationService, 'authorize'>;
  /** The S7 transaction; controlled permissions are evaluated in it (S03-DR-048). */
  readonly tx: Tx;
  readonly timeoutMs?: number;
};

class AuthorizeTimeout extends Error {
  constructor(ms: number) {
    super(`authorize did not answer within ${String(ms)} ms`);
    this.name = 'AuthorizeTimeout';
  }
}

/** The audit part of a decision: codes and identifiers, no trace. */
export function authzSummary(decision: AuthzDecision): AuthzSummary {
  return {
    policyVersionId: decision.policyVersionId,
    evaluatedPrincipal: decision.evaluatedPrincipal,
    ...(decision.viaDelegationId === undefined
      ? {}
      : { viaDelegationId: decision.viaDelegationId }),
    reasons: [...decision.reasons],
  };
}

async function decide(
  input: AuthorizeInput,
  permission: PermissionKey,
  controlled: boolean,
): Promise<AuthzDecision> {
  const timeoutMs = input.timeoutMs ?? AUTHORIZE_TIMEOUT_MS;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new AuthorizeTimeout(timeoutMs));
    }, timeoutMs);
  });
  try {
    const call = Promise.resolve().then(() =>
      input.authz.authorize(input.ctx, permission, input.resource.ref, input.resource.facts, {
        tx: input.tx,
        controlled,
      }),
    );
    return await Promise.race([call, timeout]);
  } catch (error) {
    throw new StageRejection('S9', 'DEPENDENCY_UNAVAILABLE', {
      reason: error instanceof AuthorizeTimeout ? 'AUTHZ_TIMEOUT' : 'AUTHZ_FAILED',
      cause: error,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * S9 (S02-DR-019, IAM-009): authorizes the permission on the S8 resource, failing closed when the
 * service errs or exceeds its budget. A denial → the decision's code (`FORBIDDEN` by default); when
 * the command declares `readPermission` and that is denied too, `NOT_FOUND`, so the caller cannot
 * tell the resource exists. Returns the decision for the audit, or `null` for `AUTHENTICATED_ONLY`.
 */
export async function authorizeCommand(input: AuthorizeInput): Promise<AuthzDecision | null> {
  const { permission, readPermission } = input.definition;
  if (isAuthenticatedOnly(permission)) return null;
  const decision = await decide(input, permission, input.definition.controlled === true);
  if (decision.allowed) return decision;
  const authz = authzSummary(decision);
  if (readPermission !== undefined && !(await decide(input, readPermission, false)).allowed) {
    throw new StageRejection('S9', 'NOT_FOUND', { reason: 'CONCEALED', authz });
  }
  throw new StageRejection('S9', decision.code ?? 'FORBIDDEN', { reason: 'DENIED', authz });
}
