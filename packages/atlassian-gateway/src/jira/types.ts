import type { CoverageState, Instant } from '@procedureos/contracts';
import type { GatewayMeta } from '../call.js';

/** Jira result types (S15 design §4.1). Every result carries `meta` (S15-DR-028). */

/** `execution_issue_links.last_known_status_category` (design §3.3). */
export type JiraStatusCategory = 'TO_DO' | 'IN_PROGRESS' | 'DONE' | 'UNKNOWN';

/**
 * The fields every issue read returns. The numeric `id` is the identity; `key` and `projectKey`
 * are display caches that change when an issue moves (S15-DR-030).
 */
export type JiraIssueSummary = {
  readonly id: string;
  readonly key: string;
  readonly projectId: string;
  readonly projectKey: string;
  readonly statusName: string;
  readonly statusCategory: JiraStatusCategory;
  readonly updatedAt: Instant;
};

/**
 * A multi-page list result (design §4.1 `Page<T>`). `truncated` means the cap was reached while
 * Jira still had results; such a list is never complete (S15-DR-027, INV-05).
 */
export type JiraPage<T> = {
  readonly items: readonly T[];
  readonly resultCount: number;
  readonly truncated: boolean;
  readonly pagesFetched: number;
  /** `retrievedAt` of the first page (the oldest data); `durationMs` across all pages. */
  readonly meta: GatewayMeta;
};

/**
 * The coverage a consumer may claim for a list result (S15-AC-007): a truncated list is at best
 * `PARTIAL`, never `COMPLETE_WITHIN_DECLARED_SCOPE`.
 */
export function jiraPageCoverage(
  page: Pick<JiraPage<unknown>, 'truncated'>,
): Extract<CoverageState, 'COMPLETE_WITHIN_DECLARED_SCOPE' | 'PARTIAL'> {
  return page.truncated ? 'PARTIAL' : 'COMPLETE_WITHIN_DECLARED_SCOPE';
}

/** `tenant_users.account_type` (S03 design §3.4); anything else Jira reports is `unknown`. */
export type JiraAccountType = 'atlassian' | 'app' | 'customer' | 'unknown';

/**
 * A Jira user. `displayName` is omitted from app-mode identity lookups, which return account IDs
 * and status only (`IDENTITY_METADATA_ONLY`, design §5.1).
 */
export type JiraUser = {
  readonly accountId: string;
  readonly accountType: JiraAccountType;
  readonly active: boolean;
  readonly displayName?: string;
};

/** A group by stable ID (S03-DR-024); `name` is for display and omitted in app mode. */
export type JiraGroup = { readonly groupId: string; readonly name?: string };

export type JiraProject = {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly projectTypeKey?: string;
};

export type JiraFieldDef = {
  readonly id: string;
  readonly name: string;
  readonly custom: boolean;
  /** `schema.type`, e.g. `string`, `array`, `option`. */
  readonly schemaType?: string;
  /** `schema.custom` for custom fields, e.g. `com.atlassian.jira.plugin.system.customfieldtypes:select`. */
  readonly customType?: string;
};

export type JiraIssueType = {
  readonly id: string;
  readonly name: string;
  readonly subtask: boolean;
  readonly hierarchyLevel?: number;
};

/** Project permissions a caller may check (design §4.1). */
export const JIRA_PROJECT_PERMISSIONS = ['BROWSE_PROJECTS', 'CREATE_ISSUES'] as const;
export type JiraProjectPermission = (typeof JIRA_PROJECT_PERMISSIONS)[number];
