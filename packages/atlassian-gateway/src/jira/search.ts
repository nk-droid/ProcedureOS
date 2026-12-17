import type { GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import type { ResponseSchema } from '../http/json-body.js';
import { jql, jqlText } from '../jql/builder.js';
import type { Jql } from '../jql/builder.js';
import { issueSchema, requestedFields, toSummary, validateSelection } from './fields.js';
import type { JiraIssue, JiraSelectableField } from './fields.js';
import type { JiraOperation } from './operation.js';
import { clampCount } from './operation.js';
import { JIRA_PATHS, NUMERIC_ID, requireIds } from './paths.js';
import { zSearchPage } from './schemas.js';
import type { JiraIssueSummary, JiraPage } from './types.js';

/** S15-DR-027 page size and cap. */
export const JIRA_SEARCH_PAGE_SIZE = Object.freeze({ default: 50, max: 100 });
export const JIRA_SEARCH_CAP = Object.freeze({ default: 500, max: 1_000 });
/** Most issue IDs one `visibleIssueIds` call checks. */
export const JIRA_VISIBLE_ISSUE_IDS_MAX = 100;
/** Pages allowed beyond the cap's own page count before the search stops as truncated. */
const EXTRA_PAGES = 10;

type SearchPage<F extends JiraSelectableField> = {
  readonly issues: readonly JiraIssue<F>[];
  readonly nextPageToken?: string;
  readonly isLast?: boolean;
};

/**
 * One search page with every issue parsed against the selection inside the pipeline, so one
 * malformed issue is an invalid body (design §5.3) with its health signal, not a silent skip.
 */
function searchPageSchema<F extends JiraSelectableField>(
  issue: ResponseSchema<JiraIssue<F>>,
): ResponseSchema<SearchPage<F>> {
  return {
    safeParse(input) {
      const page = zSearchPage.safeParse(input);
      if (!page.success) return { success: false };
      const issues: JiraIssue<F>[] = [];
      for (const raw of page.data.issues) {
        const parsed = issue.safeParse(raw);
        if (!parsed.success) return { success: false };
        issues.push(parsed.data);
      }
      return { success: true, data: { ...page.data, issues } };
    },
  };
}

/** A well-formed page that still cannot be used, e.g. a repeated page token. */
const unusablePage = (): GatewayError =>
  new GatewayError('SOURCE_UNAVAILABLE', { detail: { row: 'BODY_INVALID' } });

export type JiraSearchQuery<F extends JiraSelectableField> = {
  /** Builder output only (S15-DR-020). */
  readonly jql: Jql;
  readonly fields: readonly F[];
  /** Issues per request; default 50, clamped to 1–100. */
  readonly pageSize?: number;
  /** Most issues returned; default 500, clamped to 1–1,000. */
  readonly maxResults?: number;
};

/**
 * JQL search with truncation detection (design §5.5). Pages follow `nextPageToken` until Jira says
 * it is the last page or the cap is reached. Reaching the cap while Jira still offers a page sets
 * `truncated`. A failed page fails the whole search: the caller never receives a partial result as
 * if it were complete. Completeness is never computed from a `total` (risk R-15-07).
 */
export async function searchJql<F extends JiraSelectableField>(
  op: JiraOperation,
  q: JiraSearchQuery<F>,
): Promise<JiraPage<JiraIssue<F>>> {
  const selection = validateSelection(q.fields);
  // App-mode link sync reads id, key, project and status only (design §5.1).
  if (op.restriction === 'LINK_METADATA_ONLY' && selection.length > 0) {
    throw new GatewayError('FORBIDDEN');
  }
  const text = jqlText(q.jql);
  const pageSize = clampCount(
    q.pageSize,
    JIRA_SEARCH_PAGE_SIZE.default,
    1,
    JIRA_SEARCH_PAGE_SIZE.max,
  );
  const cap = clampCount(q.maxResults, JIRA_SEARCH_CAP.default, 1, JIRA_SEARCH_CAP.max);
  const schema = searchPageSchema(issueSchema(selection));
  const fields = requestedFields(selection);
  const maxPages = Math.ceil(cap / pageSize) + EXTRA_PAGES;

  const items: JiraIssue<F>[] = [];
  const seen = new Set<string>();
  let first: GatewayMeta | undefined;
  let token: string | undefined;
  let pagesFetched = 0;
  let more = true;
  while (more && items.length < cap && pagesFetched < maxPages) {
    const result = await op.execute({
      product: 'JIRA',
      method: 'POST',
      path: JIRA_PATHS.searchJql,
      body: {
        jql: text,
        fields,
        maxResults: Math.min(pageSize, cap - items.length),
        ...(token === undefined ? {} : { nextPageToken: token }),
      },
      operation: 'jira.searchJql',
      kind: 'READ',
      schema,
    });
    first ??= result.meta;
    pagesFetched += 1;
    const page = result.value;
    for (const issue of page.issues) {
      // Pages can overlap when issues change during paging; each issue counts once.
      if (seen.has(issue.id)) continue;
      seen.add(issue.id);
      items.push(issue);
    }
    // The same token again would page forever: an unusable body, not an empty result.
    if (page.nextPageToken !== undefined && page.nextPageToken === token) throw unusablePage();
    token = page.nextPageToken;
    // `isLast: false` without a token still means Jira has more than it returned.
    more = page.isLast !== true && (token !== undefined || page.isLast === false);
    if (token === undefined) break;
  }
  if (first === undefined) throw new GatewayError('INTERNAL_ERROR');
  const truncated = more || items.length > cap;
  const kept = items.slice(0, cap);
  return {
    items: kept,
    resultCount: kept.length,
    truncated,
    pagesFetched,
    meta: op.combine(first),
  };
}

export type JiraSearchPageQuery<F extends JiraSelectableField> = {
  readonly jql: Jql;
  readonly fields: readonly F[];
  /** 1–100; default 50. */
  readonly pageSize?: number;
  /** The previous page's `nextPageToken`. */
  readonly pageToken?: string;
};

export type JiraSearchPageResult<F extends JiraSelectableField> = {
  readonly issues: readonly JiraIssue<F>[];
  readonly isLast: boolean;
  readonly nextPageToken?: string;
  readonly meta: GatewayMeta;
};

/**
 * One page of a JQL search, for callers that page themselves and judge completeness (the context
 * register adapter, S05). `isLast` is true only when Jira says so.
 */
export async function searchJqlPage<F extends JiraSelectableField>(
  op: JiraOperation,
  q: JiraSearchPageQuery<F>,
): Promise<JiraSearchPageResult<F>> {
  const selection = validateSelection(q.fields);
  if (op.restriction === 'LINK_METADATA_ONLY' && selection.length > 0) {
    throw new GatewayError('FORBIDDEN');
  }
  const pageSize = clampCount(
    q.pageSize,
    JIRA_SEARCH_PAGE_SIZE.default,
    1,
    JIRA_SEARCH_PAGE_SIZE.max,
  );
  const result = await op.execute({
    product: 'JIRA',
    method: 'POST',
    path: JIRA_PATHS.searchJql,
    body: {
      jql: jqlText(q.jql),
      fields: requestedFields(selection),
      maxResults: pageSize,
      ...(q.pageToken === undefined ? {} : { nextPageToken: q.pageToken }),
    },
    operation: 'jira.searchJql',
    kind: 'READ',
    schema: searchPageSchema(issueSchema(selection)),
  });
  const page = result.value;
  if (page.nextPageToken !== undefined && page.nextPageToken === q.pageToken) throw unusablePage();
  const isLast =
    page.isLast === true || (page.isLast === undefined && page.nextPageToken === undefined);
  return {
    issues: page.issues,
    isLast,
    ...(page.nextPageToken === undefined ? {} : { nextPageToken: page.nextPageToken }),
    meta: result.meta,
  };
}

/**
 * Which of `issueIds` the call's identity can see (design §7.4): one `id in (…)` search, so
 * per-viewer filtering costs one request per 100 issues. An ID absent from the result is not
 * visible (or does not exist). [VERIFY: SPK-03 Q01] that unknown IDs filter rather than fail.
 */
export async function visibleIssueIds(
  op: JiraOperation,
  issueIds: readonly string[],
): Promise<{ visible: JiraIssueSummary[]; meta: GatewayMeta }> {
  const ids = requireIds(issueIds, NUMERIC_ID, JIRA_VISIBLE_ISSUE_IDS_MAX);
  const query = jql.query(
    jql.in(
      'id',
      ids.map((id) => jql.number(id)),
    ),
  );
  const page = await searchJql(op, {
    jql: query,
    fields: [],
    pageSize: JIRA_VISIBLE_ISSUE_IDS_MAX,
    maxResults: ids.length,
  });
  const requested = new Set(ids);
  const visible = page.items.filter((issue) => requested.has(issue.id));
  // Jira reports `isLast: false` with a token whenever a page is exactly full, even when nothing
  // follows (live, 2026-12-18). `id in (…)` matches only the requested IDs, so a full page holding
  // every one of them is complete; any other truncated answer cannot be trusted.
  if (page.truncated && visible.length < requested.size) throw unusablePage();
  return { visible: visible.map(toSummary), meta: page.meta };
}
