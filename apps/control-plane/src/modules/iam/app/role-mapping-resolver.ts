import { ROLE_MAPPING_KEY_PATTERN } from '@procedureos/contracts';
import type {
  AuthorizationService,
  Instant,
  ResolvedPrincipals,
  RoleMappingPreview,
  RoleMappingStatus,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { KernelError } from '@procedureos/kernel';
import type { Database } from '@procedureos/kernel';
import type { CompiledMapping } from '../domain/evaluator/compiled-policy.js';
import { NO_POLICY_VERSION } from '../domain/evaluator/evaluate.js';
import { activeAt } from '../domain/evaluator/facts.js';
import { readDirectoryRecords, readMemberDisplayNames } from '../infra/directory-repository.js';
import type { DirectoryRecord } from '../infra/directory-repository.js';
import type { PolicyStore } from './policy-store.js';

/** Groups one resolution expands at most; the rest stay unexpanded and make it `PARTIAL`. */
export const MAX_EXPANDED_GROUPS = 20;
/** Members listed per expanded group; a larger group is `truncated` (S03-DR-038). */
export const MAX_GROUP_MEMBERS = 200;
/** Groups expanded at once. */
const EXPANSION_CONCURRENCY = 4;

/** One member of an Atlassian group, as the gateway lists it. */
export type GroupMember = {
  readonly accountId: string;
  readonly accountType: DirectoryRecord['accountType'];
  readonly active: boolean;
  /** Present only when the caller may read names (as a user). */
  readonly displayName?: string;
};

export type GroupMemberList = {
  readonly members: readonly GroupMember[];
  readonly truncated: boolean;
};

/** Lists a group's members (at most {@link MAX_GROUP_MEMBERS}) on behalf of `ctx`. */
export type GroupMemberSource = {
  membersOf(ctx: TrustedContext, groupId: string): Promise<GroupMemberList>;
};

/** One resolution, for `pos_role_mapping_resolutions_total`. */
export type RoleMappingResolutionEvent = {
  readonly status: RoleMappingStatus;
  readonly expanded: boolean;
};

export type RoleMappingResolverOptions = {
  readonly db: Pick<Database, 'withReadTx'>;
  readonly policies: Pick<PolicyStore, 'cached'>;
  /** Without it `expandGroups` expands nothing and the resolution is `PARTIAL`. */
  readonly groups?: GroupMemberSource;
  readonly onResolution?: (event: RoleMappingResolutionEvent) => void;
};

export type RoleMappingRequest = {
  /** List each group's members through the gateway (S11 candidate lists, previews). */
  readonly expandGroups?: boolean;
  /** Read in this transaction (a query's); otherwise in a read-only one of the resolver's own. */
  readonly tx?: Tx;
};

type ResolvedUser = ResolvedPrincipals['users'][number] & { readonly displayName?: string };
type ResolvedGroup = ResolvedPrincipals['groups'][number] & { readonly displayName?: string };

/** The mapping's members valid at `at`, by principal ID, with the decision grant of any row. */
type Members = {
  readonly users: ReadonlyMap<string, boolean>;
  readonly groups: ReadonlyMap<string, boolean>;
};

type Expansion = {
  readonly listed: ReadonlyMap<string, GroupMemberList>;
  /** Groups left unexpanded: failed, or past {@link MAX_EXPANDED_GROUPS}. */
  readonly missing: ReadonlySet<string>;
};

const NO_EXPANSION: Expansion = { listed: new Map(), missing: new Set() };
const NO_NAMES: ReadonlyMap<string, string> = new Map();

function membersAt(mapping: CompiledMapping, at: Instant): Members {
  const users = new Map<string, boolean>();
  const groups = new Map<string, boolean>();
  for (const member of mapping.members) {
    if (!activeAt(member, at)) continue;
    const byId = member.principal.type === 'USER' ? users : groups;
    byId.set(
      member.principal.id,
      (byId.get(member.principal.id) ?? false) || member.memberDecisionGrant,
    );
  }
  return { users, groups };
}

/** Atlassian accounts only; an account the directory has not seen yet counts as active. */
function directoryActive(record: DirectoryRecord | undefined): boolean {
  return record === undefined || (record.status === 'ACTIVE' && record.accountType === 'atlassian');
}

/** Runs `fn` over `items`, at most `limit` at a time. */
async function eachLimited<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  // The workers share one iterator: each `next()` hands out a different item.
  const pending = items.values();
  const worker = async (): Promise<void> => {
    for (const item of pending) await fn(item);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

/**
 * `resolveRoleMapping` (IF-09, S03 design §5.6, S03-DR-037/038): who a role mapping names at `at`
 * in the cached policy version, direct users and groups, and on request the members of up to
 * {@link MAX_EXPANDED_GROUPS} groups. An unknown or archived key is `UNMAPPED`, which consumers
 * treat as a block (fail closed); no member valid at `at` is `EMPTY`; a group that could not be
 * expanded makes it `PARTIAL`. A key that is not in its lowercase form is `VALIDATION_FAILED`.
 * Authorization never needs this: the evaluator checks the acting user's own groups (§5.3).
 */
export class RoleMappingResolver implements Pick<AuthorizationService, 'resolveRoleMapping'> {
  readonly #options: RoleMappingResolverOptions;

  constructor(options: RoleMappingResolverOptions) {
    this.#options = options;
  }

  async resolveRoleMapping(
    ctx: TrustedContext,
    mappingKey: string,
    at: Instant,
    request: RoleMappingRequest = {},
  ): Promise<ResolvedPrincipals> {
    return this.#resolve(ctx, mappingKey, at, request, false);
  }

  /** `previewRoleMapping`: the resolution with cached or caller-readable display names. */
  async previewRoleMapping(
    ctx: TrustedContext,
    mappingKey: string,
    at: Instant,
    request: RoleMappingRequest = {},
  ): Promise<RoleMappingPreview> {
    return this.#resolve(ctx, mappingKey, at, request, true);
  }

  async #resolve(
    ctx: TrustedContext,
    mappingKey: string,
    at: Instant,
    request: RoleMappingRequest,
    withNames: boolean,
  ): Promise<RoleMappingPreview> {
    if (!ROLE_MAPPING_KEY_PATTERN.test(mappingKey)) {
      throw new KernelError('VALIDATION_FAILED', 'role-mapping keys are lowercase (S03-DR-037)');
    }
    const expand = request.expandGroups === true;
    const { policyVersionId, mapping } = await this.#read(ctx, request.tx, async (tx) => {
      const { policy } = await this.#options.policies.cached(tx, ctx.tenantId);
      return {
        policyVersionId: policy?.versionId ?? NO_POLICY_VERSION,
        mapping: policy?.mappings.get(mappingKey),
      };
    });
    const base = { mappingKey, policyVersionId, resolvedAt: at };
    if (mapping === undefined) {
      this.#report('UNMAPPED', expand);
      return { ...base, status: 'UNMAPPED', requiredPermissions: [], users: [], groups: [] };
    }

    const members = membersAt(mapping, at);
    const expansion = expand ? await this.#expand(ctx, members.groups) : NO_EXPANSION;
    const accountIds = new Set(members.users.keys());
    for (const list of expansion.listed.values()) {
      for (const member of list.members) accountIds.add(member.accountId);
    }
    const { records, names } = await this.#read(ctx, request.tx, async (tx) => ({
      records: await readDirectoryRecords(tx, ctx.tenantId, [...accountIds]),
      names: withNames ? await readMemberDisplayNames(tx, ctx.tenantId, mapping.id) : NO_NAMES,
    }));

    const users = new Map<string, ResolvedUser>();
    const userName = (accountId: string, listed?: string) =>
      withNames
        ? (listed ?? records.get(accountId)?.displayName ?? names.get(`USER:${accountId}`))
        : undefined;
    for (const [accountId, memberDecisionGrant] of members.users) {
      const displayName = userName(accountId);
      users.set(accountId, {
        accountId,
        via: 'DIRECT',
        memberDecisionGrant,
        active: directoryActive(records.get(accountId)),
        ...(displayName === undefined ? {} : { displayName }),
      });
    }
    // A user in several groups is listed through one with a decision grant, as the evaluator does.
    const byGrant = [...members.groups].sort(([, a], [, b]) => Number(b) - Number(a));
    for (const [groupId, memberDecisionGrant] of byGrant) {
      for (const member of expansion.listed.get(groupId)?.members ?? []) {
        if (users.has(member.accountId)) continue;
        const displayName = userName(member.accountId, member.displayName);
        users.set(member.accountId, {
          accountId: member.accountId,
          via: 'GROUP',
          groupId,
          memberDecisionGrant,
          active:
            member.active &&
            member.accountType === 'atlassian' &&
            directoryActive(records.get(member.accountId)),
          ...(displayName === undefined ? {} : { displayName }),
        });
      }
    }

    const groups: ResolvedGroup[] = [...members.groups].map(([groupId, memberDecisionGrant]) => {
      const listed = expansion.listed.get(groupId);
      const displayName = withNames ? names.get(`GROUP:${groupId}`) : undefined;
      return {
        groupId,
        memberDecisionGrant,
        expanded: listed !== undefined,
        truncated: listed?.truncated ?? false,
        ...(displayName === undefined ? {} : { displayName }),
      };
    });

    const status: RoleMappingStatus =
      members.users.size === 0 && members.groups.size === 0
        ? 'EMPTY'
        : expansion.missing.size > 0
          ? 'PARTIAL'
          : 'RESOLVED';
    this.#report(status, expand);
    return {
      ...base,
      mappingId: mapping.id,
      status,
      requiredPermissions: mapping.requiredPermissions,
      users: [...users.values()],
      groups,
    };
  }

  /** Lists the first {@link MAX_EXPANDED_GROUPS} groups' members; a failure leaves one missing. */
  async #expand(ctx: TrustedContext, groups: ReadonlyMap<string, boolean>): Promise<Expansion> {
    const ids = [...groups.keys()];
    const listed = new Map<string, GroupMemberList>();
    const missing = new Set(ids.slice(MAX_EXPANDED_GROUPS));
    const source = this.#options.groups;
    if (source === undefined) return { listed, missing: new Set(ids) };
    await eachLimited(ids.slice(0, MAX_EXPANDED_GROUPS), EXPANSION_CONCURRENCY, async (groupId) => {
      try {
        listed.set(groupId, await source.membersOf(ctx, groupId));
      } catch {
        missing.add(groupId);
      }
    });
    return { listed, missing };
  }

  #read<T>(ctx: TrustedContext, tx: Tx | undefined, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return tx === undefined ? this.#options.db.withReadTx(ctx, fn) : fn(tx);
  }

  #report(status: RoleMappingStatus, expanded: boolean): void {
    this.#options.onResolution?.({ status, expanded });
  }
}
