import { GatewayError, jql } from '@procedureos/atlassian-gateway';
import type { GatewayCall, JiraClient } from '@procedureos/atlassian-gateway';
import type { Instant, TrustedContext } from '@procedureos/contracts';
import { JiraRegisterError } from '../../ports/jira-register.port.js';
import type { JiraIssue, JiraPrincipal, JiraRegisterPort } from '../../ports/jira-register.port.js';
import type { SiteSource } from './site-resolver.js';

/** The register scope an approved background (APP) read runs under (S15-DR-015). */
type RegisterScope = NonNullable<GatewayCall['registerScope']>;

export type GatewayJiraRegisterDeps = {
  /** The S15 gateway's Jira client for one call (`composeJiraClients`). */
  readonly jira: (
    call: GatewayCall,
  ) => Pick<
    JiraClient,
    'searchJqlPage' | 'getMyPermissions' | 'getFields' | 'getIssue' | 'getProject'
  >;
  /** The invoking request's trusted context; `undefined` outside a request. */
  readonly context: () => TrustedContext | undefined;
  /** The admin-approved scope of the running background read; APP calls fail closed without it. */
  readonly registerScope?: () => RegisterScope | undefined;
};

const CUSTOM = /^customfield_[0-9]{1,20}$/;
const NUMERIC = /^[0-9]{1,20}$/;

const DENIED_CODES: ReadonlySet<string> = new Set([
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'SOURCE_ACCESS_DENIED',
]);

/** Gateway failures the adapter understands (design §5.6); 401 and 403 are both a denial. */
function mapError(error: unknown): JiraRegisterError {
  if (error instanceof JiraRegisterError) return error;
  if (error instanceof GatewayError) {
    if (DENIED_CODES.has(error.code)) return new JiraRegisterError('SOURCE_ACCESS_DENIED');
    if (error.code === 'RATE_LIMITED') {
      return new JiraRegisterError(
        'RATE_LIMITED',
        error.retryAfterSeconds === undefined ? undefined : error.retryAfterSeconds * 1000,
      );
    }
    return new JiraRegisterError('SOURCE_UNAVAILABLE');
  }
  return new JiraRegisterError('SOURCE_UNAVAILABLE');
}

const isNotFound = (error: unknown): boolean =>
  error instanceof GatewayError && error.code === 'NOT_FOUND';

/** Only fields the gateway can select; a logical or unknown ID is never sent upstream. */
function selectable(fields: readonly string[]): `customfield_${number}`[] {
  return fields.filter((f) => CUSTOM.test(f)) as `customfield_${number}`[];
}

type GatewayIssue = {
  readonly id: string;
  readonly key: string;
  readonly projectId: string;
  readonly updatedAt: string;
  readonly fields: {
    readonly issuelinks?: readonly { issueId: string; type: string }[];
    readonly summary?: unknown;
  };
  readonly customFields: Readonly<Record<string, unknown>>;
};

/** What a direct read asks for: the links, and the title shown to the person who read it. */
const READ_FIELDS = ['issuelinks', 'summary'] as const;

function toIssue(issue: GatewayIssue): JiraIssue {
  const title = issue.fields.summary;
  return {
    id: issue.id,
    key: issue.key,
    projectId: issue.projectId,
    version: issue.updatedAt,
    fields: { ...issue.customFields, ...(typeof title === 'string' ? { summary: title } : {}) },
    links: issue.fields.issuelinks ?? [],
  };
}

/**
 * The register adapter's port over the S15 gateway (S05 design §4.6; IF-10). Every call names its
 * principal: USER calls run as the invoking user and need that user's own request context
 * (`CONTEXT_RESOLUTION_INTERACTIVE`); APP calls run as the app under an approved register scope
 * (`CONTEXT_REFRESH_BACKGROUND`) and fail closed without one. JQL is only what the adapter
 * rendered from a registered template. Only Jira administrators can read issue-security schemes,
 * so this per-viewer port reports `UNKNOWN` (the adapter then marks security `UNVERIFIED`) unless
 * an admin's attestation on the binding covers the register (T05-016 thin).
 */
