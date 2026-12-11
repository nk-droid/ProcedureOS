import type { GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import { issueSchema, requestedFields, validateSelection } from './fields.js';
import type { JiraIssue, JiraSelectableField } from './fields.js';
import type { JiraOperation } from './operation.js';
import { ISSUE_KEY, JIRA_PATHS, NUMERIC_ID, requireMatch } from './paths.js';

/** An issue by numeric ID (its identity, S15-DR-030) or by key. */
export type JiraIssueRef = { readonly issueId: string } | { readonly issueKey: string };

/** The validated path segment for a reference. */
export function issueRefSegment(ref: JiraIssueRef): string {
  return 'issueId' in ref
    ? requireMatch(ref.issueId, NUMERIC_ID)
    : requireMatch(ref.issueKey, ISSUE_KEY);
}

/**
 * One issue: ID, key, project, status, category and `updatedAt`, plus the selected fields
 * (S15-AC-002). A missing or invisible issue is `NOT_FOUND` either way (E-03).
 */
export async function getIssue<F extends JiraSelectableField>(
  op: JiraOperation,
  ref: JiraIssueRef,
  fields: readonly F[],
): Promise<{ issue: JiraIssue<F>; meta: GatewayMeta }> {
  const selection = validateSelection(fields);
  // App-mode link sync reads id, key, project and status only (design §5.1).
  if (op.restriction === 'LINK_METADATA_ONLY' && selection.length > 0) {
    throw new GatewayError('FORBIDDEN');
  }
  const result = await op.execute({
    product: 'JIRA',
    method: 'GET',
    path: JIRA_PATHS.issue(issueRefSegment(ref)),
    query: { fields: requestedFields(selection).join(',') },
    operation: 'jira.getIssue',
    kind: 'READ',
    schema: issueSchema(selection),
  });
  return { issue: result.value, meta: result.meta };
}
