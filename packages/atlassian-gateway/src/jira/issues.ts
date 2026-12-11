import { zJsonValue } from '@procedureos/contracts';
import type { JsonValue } from '@procedureos/contracts';
import type { GatewayMeta } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import { issueSchema, requestedFields, validateSelection } from './fields.js';
import type { JiraCustomFieldId, JiraIssue, JiraSelectableField } from './fields.js';
import type { JiraOperation } from './operation.js';
import { ISSUE_KEY, JIRA_PATHS, NUMERIC_ID, requireMatch, requireText } from './paths.js';
import { JIRA_PROPERTY_KEY, intentFallbackLabel, requireIntent } from './properties.js';
import type { WorkItemIntent } from './properties.js';
import { zCreatedIssue } from './schemas.js';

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

/** A new issue (design §4.1), in the shape Jira's create endpoint takes. [VERIFY: SPK-03 Q05] */
export type JiraCreateIssue = {
  readonly projectId: string;
  readonly issueTypeId: string;
  /** Single line, 1–255 characters. */
  readonly summary: string;
  /** An Atlassian Document Format document, at most 32 KiB. */
  readonly description?: JsonValue;
  /** At most 50, each 1–255 characters without whitespace. */
  readonly labels?: readonly string[];
  /** At most 50 `customfield_<n>` values, each at most 32 KiB. */
  readonly customFields?: Readonly<Record<JiraCustomFieldId, JsonValue>>;
  /** Written as the `procedureos` property so a lost response can be found (S15-DR-037). */
  readonly intent: WorkItemIntent;
};

export const JIRA_CREATE_LIMITS = Object.freeze({
  summaryLength: 255,
  labels: 50,
  labelLength: 255,
  customFields: 50,
  valueBytes: 32 * 1_024,
});

const LABEL = /^\S+$/u;
const CUSTOM_FIELD_ID = /^customfield_[0-9]{1,20}$/;
const zFieldValue = zJsonValue({ maxBytes: JIRA_CREATE_LIMITS.valueBytes });

function requireValue(value: unknown): JsonValue {
  const parsed = zFieldValue.safeParse(value);
  if (!parsed.success) throw new GatewayError('VALIDATION_FAILED');
  return parsed.data;
}

function requireLabels(labels: readonly string[]): string[] {
  if (labels.length > JIRA_CREATE_LIMITS.labels) throw new GatewayError('VALIDATION_FAILED');
  return labels.map((label) =>
    requireMatch(requireText(label, 1, JIRA_CREATE_LIMITS.labelLength), LABEL),
  );
}

function requireCustomFields(
  values: Readonly<Record<JiraCustomFieldId, JsonValue>>,
): [string, JsonValue][] {
  const entries = Object.entries(values);
  if (entries.length > JIRA_CREATE_LIMITS.customFields) {
    throw new GatewayError('VALIDATION_FAILED');
  }
  return entries.map(([id, value]) => [requireMatch(id, CUSTOM_FIELD_ID), requireValue(value)]);
}

/**
 * Creates an issue carrying the intent property and, until SPK-03 Q05 shows the property is
 * searchable, the fallback label `pos-ijb-<jobId>` (risk R-15-03), so reconciliation can look the
 * issue up before any retry (design §6.4). Never retried here: a lost response is
 * `EXTERNAL_RESULT_UNKNOWN`. [VERIFY: SPK-03 Q05]
 */
export async function createIssue(
  op: JiraOperation,
  req: JiraCreateIssue,
): Promise<{ issueId: string; issueKey: string; meta: GatewayMeta }> {
  const intent = requireIntent(req.intent);
  const labels = [
    ...new Set([...requireLabels(req.labels ?? []), intentFallbackLabel(intent.jobId)]),
  ];
  const fields: Record<string, JsonValue> = {
    ...Object.fromEntries(requireCustomFields(req.customFields ?? {})),
    project: { id: requireMatch(req.projectId, NUMERIC_ID) },
    issuetype: { id: requireMatch(req.issueTypeId, NUMERIC_ID) },
    summary: requireText(req.summary, 1, JIRA_CREATE_LIMITS.summaryLength),
    ...(req.description === undefined ? {} : { description: requireValue(req.description) }),
    labels,
  };

  const result = await op.execute({
    product: 'JIRA',
    method: 'POST',
    path: JIRA_PATHS.createIssue,
    body: {
      fields,
      properties: [
        {
          key: JIRA_PROPERTY_KEY,
          value: { intent: { jobId: intent.jobId, idempotencyKey: intent.idempotencyKey } },
        },
      ],
    },
    operation: 'jira.createIssue',
    kind: 'WRITE',
    schema: zCreatedIssue,
  });
  return { ...result.value, meta: result.meta };
}
