import type { GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import type { JiraOperation } from './operation.js';
import { clampCount, isGatewayCode } from './operation.js';
import { collectOffsetPages } from './paging.js';
import {
  JIRA_PATHS,
  NUMERIC_ID,
  PROJECT_KEY,
  isMatch,
  requireMatch,
  requireText,
} from './paths.js';
import {
  myPermissionsSchema,
  offsetPage,
  zJiraFieldDefs,
  zJiraIssueTypes,
  zProjectIssueSecurityScheme,
  zJiraProject,
  zServerInfo,
} from './schemas.js';
import { JIRA_PROJECT_PERMISSIONS } from './types.js';
import type {
  JiraFieldDef,
  JiraIssueType,
  JiraPage,
  JiraProject,
  JiraProjectPermission,
} from './types.js';

/**
 * Configuration reads (design §4.1): projects, fields and issue types for rule targets and the
 * work-item configuration UI, the caller's project permissions, and the health probe.
 */

/** Project search pages; Jira serves at most 50 per page. [VERIFY: SPK-03 Q02] */
export const JIRA_PROJECT_LIST_PAGE_SIZE = Object.freeze({ default: 50, max: 50 });
export const JIRA_PROJECT_LIST_CAP = Object.freeze({ default: 200, max: 1_000 });
const PROJECT_QUERY_MAX = 200;

/** One project by numeric ID or key; a missing or invisible project is `NOT_FOUND`. */
export async function getProject(
  op: JiraOperation,
  projectIdOrKey: string,
): Promise<{ project: JiraProject; meta: GatewayMeta }> {
  const ref = isMatch(projectIdOrKey, NUMERIC_ID)
    ? projectIdOrKey
    : requireMatch(projectIdOrKey, PROJECT_KEY);
  const result = await op.execute({
    product: 'JIRA',
    method: 'GET',
    path: JIRA_PATHS.project(ref),
    operation: 'jira.getProject',
    kind: 'READ',
    schema: zJiraProject,
  });
  return { project: result.value, meta: result.meta };
}

/** Projects the caller can see, optionally filtered by name or key text, up to the cap. */
export function listProjects(
  op: JiraOperation,
  q: { readonly query?: string; readonly pageSize?: number; readonly maxResults?: number },
): Promise<JiraPage<JiraProject>> {
  const query = q.query === undefined ? '' : requireText(q.query, 0, PROJECT_QUERY_MAX);
  const { default: sizeDefault, max: sizeMax } = JIRA_PROJECT_LIST_PAGE_SIZE;
  const pageSize = clampCount(q.pageSize, sizeDefault, 1, sizeMax);
  const cap = clampCount(q.maxResults, JIRA_PROJECT_LIST_CAP.default, 1, JIRA_PROJECT_LIST_CAP.max);
  return collectOffsetPages(op, {
    pageSize,
    cap,
    key: (project) => project.id,
    fetch: (startAt, maxResults) =>
      op.execute({
        product: 'JIRA',
        method: 'GET',
        path: JIRA_PATHS.projectSearch,
        query: {
          startAt: String(startAt),
          maxResults: String(maxResults),
          orderBy: 'key',
          ...(query === '' ? {} : { query }),
        },
        operation: 'jira.listProjects',
        kind: 'READ',
        schema: offsetPage(zJiraProject),
      }),
  });
}

/** Every field definition on the site, system and custom. */
export async function getFields(
  op: JiraOperation,
): Promise<{ fields: JiraFieldDef[]; meta: GatewayMeta }> {
  const result = await op.execute({
    product: 'JIRA',
    method: 'GET',
    path: JIRA_PATHS.fields,
    operation: 'jira.getFields',
    kind: 'READ',
    schema: zJiraFieldDefs,
  });
  return { fields: result.value, meta: result.meta };
}

/** The issue types a project offers (rule targets, design §3.1.1). */
export async function getIssueTypesForProject(
  op: JiraOperation,
  projectId: string,
): Promise<{ types: JiraIssueType[]; meta: GatewayMeta }> {
  const result = await op.execute({
    product: 'JIRA',
    method: 'GET',
    path: JIRA_PATHS.issueTypesForProject,
    query: { projectId: requireMatch(projectId, NUMERIC_ID) },
    operation: 'jira.getIssueTypesForProject',
    kind: 'READ',
    schema: zJiraIssueTypes,
  });
  return { types: result.value, meta: result.meta };
}

export type JiraPermissionQuery<P extends JiraProjectPermission> = {
  readonly projectId?: string;
  readonly issueId?: string;
  /** 1–2 of `JIRA_PROJECT_PERMISSIONS`. */
  readonly permissions: readonly P[];
};

const PROJECT_PERMISSIONS: ReadonlySet<string> = new Set(JIRA_PROJECT_PERMISSIONS);

/**
 * The caller's project permissions, globally or for one project or issue: the invoking user's as
 * the user, the app's own (permission gaps, design §3.4) as the app. A requested permission the
 * response leaves out fails the read instead of reading as not granted. [VERIFY: SPK-03 Q03]
 */
export async function getMyPermissions<P extends JiraProjectPermission>(
  op: JiraOperation,
  q: JiraPermissionQuery<P>,
): Promise<{ granted: Readonly<Record<P, boolean>>; meta: GatewayMeta }> {
  if (q.permissions.length === 0 || !q.permissions.every((p) => PROJECT_PERMISSIONS.has(p))) {
    throw new GatewayError('VALIDATION_FAILED');
  }
  const permissions = [...new Set(q.permissions)];
  const result = await op.execute({
    product: 'JIRA',
    method: 'GET',
    path: JIRA_PATHS.myPermissions,
    query: {
      permissions: permissions.join(','),
      ...(q.projectId === undefined ? {} : { projectId: requireMatch(q.projectId, NUMERIC_ID) }),
      ...(q.issueId === undefined ? {} : { issueId: requireMatch(q.issueId, NUMERIC_ID) }),
    },
    operation: 'jira.getMyPermissions',
    kind: 'READ',
    schema: myPermissionsSchema(permissions),
  });
  return { granted: result.value, meta: result.meta };
}

/**
 * Whether an issue-security scheme applies to a project, as the user. Jira answers 404 both for a
 * project without a scheme and for a project that does not exist, so read the project first: after
 * that, a 404 is `NONE`. Only Jira administrators may read the scheme; anyone else is refused
 * upstream (403, `SOURCE_ACCESS_DENIED`), which callers must not read as "none".
 */
export async function getProjectIssueSecurity(
  op: JiraOperation,
  projectId: string,
): Promise<{ scheme: 'NONE' | 'PRESENT'; meta: GatewayMeta }> {
  if (op.call.as !== 'USER') throw new GatewayError('FORBIDDEN');
  const id = requireMatch(projectId, NUMERIC_ID);
  try {
    const result = await op.execute({
      product: 'JIRA',
      method: 'GET',
      path: JIRA_PATHS.projectIssueSecurityScheme(id),
      operation: 'jira.getProjectIssueSecurity',
      kind: 'READ',
      schema: zProjectIssueSecurityScheme,
    });
    return { scheme: 'PRESENT', meta: result.meta };
  } catch (error) {
    if (isGatewayCode(error, 'NOT_FOUND')) return { scheme: 'NONE', meta: op.local() };
    throw error;
  }
}

/** The health probe (`HEALTH_PROBE`): any well-formed 2xx JSON object is healthy. */
export async function serverInfo(op: JiraOperation): Promise<{ ok: true; meta: GatewayMeta }> {
  const result = await op.execute({
    product: 'JIRA',
    method: 'GET',
    path: JIRA_PATHS.serverInfo,
    operation: 'jira.serverInfo',
    kind: 'READ',
    schema: zServerInfo,
  });
  return { ok: result.value, meta: result.meta };
}
