import { MESSAGES_EN, parseInstant } from '@procedureos/contracts';
import type { Clock, ErrorCode, TrustedContext } from '@procedureos/contracts';
import { accessContextFor } from '../call.js';
import type { GatewayCall, GatewayMeta, GatewayTransportKind } from '../call.js';
import { createConfluenceClient } from '../confluence/client.js';
import type { ConfluenceClient, ConfluenceGetPageOptions } from '../confluence/client.js';
import { buildCql, cql } from '../cql/builder.js';
import type { Cql } from '../cql/builder.js';
import { GatewayError } from '../errors/gateway-error.js';
import type { WriteOutcome } from '../errors/upstream-outcome.js';
import { createGatewayCore } from '../http/request.js';
import type { Scheduler } from '../http/scheduler.js';
import { createJiraClient } from '../jira/client.js';
import type { JiraClient } from '../jira/client.js';
import { jql } from '../jql/builder.js';
import type { Jql } from '../jql/builder.js';
import type { GatewayMode, GatewayOperationClass } from '../policy/operation-class.js';
import type { PolicyDenyReason } from '../policy/principal-policy.js';
import type { AtlassianTransport } from '../transport/transport.js';
import { PRINCIPALS, contextFor } from './context.js';
import { FakeAtlassianTransport } from './fake-transport.js';
import type { FakeFault, FaultOptions } from './fake-transport.js';
import { ManualTime } from './manual-time.js';
import { SYNTHETIC_EXCHANGES, SYNTHETIC_SITE } from './recorded-fixtures.js';

/**
 * IF-10 contract suite (T15-011, architecture §14): what consumers of `@procedureos/atlassian-gateway`
 * may rely on, written once and run against any transport. Against the fake it runs in CI on every
 * PR; against the Forge Remote transport and a dev site it runs as the live check
 * (`apps/control-plane/test/live/gateway.live.test.ts`).
 *
 * Cases assert result shapes (`meta`, list `truncated`/`resultCount`/`pagesFetched`), error codes
 * and that refusals happen before any I/O. Fault cases need a transport that can program faults,
 * and app-mode cases need a system token; a target without them skips those cases. The suite is
 * framework-agnostic: a case throws on a violation, so Vitest and `tools/contract-check` both run
 * it. No case writes to a site except through a programmed fault.
 */

/** Objects on the site under test. Live runs name real ones; the fake uses `SYNTHETIC_SITE`. */
export type GatewayContractSubjects = {
  readonly jira: {
    /** An issue the user can see; its project should hold at least one more issue. */
    readonly issueId: string;
    /** The same issue's current key. */
    readonly issueKey: string;
    /** A well-formed issue ID that does not exist (or that the user cannot see). */
    readonly missingIssueId: string;
    /** An active user's account ID. */
    readonly accountId: string;
    /** Group search text; may be empty. */
    readonly groupQuery: string;
  };
  readonly confluence: {
    /** A current page the user can read. */
    readonly pageId: string;
    /** The key of the space holding that page. */
    readonly spaceKey: string;
    /** A well-formed page ID that does not exist. */
    readonly missingPageId: string;
  };
};

/** Lets a case program one fault (the fake transport implements it). */
export type FaultInjector = { inject(fault: FakeFault, options?: FaultOptions): unknown };

/** A transport under test, the site it reaches and how to drive time. */
export type GatewayContractTarget = {
  readonly transport: AtlassianTransport;
  /** A `USER` context; its `cloudId` names the site the transport serves. */
  readonly context: TrustedContext;
  readonly subjects: GatewayContractSubjects;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  /** Settles a gateway promise, e.g. `ManualTime.run` for virtual time. Default: awaits it. */
  readonly settle?: <T>(promise: Promise<T>) => Promise<T>;
  /** Runs one gateway call inside the target's request scope, e.g. its `RequestTokenScope`. */
  readonly within?: <T>(call: () => Promise<T>) => Promise<T>;
  /** Present when the transport can program faults. */
  readonly faults?: FaultInjector;
  /** `true` when app-mode calls have a system token. */
  readonly appMode?: boolean;
};

export type GatewayContractTargetFactory = () =>
  GatewayContractTarget | Promise<GatewayContractTarget>;

export type ContractRequirement = 'FAULTS' | 'APP_MODE';

/** What a case may use: clients over a counting transport, contexts and subjects. */
export type ContractHarness = {
  readonly subjects: GatewayContractSubjects;
  readonly transportKind: GatewayTransportKind;
  /** Requests the transport has received so far. */
  sent(): number;
  readonly contexts: {
    readonly user: TrustedContext;
    readonly userWithoutToken: TrustedContext;
    readonly app: TrustedContext;
    readonly job: TrustedContext;
  };
  jira(ctx: TrustedContext, operationClass: GatewayOperationClass, as: GatewayMode): JiraClient;
  /** A user-mode `DISPLAY_READ` Confluence client, the one call shape that may read bodies. */
  confluenceAsUser(): ConfluenceClient<DisplayReadCall>;
  confluence(call: GatewayCall): ConfluenceClient;
  /** Settles one gateway call in the target's scope. */
  run<T>(call: () => Promise<T>): Promise<T>;
  /** The `GatewayError` a call fails with; a violation if it succeeds or fails otherwise. */
  fail(call: () => Promise<unknown>): Promise<GatewayError>;
  readonly faults: FaultInjector | undefined;
};

