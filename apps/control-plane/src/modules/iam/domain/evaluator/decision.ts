import { canonicalize, evaluatedPrincipalOf, sha256Of } from '@procedureos/contracts';
import type {
  AuthzAuditFragment,
  AuthzDecision,
  AuthzFacts,
  AuthzGrantPathEntry,
  AuthzReason,
  AuthzTrace,
  Instant,
  PermissionKey,
  Principal,
  ResourceRef,
  Sha256,
} from '@procedureos/contracts';
import { factsDigest } from './facts.js';
import type { SodOutcome } from './sod.js';

/** The digest a decision records when no facts were available. */
export const NO_FACTS_DIGEST: Sha256 = sha256Of(canonicalize(null));

/** What one evaluation established; {@link assembleDecision} turns it into the decision. */
export type DecisionInput = {
  readonly allowed: boolean;
  readonly reasons: readonly AuthzReason[];
  /** Set on denials. */
  readonly code?: NonNullable<AuthzDecision['code']>;
  readonly principal: Principal;
  readonly permission: PermissionKey;
  readonly resource: ResourceRef;
  readonly controlled: boolean;
  readonly policyVersionId: string;
  readonly grantPath: readonly AuthzGrantPathEntry[];
  readonly sod: readonly SodOutcome[];
  /** The facts evaluated, `undefined` when there were none. */
  readonly facts: AuthzFacts | undefined;
  /** When the groups the evaluation consulted were synced; absent when it consulted none. */
  readonly groupsSyncedAt?: Instant;
  /** The delegator, when acting under a delegation (R2). */
  readonly onBehalfOfAccountId?: string;
  readonly viaDelegationId?: string;
  readonly now: Instant;
};

/**
 * The decision with its trace (S03 design §4.1, IAM-007): grant path, every SoD rule's result,
 * group freshness and the facts as a digest of their canonical form without load metadata. The
 * facts themselves never enter the decision, whatever their size.
 */
export function assembleDecision(input: DecisionInput): AuthzDecision {
  const { principal, now, groupsSyncedAt } = input;
  const freshness =
    groupsSyncedAt === undefined
      ? undefined
      : Math.max(0, Math.floor((Date.parse(now) - Date.parse(groupsSyncedAt)) / 1000));
  const trace: AuthzTrace = {
    permission: input.permission,
    resource: { kind: input.resource.kind, id: input.resource.id },
    principalType: principal.type,
    ...(input.onBehalfOfAccountId === undefined
      ? {}
      : { onBehalfOfAccountId: input.onBehalfOfAccountId }),
    controlled: input.controlled,
    grantPath: [...input.grantPath],
    sod: [...input.sod],
    factsDigest: input.facts === undefined ? NO_FACTS_DIGEST : factsDigest(input.facts),
    evaluatedAt: now,
    ...(freshness === undefined ? {} : { groupFreshnessSeconds: freshness }),
  };
  return {
    allowed: input.allowed,
    ...(input.code === undefined ? {} : { code: input.code }),
    policyVersionId: input.policyVersionId,
    evaluatedPrincipal: evaluatedPrincipalOf(principal),
    ...(input.viaDelegationId === undefined ? {} : { viaDelegationId: input.viaDelegationId }),
    reasons: [...input.reasons],
    trace,
  };
}

function grantPathEntry(entry: AuthzGrantPathEntry): AuthzGrantPathEntry {
  switch (entry.via) {
    case 'ROLE':
      return {
        via: 'ROLE',
        roleKey: entry.roleKey,
        scope: entry.scope,
        constraint: entry.constraint,
      };
    case 'GROUP':
      return { via: 'GROUP', groupId: entry.groupId, syncedAt: entry.syncedAt };
    case 'ROLE_MAPPING':
      return {
        via: 'ROLE_MAPPING',
        mappingKey: entry.mappingKey,
        memberDecisionGrant: entry.memberDecisionGrant,
      };
    case 'DELEGATION':
      return {
        via: 'DELEGATION',
        delegationId: entry.delegationId,
        delegatorAccountId: entry.delegatorAccountId,
      };
  }
}

/**
 * The authorization part of an audit event (S03-DR-046, IAM-007) for a decision with a trace;
 * `null` for a decision without one. Built field by field, so nothing beyond the contract's fields
 * reaches the audit: in particular the facts appear only as `factsDigest`. The S02 pipeline
 * embeds it for every mutating command and every denied query (with T02-019).
 */
export function authzAuditFragment(decision: AuthzDecision): AuthzAuditFragment | null {
  const { trace } = decision;
  if (trace === undefined) return null;
  return {
    decision: decision.allowed ? 'ALLOW' : 'DENY',
    allowed: decision.allowed,
    ...(decision.code === undefined ? {} : { code: decision.code }),
    policyVersionId: decision.policyVersionId,
    evaluatedPrincipal: decision.evaluatedPrincipal,
    ...(decision.viaDelegationId === undefined
      ? {}
      : { viaDelegationId: decision.viaDelegationId }),
    reasons: [...decision.reasons],
    permission: trace.permission,
    resource: { kind: trace.resource.kind, id: trace.resource.id },
    principalType: trace.principalType,
    ...(trace.onBehalfOfAccountId === undefined
      ? {}
      : { onBehalfOfAccountId: trace.onBehalfOfAccountId }),
    controlled: trace.controlled,
    grantPath: trace.grantPath.map(grantPathEntry),
    sod: trace.sod.map(({ rule, mode, result }) => ({ rule, mode, result })),
    factsDigest: trace.factsDigest,
    evaluatedAt: trace.evaluatedAt,
    ...(trace.groupFreshnessSeconds === undefined
      ? {}
      : { groupFreshnessSeconds: trace.groupFreshnessSeconds }),
  };
}
