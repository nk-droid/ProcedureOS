import { GatewayError } from '../errors/gateway-error.js';

/**
 * Jira REST endpoints and path parameters (S15-DR-019). Paths come only from these templates, with
 * validated, URI-encoded parameters; callers never supply a URL.
 *
 * SPK-03 has not run yet, so no endpoint below is confirmed on a real site. Each one is marked with
 * the spike question that settles it; the query parameters each endpoint takes are set by the one
 * client function that calls it, and response shapes live in `schemas.ts` and `fields.ts`.
 */

const segment = (value: string): string => encodeURIComponent(value);

export const JIRA_PATHS = Object.freeze({
  /** [VERIFY: SPK-03 Q02] */
  issue: (issueIdOrKey: string): string => `/rest/api/3/issue/${segment(issueIdOrKey)}`,
  /** [VERIFY: SPK-03 Q05] Accepts `properties` on create. */
  createIssue: '/rest/api/3/issue',
  /** Enhanced search with `nextPageToken`/`isLast` paging. [VERIFY: SPK-03 Q01] */
  searchJql: '/rest/api/3/search/jql',
  /** [VERIFY: SPK-03 Q02] */
  project: (projectIdOrKey: string): string => `/rest/api/3/project/${segment(projectIdOrKey)}`,
  /** Offset-paged (`startAt`, `isLast`). [VERIFY: SPK-03 Q02] */
  projectSearch: '/rest/api/3/project/search',
  /** [VERIFY: SPK-03 Q02] */
  fields: '/rest/api/3/field',
  /** [VERIFY: SPK-03 Q02] */
  issueTypesForProject: '/rest/api/3/issuetype/project',
  /** Project, issue and global permissions of the calling identity. [VERIFY: SPK-03 Q03, Q07] */
  myPermissions: '/rest/api/3/mypermissions',
  /**
   * One user by `accountId`. The bulk endpoint needs a repeated `accountId` parameter, which the
   * transport's single-valued query cannot carry, so `getUsers` fans out. [VERIFY: SPK-03 Q07]
   */
  user: '/rest/api/3/user',
  /** [VERIFY: SPK-03 Q07] */
  userGroups: '/rest/api/3/user/groups',
  /** [VERIFY: SPK-03 Q07] */
  groupsPicker: '/rest/api/3/groups/picker',
  /** Offset-paged (`startAt`, `isLast`), addressed by `groupId`. [VERIFY: SPK-03 Q07] */
  groupMembers: '/rest/api/3/group/member',
  /** POST upserts by `globalId`. [VERIFY: SPK-03 Q06] */
  remoteLinks: (issueId: string): string => `/rest/api/3/issue/${segment(issueId)}/remotelink`,
  /** [VERIFY: SPK-03 Q05] */
  issueProperty: (issueId: string, key: string): string =>
    `/rest/api/3/issue/${segment(issueId)}/properties/${segment(key)}`,
  /** [VERIFY: SPK-03 Q19] */
  serverInfo: '/rest/api/3/serverInfo',
  /**
   * The issue-security scheme of one project. Needs only `read:jira-work`, unlike the scheme
   * search (`manage:jira-configuration`). Jira administrators only: anyone else gets 403; a project
   * without a scheme answers 404 (live probe, 2026-12-18; SPK-03 Q04).
   */
  projectIssueSecurityScheme: (projectId: string): string =>
    `/rest/api/3/project/${segment(projectId)}/issuesecuritylevelscheme`,
});

/** Issue, project, issue-type and field IDs (S15-DR-019; ASCII digits only). */
export const NUMERIC_ID = /^[0-9]{1,20}$/;
export const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,254}-[0-9]{1,18}$/;
export const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,254}$/;
/** Atlassian account IDs, e.g. `557058:f58131cb-…` or a 24-character hex ID. [VERIFY: SPK-03 Q07] */
export const ACCOUNT_ID = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/;
/** Stable group IDs (S03-DR-024), usually UUIDs. [VERIFY: SPK-03 Q07] */
export const GROUP_ID = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$/;

/**
 * Whether `value` is a string matching `pattern`. `RegExp.test` would coerce anything else to a
 * string, and an object can read differently when checked and when used.
 */
export function isMatch(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

/** `value` if it is a string matching `pattern`; otherwise `VALIDATION_FAILED` before any I/O. */
export function requireMatch(value: unknown, pattern: RegExp): string {
  if (!isMatch(value, pattern)) throw new GatewayError('VALIDATION_FAILED');
  return value;
}

/** Control characters, line and paragraph separators, and unpaired surrogates. */
const UNSAFE_TEXT = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

/**
 * Single-line text a caller sends to Jira (a search term, a summary, a title): `min` to `max`
 * UTF-16 units with no control characters; `VALIDATION_FAILED` otherwise.
 */
export function requireText(value: unknown, min: number, max: number): string {
  if (
    typeof value !== 'string' ||
    value.length < min ||
    value.length > max ||
    UNSAFE_TEXT.test(value)
  ) {
    throw new GatewayError('VALIDATION_FAILED');
  }
  return value;
}

/** 1 to `max` validated identifiers (duplicates count), de-duplicated in first-seen order. */
export function requireIds(values: readonly unknown[], pattern: RegExp, max: number): string[] {
  if (values.length === 0 || values.length > max) throw new GatewayError('VALIDATION_FAILED');
  return [...new Set(values.map((value) => requireMatch(value, pattern)))];
}
