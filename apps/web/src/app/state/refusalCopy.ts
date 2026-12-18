import type { PosError, PosErrorCode } from '../bridge/errors.js';
import type { CommandName } from '../bridge/operations.js';
import type { MessageId } from '../i18n/messages.js';

/*
 * The words of a refused command (design §7): the rule that refused it as the title, the reason as
 * the body. The server answers with a catalog code and, for some refusals, an owner reason as a
 * `CUSTOM:<REASON>` field error. A refusal at the permission check (S9) carries no more than its
 * code, so the command it refused tells which rule applies: the author of a procedure version
 * cannot publish it, a reviewer of a run cannot also decide it, the submitter of evidence cannot
 * assess it. Any other refusal keeps the state's title and the code's (or server's) message.
 */

export type RefusalCopy = {
  readonly titleId: MessageId;
  /** Replaces the code's generic message; a worded owner reason still comes first. */
  readonly messageId?: MessageId;
};

const PUBLISH_TITLE: MessageId = 'pos.refusal.publish.title';
const DECIDE_TITLE: MessageId = 'pos.refusal.decide.title';

/** Per command: the refusals that name a rule. */
const COMMAND_COPY: Partial<Record<CommandName, Partial<Record<PosErrorCode, RefusalCopy>>>> = {
  publishProcedureVersion: {
    FORBIDDEN: { titleId: PUBLISH_TITLE, messageId: 'pos.refusal.publish.forbidden' },
    SOD_VIOLATION: { titleId: PUBLISH_TITLE, messageId: 'pos.refusal.publish.sod' },
  },
  recordQualificationDecision: {
    SOD_VIOLATION: { titleId: DECIDE_TITLE, messageId: 'pos.refusal.decide.sod' },
  },
  // The server words its own separation-of-duties reason for approvals (`pos.authz.sod*`).
  decideApproval: {
    SOD_VIOLATION: { titleId: DECIDE_TITLE },
  },
  recordEvidenceAssessment: {
    SOD_VIOLATION: { titleId: 'pos.refusal.assess.title', messageId: 'pos.refusal.assess.sod' },
  },
};

/** Any other command: a refused action is not "no access to this area". */
const CODE_COPY: Partial<Record<PosErrorCode, RefusalCopy>> = {
  FORBIDDEN: { titleId: 'pos.refusal.forbidden.title' },
  SOD_VIOLATION: { titleId: 'pos.refusal.sod.title' },
};

/** The publish gate that keeps contributors from publishing (`GATE_SOD_PUBLISHER_CONTRIBUTOR`). */
const PUBLISHER_GATE = 'GATE_SOD_PUBLISHER_CONTRIBUTOR';

/** Owner reasons of a refusal, without the `CUSTOM:` prefix, in order and without repeats. */
export function refusalReasons(error: PosError): readonly string[] {
  const reasons = error.fieldErrors
    .map((field) => field.code)
    .filter((code) => code.startsWith('CUSTOM:'))
    .map((code) => code.slice('CUSTOM:'.length));
  return [...new Set(reasons)];
}

/** The title and message for a refused command, or `undefined` to keep the generic state copy. */
export function refusalCopy(command: CommandName, error: PosError): RefusalCopy | undefined {
  const reasons = refusalReasons(error);
  // The local publish policy refuses a contributor with this one gate: the same rule as IF-09's.
  const code: PosErrorCode =
    command === 'publishProcedureVersion' &&
    error.code === 'PUBLICATION_BLOCKED' &&
    reasons.length === 1 &&
    reasons[0] === PUBLISHER_GATE
      ? 'SOD_VIOLATION'
      : error.code;
  return COMMAND_COPY[command]?.[code] ?? CODE_COPY[code];
}
