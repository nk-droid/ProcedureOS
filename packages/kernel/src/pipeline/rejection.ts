import type { ErrorCode, FieldError, Remediation } from '@procedureos/contracts';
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

export type StageRejectionOptions = {
  readonly fieldErrors?: readonly FieldError[];
  readonly remediation?: Remediation;
  /** Overrides the catalog message key; must start with `pos.`. */
  readonly messageKey?: `pos.${string}`;
  /** Machine reason for logs and the rejection audit, e.g. `PRINCIPAL_NOT_ALLOWED`; never sent. */
  readonly reason?: string;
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
  }
}

/** `VALIDATION_FAILED` with field errors from S3 or S4. */
export function validationFailed(
  stage: PipelineStage,
  fieldErrors: readonly FieldError[],
): StageRejection {
  return new StageRejection(stage, 'VALIDATION_FAILED', { fieldErrors });
}
