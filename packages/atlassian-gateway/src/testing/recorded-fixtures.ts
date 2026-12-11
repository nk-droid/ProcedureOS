import type { RecordedExchange } from './fake-transport.js';
import {
  ADF_VALUE,
  PAGE_ID,
  SPACE_ID,
  SPACE_KEY,
  STORAGE_VALUE,
  v1Hit,
  v2List,
  v2Page,
  v2Space,
  v2Version,
  withBody,
} from './fixtures/confluence.js';
import {
  STANDARD_FIELD_VALUES,
  fieldsJson,
  groupJson,
  issueJson,
  projectJson,
  userJson,
} from './fixtures/jira.js';

/**
 * A synthetic site for the fake transport (T15-011): one Jira project with three issues and one
 * Confluence space with a seven-version page. Every exchange is hand-written in the shapes the
 * gateway schemas assume; none is a recording, and no ID, account or host belongs to a real site.
 * SPK-03's sanitized recordings, once captured, use the same `RecordedExchange` format.
 */

const ISSUE_ID = '10001';
const ISSUE_KEY = 'QA-1';
const PROJECT_ID = '10000';
const PROJECT_KEY = 'QA';
const MISSING_ISSUE_ID = '10999';
const ACCOUNT_ID = 'acc-synthetic-0001';
const MISSING_PAGE_ID = '999999';
const SEARCH_PAGE_2 = 'synthetic-search-page-2';
const VERSIONS_PAGE_2 = 'synthetic-versions-page-2';
const CONTENT_PAGE_2 = 'synthetic-content-page-2';

/** The objects the synthetic site holds, by role. */
export const SYNTHETIC_SITE = Object.freeze({
  jira: Object.freeze({
    issueId: ISSUE_ID,
    issueKey: ISSUE_KEY,
    projectId: PROJECT_ID,
    projectKey: PROJECT_KEY,
    missingIssueId: MISSING_ISSUE_ID,
    accountId: ACCOUNT_ID,
    groupQuery: 'quality',
  }),
  confluence: Object.freeze({
    pageId: PAGE_ID,
    spaceId: SPACE_ID,
    spaceKey: SPACE_KEY,
    missingPageId: MISSING_PAGE_ID,
  }),
});

const fullIssue = (id: string, key: string) =>
  issueJson(id, {
    key,
    fields: { ...STANDARD_FIELD_VALUES, customfield_10010: { id: '10100', value: 'Acme' } },
  });

const notFound = {
  errorMessages: ['Issue does not exist or you do not have permission to see it.'],
};

const jira = (
  name: string,
  request: Omit<RecordedExchange['request'], 'product'>,
  response: RecordedExchange['response'],
): RecordedExchange => ({ name, request: { product: 'JIRA', ...request }, response });

const confluence = (
  name: string,
  request: Omit<RecordedExchange['request'], 'product' | 'method'>,
  response: RecordedExchange['response'],
): RecordedExchange => ({
  name,
  request: { product: 'CONFLUENCE', method: 'GET', ...request },
  response,
});

const SEARCH = '/rest/api/3/search/jql';
const PAGE = `/wiki/api/v2/pages/${PAGE_ID}`;
const VERSIONS = `${PAGE}/versions`;
const CONTENT_SEARCH = '/wiki/rest/api/content/search';