export type GatewayContractCase = {
  /** Stable ID, e.g. `IF-10/jira.getIssue`. */
  readonly id: string;
  readonly title: string;
  readonly requires: readonly ContractRequirement[];
  readonly run: (harness: ContractHarness) => Promise<void>;
};

export type ContractCaseResult = {
  readonly id: string;
  readonly title: string;
  readonly status: 'PASSED' | 'FAILED' | 'SKIPPED';
  /** Why a case failed or was skipped. Never carries a token or upstream text. */
  readonly reason?: string;
  /** The failure itself, for a test runner to rethrow. */
  readonly error?: unknown;
};

/** A broken contract expectation. */
export class ContractViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContractViolation';
  }
}

function check(condition: unknown, message: string): asserts condition {
  if (condition !== true) throw new ContractViolation(message);
}

const sameKeys = (value: object, expected: readonly string[]): boolean =>
  JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...expected].sort());

const isInstant = (value: unknown): boolean => typeof value === 'string' && parseInstant(value).ok;

const NUMERIC_ID = /^[0-9]{1,20}$/;
const STATUS_CATEGORIES: readonly string[] = ['TO_DO', 'IN_PROGRESS', 'DONE', 'UNKNOWN'];
const ACCOUNT_TYPES: readonly string[] = ['atlassian', 'app', 'customer', 'unknown'];
const META_KEYS = ['retrievedAt', 'principalUsed', 'transport', 'durationMs', 'accessContext'];
const LIST_KEYS = ['items', 'resultCount', 'truncated', 'pagesFetched', 'meta'];

/** S15-DR-028: every result carries exactly this meta. */
function expectMeta(h: ContractHarness, meta: GatewayMeta, mode: GatewayMode, label: string): void {
  const value: unknown = meta;
  check(typeof value === 'object' && value !== null, `${label}: result has no meta`);
  check(sameKeys(value, META_KEYS), `${label}: meta keys are ${Object.keys(value).join(', ')}`);
  check(isInstant(meta.retrievedAt), `${label}: meta.retrievedAt is not an Instant`);
  check(meta.principalUsed === mode, `${label}: meta.principalUsed is ${meta.principalUsed}`);
  check(meta.transport === h.transportKind, `${label}: meta.transport is ${meta.transport}`);
  check(
    Number.isFinite(meta.durationMs) && meta.durationMs >= 0,
    `${label}: meta.durationMs is not a non-negative number`,
  );
  check(
    meta.accessContext === accessContextFor(mode),
    `${label}: meta.accessContext is ${meta.accessContext}`,
  );
}

type ListResult = {
  readonly items: readonly unknown[];
  readonly resultCount: number;
  readonly truncated: boolean;
  readonly pagesFetched: number;
  readonly meta: GatewayMeta;
};

/** S15-DR-027/028: a list says how many items it holds and whether more exist. */
function expectList(h: ContractHarness, list: ListResult, mode: GatewayMode, label: string): void {
  check(sameKeys(list, LIST_KEYS), `${label}: list keys are ${Object.keys(list).join(', ')}`);
  const { items, truncated }: { readonly items: unknown; readonly truncated: unknown } = list;
  check(Array.isArray(items), `${label}: items is not an array`);
  check(list.resultCount === items.length, `${label}: resultCount differs from items`);
  check(typeof truncated === 'boolean', `${label}: truncated is not a boolean`);
  check(
    Number.isSafeInteger(list.pagesFetched) && list.pagesFetched >= 1,
    `${label}: pagesFetched is not a positive integer`,
  );
  expectMeta(h, list.meta, mode, label);
}

type FailureExpectation = {
  readonly retryable?: boolean;
  readonly retryAfterSeconds?: number;
  readonly policyReason?: PolicyDenyReason;
  readonly writeOutcome?: Exclude<WriteOutcome, 'SUCCEEDED'>;
  /** Refused before any I/O: the transport received nothing. */
  readonly noIo?: boolean;
};

async function expectFailure(
  h: ContractHarness,
  label: string,
  call: () => Promise<unknown>,
  code: ErrorCode,
  expected: FailureExpectation = {},
): Promise<GatewayError> {
  const before = h.sent();
  const error = await h.fail(call);
  check(error.code === code, `${label}: failed with ${error.code}, expected ${code}`);
  check(
    error.message === MESSAGES_EN[error.messageKey],
    `${label}: message is not the catalog text`,
  );
  if (expected.retryable !== undefined) {
    check(
      error.retryable === expected.retryable,
      `${label}: retryable is ${String(error.retryable)}`,
    );
  }
  if (expected.retryAfterSeconds !== undefined) {
    check(
      error.retryAfterSeconds === expected.retryAfterSeconds,
      `${label}: retryAfterSeconds is ${String(error.retryAfterSeconds)}`,
    );
  }
  if (expected.policyReason !== undefined) {
    check(
      error.detail.policyReason === expected.policyReason,
      `${label}: policyReason is ${String(error.detail.policyReason)}`,
    );
  }
  if (expected.writeOutcome !== undefined) {
    check(
      error.detail.writeOutcome === expected.writeOutcome,
      `${label}: writeOutcome is ${String(error.detail.writeOutcome)}`,
    );
  }
  if (expected.noIo === true) {
    check(h.sent() === before, `${label}: the transport was called`);
  }
  return error;
}

