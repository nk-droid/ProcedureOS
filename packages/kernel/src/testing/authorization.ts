import { evaluatedPrincipalOf } from '@procedureos/contracts';
import type {
  AuthorizationService,
  AuthzDecision,
  AuthzFacts,
  AuthzReason,
  CapabilityMap,
  PermissionKey,
  ResolvedPrincipals,
  ResourceRef,
  AuthorizationScope,
  TrustedContext,
} from '@procedureos/contracts';

export type FakeDenial = {
  readonly code?: NonNullable<AuthzDecision['code']>;
  readonly reasons?: readonly AuthzReason[];
};

export type AuthorizeCall = {
  readonly ctx: TrustedContext;
  readonly action: PermissionKey;
  readonly resource: ResourceRef;
  readonly facts: AuthzFacts | undefined;
  /** Whether the caller passed its transaction. */
  readonly inTx: boolean;
  readonly controlled: boolean;
};

type Rule = { readonly allowed: true } | ({ readonly allowed: false } & FakeDenial);

const ruleKey = (action: PermissionKey, resource?: ResourceRef) =>
  resource === undefined ? `${action}|*` : `${action}|${resource.kind}:${resource.id}`;

/**
 * Scripted {@link AuthorizationService} for kernel tests. Rules match a permission on one resource
 * or on any; unscripted checks are denied (`FORBIDDEN`, `NO_GRANT`). `fail()` rejects and
 * `delay()` holds every decision. Only `authorize` is scripted.
 */
export class FakeAuthorizationService implements AuthorizationService {
  static readonly POLICY_VERSION_ID = 'apv_test_1';
  readonly calls: AuthorizeCall[] = [];
  readonly #rules = new Map<string, Rule>();
  #error: Error | null = null;
  #delayMs = 0;

  allow(action: PermissionKey, resource?: ResourceRef): this {
    this.#rules.set(ruleKey(action, resource), { allowed: true });
    return this;
  }

  deny(action: PermissionKey, denial: FakeDenial = {}, resource?: ResourceRef): this {
    this.#rules.set(ruleKey(action, resource), { allowed: false, ...denial });
    return this;
  }

  fail(error: Error | null): this {
    this.#error = error;
    return this;
  }

  delay(ms: number): this {
    this.#delayMs = ms;
    return this;
  }

  async authorize(
    ctx: TrustedContext,
    action: PermissionKey,
    resource: ResourceRef,
    facts?: AuthzFacts,
    scope?: AuthorizationScope,
  ): Promise<AuthzDecision> {
    this.calls.push({
      ctx,
      action,
      resource,
      facts,
      inTx: scope !== undefined,
      controlled: scope?.controlled ?? false,
    });
    if (this.#delayMs > 0) {
      const ms = this.#delayMs;
      await new Promise((resolve) => setTimeout(resolve, ms));
    }
    if (this.#error !== null) throw this.#error;
    const rule = this.#rules.get(ruleKey(action, resource)) ??
      this.#rules.get(ruleKey(action)) ?? { allowed: false };
    const base = {
      policyVersionId: FakeAuthorizationService.POLICY_VERSION_ID,
      evaluatedPrincipal: evaluatedPrincipalOf(ctx.principal),
    };
    return rule.allowed
      ? { ...base, allowed: true, reasons: ['GRANT_VIA_ROLE'] }
      : {
          ...base,
          allowed: false,
          code: rule.code ?? 'FORBIDDEN',
          reasons: rule.reasons ?? ['NO_GRANT'],
        };
  }

  getMyCapabilities(): Promise<CapabilityMap> {
    return Promise.reject(new Error('FakeAuthorizationService.getMyCapabilities is not scripted'));
  }

  resolveRoleMapping(): Promise<ResolvedPrincipals> {
    return Promise.reject(new Error('FakeAuthorizationService.resolveRoleMapping is not scripted'));
  }
}
