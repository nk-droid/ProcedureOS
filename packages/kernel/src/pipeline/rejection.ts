import type {
  ErrorCode,
  ExpectedRevision,
  FieldError,
  Remediation,
  Sha256,
} from '@procedureos/contracts';
import { KernelError } from '../errors/kernel-error.js';

/** Command pipeline stages after authentication, in their fixed order (S02-DR-012). */
export const PIPELINE_STAGES = [
  'S2',
  'S3',
  'S4',
  'S5',
  'S6',
  'S7',
  'S8',
  'S9',
  'S10',
  'S11',
  'S12',
  'S13',
  'S14',
] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

/** The decision behind an S9 refusal, for the `REJECTION` audit (S02-DR-019, S02-AC-009). */
export type AuthzSummary = {
  readonly policyVersionId: string;
  readonly evaluatedPrincipal: string;
  readonly viaDelegationId?: string;
  /** Reason codes only. */
  readonly reasons: readonly string[];
};

/** The parsed request a rejection after S3 refers to; recorded in the `REJECTION` audit. */
export type RejectedRequest = {
  readonly command: string;
  /** The client's `commandId` of this attempt. */
  readonly commandId?: string;
  readonly requestHash: Sha256;
  readonly expected: readonly ExpectedRevision[];
};

export type StageRejectionOptions = {
  readonly fieldErrors?: readonly FieldError[];
  readonly remediation?: Remediation;
  /** Overrides the catalog message key; must start with `pos.`. */
  readonly messageKey?: `pos.${string}`;
  /** Machine reason for logs and the rejection audit, e.g. `PRINCIPAL_NOT_ALLOWED`; never sent. */
  readonly reason?: string;
  readonly request?: RejectedRequest;
  readonly authz?: AuthzSummary;
  readonly cause?: unknown;
};

/**
 * A refusal raised by a pipeline stage. The command bus rolls back and records it as a `REJECTION`
 * (S02-DR-026); the HTTP layer maps it to the error envelope with its field errors and remediation.
 * Field errors carry paths and codes only, never submitted values (S02-DR-014).
 */
export class StageRejection extends KernelError {
  readonly stage: PipelineStage;
  readonly fieldErrors: readonly FieldError[];
  readonly remediation: Remediation | undefined;
  readonly reason: string | undefined;
  /** Absent when the envelope could not be parsed. */
  readonly request: RejectedRequest | undefined;
  /** Set on S9 denials. */
  readonly authz: AuthzSummary | undefined;

  constructor(stage: PipelineStage, code: ErrorCode, options: StageRejectionOptions = {}) {
    super(code, `${stage} rejected the request with ${code}`, {
      ...(options.messageKey === undefined ? {} : { messageKey: options.messageKey }),
      ...(options.cause === undefined ? {} : { cause: options.cause }),
    });
    this.name = 'StageRejection';
    this.stage = stage;
    this.fieldErrors = options.fieldErrors ?? [];
    this.remediation = options.remediation;
    this.reason = options.reason;
    this.request = options.request;
    this.authz = options.authz;
  }

  /** The same rejection, tied to the request it refused. */
  withRequest(request: RejectedRequest): StageRejection {
    return new StageRejection(this.stage, this.code, {
      fieldErrors: this.fieldErrors,
      messageKey: this.messageKey,
      ...(this.remediation === undefined ? {} : { remediation: this.remediation }),
      ...(this.reason === undefined ? {} : { reason: this.reason }),
      ...(this.cause === undefined ? {} : { cause: this.cause }),
      ...(this.authz === undefined ? {} : { authz: this.authz }),
      request,
    });
  }
}

/** `VALIDATION_FAILED` with field errors from S3 or S4. */
export function validationFailed(
  stage: PipelineStage,
  fieldErrors: readonly FieldError[],
): StageRejection {
  return new StageRejection(stage, 'VALIDATION_FAILED', { fieldErrors });
}
