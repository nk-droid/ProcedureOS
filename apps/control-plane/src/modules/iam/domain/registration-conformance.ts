import { CONTINUATIONS, permissionMeta } from '@procedureos/contracts';
import type {
  AtlassianOperationClass,
  PermissionKey,
  PrincipalPolicyRule,
  PrincipalType,
} from '@procedureos/contracts';
import { operationClassOf, permissionRule, ruleAdmits } from './evaluator/principal-gate.js';

export type RegistrationKind = 'COMMAND' | 'QUERY';

/** What the conformance check reads of one registered command or query. */
export type Registration = {
  readonly kind: RegistrationKind;
  readonly name: string;
  /** `null` for `AUTHENTICATED_ONLY`, which the kernel accepts from its diagnostics only. */
  readonly permission: PermissionKey | null;
  /** As declared; a controlled permission makes the check controlled too (S03-DR-034). */
  readonly controlled: boolean;
  readonly allowedPrincipals: readonly PrincipalType[];
  /** The registration resolves its target at S8 instead of being authorized on the tenant. */
  readonly resolvesResource: boolean;
};

type Named = { readonly kind: RegistrationKind; readonly name: string };

/** One way a registration breaks the principal policy (S03-DR-051). */
export type RegistrationViolation = Named &
  (
    | {
        /** It allows a principal type the policy never lets exercise its permission. */
        readonly problem: 'PRINCIPAL_DENIED';
        readonly principalType: PrincipalType;
        readonly operationClass: AtlassianOperationClass | null;
        readonly rule: PrincipalPolicyRule;
      }
    | {
        /** It allows `SYSTEM_JOB` without being the `CONTINUATIONS` command for its permission. */
        readonly problem: 'UNDECLARED_CONTINUATION';
      }
    | {
        /** Its permission never applies to the tenant, yet it names no resource to authorize. */
        readonly problem: 'RESOURCE_RESOLVER_MISSING';
        readonly permission: PermissionKey;
      }
  );

const isDeclaredContinuation = (registration: Registration): boolean =>
  registration.kind === 'COMMAND' &&
  CONTINUATIONS.some(
    (c) => c.command === registration.name && c.permission === registration.permission,
  );

/**
 * The IAM side of the startup conformance check (S03-DR-051, S03-AC-029): every principal type a
 * registration allows must be one the evaluator can let through for its permission (the same
 * `PRINCIPAL_POLICY` rules `authorize` applies), jobs only on declared continuations, and a
 * permission that never applies to the tenant needs a resource resolver. The kernel already
 * refuses a missing or unknown permission, `AUTHENTICATED_ONLY` from modules, empty or unknown
 * principal lists and controlled commands for anyone but `USER`; this check adds what only the
 * policy table and the catalog know. Returns every violation, in registration order.
 */
export function registrationViolations(
  registrations: readonly Registration[],
): RegistrationViolation[] {
  const violations: RegistrationViolation[] = [];
  for (const registration of registrations) {
    const { kind, name, permission } = registration;
    if (permission === null) continue;
    const meta = permissionMeta(permission);
    const controlled = registration.controlled || meta.controlled;
    for (const principalType of registration.allowedPrincipals) {
      const rule = permissionRule(principalType, permission, controlled);
      if (!ruleAdmits(principalType, rule)) {
        violations.push({
          kind,
          name,
          problem: 'PRINCIPAL_DENIED',
          principalType,
          operationClass: operationClassOf(permission, controlled),
          rule,
        });
      } else if (principalType === 'SYSTEM_JOB' && !isDeclaredContinuation(registration)) {
        violations.push({ kind, name, problem: 'UNDECLARED_CONTINUATION' });
      }
    }
    if (!registration.resolvesResource && !meta.resourceKinds.includes('TENANT')) {
      violations.push({ kind, name, problem: 'RESOURCE_RESOLVER_MISSING', permission });
    }
  }
  return violations;
}

/** One line per violation for the startup error; names and codes only. */
export function describeViolation(violation: RegistrationViolation): string {
  const subject = `${violation.kind === 'COMMAND' ? 'command' : 'query'} ${violation.name}`;
  if (violation.problem === 'PRINCIPAL_DENIED') {
    const row = violation.operationClass ?? 'its permission';
    return `${subject} allows ${violation.principalType}, which ${row} makes ${violation.rule}`;
  }
  if (violation.problem === 'UNDECLARED_CONTINUATION') {
    return `${subject} allows SYSTEM_JOB but is not a declared continuation`;
  }
  return `${subject} needs a resource resolver: ${violation.permission} never applies to the tenant`;
}
