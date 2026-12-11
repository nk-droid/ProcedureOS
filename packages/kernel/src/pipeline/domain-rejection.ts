import type { ErrorCode, FieldError, Remediation } from '@procedureos/contracts';
import { KernelError } from '../errors/kernel-error.js';

export type DomainRejectionOptions = {
  /** Paths and codes; build them with `fieldError`, never from submitted values. */
  readonly fieldErrors?: readonly FieldError[];
  readonly remediation?: Remediation;
  /** Overrides the catalog message key; must start with `pos.`. */
  readonly messageKey?: `pos.${string}`;
  /** Machine reason for logs, e.g. `FLAG_UNKNOWN`; never sent. */
  readonly reason?: string;
};

/**
 * A handler's refusal (S02 design §4.5), e.g. `PRECONDITION_FAILED` for a state that does not
 * allow the command. The command bus rolls the transaction back, answers with `code` and records a
 * `REJECTION` at stage S12 (S02-DR-026).
 */
export class DomainRejection extends KernelError {
  readonly fieldErrors: readonly FieldError[];
  readonly remediation: Remediation | undefined;
  readonly reason: string | undefined;

  constructor(code: ErrorCode, options: DomainRejectionOptions = {}) {
    super(
      code,
      `the handler rejected the command with ${code}`,
      options.messageKey === undefined ? {} : { messageKey: options.messageKey },
    );
    this.name = 'DomainRejection';
    this.fieldErrors = options.fieldErrors ?? [];
    this.remediation = options.remediation;
    this.reason = options.reason;
  }
}
