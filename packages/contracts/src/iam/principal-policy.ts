import { z } from 'zod';
import type { CorrelationId, PrefixedId } from '../ids.js';
import type { PermissionKey } from './permissions.js';

/**
 * Principal policy (S00 §7.4, ratified list in S00 §19.3; S03-DR-067, design §6.2). Owned by S03.
 * Consumed by `authorize` for domain commands and by the S15 gateway to choose the transport.
 */

/** Why an `APP` principal is acting. S02's former `SCHEDULED_TRIGGER` is `SCHEDULED_RECONCILIATION`. */
export const AppPrincipalReason = z.enum([
  'LIFECYCLE',
  'PRODUCT_TRIGGER',
  'SCHEDULED_RECONCILIATION',
  'BACKGROUND_CONTEXT_REFRESH',
  'CONFIGURED_AUTOMATION',
  'SOURCE_CHANGE_PROCESSING',
]);
export type AppPrincipalReason = z.infer<typeof AppPrincipalReason>;

/** Kinds of Atlassian work a principal may cause (S03 design §6.2). */
export const ATLASSIAN_OPERATION_CLASSES = [
  'READ_CONTENT_FOR_DISPLAY',
  'IMPORT_SOURCE',
  'DETECT_SOURCE_VERSION_METADATA',
  'CONTEXT_RESOLUTION_INTERACTIVE',
  'CONTEXT_REFRESH_BACKGROUND',
  'JIRA_ISSUE_CREATE_LINK',
  /** Proposed (S03 design §12). */
  'IDENTITY_LOOKUP',
  'CONTROLLED_COMMAND',
] as const;
export type AtlassianOperationClass = (typeof ATLASSIAN_OPERATION_CLASSES)[number];

/**
 * One cell of the policy table. `AS_USER`: user-context call; `AS_APP*`: app-context call, limited
 * as named; `*_WITH_GRANT`: only with a tenant app-context grant; `DRAFT_ONLY`: may prepare a
 * draft a user confirms; `IF_AUTHORIZED`: allowed when `authorize` allows; `CONTINUATIONS_ONLY`:
 * only the listed {@link CONTINUATIONS}; `DENIED`: never.
 */
export type PrincipalPolicyRule =
  | 'DENIED'
  | 'AS_USER'
  | 'AS_USER_OR_APP_WITH_GRANT'
  | 'AS_APP'
  | 'AS_APP_METADATA_ONLY'
  | 'AS_APP_IDENTITY_METADATA_ONLY'
  | 'AS_APP_WITH_GRANT'
  | 'DRAFT_ONLY'
  | 'IF_AUTHORIZED'
  | 'CONTINUATIONS_ONLY';

export type PrincipalPolicyRow = {
  readonly USER: PrincipalPolicyRule;
  readonly AGENT_ON_BEHALF_OF_USER: PrincipalPolicyRule;
  readonly APP: PrincipalPolicyRule;
  readonly SYSTEM_JOB: PrincipalPolicyRule;
};

/** S00 §7.4 by operation class. Any combination not allowed here is denied. */
export const PRINCIPAL_POLICY: Readonly<Record<AtlassianOperationClass, PrincipalPolicyRow>> =
  Object.freeze({
    READ_CONTENT_FOR_DISPLAY: {
      USER: 'AS_USER',
      AGENT_ON_BEHALF_OF_USER: 'AS_USER',
      APP: 'DENIED',
      SYSTEM_JOB: 'DENIED',
    },
    IMPORT_SOURCE: {
      USER: 'AS_USER',
      AGENT_ON_BEHALF_OF_USER: 'DENIED',
      APP: 'DENIED',
      SYSTEM_JOB: 'DENIED',
    },
    DETECT_SOURCE_VERSION_METADATA: {
      USER: 'DENIED',
      AGENT_ON_BEHALF_OF_USER: 'DENIED',
      APP: 'AS_APP_METADATA_ONLY',
      SYSTEM_JOB: 'AS_APP_METADATA_ONLY',
    },
    CONTEXT_RESOLUTION_INTERACTIVE: {
      USER: 'AS_USER',
      AGENT_ON_BEHALF_OF_USER: 'AS_USER',
      APP: 'DENIED',
      SYSTEM_JOB: 'DENIED',
    },
    CONTEXT_REFRESH_BACKGROUND: {
      USER: 'DENIED',
      AGENT_ON_BEHALF_OF_USER: 'DENIED',
      APP: 'AS_APP_WITH_GRANT',
      SYSTEM_JOB: 'AS_APP_WITH_GRANT',
    },
    JIRA_ISSUE_CREATE_LINK: {
      USER: 'AS_USER_OR_APP_WITH_GRANT',
      AGENT_ON_BEHALF_OF_USER: 'DRAFT_ONLY',
      APP: 'AS_APP_WITH_GRANT',
      SYSTEM_JOB: 'AS_APP_WITH_GRANT',
    },
    IDENTITY_LOOKUP: {
      USER: 'AS_USER',
      AGENT_ON_BEHALF_OF_USER: 'AS_USER',
      APP: 'AS_APP_IDENTITY_METADATA_ONLY',
      SYSTEM_JOB: 'AS_APP',
    },
    CONTROLLED_COMMAND: {
      USER: 'IF_AUTHORIZED',
      AGENT_ON_BEHALF_OF_USER: 'DENIED',
      APP: 'DENIED',
      SYSTEM_JOB: 'CONTINUATIONS_ONLY',
    },
  });

export type Continuation = {
  /** The controlled permission a user exercised. */
  readonly permission: PermissionKey;
  /** The command a `SYSTEM_JOB` may run to carry the decision out. */
  readonly command: string;
};

/**
 * Work a `SYSTEM_JOB` may continue after a user's controlled decision (S03 design §6.2). Owners add
 * entries through PRG-CC. `applyQualificationDecision` runs only for `EXTERNAL_SYSTEM` authority
 * when S13 policy allows auto-apply.
 */
export const CONTINUATIONS: readonly Continuation[] = Object.freeze([
  { permission: 'migration.approve', command: 'applyMigration' },
  { permission: 'qualification.decide', command: 'applyQualificationDecision' },
  { permission: 'qualification.apply', command: 'reconcileQualificationApplication' },
  { permission: 'change.dispose', command: 'applyChangeDisposition' },
  { permission: 'procedure.publish', command: 'materializePublishedVersion' },
]);

/**
 * The user decision a `SYSTEM_JOB` continues (S03-DR-044, design §5.3). The job runner sets it from
 * the job it runs, never from a client. `authorize` finds the originating command's audit event
 * through the audit reader and allows the job only when that command was a user's authorized
 * decision on the entry's permission, at most 24 h ago.
 */
export type ContinuationRef = {
  /** The {@link Continuation} the job carries out, by its `command`. */
  readonly command: string;
  /** The originating command's `COMMAND` audit event. */
  readonly auditEventId: PrefixedId<'aud'>;
  /** The originating command's correlation, by which the audit reader finds the event. */
  readonly correlationId: CorrelationId;
};
