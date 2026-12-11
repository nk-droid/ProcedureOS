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

/** Whose Atlassian identity a call uses: the invoking user's or the app's (S15 gateway modes). */
export const ATLASSIAN_CALL_MODES = ['USER', 'APP'] as const;
export type AtlassianCallMode = (typeof ATLASSIAN_CALL_MODES)[number];

/** What the caller must still establish before an allowed call. */
export type PrincipalPolicyRequirement =
  /** A tenant app-context grant covers the target (D-11, `AppContextPolicy.check`). */
  | 'APP_CONTEXT_GRANT'
  /** `authorize` allows the controlled command. */
  | 'AUTHORIZED'
  /** The job continues a user's authorized decision ({@link CONTINUATIONS}). */
  | 'CONTINUATION';

/** What an allowed call may read. `NONE`: only the identity's own Atlassian permissions limit it. */
export type PrincipalPolicyRestriction =
  'NONE' | 'VERSION_METADATA_ONLY' | 'IDENTITY_METADATA_ONLY';

/** One allowed (principal type, operation class, mode) of {@link PRINCIPAL_POLICY}. */
export type PrincipalPolicyAllowance = {
  readonly rule: PrincipalPolicyRule;
  readonly mode: AtlassianCallMode;
  readonly requires: readonly PrincipalPolicyRequirement[];
  readonly restriction: PrincipalPolicyRestriction;
};

type ModeGrant = Pick<PrincipalPolicyAllowance, 'requires' | 'restriction'>;

const modeGrant = (
  restriction: PrincipalPolicyRestriction = 'NONE',
  ...requires: PrincipalPolicyRequirement[]
): ModeGrant => Object.freeze({ requires: Object.freeze(requires), restriction });

/**
 * The modes each rule allows. A draft is prepared without calling Atlassian, so `DRAFT_ONLY` allows
 * no call: the user who confirms the draft makes it. Jobs have no user token, so a continuation
 * calls as the app.
 */
const RULE_MODES: Readonly<
  Record<PrincipalPolicyRule, Readonly<Partial<Record<AtlassianCallMode, ModeGrant>>>>
> = Object.freeze({
  DENIED: {},
  AS_USER: { USER: modeGrant() },
  AS_USER_OR_APP_WITH_GRANT: { USER: modeGrant(), APP: modeGrant('NONE', 'APP_CONTEXT_GRANT') },
  AS_APP: { APP: modeGrant() },
  AS_APP_METADATA_ONLY: { APP: modeGrant('VERSION_METADATA_ONLY') },
  AS_APP_IDENTITY_METADATA_ONLY: { APP: modeGrant('IDENTITY_METADATA_ONLY') },
  AS_APP_WITH_GRANT: { APP: modeGrant('NONE', 'APP_CONTEXT_GRANT') },
  DRAFT_ONLY: {},
  IF_AUTHORIZED: { USER: modeGrant('NONE', 'AUTHORIZED') },
  CONTINUATIONS_ONLY: { APP: modeGrant('NONE', 'CONTINUATION') },
});

/**
 * Whether {@link PRINCIPAL_POLICY} lets a principal type cause an operation class in a mode, and
 * on what terms; `null` when it does not. Unknown values are denied.
 */
export function principalPolicyAllowance(
  principalType: keyof PrincipalPolicyRow,
  operationClass: AtlassianOperationClass,
  mode: AtlassianCallMode,
): PrincipalPolicyAllowance | null {
  if (!Object.hasOwn(PRINCIPAL_POLICY, operationClass)) return null;
  const row = PRINCIPAL_POLICY[operationClass];
  if (!Object.hasOwn(row, principalType)) return null;
  const rule = row[principalType];
  const modes = RULE_MODES[rule];
  const grant = Object.hasOwn(modes, mode) ? modes[mode] : undefined;
  return grant === undefined ? null : { rule, mode, ...grant };
}

/** {@link assertAllowed} refused a combination; the gateway answers `FORBIDDEN`. */
export class PrincipalPolicyDeniedError extends Error {
  readonly principalType: keyof PrincipalPolicyRow;
  readonly operationClass: AtlassianOperationClass;
  readonly mode: AtlassianCallMode;

  constructor(
    principalType: keyof PrincipalPolicyRow,
    operationClass: AtlassianOperationClass,
    mode: AtlassianCallMode,
  ) {
    super(`principal policy denies ${principalType} ${operationClass} as ${mode}`);
    this.name = 'PrincipalPolicyDeniedError';
    this.principalType = principalType;
    this.operationClass = operationClass;
    this.mode = mode;
  }
}

/**
 * The S15 gateway's check before it chooses a transport (S03 design §6.2, enforcement point 2):
 * returns the allowance, whose `requires` the caller must still establish and whose `restriction`
 * limits what the call reads, or throws {@link PrincipalPolicyDeniedError}. The mode is never
 * substituted: a user call the policy denies is not retried as the app.
 */
export function assertAllowed(
  principalType: keyof PrincipalPolicyRow,
  operationClass: AtlassianOperationClass,
  mode: AtlassianCallMode,
): PrincipalPolicyAllowance {
  const allowance = principalPolicyAllowance(principalType, operationClass, mode);
  if (allowance === null) {
    throw new PrincipalPolicyDeniedError(principalType, operationClass, mode);
  }
  return allowance;
}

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
