/**
 * @procedureos/atlassian-gateway — the single policy point for Jira/Confluence/JSM calls (D-10).
 * Owner: S15 (IF-10). Runtime-agnostic: imports no control-plane code.
 */
export * from './call.js';
export { POLICY_VIOLATIONS_METRIC, POLICY_VIOLATION_EVENT, REQUEST_EVENT } from './hooks.js';
export type {
  BreakerTransitionSignal,
  GatewayHooks,
  GatewayRequestSignal,
  PolicyViolationSignal,
  RateLimitedSignal,
} from './hooks.js';
export * from './policy/operation-class.js';
export * from './policy/principal-policy.js';
export * from './policy/enforce.js';
export * from './errors/gateway-error.js';
export * from './errors/upstream-outcome.js';
export * from './errors/map-upstream.js';
export * from './http/scheduler.js';
export * from './http/backoff.js';
export * from './http/rate-limiter.js';
export * from './http/circuit-breaker.js';
export * from './http/size-guard.js';
export * from './http/json-body.js';
export * from './http/request.js';
export * from './transport/transport.js';
export * from './transport/token-provider.js';
export * from './transport/forge-remote.js';
// Confluence client and CQL builder (T15-010).
export * from './cql/builder.js';
export * from './policy/content-access.js';
export * from './confluence/types.js';
export * from './confluence/client.js';
// Jira client and JQL builder (T15-009).
export * from './jql/builder.js';
export { createJiraClient } from './jira/client.js';
export type { JiraClient } from './jira/client.js';
export { JIRA_METHOD_CLASSES } from './jira/operation.js';
export type { JiraClientDeps, JiraMethod } from './jira/operation.js';
export { JIRA_PROJECT_LIST_CAP, JIRA_PROJECT_LIST_PAGE_SIZE } from './jira/configuration.js';
export type { JiraPermissionQuery } from './jira/configuration.js';
export {
  JIRA_MAX_SELECTED_FIELDS,
  JIRA_STANDARD_FIELDS,
  JIRA_SUMMARY_FIELDS,
} from './jira/fields.js';
export type {
  JiraCustomFieldId,
  JiraIssue,
  JiraNamedRef,
  JiraSelectableField,
  JiraStandardField,
  JiraStandardFieldValues,
  JiraUserRef,
} from './jira/fields.js';
export { JIRA_CREATE_LIMITS } from './jira/issues.js';
export type { JiraCreateIssue, JiraIssueRef } from './jira/issues.js';
export {
  JIRA_INTENT_SEARCH_ALIAS,
  JIRA_PROPERTY_KEY,
  intentFallbackLabel,
  intentLookupJql,
} from './jira/properties.js';
export type { JiraPropertyKey, WorkItemIntent } from './jira/properties.js';
export type { JiraRemoteLink } from './jira/remote-links.js';
export {
  JIRA_GET_USERS_MAX,
  JIRA_GROUP_MEMBERS_CAP,
  JIRA_GROUP_MEMBERS_PAGE_SIZE,
  JIRA_GROUP_SEARCH,
  JIRA_USER_GROUPS_MAX,
} from './jira/identity.js';
export {
  JIRA_SEARCH_CAP,
  JIRA_SEARCH_PAGE_SIZE,
  JIRA_VISIBLE_ISSUE_IDS_MAX,
} from './jira/search.js';
export type { JiraSearchPageQuery, JiraSearchPageResult, JiraSearchQuery } from './jira/search.js';
export { JIRA_PROJECT_PERMISSIONS, jiraPageCoverage } from './jira/types.js';
export type {
  JiraAccountType,
  JiraFieldDef,
  JiraGroup,
  JiraIssueSummary,
  JiraIssueType,
  JiraPage,
  JiraProject,
  JiraProjectPermission,
  JiraStatusCategory,
  JiraUser,
} from './jira/types.js';
