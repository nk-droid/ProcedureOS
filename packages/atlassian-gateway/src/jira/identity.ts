import { z } from 'zod';
import type { GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import type { JiraOperation } from './operation.js';
import { clampCount, isGatewayCode } from './operation.js';
import { collectOffsetPages, mapBounded } from './paging.js';
import {
  ACCOUNT_ID,
  GROUP_ID,
  JIRA_PATHS,
  requireIds,
  requireMatch,
  requireText,
} from './paths.js';
import { myPermissionsSchema, offsetPage, zJiraGroup, zJiraUser } from './schemas.js';
import type { JiraGroup, JiraPage, JiraUser } from './types.js';

/**
 * Identity lookups (operation class `IDENTITY_LOOKUP`, S03 design §12 P-09/P-10): users by account
 * ID, a user's groups, group search and members, and the caller's site/product-admin check. S03
 * consumes them for the principal directory, the group-membership cache (T03-015) and the
 * bootstrap administration claim (T03-016). Groups are addressed by stable ID (S03-DR-024).
 *
 * As the app, results carry IDs and status only (`IDENTITY_METADATA_ONLY`, design §5.1): display
 * names and group names are dropped, since app-mode identity data is never displayed.
 */

export const JIRA_GET_USERS_MAX = 200;
/** Lookups in flight at once for `getUsers`. */
const GET_USERS_CONCURRENCY = 4;
/** `tenant_users.group_memberships` holds at most this many group IDs (S03 design §3.4). */
export const JIRA_USER_GROUPS_MAX = 2_000;
export const JIRA_GROUP_SEARCH = Object.freeze({ default: 20, max: 100 });
/** Free text in a group search (S15-DR-020). */
const GROUP_QUERY_MAX = 200;
export const JIRA_GROUP_MEMBERS_PAGE_SIZE = Object.freeze({ default: 50, max: 50 });
/** S03 expands a group to at most 200 members (S03 design §5.6). */
export const JIRA_GROUP_MEMBERS_CAP = Object.freeze({ default: 200, max: 1_000 });
/** Global permissions that make a user a site or Jira product admin. [VERIFY: SPK-03 Q07] */
const ADMIN_PERMISSIONS = ['ADMINISTER', 'SYSTEM_ADMIN'] as const;

const metadataOnly = (op: JiraOperation): boolean => op.restriction === 'IDENTITY_METADATA_ONLY';

function shapeUser(op: JiraOperation, user: JiraUser): JiraUser {
  if (!metadataOnly(op)) return user;
  return { accountId: user.accountId, accountType: user.accountType, active: user.active };
}

/** Groups with a stable ID, names dropped in app mode; a group without an ID cannot be mapped. */
function shapeGroups(
  op: JiraOperation,
  groups: readonly z.infer<typeof zJiraGroup>[],
): JiraGroup[] {
  const shaped: JiraGroup[] = [];
  const seen = new Set<string>();
  for (const { groupId, name } of groups) {
    if (groupId === null || groupId === undefined || seen.has(groupId)) continue;
    seen.add(groupId);
    shaped.push(metadataOnly(op) ? { groupId } : { groupId, name });
  }
  return shaped;
}

/**
 * Users by account ID, in request order, one lookup each (see `JIRA_PATHS.user`). An account
 * Jira does not know (404) is left out: S03 treats a missing account as deactivated
 * (S03-DR-027). Any other failure fails the whole call.
 */
export async function getUsers(
  op: JiraOperation,
  accountIds: readonly string[],
): Promise<{ users: JiraUser[]; meta: GatewayMeta }> {
  const ids = requireIds(accountIds, ACCOUNT_ID, JIRA_GET_USERS_MAX);
  const found = await mapBounded(ids, GET_USERS_CONCURRENCY, async (accountId) => {
    try {
      return await op.execute({
        product: 'JIRA',
        method: 'GET',
        path: JIRA_PATHS.user,
        query: { accountId },
        operation: 'jira.getUser',
        kind: 'READ',
        // A different account in the body is an invalid body, not a match.
        schema: zJiraUser.refine((user) => user.accountId === accountId),
      });
    } catch (error) {
      if (isGatewayCode(error, 'NOT_FOUND')) return null;
      throw error;
    }
  });
  const first = found.find((result) => result !== null);
  return {
    users: found.flatMap((result) => (result === null ? [] : [shapeUser(op, result.value)])),
    meta: first === undefined ? op.local() : op.combine(first.meta),
  };
}

/**
 * The groups a user belongs to, for the S03 membership cache (S03-DR-025). `truncated` when the
 * user is in more than 2,000 groups; a truncated list never proves absence from a group.
 */
export async function getUserGroups(
  op: JiraOperation,
  accountId: string,
): Promise<{ groups: JiraGroup[]; truncated: boolean; meta: GatewayMeta }> {
  const id = requireMatch(accountId, ACCOUNT_ID);
  const result = await op.execute({
    product: 'JIRA',
    method: 'GET',
    path: JIRA_PATHS.userGroups,
    query: { accountId: id },
    operation: 'jira.getUserGroups',
    kind: 'READ',
    schema: z.array(zJiraGroup).max(10_000),
  });
  const groups = shapeGroups(op, result.value);
  return {
    groups: groups.slice(0, JIRA_USER_GROUPS_MAX),
    truncated: groups.length > JIRA_USER_GROUPS_MAX,
    meta: result.meta,
  };
}

/** Groups whose name matches `query` (free text, at most 200 characters). */
export async function findGroups(
  op: JiraOperation,
  q: { readonly query: string; readonly max?: number },
): Promise<{ groups: JiraGroup[]; meta: GatewayMeta }> {
  const query = requireText(q.query, 0, GROUP_QUERY_MAX);
  const max = clampCount(q.max, JIRA_GROUP_SEARCH.default, 1, JIRA_GROUP_SEARCH.max);
  const result = await op.execute({
    product: 'JIRA',
    method: 'GET',
    path: JIRA_PATHS.groupsPicker,
    query: { query, maxResults: String(max) },
    operation: 'jira.findGroups',
    kind: 'READ',
    schema: z.object({ groups: z.array(zJiraGroup).max(1_000) }),
  });
  return { groups: shapeGroups(op, result.value.groups).slice(0, max), meta: result.meta };
}

/**
 * Active members of a group by stable ID, up to the cap (default 200, S03 design §5.6);
 * `truncated` when the group has more.
 */
export function groupMembers(
  op: JiraOperation,
  groupId: string,
  page: { readonly pageSize?: number; readonly maxResults?: number } = {},
): Promise<JiraPage<JiraUser>> {
  const id = requireMatch(groupId, GROUP_ID);
  const { default: sizeDefault, max: sizeMax } = JIRA_GROUP_MEMBERS_PAGE_SIZE;
  const pageSize = clampCount(page.pageSize, sizeDefault, 1, sizeMax);
  const cap = clampCount(
    page.maxResults,
    JIRA_GROUP_MEMBERS_CAP.default,
    1,
    JIRA_GROUP_MEMBERS_CAP.max,
  );
  return collectOffsetPages(op, {
    pageSize,
    cap,
    key: (user) => user.accountId,
    fetch: async (startAt, maxResults) => {
      const result = await op.execute({
        product: 'JIRA',
        method: 'GET',
        path: JIRA_PATHS.groupMembers,
        query: {
          groupId: id,
          startAt: String(startAt),
          maxResults: String(maxResults),
          includeInactiveUsers: 'false',
        },
        operation: 'jira.groupMembers',
        kind: 'READ',
        schema: offsetPage(zJiraUser),
      });
      const values = result.value.values.map((user) => shapeUser(op, user));
      return { value: { values, isLast: result.value.isLast }, meta: result.meta };
    },
  });
}

/**
 * Whether the calling user administers the site or Jira (bootstrap claim, S03-DR-028). As the
 * user only: the app's own permissions say nothing about the caller. [VERIFY: SPK-03 Q07]
 */
export async function isSiteOrProductAdmin(
  op: JiraOperation,
): Promise<{ admin: boolean; meta: GatewayMeta }> {
  if (op.call.as !== 'USER') throw new GatewayError('FORBIDDEN');
  const result = await op.execute({
    product: 'JIRA',
    method: 'GET',
    path: JIRA_PATHS.myPermissions,
    query: { permissions: ADMIN_PERMISSIONS.join(',') },
    operation: 'jira.isSiteOrProductAdmin',
    kind: 'READ',
    schema: myPermissionsSchema(ADMIN_PERMISSIONS),
  });
  return {
    admin: ADMIN_PERMISSIONS.some((permission) => result.value[permission]),
    meta: result.meta,
  };
}