/** Every exchange of the synthetic site. */
export const SYNTHETIC_EXCHANGES: readonly RecordedExchange[] = Object.freeze([
  jira(
    'jira.getIssue by ID',
    { method: 'GET', path: `/rest/api/3/issue/${ISSUE_ID}` },
    { status: 200, body: fullIssue(ISSUE_ID, ISSUE_KEY) },
  ),
  jira(
    'jira.getIssue by key',
    { method: 'GET', path: `/rest/api/3/issue/${ISSUE_KEY}` },
    { status: 200, body: fullIssue(ISSUE_ID, ISSUE_KEY) },
  ),
  jira(
    'jira.getIssue missing',
    { method: 'GET', path: `/rest/api/3/issue/${MISSING_ISSUE_ID}` },
    { status: 404, body: notFound },
  ),
  jira(
    'jira.searchJql page 1',
    { method: 'POST', path: SEARCH },
    {
      status: 200,
      body: {
        issues: [fullIssue(ISSUE_ID, ISSUE_KEY), fullIssue('10002', 'QA-2')],
        nextPageToken: SEARCH_PAGE_2,
        isLast: false,
      },
    },
  ),
  jira(
    'jira.searchJql page 2',
    { method: 'POST', path: SEARCH, body: { nextPageToken: SEARCH_PAGE_2 } },
    { status: 200, body: { issues: [fullIssue('10003', 'QA-3')], isLast: true } },
  ),
  jira(
    'jira.visibleIssueIds',
    {
      method: 'POST',
      path: SEARCH,
      body: { jql: `id in (${ISSUE_ID}, ${MISSING_ISSUE_ID})` },
    },
    { status: 200, body: { issues: [fullIssue(ISSUE_ID, ISSUE_KEY)], isLast: true } },
  ),
  jira(
    'jira.getProject by key',
    { method: 'GET', path: `/rest/api/3/project/${PROJECT_KEY}` },
    { status: 200, body: projectJson() },
  ),
  jira(
    'jira.getProject by ID',
    { method: 'GET', path: `/rest/api/3/project/${PROJECT_ID}` },
    { status: 200, body: projectJson() },
  ),
  jira(
    'jira.getFields',
    { method: 'GET', path: '/rest/api/3/field' },
    {
      status: 200,
      body: fieldsJson(),
    },
  ),
  jira(
    'jira.getUser',
    { method: 'GET', path: '/rest/api/3/user', query: { accountId: ACCOUNT_ID } },
    { status: 200, body: userJson(ACCOUNT_ID) },
  ),
  jira(
    'jira.findGroups',
    { method: 'GET', path: '/rest/api/3/groups/picker' },
    {
      status: 200,
      body: {
        header: 'Showing 2 of 2 matching groups',
        total: 2,
        groups: [
          groupJson('00000000-0000-4000-8000-0000000000a1', 'quality-engineers'),
          groupJson('00000000-0000-4000-8000-0000000000a2', 'quality-approvers'),
        ],
      },
    },
  ),
  jira(
    'jira.createIssue',
    { method: 'POST', path: '/rest/api/3/issue' },
    {
      status: 201,
      body: { id: '10004', key: 'QA-4', self: 'https://example.invalid/rest/api/3/issue/10004' },
    },
  ),
  confluence('confluence.getPage', { path: PAGE }, { status: 200, body: v2Page() }),
  confluence(
    'confluence.getPage ADF',
    { path: PAGE, query: { 'body-format': 'atlas_doc_format' } },
    { status: 200, body: v2Page(withBody('atlas_doc_format', ADF_VALUE)) },
  ),
  confluence(
    'confluence.getPage storage',
    { path: PAGE, query: { 'body-format': 'storage' } },
    { status: 200, body: v2Page(withBody('storage', STORAGE_VALUE)) },
  ),
  confluence(
    'confluence.getPage missing',
    { path: `/wiki/api/v2/pages/${MISSING_PAGE_ID}` },
    { status: 404, body: { errors: [{ status: 404, code: 'NOT_FOUND', title: 'Not Found' }] } },
  ),
  confluence(
    'confluence.listPageVersions page 1',
    { path: VERSIONS },
    {
      status: 200,
      body: v2List([v2Version(7), v2Version(6), v2Version(5)], VERSIONS_PAGE_2, VERSIONS),
    },
  ),
  confluence(
    'confluence.listPageVersions page 2',
    { path: VERSIONS, query: { cursor: VERSIONS_PAGE_2 } },
    { status: 200, body: v2List([v2Version(4), v2Version(3), v2Version(2), v2Version(1)]) },
  ),
  confluence(
    'confluence.getSpace by key',
    { path: '/wiki/api/v2/spaces', query: { keys: SPACE_KEY } },
    { status: 200, body: v2List([v2Space()]) },
  ),
  confluence(
    'confluence.getSpace by ID',
    { path: `/wiki/api/v2/spaces/${SPACE_ID}` },
    { status: 200, body: v2Space() },
  ),
  confluence(
    'confluence.searchPages page 1',
    { path: CONTENT_SEARCH },
    {
      status: 200,
      body: v2List([v1Hit(PAGE_ID), v1Hit('163843')], CONTENT_PAGE_2, CONTENT_SEARCH),
    },
  ),
  confluence(
    'confluence.searchPages page 2',
    { path: CONTENT_SEARCH, query: { cursor: CONTENT_PAGE_2 } },
    { status: 200, body: v2List([v1Hit('163844')]) },
  ),
  confluence(
    'confluence.searchPages by ID',
    { path: CONTENT_SEARCH, query: { cql: `type = "page" AND id = "${PAGE_ID}"` } },
    { status: 200, body: v2List([v1Hit(PAGE_ID)]) },
  ),
]);
