import type { JsonValue } from '@procedureos/contracts';
import type { GatewayCall, GatewayMeta } from '../call.js';
import {
  getFields,
  getIssueTypesForProject,
  getMyPermissions,
  getProjectIssueSecurity,
  getProject,
  listProjects,
  serverInfo,
} from './configuration.js';
import type { JiraPermissionQuery } from './configuration.js';
import type { JiraIssue, JiraSelectableField } from './fields.js';
import {
  findGroups,
  getUserGroups,
  getUsers,
  groupMembers,
  isSiteOrProductAdmin,
} from './identity.js';
import { createIssue, getIssue } from './issues.js';
import type { JiraCreateIssue, JiraIssueRef } from './issues.js';
import { beginOperation } from './operation.js';
import type { JiraClientDeps, JiraMethod, JiraOperation } from './operation.js';
import { getIssueProperty, setIssueProperty } from './properties.js';
import type { JiraPropertyKey } from './properties.js';
import { upsertRemoteLink } from './remote-links.js';
import type { JiraRemoteLink } from './remote-links.js';
import { searchJql, searchJqlPage, visibleIssueIds } from './search.js';
import type { JiraSearchPageQuery, JiraSearchPageResult, JiraSearchQuery } from './search.js';
import type {
  JiraFieldDef,
  JiraGroup,
  JiraIssueSummary,
  JiraIssueType,
  JiraPage,
  JiraProject,
  JiraProjectPermission,
  JiraUser,
} from './types.js';

/**
 * Typed Jira client (S15 design §4.1, T15-009). Every method runs through the request pipeline, so
 * the principal policy is evaluated before any I/O; each method also checks that it fits the call's
 * operation class (`JIRA_METHOD_CLASSES`). Input is validated before I/O (`VALIDATION_FAILED`).
 * Every refusal is a rejected promise, never a synchronous throw.
 */
export type JiraClient = {
  getIssue<const F extends JiraSelectableField = never>(
    ref: JiraIssueRef,
    fields: readonly F[],
  ): Promise<{ issue: JiraIssue<F>; meta: GatewayMeta }>;
  searchJql<const F extends JiraSelectableField = never>(
    q: JiraSearchQuery<F>,
  ): Promise<JiraPage<JiraIssue<F>>>;
  /** One search page with its `nextPageToken`, for callers that page and judge completeness. */
  searchJqlPage<const F extends JiraSelectableField = never>(
    q: JiraSearchPageQuery<F>,
  ): Promise<JiraSearchPageResult<F>>;
  /** Per-viewer filter via `id in (…)`; 1–100 IDs. */
  visibleIssueIds(
    issueIds: readonly string[],
  ): Promise<{ visible: JiraIssueSummary[]; meta: GatewayMeta }>;

  /** By numeric ID or key. */
  getProject(projectIdOrKey: string): Promise<{ project: JiraProject; meta: GatewayMeta }>;
  /** Default cap 200, at most 1,000; 50 per page. */
  listProjects(q: {
    readonly query?: string;
    readonly pageSize?: number;
    readonly maxResults?: number;
  }): Promise<JiraPage<JiraProject>>;
  getFields(): Promise<{ fields: JiraFieldDef[]; meta: GatewayMeta }>;
  getIssueTypesForProject(
    projectId: string,
  ): Promise<{ types: JiraIssueType[]; meta: GatewayMeta }>;
  getMyPermissions<const P extends JiraProjectPermission>(
    q: JiraPermissionQuery<P>,
  ): Promise<{ granted: Readonly<Record<P, boolean>>; meta: GatewayMeta }>;
  /** As the user only; Jira administrators only upstream (others get `SOURCE_ACCESS_DENIED`). */
  getProjectIssueSecurity(
    projectId: string,
  ): Promise<{ scheme: 'NONE' | 'PRESENT'; meta: GatewayMeta }>;
  /** `HEALTH_PROBE` only. */
  serverInfo(): Promise<{ ok: true; meta: GatewayMeta }>;

  /** 1–200 account IDs; unknown accounts are left out. */
  getUsers(accountIds: readonly string[]): Promise<{ users: JiraUser[]; meta: GatewayMeta }>;
  /** A user's groups by stable ID, at most 2,000 (`truncated` beyond). `IDENTITY_LOOKUP` only. */
  getUserGroups(
    accountId: string,
  ): Promise<{ groups: JiraGroup[]; truncated: boolean; meta: GatewayMeta }>;
  findGroups(q: {
    readonly query: string;
    readonly max?: number;
  }): Promise<{ groups: JiraGroup[]; meta: GatewayMeta }>;
  /** Active members; default cap 200. */
  groupMembers(
    groupId: string,
    page?: { readonly pageSize?: number; readonly maxResults?: number },
  ): Promise<JiraPage<JiraUser>>;
  /** As the user only; `IDENTITY_LOOKUP` only. */
  isSiteOrProductAdmin(): Promise<{ admin: boolean; meta: GatewayMeta }>;

  /** `WORK_ITEM_WRITE`; carries the intent property and fallback label. Never retried inline. */
  createIssue(
    req: JiraCreateIssue,
  ): Promise<{ issueId: string; issueKey: string; meta: GatewayMeta }>;
  /** `WORK_ITEM_WRITE`; upserts by `globalId`. */
  upsertRemoteLink(
    issueId: string,
    link: JiraRemoteLink,
  ): Promise<{ remoteLinkId: string; meta: GatewayMeta }>;
  /** `WORK_ITEM_WRITE` or `STATUS_REFLECTION_WRITE`; at most 32 KiB of JSON. */
  setIssueProperty(
    issueId: string,
    key: JiraPropertyKey,
    value: JsonValue,
  ): Promise<{ meta: GatewayMeta }>;
  /** `null` when Jira answers 404 (property or issue missing). */
  getIssueProperty(
    issueId: string,
    key: JiraPropertyKey,
  ): Promise<{ value: JsonValue | null; meta: GatewayMeta }>;
};

