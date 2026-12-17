import { z } from 'zod';
import { formatInstant, zJsonValue } from '@procedureos/contracts';
import type { Instant, JsonValue } from '@procedureos/contracts';
import { ACCOUNT_ID, GROUP_ID, ISSUE_KEY, NUMERIC_ID, PROJECT_KEY } from './paths.js';
import type {
  JiraAccountType,
  JiraFieldDef,
  JiraIssueSummary,
  JiraIssueType,
  JiraProject,
  JiraStatusCategory,
  JiraUser,
} from './types.js';

/**
 * Zod schemas for Jira responses (design §4.1, §5.2 "Zod parse"). Strict on the fields the client
 * uses: a missing or malformed used field fails the parse, which the pipeline maps to
 * `SOURCE_UNAVAILABLE` for reads and `UNKNOWN` for writes (design §5.3). Unknown fields are
 * accepted and dropped, so only what a result type names leaves the gateway.
 *
 * Every shape here is unconfirmed until SPK-03 records real responses. [VERIFY: SPK-03]
 */

export const zNumericId = z.string().regex(NUMERIC_ID);
export const zIssueKey = z.string().regex(ISSUE_KEY);
export const zProjectKey = z.string().regex(PROJECT_KEY);
export const zAccountId = z.string().regex(ACCOUNT_ID);
export const zGroupId = z.string().regex(GROUP_ID);
/** Names and labels shown to users; bounded so one field cannot dominate a response. */
export const zDisplayText = z.string().max(1_024);
const zShortCode = z.string().max(255);

/** `null` when Jira omits the field or sends `null`. */
export const nullable = <T>(schema: z.ZodType<T>) =>
  schema.nullish().transform((value): T | null => value ?? null);

/** Jira's `2026-12-10T12:00:00.000+0000`. [VERIFY: SPK-03 Q02] */
const JIRA_TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})$/;

/** A Jira timestamp as an `Instant` (UTC, milliseconds), or `null` if it is not one. */
export function parseJiraTimestamp(value: string): Instant | null {
  const match = JIRA_TIMESTAMP.exec(value);
  if (match === null) return null;
  const [, dateTime, fraction = '', zone = 'Z'] = match;
  const millis = fraction.padEnd(3, '0').slice(0, 3);
  const offset = zone === 'Z' ? 'Z' : `${zone.slice(0, 3)}:${zone.slice(-2)}`;
  const ms = Date.parse(`${dateTime ?? ''}.${millis}${offset}`);
  return Number.isNaN(ms) ? null : formatInstant(new Date(ms));
}

export const zJiraTimestamp = z
  .string()
  .max(64)
  .transform((value, ctx): Instant => {
    const instant = parseJiraTimestamp(value);
    if (instant !== null) return instant;
    ctx.addIssue({ code: 'custom', message: 'Not a Jira timestamp' });
    return z.NEVER;
  });

/** Status category keys. [VERIFY: SPK-03 Q02] */
const STATUS_CATEGORIES: ReadonlyMap<string, JiraStatusCategory> = new Map([
  ['new', 'TO_DO'],
  ['indeterminate', 'IN_PROGRESS'],
  ['done', 'DONE'],
]);

const ACCOUNT_TYPES: ReadonlyMap<string, JiraAccountType> = new Map([
  ['atlassian', 'atlassian'],
  ['app', 'app'],
  ['customer', 'customer'],
]);

/** The fields of an issue every read needs: `project`, `status` and `updated`. */
export const zIssueSummary = z
  .object({
    id: zNumericId,
    key: zIssueKey,
    fields: z.object({
      project: z.object({ id: zNumericId, key: zProjectKey }),
      status: z.object({
        name: zDisplayText,
        statusCategory: z.object({ key: zShortCode }),
      }),
      updated: zJiraTimestamp,
    }),
  })
  .transform(({ id, key, fields }): JiraIssueSummary => ({
    id,
    key,
    projectId: fields.project.id,
    projectKey: fields.project.key,
    statusName: fields.status.name,
    statusCategory: STATUS_CATEGORIES.get(fields.status.statusCategory.key) ?? 'UNKNOWN',
    updatedAt: fields.updated,
  }));

/** One page of `POST /search/jql`; issues are parsed separately against the field selection. */
export const zSearchPage = z
  .object({
    issues: z.array(z.unknown()).max(5_000),
    nextPageToken: z.string().min(1).max(8_192).nullish(),
    isLast: z.boolean().optional(),
  })
  .transform(({ issues, nextPageToken, isLast }) => ({
    issues,
    ...(nextPageToken === null || nextPageToken === undefined ? {} : { nextPageToken }),
    ...(isLast === undefined ? {} : { isLast }),
  }));

