import { z } from 'zod';
import type { Instant, JsonValue } from '@procedureos/contracts';
import { GatewayError } from '../errors/gateway-error.js';
import type { ResponseSchema } from '../http/json-body.js';
import {
  nullable,
  zAccountId,
  zDisplayText,
  zIssueKey,
  zIssueSummary,
  zJiraTimestamp,
  zNumericId,
} from './schemas.js';
import type { JiraIssueSummary } from './types.js';

/**
 * Typed field selection (design §4.1): an issue read returns the summary fields plus exactly the
 * fields a caller names from this allow-list, never `*all`. The result type follows the selection,
 * so a caller cannot read a field it did not request.
 */

export const JIRA_STANDARD_FIELDS = [
  'summary',
  'issuetype',
  'assignee',
  'reporter',
  'priority',
  'labels',
  'created',
  'resolution',
  'duedate',
  'parent',
  'issuelinks',
] as const;
export type JiraStandardField = (typeof JIRA_STANDARD_FIELDS)[number];
export type JiraCustomFieldId = `customfield_${number}`;
export type JiraSelectableField = JiraStandardField | JiraCustomFieldId;

/** Fields every issue read requests for the summary. */
export const JIRA_SUMMARY_FIELDS = ['project', 'status', 'updated'] as const;

/** Most fields one read may select. */
export const JIRA_MAX_SELECTED_FIELDS = 50;

export type JiraNamedRef = { readonly id: string; readonly name: string };
export type JiraUserRef = { readonly accountId: string; readonly displayName?: string };

export type JiraStandardFieldValues = {
  readonly summary: string;
  readonly issuetype: JiraNamedRef & { readonly subtask: boolean };
  readonly assignee: JiraUserRef | null;
  readonly reporter: JiraUserRef | null;
  readonly priority: JiraNamedRef | null;
  readonly labels: readonly string[];
  readonly created: Instant;
  readonly resolution: JiraNamedRef | null;
  /** `YYYY-MM-DD`. */
  readonly duedate: string | null;
  readonly parent: { readonly id: string; readonly key: string } | null;
  /** Linked issues by numeric ID with the link type's name, both directions. */
  readonly issuelinks: readonly { readonly issueId: string; readonly type: string }[];
};

/** An issue with the summary fields and the selected fields `F`. */
export type JiraIssue<F extends JiraSelectableField = never> = JiraIssueSummary & {
  readonly fields: { readonly [K in Extract<F, JiraStandardField>]: JiraStandardFieldValues[K] };
  /** Raw JSON of each selected custom field; `null` when the issue has no value. */
  readonly customFields: Readonly<Record<Extract<F, JiraCustomFieldId>, JsonValue | null>>;
};

const zNamedRef = z
  .object({ id: zNumericId, name: zDisplayText })
  .transform(({ id, name }): JiraNamedRef => ({ id, name }));

const zUserRef = z
  .object({ accountId: zAccountId, displayName: zDisplayText.optional() })
  .transform(({ accountId, displayName }): JiraUserRef => ({
    accountId,
    ...(displayName === undefined ? {} : { displayName }),
  }));

/** Schemas of the selectable standard fields. [VERIFY: SPK-03 Q02] */
const STANDARD_FIELD_SCHEMAS: {
  readonly [K in JiraStandardField]: z.ZodType<JiraStandardFieldValues[K]>;
} = {
  summary: z.string().max(1_024),
  issuetype: z
    .object({ id: zNumericId, name: zDisplayText, subtask: z.boolean() })
    .transform(({ id, name, subtask }) => ({ id, name, subtask })),
  assignee: nullable(zUserRef),
  reporter: nullable(zUserRef),
  priority: nullable(zNamedRef),
  labels: z
    .array(z.string().max(255))
    .max(1_000)
    .nullish()
    .transform((labels): readonly string[] => labels ?? []),
  created: zJiraTimestamp,
  resolution: nullable(zNamedRef),
  duedate: nullable(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  parent: nullable(
    z.object({ id: zNumericId, key: zIssueKey }).transform(({ id, key }) => ({ id, key })),
  ),
  issuelinks: z
    .array(
      z.object({
        type: z.object({ name: zDisplayText }),
        inwardIssue: z.object({ id: zNumericId }).optional(),
        outwardIssue: z.object({ id: zNumericId }).optional(),
      }),
    )
    .max(1_000)
    .nullish()
    .transform((links) =>
      (links ?? []).flatMap((link) =>
        [link.inwardIssue, link.outwardIssue].flatMap((end) =>
          end === undefined ? [] : [{ issueId: end.id, type: link.type.name }],
        ),
      ),
    ),
};

/** A custom field's raw JSON; absent reads as `null`. */
const zCustomFieldValue = z.unknown().transform((value): JsonValue | null => {
  // The body came from JSON.parse, so any defined value is JSON.
  return value === undefined ? null : (value as JsonValue);
});

const STANDARD: ReadonlySet<string> = new Set(JIRA_STANDARD_FIELDS);
const CUSTOM_FIELD = /^customfield_[0-9]{1,20}$/;

export const isCustomFieldId = (field: string): field is JiraCustomFieldId =>
  CUSTOM_FIELD.test(field);

/** The selection de-duplicated and checked against the allow-list; `VALIDATION_FAILED` otherwise. */
export function validateSelection<F extends JiraSelectableField>(fields: readonly F[]): F[] {
  if (fields.length > JIRA_MAX_SELECTED_FIELDS) throw new GatewayError('VALIDATION_FAILED');
  const unique = [...new Set(fields)];
  for (const field of unique) {
    if (typeof field !== 'string' || (!STANDARD.has(field) && !isCustomFieldId(field))) {
      throw new GatewayError('VALIDATION_FAILED');
    }
  }
  return unique;
}

/** The `fields` parameter for a read: summary fields first, then the selection. */
export const requestedFields = (selection: readonly JiraSelectableField[]): string[] => [
  ...JIRA_SUMMARY_FIELDS,
  ...selection,
];

/**
 * The response schema for an issue read with `selection` (already validated). The summary parse is
 * typed; the selected fields are parsed against their own schemas and assembled by name.
 */
export function issueSchema<F extends JiraSelectableField>(
  selection: readonly F[],
): ResponseSchema<JiraIssue<F>> {
  const names: readonly JiraSelectableField[] = selection;
  const shape: Record<string, z.ZodType> = {};
  for (const field of names) {
    shape[field] = isCustomFieldId(field) ? zCustomFieldValue : STANDARD_FIELD_SCHEMAS[field];
  }
  const selected = z.object({ fields: z.object(shape) });
  return {
    safeParse(input) {
      const summary = zIssueSummary.safeParse(input);
      const extra = selected.safeParse(input);
      if (!summary.success || !extra.success) return { success: false };
      const fields: Record<string, unknown> = {};
      const customFields: Record<string, unknown> = {};
      for (const field of selection) {
        const target = isCustomFieldId(field) ? customFields : fields;
        target[field] = extra.data.fields[field];
      }
      // The two records hold exactly the selected names with their parsed values.
      const issue = { ...summary.data, fields, customFields } as unknown as JiraIssue<F>;
      return { success: true, data: issue };
    },
  };
}

/** The summary part of an issue, without the selected fields. */
export const toSummary = (issue: JiraIssueSummary): JiraIssueSummary => ({
  id: issue.id,
  key: issue.key,
  projectId: issue.projectId,
  projectKey: issue.projectKey,
  statusName: issue.statusName,
  statusCategory: issue.statusCategory,
  updatedAt: issue.updatedAt,
});