function gatewayRunner(deps: GatewayJiraRegisterDeps) {
  const callFor = (principal: JiraPrincipal, deadline?: Instant): GatewayCall => {
    const ctx = deps.context();
    if (ctx === undefined) throw new JiraRegisterError('SOURCE_ACCESS_DENIED');
    if (principal.kind === 'USER') {
      const p = ctx.principal;
      const actsFor =
        p.type === 'USER' || p.type === 'AGENT_ON_BEHALF_OF_USER' ? p.accountId : null;
      if (actsFor !== principal.accountId) throw new JiraRegisterError('SOURCE_ACCESS_DENIED');
      return {
        ctx,
        operationClass: 'CONTEXT_RESOLUTION_INTERACTIVE',
        as: 'USER',
        ...(deadline === undefined ? {} : { deadlineAt: deadline }),
      };
    }
    const registerScope = deps.registerScope?.();
    if (registerScope === undefined) throw new JiraRegisterError('SOURCE_ACCESS_DENIED');
    return {
      ctx:
        ctx.principal.type === 'APP'
          ? ctx
          : { ...ctx, principal: { type: 'APP', reason: 'BACKGROUND_CONTEXT_REFRESH' } },
      operationClass: 'CONTEXT_REFRESH_BACKGROUND',
      as: 'APP',
      registerScope,
      ...(deadline === undefined ? {} : { deadlineAt: deadline }),
    };
  };
  const run = async <T>(
    principal: JiraPrincipal,
    deadline: Instant | undefined,
    body: (client: ReturnType<GatewayJiraRegisterDeps['jira']>) => Promise<T>,
  ): Promise<T> => {
    try {
      return await body(deps.jira(callFor(principal, deadline)));
    } catch (error) {
      throw mapError(error);
    }
  };

  return run;
}

/** Field list and project lookup as the principal, for the site resolver (`createSiteResolver`). */
export function gatewaySiteSource(deps: GatewayJiraRegisterDeps): SiteSource {
  const run = gatewayRunner(deps);
  return {
    fieldList: (principal) =>
      run(principal, undefined, async (client) => (await client.getFields()).fields),
    projectId: (principal, key) =>
      run(principal, undefined, async (client) => {
        try {
          return (await client.getProject(key)).project.id;
        } catch (error) {
          if (isNotFound(error)) return null;
          throw error;
        }
      }),
  };
}

export function gatewayJiraRegisterPort(deps: GatewayJiraRegisterDeps): JiraRegisterPort {
  const run = gatewayRunner(deps);
  return {
    search: (principal, request, deadline) =>
      run(principal, deadline, async (client) => {
        const page = await client.searchJqlPage({
          jql: jql.registeredTemplate(request.jql),
          fields: [...selectable(request.fields), 'issuelinks'],
          pageSize: request.pageSize,
          ...(request.pageToken === undefined ? {} : { pageToken: request.pageToken }),
        });
        return {
          issues: page.issues.map((i) => toIssue(i as unknown as GatewayIssue)),
          isLast: page.isLast,
          ...(page.nextPageToken === undefined ? {} : { nextPageToken: page.nextPageToken }),
        };
      }),

    myPermissions: (principal, projectIds, permissions) =>
      run(principal, undefined, async (client) => {
        const out: Record<string, boolean> = {};
        for (const projectId of projectIds) {
          if (!NUMERIC.test(projectId)) {
            out[projectId] = false;
            continue;
          }
          try {
            const { granted } = await client.getMyPermissions({
              projectId,
              permissions: permissions as never,
            });
            out[projectId] = Object.values(granted).every((v) => v);
          } catch (error) {
            // An unreadable or hidden project grants nothing; other failures surface.
            if (isNotFound(error)) out[projectId] = false;
            else throw error;
          }
        }
        return out;
      }),

    issueSecuritySchemes: (_principal, projectIds) =>
      Promise.resolve(Object.fromEntries(projectIds.map((id) => [id, 'UNKNOWN' as const]))),

    fieldMetadata: (principal, fieldIds) =>
      run(principal, undefined, async (client) => {
        const { fields } = await client.getFields();
        const known = new Set(fields.map((f) => f.id));
        return fieldIds.filter((id) => known.has(id));
      }),

    readIssues: (principal, issueIds) =>
      run(principal, undefined, async (client) => {
        const results: {
          issueId: string;
          result: 'FOUND' | 'NOT_FOUND' | 'DENIED';
          issue?: JiraIssue;
        }[] = [];
        for (const issueId of issueIds) {
          try {
            const { issue } = await client.getIssue({ issueId }, READ_FIELDS);
            results.push({
              issueId,
              result: 'FOUND',
              issue: toIssue(issue),
            });
          } catch (error) {
            if (isNotFound(error)) results.push({ issueId, result: 'NOT_FOUND' });
            else if (mapError(error).code === 'SOURCE_ACCESS_DENIED') {
              results.push({ issueId, result: 'DENIED' });
            } else throw error;
          }
        }
        return results;
      }),
  };
}
