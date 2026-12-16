import { z } from 'zod';
import { zId, zInstant } from '../validation/index.js';

/*
 * Execution to Jira issue links (S15 design §4, §7.4; T15-020). R1 publishes `linkExecutionToIssue`
 * (origin link only) and `getIssueLinks`; unlinking, work-item roles and the backlink intent are
 * deferred (PRG-DEC-02). The issue ID is the numeric Jira ID; nothing here carries issue content.
 */

export const zJiraIssueId = z
  .string()
  .max(20)
  .regex(/^[0-9]{1,20}$/);

export const IssueLinkRole = z.enum([
  'ORIGIN_REQUEST',
  'WORK_ITEM',
  'RELATED',
  'CAPA_CASE',
  'JSM_REQUEST',
]);
export type IssueLinkRole = z.output<typeof IssueLinkRole>;

export const IssueLinkState = z.enum([
  'ACTIVE',
  'ISSUE_DELETED',
  'INACCESSIBLE_TO_APP',
  'UNLINKED',
]);
export type IssueLinkState = z.output<typeof IssueLinkState>;

export const IssueStatusCategory = z.enum(['TO_DO', 'IN_PROGRESS', 'DONE', 'UNKNOWN']);
export type IssueStatusCategory = z.output<typeof IssueStatusCategory>;

/** One link as the viewer may see it. Jira status is a mirror, never procedure state (RUN-015). */
export const IssueLinkView = z.strictObject({
  linkId: zId('ilk'),
  runId: zId('run'),
  linkRole: IssueLinkRole,
  linkState: IssueLinkState,
  jiraIssueId: zJiraIssueId,
  /** Only when the viewer can browse the issue in Jira; otherwise `ACCESS_LIMITED`. */
  viewerAccess: z.enum(['VISIBLE', 'ACCESS_LIMITED']),
  issue: z
    .strictObject({
      key: z.string().min(1).max(120),
      statusName: z.string().min(1).max(255).optional(),
      statusCategory: IssueStatusCategory.optional(),
    })
    .optional(),
  lastSyncedAt: zInstant.optional(),
  mirrorNotice: z.literal('JIRA_STATUS_IS_NOT_PROCEDURE_STATE'),
  createdAt: zInstant,
});
export type IssueLinkView = z.output<typeof IssueLinkView>;

export const LinkExecutionToIssuePayload = z.strictObject({
  runId: zId('run'),
  jiraIssueId: zJiraIssueId,
  /** R1: the run's origin request only; other roles need `execution.manage` and arrive later. */
  linkRole: z.literal('ORIGIN_REQUEST'),
});
export type LinkExecutionToIssuePayload = z.output<typeof LinkExecutionToIssuePayload>;

export const LinkExecutionToIssueResult = z.strictObject({
  link: IssueLinkView,
  replayed: z.boolean(),
});
export type LinkExecutionToIssueResult = z.output<typeof LinkExecutionToIssueResult>;

/**
 * `getIssueLinks` params. `jiraIssueId` is a lookup key, not an authority: the result is filtered
 * per viewer, so a forged ID only returns runs the caller may already read.
 */
export const GetIssueLinksParams = z.strictObject({ jiraIssueId: zJiraIssueId });
export type GetIssueLinksParams = z.output<typeof GetIssueLinksParams>;

/** Runs the viewer may not read are omitted without a count (INV-11). */
export const GetIssueLinksResult = z.strictObject({ links: z.array(IssueLinkView).max(50) });
export type GetIssueLinksResult = z.output<typeof GetIssueLinksResult>;

export const MAX_ISSUE_LINKS = 50;

export const INTEGRATION_COMMANDS = {
  linkExecutionToIssue: {
    permission: 'execution.start',
    payload: LinkExecutionToIssuePayload,
    result: LinkExecutionToIssueResult,
  },
} as const;

export const INTEGRATION_QUERIES = {
  getIssueLinks: {
    permission: 'execution.read',
    params: GetIssueLinksParams,
    result: GetIssueLinksResult,
  },
} as const;