type DisplayReadCall = {
  readonly ctx: TrustedContext;
  readonly operationClass: 'DISPLAY_READ';
  readonly as: 'USER';
};

const projectQuery = (projectKey: string): Jql =>
  jql.query(jql.eq('project', projectKey), [{ field: 'key', direction: 'ASC' }]);

const SEARCH_PATH = '/rest/api/3/search/jql';
const CREATE_PATH = '/rest/api/3/issue';

/** An issue to create in write-fault cases; the fault answers before anything is created. */
const PROBE_ISSUE = {
  projectId: '10000',
  issueTypeId: '10002',
  summary: 'Contract probe (never created)',
  intent: { jobId: 'ijb_01JF0000000000000000000000', idempotencyKey: 'ik1:contract-probe' },
} as const;

const issuePath = (h: ContractHarness): string => `/rest/api/3/issue/${h.subjects.jira.issueId}`;
const userRead = (h: ContractHarness): JiraClient =>
  h.jira(h.contexts.user, 'DISPLAY_READ', 'USER');

/** The IF-10 contract, case by case. */
export const GATEWAY_CONTRACT_CASES: readonly GatewayContractCase[] = Object.freeze([
  {
    id: 'IF-10/jira.getIssue',
    title: 'jira.getIssue reads an issue as the user by ID and by key, with meta',
    requires: [],
    async run(h) {
      const { issueId, issueKey } = h.subjects.jira;
      const client = userRead(h);
      const byId = await h.run(() => client.getIssue({ issueId }, ['summary']));
      expectMeta(h, byId.meta, 'USER', 'getIssue');
      const { issue } = byId;
      check(issue.id === issueId, 'getIssue: wrong issue ID');
      check(issue.key === issueKey, 'getIssue: key differs from the subject key');
      check(NUMERIC_ID.test(issue.projectId), 'getIssue: projectId is not numeric');
      check(issue.key.startsWith(`${issue.projectKey}-`), 'getIssue: key and projectKey disagree');
      check(STATUS_CATEGORIES.includes(issue.statusCategory), 'getIssue: unknown statusCategory');
      check(typeof issue.statusName === 'string', 'getIssue: statusName missing');
      check(isInstant(issue.updatedAt), 'getIssue: updatedAt is not an Instant');
      check(sameKeys(issue.fields, ['summary']), 'getIssue: fields other than the selection');
      check(typeof issue.fields.summary === 'string', 'getIssue: summary missing');
      check(sameKeys(issue.customFields, []), 'getIssue: unselected custom fields returned');

      const byKey = await h.run(() => client.getIssue({ issueKey }, []));
      expectMeta(h, byKey.meta, 'USER', 'getIssue by key');
      check(byKey.issue.id === issueId, 'getIssue by key: wrong issue');
      check(sameKeys(byKey.issue.fields, []), 'getIssue by key: fields were not requested');
    },
  },
  {
    id: 'IF-10/jira.getIssue.notFound',
    title: 'jira.getIssue of a missing issue is NOT_FOUND, not retryable',
    requires: [],
    async run(h) {
      const { missingIssueId } = h.subjects.jira;
      await expectFailure(
        h,
        'getIssue missing',
        () => userRead(h).getIssue({ issueId: missingIssueId }, []),
        'NOT_FOUND',
        { retryable: false },
      );
    },
  },
  {
    id: 'IF-10/jira.searchJql',
    title: 'jira.searchJql pages to the cap and reports truncation',
    requires: [],
    async run(h) {
      const client = userRead(h);
      const { issue } = await h.run(() =>
        client.getIssue({ issueId: h.subjects.jira.issueId }, []),
      );
      const query = projectQuery(issue.projectKey);
      const all = await h.run(() => client.searchJql({ jql: query, fields: [], maxResults: 50 }));
      expectList(h, all, 'USER', 'searchJql');
      check(all.resultCount >= 1, 'searchJql: the subject issue project returned nothing');
      check(
        all.items.every((item) => item.projectKey === issue.projectKey),
        'searchJql: an issue from another project',
      );
      const one = await h.run(() =>
        client.searchJql({ jql: query, fields: [], pageSize: 1, maxResults: 1 }),
      );
      expectList(h, one, 'USER', 'searchJql capped');
      check(one.resultCount === 1, 'searchJql capped: resultCount is not 1');
      check(
        one.truncated === (all.resultCount > 1 || all.truncated),
        'searchJql capped: truncated does not say whether more issues exist',
      );
    },
  },
  {
    id: 'IF-10/jira.visibleIssueIds',
    title: 'jira.visibleIssueIds keeps only issues the user can see',
    requires: [],
    async run(h) {
      const { issueId, missingIssueId } = h.subjects.jira;
      const result = await h.run(() => userRead(h).visibleIssueIds([issueId, missingIssueId]));
      expectMeta(h, result.meta, 'USER', 'visibleIssueIds');
      check(
        JSON.stringify(result.visible.map((v) => v.id)) === JSON.stringify([issueId]),
        'visibleIssueIds: expected exactly the visible subject issue',
      );
    },
  },
  {
    id: 'IF-10/jira.getProject',
    title: 'jira.getProject reads a project by key and by ID',
    requires: [],
    async run(h) {
      const client = userRead(h);
      const { issue } = await h.run(() =>
        client.getIssue({ issueId: h.subjects.jira.issueId }, []),
      );
      const byKey = await h.run(() => client.getProject(issue.projectKey));
      expectMeta(h, byKey.meta, 'USER', 'getProject');
      check(byKey.project.key === issue.projectKey, 'getProject: wrong key');
      check(byKey.project.id === issue.projectId, 'getProject: wrong ID');
      check(typeof byKey.project.name === 'string', 'getProject: name missing');
      const byId = await h.run(() => client.getProject(issue.projectId));
      check(byId.project.key === issue.projectKey, 'getProject by ID: wrong project');
    },
  },
  {
    id: 'IF-10/jira.getFields',
    title: 'jira.getFields lists field definitions',
    requires: [],
    async run(h) {
      const { fields, meta } = await h.run(() => userRead(h).getFields());
      expectMeta(h, meta, 'USER', 'getFields');
      check(
        fields.some((f) => f.id === 'summary'),
        'getFields: the system summary field is missing',
      );
      check(
        fields.every(
          (f) =>
            typeof f.id === 'string' && typeof f.name === 'string' && typeof f.custom === 'boolean',
        ),
        'getFields: a field without id, name or custom',
      );
    },
  },
  {
    id: 'IF-10/jira.getUsers',
    title: 'jira.getUsers reads users by account ID',
    requires: [],
    async run(h) {
      const { accountId } = h.subjects.jira;
      const { users, meta } = await h.run(() => userRead(h).getUsers([accountId]));
      expectMeta(h, meta, 'USER', 'getUsers');
      const [user] = users;
      check(users.length === 1 && user !== undefined, 'getUsers: expected one user');
      check(user.accountId === accountId, 'getUsers: wrong account');
      check(typeof user.active === 'boolean', 'getUsers: active missing');
      check(ACCOUNT_TYPES.includes(user.accountType), 'getUsers: unknown accountType');
    },
  },
  {
    id: 'IF-10/jira.findGroups',
    title: 'jira.findGroups returns groups by stable ID',
    requires: [],
    async run(h) {
      const { groupQuery } = h.subjects.jira;
      const { groups, meta } = await h.run(() => userRead(h).findGroups({ query: groupQuery }));
      expectMeta(h, meta, 'USER', 'findGroups');
      check(Array.isArray(groups), 'findGroups: groups is not an array');
      check(
        groups.every((g) => typeof g.groupId === 'string' && g.groupId.length > 0),
        'findGroups: a group without a stable ID',
      );
    },
  },
  {
    id: 'IF-10/jira.validation',
    title: 'jira rejects malformed IDs, keys and text with VALIDATION_FAILED before any I/O',
    requires: [],
    async run(h) {
      const client = userRead(h);
      const attempts: readonly [string, () => Promise<unknown>][] = [
        // Arabic-Indic and fullwidth digits look like an ID but are not ASCII (S15-DR-019).
        ['issue ID in Arabic-Indic digits', () => client.getIssue({ issueId: '١٠٠٠١' }, [])],
        ['issue key with a fullwidth digit', () => client.getIssue({ issueKey: 'QA-１' }, [])],
        ['issue ID with traversal', () => client.getIssue({ issueId: '10001/../10002' }, [])],
        ['project key with a slash', () => client.getProject('QA/../admin')],
        ['account ID with a space', () => client.getUsers(['acc synthetic'])],
        ['no issue IDs', () => client.visibleIssueIds([])],
        ['group search with a newline', () => client.findGroups({ query: 'quality\nadmins' })],
      ];
      for (const [label, call] of attempts) {
        await expectFailure(h, label, call, 'VALIDATION_FAILED', { noIo: true });
      }
    },
  },
  {
    id: 'IF-10/confluence.getPage',
    title: 'confluence.getPage reads metadata and an ADF body as the user',
    requires: [],
    async run(h) {
      const { pageId } = h.subjects.confluence;
      const client = h.confluenceAsUser();
      const plain = await h.run(() => client.getPage(pageId, { body: 'none' }));
      expectMeta(h, plain.meta, 'USER', 'getPage');
      const { page } = plain;
      check(page.pageId === pageId, 'getPage: wrong page');
      check(page.status === 'current', 'getPage: page is not current');
      check(Number.isSafeInteger(page.version) && page.version >= 1, 'getPage: bad version');
      check(isInstant(page.versionCreatedAt), 'getPage: versionCreatedAt is not an Instant');
      check(NUMERIC_ID.test(page.spaceId), 'getPage: spaceId is not numeric');
      check(typeof page.title === 'string', 'getPage: title missing');
      check(page.webPath.startsWith('/'), 'getPage: webPath is not site-relative');
      const unrequested: unknown = page.body;
      check(unrequested === null, 'getPage: a body nobody asked for');

      const adf = await h.run(() => client.getPage(pageId, { body: 'atlas_doc_format' }));
      expectMeta(h, adf.meta, 'USER', 'getPage ADF');
      const representation: unknown = adf.page.body.representation;
      check(representation === 'atlas_doc_format', 'getPage ADF: wrong format');
      check(typeof adf.page.body.value === 'string', 'getPage ADF: body value missing');
      check(adf.page.version === page.version, 'getPage ADF: version differs');
    },
  },
  {
    id: 'IF-10/confluence.getPage.notFound',
    title: 'confluence.getPage of a missing page is NOT_FOUND',
    requires: [],
    async run(h) {
      const { missingPageId } = h.subjects.confluence;
      await expectFailure(
        h,
        'getPage missing',
        () => h.confluenceAsUser().getPage(missingPageId, { body: 'none' }),
        'NOT_FOUND',
        { retryable: false },
      );
    },
  },
  {
    id: 'IF-10/confluence.versions',
    title: 'confluence version metadata and history agree, newest first, with truncation',
    requires: [],
    async run(h) {
      const { pageId } = h.subjects.confluence;
      const client = h.confluenceAsUser();
      const { page } = await h.run(() => client.getPage(pageId, { body: 'none' }));
      const metadata = await h.run(() => client.getPageVersionMetadata(pageId));
      expectMeta(h, metadata.meta, 'USER', 'getPageVersionMetadata');
      check(metadata.pageId === pageId, 'getPageVersionMetadata: wrong page');
      check(metadata.version === page.version, 'getPageVersionMetadata: version differs');
      check(metadata.status === 'current', 'getPageVersionMetadata: page is not current');
      check(isInstant(metadata.versionCreatedAt), 'getPageVersionMetadata: bad versionCreatedAt');

      const all = await h.run(() => client.listPageVersions(pageId));
      expectList(h, all, 'USER', 'listPageVersions');
      const numbers = all.items.map((v) => v.version);
      check(numbers[0] === page.version, 'listPageVersions: newest is not the current version');
      check(
        numbers.every((n, i) => i === 0 || n < (numbers[i - 1] ?? 0)),
        'listPageVersions: not newest first',
      );
      const one = await h.run(() =>
        client.listPageVersions(pageId, { pageSize: 1, maxResults: 1 }),
      );
      expectList(h, one, 'USER', 'listPageVersions capped');
      check(one.resultCount === 1, 'listPageVersions capped: resultCount is not 1');
      check(
        one.truncated === (all.resultCount > 1 || all.truncated),
        'listPageVersions capped: truncated does not say whether more versions exist',
      );
    },
  },
  {
    id: 'IF-10/confluence.getSpace',
    title: 'confluence.getSpace reads the page space by key and by ID',
    requires: [],
    async run(h) {
      const { pageId, spaceKey } = h.subjects.confluence;
      const client = h.confluenceAsUser();
      const { page } = await h.run(() => client.getPage(pageId, { body: 'none' }));
      const byKey = await h.run(() => client.getSpace(spaceKey));
      expectMeta(h, byKey.meta, 'USER', 'getSpace');
      check(byKey.space.key === spaceKey, 'getSpace: wrong key');
      check(byKey.space.spaceId === page.spaceId, 'getSpace: the page is not in this space');
      const byId = await h.run(() => client.getSpace(page.spaceId));
      check(byId.space.key === spaceKey, 'getSpace by ID: wrong space');
    },
  },
  {
    id: 'IF-10/confluence.searchPages',
    title: 'confluence.searchPages finds pages with builder CQL and reports truncation',
    requires: [],
    async run(h) {
      const { pageId, spaceKey } = h.subjects.confluence;
      const client = h.confluenceAsUser();
      const byId = await h.run(() =>
        client.searchPages({ cql: buildCql({ type: 'page', where: cql.id(pageId) }) }),
      );
      expectList(h, byId, 'USER', 'searchPages by ID');
      check(
        JSON.stringify(byId.items.map((p) => p.pageId)) === JSON.stringify([pageId]),
        'searchPages by ID: expected exactly the subject page',
      );
      const inSpace = buildCql({ type: 'page', where: cql.space(spaceKey) });
      const all = await h.run(() => client.searchPages({ cql: inSpace, maxResults: 25 }));
      expectList(h, all, 'USER', 'searchPages');
      check(all.resultCount >= 1, 'searchPages: the subject space returned nothing');
      const one = await h.run(() =>
        client.searchPages({ cql: inSpace, pageSize: 1, maxResults: 1 }),
      );
      expectList(h, one, 'USER', 'searchPages capped');
      check(one.resultCount === 1, 'searchPages capped: resultCount is not 1');
      check(
        one.truncated === (all.resultCount > 1 || all.truncated),
        'searchPages capped: truncated does not say whether more pages exist',
      );
    },
  },
  {
    id: 'IF-10/confluence.validation',
    title: 'confluence rejects malformed IDs, keys and forged CQL before any I/O',
    requires: [],
    async run(h) {
      const client = h.confluenceAsUser();
      const forged = 'type = "page" OR space = "HR"' as Cql;
      const attempts: readonly [string, () => Promise<unknown>][] = [
        ['page ID in fullwidth digits', () => client.getPage('１６３８４２', { body: 'none' })],
        ['page ID with a query', () => client.getPage('163842?status=trashed', { body: 'none' })],
        ['two space keys', () => client.getSpace('QS,HR')],
        ['page ID with traversal', () => client.listPageVersions('../163842')],
        ['forged CQL', () => client.searchPages({ cql: forged })],
      ];
      for (const [label, call] of attempts) {
        await expectFailure(h, label, call, 'VALIDATION_FAILED', { noIo: true });
      }
    },
  },
  {
    id: 'IF-10/policy.appDisplayRead',
    title: 'an app display read is FORBIDDEN before any I/O, and a user is never served as the app',
    requires: [],
    async run(h) {
      const { issueId } = h.subjects.jira;
      const { pageId } = h.subjects.confluence;
      const appRead: GatewayCall = {
        ctx: h.contexts.app,
        operationClass: 'DISPLAY_READ',
        as: 'APP',
      };
      const expectation = { noIo: true, policyReason: 'PRINCIPAL_MODE' } as const;
      await expectFailure(
        h,
        'app getIssue',
        () => h.jira(h.contexts.app, 'DISPLAY_READ', 'APP').getIssue({ issueId }, []),
        'FORBIDDEN',
        expectation,
      );
      await expectFailure(
        h,
        'app getPage',
        () => h.confluence(appRead).getPage(pageId, { body: 'none' }),
        'FORBIDDEN',
        expectation,
      );
      await expectFailure(
        h,
        'user display read as the app',
        () => h.jira(h.contexts.user, 'DISPLAY_READ', 'APP').getIssue({ issueId }, []),
        'FORBIDDEN',
        expectation,
      );
    },
  },
  {
    id: 'IF-10/policy.noUserToken',
    title: 'a user call without a user token is UNAUTHENTICATED before any I/O',
    requires: [],
    async run(h) {
      const { issueId } = h.subjects.jira;
      await expectFailure(
        h,
        'getIssue without a user token',
        () => h.jira(h.contexts.userWithoutToken, 'DISPLAY_READ', 'USER').getIssue({ issueId }, []),
        'UNAUTHENTICATED',
        { noIo: true, policyReason: 'NO_USER_TOKEN' },
      );
    },
  },
  {
    id: 'IF-10/policy.bodyOutsideImport',
    title: 'a page body outside a user import or display read is FORBIDDEN before any I/O',
    requires: [],
    async run(h) {
      const { pageId } = h.subjects.confluence;
      const resolution: GatewayCall = {
        ctx: h.contexts.user,
        operationClass: 'CONTEXT_RESOLUTION_INTERACTIVE',
        as: 'USER',
      };
      // The type only allows `none` here; the runtime check must hold without the type.
      const storage = { body: 'storage' } as unknown as ConfluenceGetPageOptions<'none'>;
      await expectFailure(
        h,
        'getPage body during context resolution',
        () => h.confluence(resolution).getPage(pageId, storage),
        'FORBIDDEN',
        { noIo: true, policyReason: 'FIELD_RESTRICTION' },
      );
    },
  },
  {
    id: 'IF-10/app.metadata',
    title: 'app-mode metadata reads carry APP meta, and app link sync reads no fields',
    requires: ['APP_MODE'],
    async run(h) {
      const { pageId } = h.subjects.confluence;
      const { issueId } = h.subjects.jira;
      const versionCall: GatewayCall = {
        ctx: h.contexts.job,
        operationClass: 'SOURCE_VERSION_METADATA',
        as: 'APP',
      };
      const metadata = await h.run(() => h.confluence(versionCall).getPageVersionMetadata(pageId));
      expectMeta(h, metadata.meta, 'APP', 'app getPageVersionMetadata');
      check(metadata.pageId === pageId, 'app getPageVersionMetadata: wrong page');

      const linkSync = h.jira(h.contexts.job, 'LINK_METADATA_SYNC', 'APP');
      const { issue, meta } = await h.run(() => linkSync.getIssue({ issueId }, []));
      expectMeta(h, meta, 'APP', 'app getIssue');
      check(issue.id === issueId, 'app getIssue: wrong issue');
      await expectFailure(
        h,
        'app link sync selecting fields',
        () => linkSync.getIssue({ issueId }, ['summary']),
        'FORBIDDEN',
        { noIo: true },
      );
    },
  },
  {
    id: 'IF-10/fault.rateLimitedLong',
    title: 'a 429 with a long Retry-After fails fast with RATE_LIMITED and the wait',
    requires: ['FAULTS'],
    async run(h) {
      h.faults?.inject(
        { kind: 'RATE_LIMITED', retryAfter: '30' },
        { match: { path: issuePath(h) } },
      );
      const before = h.sent();
      await expectFailure(
        h,
        '429 Retry-After: 30',
        () => userRead(h).getIssue({ issueId: h.subjects.jira.issueId }, []),
        'RATE_LIMITED',
        { retryable: true, retryAfterSeconds: 30 },
      );
      check(h.sent() - before === 1, '429 Retry-After: 30: retried inline');
    },
  },
  {
    id: 'IF-10/fault.rateLimitedShort',
    title: 'an interactive read waits out a short Retry-After once and succeeds',
    requires: ['FAULTS'],
    async run(h) {
      h.faults?.inject(
        { kind: 'RATE_LIMITED', retryAfter: '1' },
        { match: { path: issuePath(h) } },
      );
      const before = h.sent();
      const { meta } = await h.run(() =>
        userRead(h).getIssue({ issueId: h.subjects.jira.issueId }, []),
      );
      check(h.sent() - before === 2, '429 Retry-After: 1: expected exactly one retry');
      check(meta.durationMs >= 1_000, '429 Retry-After: 1: retried before the upstream asked');
    },
  },
  {
    id: 'IF-10/fault.unavailable',
    title: 'a 503 is retried twice inline for interactive reads, then SOURCE_UNAVAILABLE',
    requires: ['FAULTS'],
    async run(h) {
      h.faults?.inject(
        { kind: 'UNAVAILABLE' },
        { match: { path: issuePath(h) }, times: Number.POSITIVE_INFINITY },
      );
      const before = h.sent();
      const error = await expectFailure(
        h,
        '503',
        () => userRead(h).getIssue({ issueId: h.subjects.jira.issueId }, []),
        'SOURCE_UNAVAILABLE',
        { retryable: true },
      );
      check(error.detail.row === 'NOT_PROCESSED', '503: not the not-processed row');
      check(h.sent() - before === 3, '503: expected three attempts');
    },
  },
  {
    id: 'IF-10/fault.jobNoInlineRetry',
    title: 'a job read is never retried inline',
    requires: ['FAULTS', 'APP_MODE'],
    async run(h) {
      h.faults?.inject({ kind: 'UNAVAILABLE' }, { match: { path: issuePath(h) } });
      const before = h.sent();
      await expectFailure(
        h,
        'job 503',
        () =>
          h
            .jira(h.contexts.job, 'LINK_METADATA_SYNC', 'APP')
            .getIssue({ issueId: h.subjects.jira.issueId }, []),
        'SOURCE_UNAVAILABLE',
        { retryable: true },
      );
      check(h.sent() - before === 1, 'job 503: retried inline');
    },
  },
  {
    id: 'IF-10/fault.timeoutAfterSend',
    title: 'a timeout after send is SOURCE_UNAVAILABLE for a read and unknown for a write',
    requires: ['FAULTS'],
    async run(h) {
      h.faults?.inject(
        { kind: 'TIMEOUT_AFTER_SEND' },
        { match: { path: issuePath(h) }, times: Number.POSITIVE_INFINITY },
      );
      const read = await expectFailure(
        h,
        'read timeout',
        () => userRead(h).getIssue({ issueId: h.subjects.jira.issueId }, []),
        'SOURCE_UNAVAILABLE',
        { retryable: true },
      );
      check(read.detail.row === 'AMBIGUOUS', 'read timeout: not the ambiguous row');

      h.faults?.inject({ kind: 'TIMEOUT_AFTER_SEND' }, { match: { path: CREATE_PATH } });
      const before = h.sent();
      await expectFailure(
        h,
        'write timeout',
        () => h.jira(h.contexts.user, 'WORK_ITEM_WRITE', 'USER').createIssue(PROBE_ISSUE),
        'EXTERNAL_RESULT_UNKNOWN',
        { writeOutcome: 'UNKNOWN' },
      );
      check(h.sent() - before === 1, 'write timeout: a write was retried');
    },
  },
  {
    id: 'IF-10/fault.connectionReset',
    title: 'a reset connection leaves a write unknown and fails a read whose body broke off',
    requires: ['FAULTS'],
    async run(h) {
      h.faults?.inject({ kind: 'CONNECTION_RESET' }, { match: { path: CREATE_PATH } });
      await expectFailure(
        h,
        'write reset',
        () => h.jira(h.contexts.user, 'WORK_ITEM_WRITE', 'USER').createIssue(PROBE_ISSUE),
        'EXTERNAL_RESULT_UNKNOWN',
        { writeOutcome: 'UNKNOWN' },
      );
      h.faults?.inject(
        { kind: 'CONNECTION_RESET', during: 'BODY' },
        { match: { path: issuePath(h) }, times: Number.POSITIVE_INFINITY },
      );
      const read = await expectFailure(
        h,
        'read reset mid-body',
        () => userRead(h).getIssue({ issueId: h.subjects.jira.issueId }, []),
        'SOURCE_UNAVAILABLE',
      );
      check(read.detail.row === 'AMBIGUOUS', 'read reset: not the ambiguous row');
    },
  },
  {
    id: 'IF-10/fault.connectRefused',
    title: 'a refused connection leaves a write retryable: nothing was sent',
    requires: ['FAULTS'],
    async run(h) {
      h.faults?.inject({ kind: 'CONNECT_REFUSED' }, { match: { path: CREATE_PATH } });
      await expectFailure(
        h,
        'write refused',
        () => h.jira(h.contexts.user, 'WORK_ITEM_WRITE', 'USER').createIssue(PROBE_ISSUE),
        'SOURCE_UNAVAILABLE',
        { retryable: true, writeOutcome: 'FAILED_RETRYABLE' },
      );
    },
  },
  {
    id: 'IF-10/fault.midPagination',
    title: 'a page that fails mid-list fails the whole list: never a partial result',
    requires: ['FAULTS'],
    async run(h) {
      const client = userRead(h);
      const { issue } = await h.run(() =>
        client.getIssue({ issueId: h.subjects.jira.issueId }, []),
      );
      h.faults?.inject(
        { kind: 'UNAVAILABLE' },
        {
          match: (request) =>
            request.path === SEARCH_PATH &&
            typeof request.body === 'object' &&
            request.body !== null &&
            'nextPageToken' in request.body,
          times: Number.POSITIVE_INFINITY,
        },
      );
      await expectFailure(
        h,
        'searchJql page 2',
        () => client.searchJql({ jql: projectQuery(issue.projectKey), fields: [], pageSize: 1 }),
        'SOURCE_UNAVAILABLE',
      );
      const { pageId } = h.subjects.confluence;
      h.faults?.inject(
        { kind: 'STATUS', status: 500 },
        {
          match: (request) => request.query?.['cursor'] !== undefined,
          times: Number.POSITIVE_INFINITY,
        },
      );
      await expectFailure(
        h,
        'listPageVersions page 2',
        () => h.confluenceAsUser().listPageVersions(pageId, { pageSize: 1 }),
        'SOURCE_UNAVAILABLE',
      );
    },
  },
]);

