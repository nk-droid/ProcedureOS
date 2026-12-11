import type { GatewayCall, GatewayMeta } from '../call.js';
import type { JiraIssue, JiraSelectableField } from './fields.js';
import { getIssue } from './issues.js';
import type { JiraIssueRef } from './issues.js';
import { beginOperation } from './operation.js';
import type { JiraClientDeps, JiraMethod, JiraOperation } from './operation.js';
import { searchJql, visibleIssueIds } from './search.js';
import type { JiraSearchQuery } from './search.js';
import type { JiraIssueSummary, JiraPage } from './types.js';

/**
 * Typed Jira client (S15 design §4.1, T15-009). Every method runs through the request pipeline, so
 * the principal policy is evaluated before any I/O; each method also checks that it fits the call's
 * operation class. Input is validated before I/O (`VALIDATION_FAILED`). Every refusal is a rejected
 * promise, never a synchronous throw.
 */
export type JiraClient = {
  getIssue<const F extends JiraSelectableField = never>(
    ref: JiraIssueRef,
    fields: readonly F[],
  ): Promise<{ issue: JiraIssue<F>; meta: GatewayMeta }>;
  searchJql<const F extends JiraSelectableField = never>(
    q: JiraSearchQuery<F>,
  ): Promise<JiraPage<JiraIssue<F>>>;
  /** Per-viewer filter via `id in (…)`; 1–100 IDs. */
  visibleIssueIds(
    issueIds: readonly string[],
  ): Promise<{ visible: JiraIssueSummary[]; meta: GatewayMeta }>;
};

/** A Jira client bound to one call (`gateway.jira(call)`, design §4.1). */
export function createJiraClient(deps: JiraClientDeps, call: GatewayCall): JiraClient {
  /** Starts `method` on the next tick, so a refusal before I/O still rejects the promise. */
  const run = <T>(method: JiraMethod, body: (op: JiraOperation) => Promise<T>): Promise<T> =>
    Promise.resolve().then(() => body(beginOperation(deps, call, method)));

  return {
    getIssue: (ref, fields) => run('getIssue', (op) => getIssue(op, ref, fields)),
    searchJql: (q) => run('searchJql', (op) => searchJql(op, q)),
    visibleIssueIds: (issueIds) => run('visibleIssueIds', (op) => visibleIssueIds(op, issueIds)),
  };
}
