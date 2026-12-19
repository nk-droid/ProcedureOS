import { GatewayError, jqlText } from '@procedureos/atlassian-gateway';
import type {
  GatewayCall,
  GatewayMeta,
  JiraClient,
  JiraFieldDef,
  JiraIssueSummary,
  JiraProject,
  JiraUser,
} from '@procedureos/atlassian-gateway';
import type { Clock, Instant } from '@procedureos/contracts';
import { SAMPLE_ADMIN_ACCOUNT, SAMPLE_DIRECTORY } from '../domain/personas.js';

/*
 * The sample workspace's Jira (judge path A1): the Northstar quality register of the S19 fixtures
 * (`fixtures/manufacturing/jira`), as a site would hold it. SYNTHETIC — Northstar demo. Every
 * sample context resolves against it, so nothing in a sample workspace ever reads the person's
 * own Jira: the gateway refuses sample calls (`SampleWorkspaceCallError`).
 */

export const SAMPLE_PROJECT: JiraProject = {
  id: '10001',
  key: 'NSQ',
  name: 'Northstar Supplier Quality (sample)',
};

/** One register issue as the fixture holds it: values keyed by the site's field ID. */
export type SampleRegisterIssue = {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly updatedAt: Instant;
  readonly fields: Readonly<Record<string, readonly string[]>>;
};

const UPDATED_AT = '2026-12-16T09:00:00.000Z' as Instant;

/** The supplier sites of the sample world; each has one open finding, so each is its own scope. */
export const SAMPLE_SITES: readonly string[] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(
  (n) => `SUP-ACME-SITE-0${String(n)}`,
);

/** The Jira ID of the open finding at a site: NCR-204 at site 01, NCR-211… at the others. */
export function findingIdOf(site: string): string {
  const index = SAMPLE_SITES.indexOf(site);
  if (index < 0) throw new Error(`no sample site ${site}`);
  return index === 0 ? '10204' : String(10210 + index);
}

/** The qualification requests the sample runs start from (the issue panel's issues). */
export const SAMPLE_REQUESTS = [
  { key: 'QR-101', issueId: '10101', site: 'SUP-ACME-SITE-01' },
  { key: 'QR-102', issueId: '10102', site: 'SUP-ACME-SITE-02' },
  { key: 'QR-103', issueId: '10103', site: 'SUP-ACME-SITE-03' },
] as const;

export type SampleJiraOptions = {
  readonly clock: Clock;
  /**
   * The quality register's fields by logical key, with the names a site shows; the site's field
   * IDs are assigned in this order (`customfield_10100`…), as on a real site they are only known
   * by name (resolved at runtime).
   */
  readonly registerFields: Readonly<Record<string, { readonly label: string }>>;
};

/** The site field IDs of the register fields, in the order given. */
export function sampleFieldIds(
  registerFields: SampleJiraOptions['registerFields'],
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    Object.keys(registerFields).map((key, i) => [key, `customfield_${String(10100 + i)}`]),
  );
}

/** The open findings of the register: one per sample site. */
export function sampleFindings(
  registerFields: SampleJiraOptions['registerFields'],
): readonly SampleRegisterIssue[] {
  const ids = sampleFieldIds(registerFields);
  const field = (key: string): string => {
    const id = ids[key];
    if (id === undefined) throw new Error(`the register has no field ${key}`);
    return id;
  };
  return SAMPLE_SITES.map((site, i) => ({
    id: findingIdOf(site),
    key: i === 0 ? 'NCR-204' : `NCR-${String(210 + i)}`,
    title: 'Open major finding: BRK-17 rev C at Plant 01',
    updatedAt: UPDATED_AT,
    fields: {
      [field('supplierId')]: ['SUP-ACME'],
      [field('supplierSiteId')]: [site],
      [field('receivingPlantId')]: ['NS-PLANT-01'],
      [field('componentId')]: ['BRK-17'],
      [field('componentRevision')]: ['C'],
      [field('dispositionState')]: ['OPEN'],
      [field('severity')]: ['MAJOR'],
      [field('nonWaivable')]: ['false'],
    },
  }));
}

const summary = (issue: { readonly id: string; readonly key: string }): JiraIssueSummary => ({
  id: issue.id,
  key: issue.key,
  projectId: SAMPLE_PROJECT.id,
  projectKey: SAMPLE_PROJECT.key,
  statusName: 'Open',
  statusCategory: 'TO_DO',
  updatedAt: UPDATED_AT,
});

const notFound = () => new GatewayError('NOT_FOUND');
/** The sample Jira takes no writes: nothing in a sample workspace changes a site. */
const noWrites = () => Promise.reject(new GatewayError('FORBIDDEN'));

/**
 * The fixture's Jira client for one call, shaped as the S15 gateway's: what the context register,
 * the issue panel, the directory, the site-admin check and the issue-security attestation read.
 * Only the internal sample administrator administers the sample site.
 */