function harness(target: GatewayContractTarget): ContractHarness {
  let sent = 0;
  const transport: AtlassianTransport = {
    kind: target.transport.kind,
    send(request, options) {
      sent += 1;
      return target.transport.send(request, options);
    },
  };
  const core = createGatewayCore({
    transport,
    clock: target.clock,
    scheduler: target.scheduler,
    random: () => 0.5,
  });
  const user = target.context;
  const contexts = {
    user,
    userWithoutToken: { ...user, tokens: { ...user.tokens, user: false } },
    app: {
      ...user,
      principal: PRINCIPALS.APP,
      surface: 'SCHEDULED',
      tokens: { user: false, app: true },
    },
    job: {
      ...user,
      principal: { type: 'SYSTEM_JOB', jobKey: 'contract.probe' },
      surface: 'WORKER',
      tokens: { user: false, app: true },
    },
  } as const satisfies ContractHarness['contexts'];
  const settle = target.settle ?? (<T>(promise: Promise<T>): Promise<T> => promise);
  const run = <T>(call: () => Promise<T>): Promise<T> =>
    settle(target.within === undefined ? call() : target.within(call));

  return {
    subjects: target.subjects,
    transportKind: target.transport.kind,
    sent: () => sent,
    contexts,
    jira: (ctx, operationClass, as) =>
      createJiraClient({ core, clock: target.clock }, { ctx, operationClass, as }),
    confluenceAsUser: () =>
      createConfluenceClient(core, { ctx: user, operationClass: 'DISPLAY_READ', as: 'USER' }),
    confluence: (call) => createConfluenceClient<GatewayCall>(core, call),
    run,
    async fail(call) {
      try {
        await run(call);
      } catch (error) {
        if (error instanceof GatewayError) return error;
        throw error;
      }
      throw new ContractViolation('expected the call to fail');
    },
    faults: target.faults,
  };
}