/** A Jira client bound to one call (`gateway.jira(call)`, design §4.1). */
export function createJiraClient(deps: JiraClientDeps, call: GatewayCall): JiraClient {
  /** Starts `method` on the next tick, so a refusal before I/O still rejects the promise. */
  const run = <T>(method: JiraMethod, body: (op: JiraOperation) => Promise<T>): Promise<T> =>
    Promise.resolve().then(() => body(beginOperation(deps, call, method)));

  return {
    getIssue: (ref, fields) => run('getIssue', (op) => getIssue(op, ref, fields)),
    searchJql: (q) => run('searchJql', (op) => searchJql(op, q)),
    searchJqlPage: (q) => run('searchJqlPage', (op) => searchJqlPage(op, q)),
    visibleIssueIds: (issueIds) => run('visibleIssueIds', (op) => visibleIssueIds(op, issueIds)),
    getProject: (projectIdOrKey) => run('getProject', (op) => getProject(op, projectIdOrKey)),
    listProjects: (q) => run('listProjects', (op) => listProjects(op, q)),
    getFields: () => run('getFields', (op) => getFields(op)),
    getIssueTypesForProject: (projectId) =>
      run('getIssueTypesForProject', (op) => getIssueTypesForProject(op, projectId)),
    getMyPermissions: (q) => run('getMyPermissions', (op) => getMyPermissions(op, q)),
    getProjectIssueSecurity: (projectId) =>
      run('getProjectIssueSecurity', (op) => getProjectIssueSecurity(op, projectId)),
    serverInfo: () => run('serverInfo', (op) => serverInfo(op)),
    getUsers: (accountIds) => run('getUsers', (op) => getUsers(op, accountIds)),
    getUserGroups: (accountId) => run('getUserGroups', (op) => getUserGroups(op, accountId)),
    findGroups: (q) => run('findGroups', (op) => findGroups(op, q)),
    groupMembers: (groupId, page) => run('groupMembers', (op) => groupMembers(op, groupId, page)),
    isSiteOrProductAdmin: () => run('isSiteOrProductAdmin', (op) => isSiteOrProductAdmin(op)),
    createIssue: (req) => run('createIssue', (op) => createIssue(op, req)),
    upsertRemoteLink: (issueId, link) =>
      run('upsertRemoteLink', (op) => upsertRemoteLink(op, issueId, link)),
    setIssueProperty: (issueId, key, value) =>
      run('setIssueProperty', (op) => setIssueProperty(op, issueId, key, value)),
    getIssueProperty: (issueId, key) =>
      run('getIssueProperty', (op) => getIssueProperty(op, issueId, key)),
  };
}
