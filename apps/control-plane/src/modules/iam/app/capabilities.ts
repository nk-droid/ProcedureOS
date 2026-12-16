import {
  MAX_CAPABILITY_RESOURCES,
  PERMISSION_CATALOG,
  PERMISSION_KEYS,
  evaluatedPrincipalOf,
  permissionMeta,
} from '@procedureos/contracts';
import type {
  AuthorizationService,
  AuthzDecision,
  AuthzFacts,
  CapabilityMap,
  CapabilityState,
  PermissionKey,
  ResourceKind,
  ResourceRef,
  TenantCapabilityState,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import type { Database } from '@procedureos/kernel';
import type { Reach } from '../domain/evaluator/evaluate.js';
import { explainDenial, readCheckOf } from '../domain/safe-denial.js';
import { EvaluationSession } from './evaluation-session.js';
import type { EvaluationDeps } from './evaluation-session.js';
import { refKey } from './facts-registry.js';
import type { FactsLoaderRegistry } from './facts-registry.js';
import { GroupsUnavailableError } from './identity-directory.js';

type ActionCapability = NonNullable<CapabilityMap['resources'][number]['actions'][PermissionKey]>;
type ResourceCapabilities = {
  ref: ResourceRef;
  actions: Partial<Record<PermissionKey, ActionCapability>>;
};

/** The permissions offered on each resource kind: every catalog permission for that kind. */
export const ACTIONS_BY_RESOURCE_KIND: ReadonlyMap<ResourceKind, readonly PermissionKey[]> =
  (() => {
    const actions = new Map<ResourceKind, PermissionKey[]>();
    for (const permission of PERMISSION_CATALOG) {
      for (const kind of permission.resourceKinds) {
        const list = actions.get(kind) ?? [];
        list.push(permission.key);
        actions.set(kind, list);
      }
    }
    return actions;
  })();

/** One `getMyCapabilities` call, for `pos_capabilities_duration_seconds`. */
export type CapabilitiesEvent = {
  readonly resourceCount: number;
  readonly durationMs: number;
};

export type CapabilitiesOptions = EvaluationDeps & {
  readonly db: Pick<Database, 'withReadTx'>;
  readonly facts: Pick<FactsLoaderRegistry, 'loadMany'>;
  readonly onCapabilities?: (event: CapabilitiesEvent) => void;
};

export type CapabilitiesRequest = {
  /** Also evaluate every catalog permission before any resource is named, for navigation. */
  readonly includeTenant?: boolean;
  /** The caller's read transaction; without one the service opens its own. */
  readonly tx?: Tx;
};

/** The capability a decision gives, with its static reason and whom to contact when denied. */
function capabilityOf(
  decision: AuthzDecision,
  permission: PermissionKey,
  facts: AuthzFacts,
): ActionCapability {
  if (decision.allowed) return { state: 'ALLOWED' };
  const { messageKey, remediation } = explainDenial({ decision, permission, facts });
  // REQUIRES_DELEGATION arrives with delegations (R2): until then no denial has a candidate.
  const state: CapabilityState = decision.code === 'SOD_VIOLATION' ? 'SOD_BLOCKED' : 'DENIED';
  return { state, reasonKey: messageKey, remediationRoleKey: remediation.roleKey };
}

/** A permission on other resources, by how far the caller's grants of it reach. */
const STATE_BY_REACH: Readonly<Record<Reach, TenantCapabilityState>> = {
  TENANT_WIDE: 'ALLOWED',
  SOME: 'CONDITIONAL',
  NONE: 'DENIED',
};

function distinct(refs: readonly ResourceRef[]): ResourceRef[] {
  const seen = new Map<string, ResourceRef>();
  for (const ref of refs) {
    const key = refKey(ref);
    if (!seen.has(key)) seen.set(key, { kind: ref.kind, id: ref.id });
  }
  return [...seen.values()];
}

/**
 * `getMyCapabilities` (S03 design §5.7, S03-DR-049): facts for up to 100 refs loaded in one batch
 * per kind, invisible or missing refs omitted alike (only counted), then every action of each
 * visible resource evaluated by the same path as `authorize`, without audit or decision metrics.
 * Advisory only: every command is authorized again. A controlled action whose group memberships
 * cannot be confirmed fresh is `INDETERMINATE`. With `includeTenant` every catalog permission is
 * also answered before any resource is named, so navigation can offer an area to whoever holds a
 * grant that admits at least one of its resources (S17-DR-018).
 */
export class CapabilitiesService implements Pick<AuthorizationService, 'getMyCapabilities'> {
  readonly #options: CapabilitiesOptions;

  constructor(options: CapabilitiesOptions) {
    this.#options = options;
  }

  async getMyCapabilities(
    ctx: TrustedContext,
    resources: readonly ResourceRef[],
    request: CapabilitiesRequest = {},
  ): Promise<CapabilityMap> {
    const started = performance.now();
    const includeTenant = request.includeTenant === true;
    try {
      return request.tx === undefined
        ? await this.#options.db.withReadTx(ctx, (tx) =>
            this.#evaluate(tx, ctx, resources, includeTenant),
          )
        : await this.#evaluate(request.tx, ctx, resources, includeTenant);
    } finally {
      this.#options.onCapabilities?.({
        resourceCount: resources.length,
        durationMs: performance.now() - started,
      });
    }
  }

  async #evaluate(
    tx: Tx,
    ctx: TrustedContext,
    requested: readonly ResourceRef[],
    includeTenant: boolean,
  ): Promise<CapabilityMap> {
    const session = await EvaluationSession.open(tx, ctx, this.#options, 'CACHED');
    const unique = distinct(requested);
    const refs = unique.slice(0, MAX_CAPABILITY_RESOURCES);
    const facts = await this.#options.facts.loadMany(tx, ctx, refs);

    const resources: ResourceCapabilities[] = [];
    for (const ref of refs) {
      const resourceFacts = facts.get(refKey(ref));
      if (resourceFacts === undefined) continue;
      if (!(await this.#visible(session, ctx, ref, resourceFacts))) continue;
      const actions: ResourceCapabilities['actions'] = {};
      for (const permission of ACTIONS_BY_RESOURCE_KIND.get(ref.kind) ?? []) {
        actions[permission] = await this.#capability(session, permission, ref, resourceFacts);
      }
      resources.push({ ref, actions });
    }

    const tenant: Partial<Record<PermissionKey, TenantCapabilityState>> = {};
    if (includeTenant) {
      for (const permission of PERMISSION_KEYS) {
        tenant[permission] = await this.#tenantCapability(session, ctx, permission);
      }
    }

    return {
      policyVersionId: session.policyVersionId,
      evaluatedAt: session.now,
      principal: evaluatedPrincipalOf(ctx.principal),
      tenant,
      resources,
      omittedCount: unique.length - resources.length,
    };
  }

  /**
   * A permission before any resource is named (S03 design §5.7 `includeTenant`, read by S17
   * navigation): decided on the tenant when it applies there, as `authorize` would; otherwise, or
   * when the tenant refuses a permission that also applies elsewhere, by how far the caller's
   * grants reach. It reads no resource, so it reveals none.
   */
  async #tenantCapability(
    session: EvaluationSession,
    ctx: TrustedContext,
    permission: PermissionKey,
  ): Promise<TenantCapabilityState> {
    const { resourceKinds, controlled } = permissionMeta(permission);
    const onTenant = resourceKinds.includes('TENANT');
    if (onTenant) {
      const ref: ResourceRef = { kind: 'TENANT', id: ctx.tenantId };
      const facts: AuthzFacts = { kind: 'TENANT', loadedAt: session.now, loadedBy: 'iam' };
      const { state } = await this.#capability(session, permission, ref, facts);
      if (state !== 'DENIED' || resourceKinds.length === 1) return state;
    }
    try {
      const reach = await session.reach(permission, controlled);
      // Refused on the tenant itself, so at most some of its other resources.
      return onTenant && reach !== 'NONE' ? 'CONDITIONAL' : STATE_BY_REACH[reach];
    } catch (error) {
      if (error instanceof GroupsUnavailableError) return 'INDETERMINATE';
      throw error;
    }
  }

  /** The same read check as safe denial, so a concealed resource is an omitted one. */
  async #visible(
    session: EvaluationSession,
    ctx: TrustedContext,
    ref: ResourceRef,
    facts: AuthzFacts,
  ): Promise<boolean> {
    const check = readCheckOf(ref, ctx.tenantId);
    if (check.kind !== 'CHECK') return check.kind === 'VISIBLE';
    const read = await session.decide(
      check.permission,
      ref,
      facts,
      permissionMeta(check.permission).controlled,
    );
    return read.allowed;
  }

  async #capability(
    session: EvaluationSession,
    permission: PermissionKey,
    ref: ResourceRef,
    facts: AuthzFacts,
  ): Promise<ActionCapability> {
    try {
      const controlled = permissionMeta(permission).controlled;
      return capabilityOf(
        await session.decide(permission, ref, facts, controlled),
        permission,
        facts,
      );
    } catch (error) {
      if (error instanceof GroupsUnavailableError) return { state: 'INDETERMINATE' };
      throw error;
    }
  }
}