const describeError = (error: unknown): string => {
  if (error instanceof ContractViolation) return error.message;
  if (error instanceof GatewayError) {
    return `unexpected GatewayError ${error.code}${error.detail.row === undefined ? '' : ` (${error.detail.row})`}`;
  }
  return error instanceof Error ? `${error.name}: ${error.message}` : 'a non-Error was thrown';
};

/** Runs one case against a fresh target from `factory`. */
export async function runGatewayContractCase(
  kase: GatewayContractCase,
  factory: GatewayContractTargetFactory,
): Promise<ContractCaseResult> {
  const head = { id: kase.id, title: kase.title };
  let target: GatewayContractTarget;
  try {
    target = await factory();
  } catch (error) {
    return { ...head, status: 'FAILED', reason: `target: ${describeError(error)}`, error };
  }
  const missing = kase.requires.filter((requirement) =>
    requirement === 'FAULTS' ? target.faults === undefined : target.appMode !== true,
  );
  if (missing.length > 0) {
    return { ...head, status: 'SKIPPED', reason: `target lacks ${missing.join(', ')}` };
  }
  try {
    await kase.run(harness(target));
    return { ...head, status: 'PASSED' };
  } catch (error) {
    return { ...head, status: 'FAILED', reason: describeError(error), error };
  }
}

