import {
  MAX_PRINCIPAL_SEARCH_RESULTS,
  SearchPrincipalsParams,
  SearchPrincipalsResult,
} from '@procedureos/contracts';
import type {
  AccountType,
  SearchPrincipalsResult as Result,
  TrustedContext,
} from '@procedureos/contracts';
import { defineQuery } from '@procedureos/kernel';
import { searchTenantUsers } from '../../infra/role-assignment-repository.js';
import { accountTypeOf } from './views.js';

/** A user as Atlassian shows them to the caller. */
export type AtlassianUser = {
  readonly accountId: string;
  readonly accountType: AccountType;
  readonly active: boolean;
  readonly displayName?: string;
};

/** An Atlassian group by stable ID (S03-DR-024), named as the caller may see it. */
export type AtlassianGroup = { readonly groupId: string; readonly displayName?: string };

/**
 * Where `searchPrincipals` looks beyond the tenant's directory: Atlassian, through the S15 gateway
 * as the calling user [VERIFY: SPK-03]. Both throw when Atlassian cannot answer.
 */
export type PrincipalSearchSource = {
  findGroups(ctx: TrustedContext, query: string, max: number): Promise<readonly AtlassianGroup[]>;
  /** The account, or `null` when Atlassian does not know it (or the caller may not see it). */
  findUser(ctx: TrustedContext, accountId: string): Promise<AtlassianUser | null>;
};

/**
 * A query worth an Atlassian account lookup: shaped like an account ID and long enough to be one
 * (24-hex and `557058:<uuid>` IDs are). The gateway has no user search by name yet.
 */
const ACCOUNT_ID_LIKE = /^(?=.*\d)[A-Za-z0-9][A-Za-z0-9:_-]{11,127}$/;

/**
 * `searchPrincipals` (S03 design §4.6): people and groups an administrator can assign roles to.
 * Users come from the tenant's directory (account-ID prefix or display name) and, for a query
 * shaped like an account ID, from Atlassian; groups from Atlassian's group search. Atlassian is
 * asked as the calling user, so it shows what their own permissions allow; when it cannot answer
 * the directory half still does, with `atlassian: 'UNAVAILABLE'`. `roles.manage`, users only.
 */
export function searchPrincipalsQuery(source: PrincipalSearchSource | undefined) {
  return defineQuery({
    name: 'searchPrincipals',
    params: SearchPrincipalsParams,
    kind: 'GET',
    result: SearchPrincipalsResult,
    permission: 'roles.manage',
    allowedPrincipals: ['USER'],

    async handler({ trusted, tx }, { query }): Promise<Result> {
      const text = query.trim();
      const known = await searchTenantUsers(tx, trusted.tenantId, {
        text,
        limit: MAX_PRINCIPAL_SEARCH_RESULTS,
      });
      const users: Result['users'][number][] = known.map((user) => ({
        accountId: user.accountId,
        ...(user.displayName === null ? {} : { displayName: user.displayName }),
        accountType: accountTypeOf(user.accountType),
        active: user.status === 'ACTIVE',
        source: 'DIRECTORY',
      }));
      if (source === undefined) return { users, groups: [], atlassian: 'UNAVAILABLE' };

      try {
        const found = await source.findGroups(trusted, text, MAX_PRINCIPAL_SEARCH_RESULTS);
        const groups = found.slice(0, MAX_PRINCIPAL_SEARCH_RESULTS).map((group) => ({
          groupId: group.groupId,
          ...(group.displayName === undefined ? {} : { displayName: group.displayName }),
        }));
        if (ACCOUNT_ID_LIKE.test(text) && !users.some((user) => user.accountId === text)) {
          const user = await source.findUser(trusted, text);
          if (user !== null) {
            users.unshift({ ...user, source: 'ATLASSIAN' });
            users.splice(MAX_PRINCIPAL_SEARCH_RESULTS);
          }
        }
        return { users, groups, atlassian: 'OK' };
      } catch {
        return { users, groups: [], atlassian: 'UNAVAILABLE' };
      }
    },
  });
}