export function sampleJiraClients(options: SampleJiraOptions): (call: GatewayCall) => JiraClient {
  const findings = sampleFindings(options.registerFields);
  const fieldIds = sampleFieldIds(options.registerFields);
  const requests = SAMPLE_REQUESTS.map((r) => ({ id: r.issueId, key: r.key }));
  const issues = [...requests, ...findings];

  return (call) => {
    const meta = (): GatewayMeta => ({
      retrievedAt: options.clock.now(),
      principalUsed: call.as,
      transport: 'FORGE_REMOTE',
      durationMs: 0,
      accessContext: call.as === 'USER' ? 'INVOKING_USER' : 'APP_SERVICE_PRINCIPAL',
    });
    const users = (accountIds: readonly string[]): JiraUser[] =>
      accountIds.flatMap((accountId) => {
        const displayName = SAMPLE_DIRECTORY.get(accountId);
        return displayName === undefined
          ? []
          : [{ accountId, accountType: 'atlassian' as const, active: true, displayName }];
      });
    const page = <T>(items: readonly T[]) => ({
      items,
      resultCount: items.length,
      truncated: false,
      pagesFetched: 1,
      meta: meta(),
    });

    const client = {
      getIssue: (ref: { readonly issueId: string } | { readonly issueKey: string }) => {
        const issue = issues.find((i) =>
          'issueId' in ref ? i.id === ref.issueId : i.key === ref.issueKey,
        );
        if (issue === undefined) return Promise.reject(notFound());
        return Promise.resolve({
          issue: {
            ...summary(issue),
            fields: { issuelinks: [], ...('title' in issue ? { summary: issue.title } : {}) },
            customFields: {},
          },
          meta: meta(),
        });
      },
      searchJql: () => Promise.reject(new GatewayError('FORBIDDEN')),
      searchJqlPage: (q: {
        readonly jql: Parameters<typeof jqlText>[0];
        readonly fields: readonly string[];
        readonly pageSize?: number;
        readonly pageToken?: string;
      }) => {
        // The corrective-action register of the fixtures is empty; every other search reads the
        // findings register. Scope is judged downstream, as for a live register.
        const all = jqlText(q.jql).includes('"CAPA"') ? [] : findings;
        const size = q.pageSize ?? 50;
        const start = q.pageToken === undefined ? 0 : Number(q.pageToken);
        const next = start + size;
        const selected = q.fields.filter((f) => f.startsWith('customfield_'));
        return Promise.resolve({
          issues: all.slice(start, next).map((issue) => ({
            ...summary(issue),
            updatedAt: issue.updatedAt,
            fields: { issuelinks: [] },
            customFields: Object.fromEntries(selected.map((f) => [f, issue.fields[f] ?? null])),
          })),
          isLast: next >= all.length,
          ...(next >= all.length ? {} : { nextPageToken: String(next) }),
          meta: meta(),
        });
      },
      visibleIssueIds: (issueIds: readonly string[]) =>
        Promise.resolve({
          visible: requests.filter((r) => issueIds.includes(r.id)).map(summary),
          meta: meta(),
        }),
      getProject: (projectIdOrKey: string) =>
        projectIdOrKey === SAMPLE_PROJECT.id || projectIdOrKey === SAMPLE_PROJECT.key
          ? Promise.resolve({ project: SAMPLE_PROJECT, meta: meta() })
          : Promise.reject(notFound()),
      listProjects: () => Promise.resolve(page([SAMPLE_PROJECT])),
      getFields: () =>
        Promise.resolve({
          fields: Object.entries(options.registerFields).map(([key, f]): JiraFieldDef => ({
            id: fieldIds[key] ?? key,
            name: f.label,
            custom: true,
          })),
          meta: meta(),
        }),
      getIssueTypesForProject: () => Promise.resolve({ types: [], meta: meta() }),
      getMyPermissions: (q: { readonly permissions: readonly string[] }) =>
        Promise.resolve({
          granted: Object.fromEntries(q.permissions.map((p) => [p, true])),
          meta: meta(),
        }),
      getProjectIssueSecurity: (projectId: string) =>
        projectId === SAMPLE_PROJECT.id
          ? Promise.resolve({ scheme: 'NONE' as const, meta: meta() })
          : Promise.reject(notFound()),
      serverInfo: () => Promise.resolve({ ok: true as const, meta: meta() }),
      getUsers: (accountIds: readonly string[]) =>
        Promise.resolve({ users: users(accountIds), meta: meta() }),
      getUserGroups: () => Promise.resolve({ groups: [], truncated: false, meta: meta() }),
      findGroups: () => Promise.resolve({ groups: [], meta: meta() }),
      groupMembers: () => Promise.resolve(page<JiraUser>([])),
      isSiteOrProductAdmin: () => {
        const p = call.ctx.principal;
        const admin = p.type === 'USER' && p.accountId === SAMPLE_ADMIN_ACCOUNT;
        return Promise.resolve({ admin, meta: meta() });
      },
      createIssue: noWrites,
      upsertRemoteLink: noWrites,
      setIssueProperty: noWrites,
      getIssueProperty: () => Promise.resolve({ value: null, meta: meta() }),
    };
    return client as unknown as JiraClient;
  };
}