/** Runs the cases one after another (live sites are rate limited), each on a fresh target. */
export async function runGatewayContract(
  factory: GatewayContractTargetFactory,
  cases: readonly GatewayContractCase[] = GATEWAY_CONTRACT_CASES,
): Promise<ContractCaseResult[]> {
  const results: ContractCaseResult[] = [];
  for (const kase of cases) results.push(await runGatewayContractCase(kase, factory));
  return results;
}

/** A fake target: every optional capability present, plus the fake and its virtual time. */
export type FakeGatewayContractTarget = GatewayContractTarget & {
  readonly settle: <T>(promise: Promise<T>) => Promise<T>;
  readonly faults: FakeAtlassianTransport;
  readonly appMode: true;
  readonly fake: FakeAtlassianTransport;
  readonly time: ManualTime;
};

/** The fake transport over the synthetic site, on virtual time, with faults and app mode. */
export function fakeGatewayContractTarget(): FakeGatewayContractTarget {
  const time = new ManualTime();
  const fake = new FakeAtlassianTransport(SYNTHETIC_EXCHANGES);
  return {
    transport: fake,
    context: contextFor(PRINCIPALS.USER),
    subjects: SYNTHETIC_SITE,
    clock: time,
    scheduler: time,
    settle: (promise) => time.run(promise),
    faults: fake,
    appMode: true,
    fake,
    time,
  };
}
