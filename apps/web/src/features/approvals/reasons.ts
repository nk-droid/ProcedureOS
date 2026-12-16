import type { PosError } from '../../app/bridge/errors.js';
import type { MessageId } from '../../app/i18n/messages.js';

/*
 * The server's reason for refusing an approval decision. `decideApproval` answers with a catalog
 * code (`FORBIDDEN`, `SOD_VIOLATION`, `STEP_NOT_ACTIONABLE`, ...) and, where it has one, an owner
 * reason as a `CUSTOM:<REASON>` field error. The reason is shown next to the standard message so
 * the user (and the audit reader) sees why, not only that it failed.
 */

export type Refusal = {
  readonly code: string;
  /** Owner reasons, without the `CUSTOM:` prefix. */
  readonly reasons: readonly string[];
};

export function refusalOf(error: PosError): Refusal {
  const reasons = error.fieldErrors
    .map((field) => field.code)
    .filter((code) => code.startsWith('CUSTOM:'))
    .map((code) => code.slice('CUSTOM:'.length));
  return { code: error.code, reasons: [...new Set(reasons)] };
}

const KNOWN: Readonly<Record<string, MessageId>> = {
  ALREADY_DECIDED: 'pos.approvals.reason.ALREADY_DECIDED',
  NOT_AN_APPROVER: 'pos.approvals.reason.NOT_AN_APPROVER',
  COMMENT_REQUIRED: 'pos.approvals.reason.COMMENT_REQUIRED',
  OUTCOME_NOT_PERMITTED: 'pos.approvals.reason.OUTCOME_NOT_PERMITTED',
  NOT_A_USER: 'pos.approvals.reason.NOT_A_USER',
};

/** A worded reason, or `undefined` for one the UI has no wording for (shown as its code). */
export function reasonMessageId(reason: string): MessageId | undefined {
  return Object.hasOwn(KNOWN, reason) ? KNOWN[reason] : undefined;
}