export const zJiraUser = z
  .object({
    accountId: zAccountId,
    accountType: zShortCode.optional(),
    active: z.boolean(),
    displayName: zDisplayText.optional(),
  })
  .transform((user): JiraUser => ({
    accountId: user.accountId,
    accountType: ACCOUNT_TYPES.get(user.accountType ?? '') ?? 'unknown',
    active: user.active,
    ...(user.displayName === undefined ? {} : { displayName: user.displayName }),
  }));

/** A group as Jira lists it; `groupId` may be missing for legacy groups. [VERIFY: SPK-03 Q07] */
export const zJiraGroup = z.object({ name: zDisplayText, groupId: zGroupId.nullish() });

/** Offset-paged list bodies (`startAt`/`maxResults`/`isLast`). */
export const offsetPage = <T>(item: z.ZodType<T>) =>
  z.object({ values: z.array(item).max(1_000), isLast: z.boolean() });

export const zJiraProject = z
  .object({
    id: zNumericId,
    key: zProjectKey,
    name: zDisplayText,
    projectTypeKey: zShortCode.optional(),
  })
  .transform((project): JiraProject => ({
    id: project.id,
    key: project.key,
    name: project.name,
    ...(project.projectTypeKey === undefined ? {} : { projectTypeKey: project.projectTypeKey }),
  }));

export const zJiraFieldDefs = z.array(
  z
    .object({
      id: zShortCode,
      name: zDisplayText,
      custom: z.boolean(),
      schema: z.object({ type: zShortCode, custom: zShortCode.optional() }).optional(),
    })
    .transform((field): JiraFieldDef => ({
      id: field.id,
      name: field.name,
      custom: field.custom,
      ...(field.schema === undefined ? {} : { schemaType: field.schema.type }),
      ...(field.schema?.custom === undefined ? {} : { customType: field.schema.custom }),
    })),
);

export const zJiraIssueTypes = z.array(
  z
    .object({
      id: zNumericId,
      name: zDisplayText,
      subtask: z.boolean(),
      hierarchyLevel: z.number().int().optional(),
    })
    .transform((type): JiraIssueType => ({
      id: type.id,
      name: type.name,
      subtask: type.subtask,
      ...(type.hierarchyLevel === undefined ? {} : { hierarchyLevel: type.hierarchyLevel }),
    })),
);

/**
 * `GET /mypermissions` for exactly the requested keys; a requested key missing from the response
 * fails the parse rather than reading as "not granted". [VERIFY: SPK-03 Q03, Q07]
 */
export function myPermissionsSchema<P extends string>(keys: readonly P[]) {
  const granted = z.object({ havePermission: z.boolean() });
  const shape = Object.fromEntries(keys.map((key) => [key, granted]));
  return z
    .object({ permissions: z.object(shape) })
    .transform(({ permissions }, ctx): Readonly<Record<P, boolean>> => {
      const result = {} as Record<P, boolean>;
      for (const key of keys) {
        const entry = permissions[key];
        if (entry === undefined) {
          ctx.addIssue({ code: 'custom', message: 'Permission missing' });
          return z.NEVER;
        }
        result[key] = entry.havePermission;
      }
      return result;
    });
}

/** `201 {id, key}` from create. */
export const zCreatedIssue = z
  .object({ id: zNumericId, key: zIssueKey })
  .transform(({ id, key }) => ({ issueId: id, issueKey: key }));

/** `{id}` from a remote-link upsert. [VERIFY: SPK-03 Q06] */
export const zRemoteLinkResult = z
  .object({ id: z.union([z.number().int().nonnegative(), zNumericId]) })
  .transform(({ id }) => ({ remoteLinkId: String(id) }));

/** Issue property values are at most 32 KiB. [VERIFY: SPK-03 Q05] */
export const ISSUE_PROPERTY_MAX_BYTES = 32 * 1_024;

export const zIssueProperty = z
  .object({ value: zJsonValue({ maxBytes: 2 * ISSUE_PROPERTY_MAX_BYTES }) })
  .transform(({ value }): JsonValue => value);

/** Writes whose 2xx body the client does not use (e.g. a property PUT, often empty). */
export const zIgnoredBody = z.unknown().transform((): null => null);

/** Any JSON object: the health probe needs only a well-formed 2xx. */
export const zServerInfo = z.object({}).transform((): true => true);

/** `GET /issuesecurityschemes/search`: only whether any scheme came back matters. */
export const zIssueSecuritySchemeSearch = z
  .object({ values: z.array(z.object({}).loose()).max(1000) })
  .transform((page): number => page.values.length);
