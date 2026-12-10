import { z } from 'zod';
import { SURFACES } from '../context.js';
import { AGGREGATE_NAME_PATTERN, OPERATION_NAME_PATTERN } from '../envelopes.js';
import { ERROR_CODES } from '../errors.js';
import type { ErrorCode } from '../errors.js';
import { defineEvent } from '../events.js';
import type { EventAggregate } from '../events.js';
import { parseId } from '../ids.js';
import type { TenantId } from '../ids.js';

/** Pipeline stages that can reject a command after authentication (S02 design §5.3). */
export const COMMAND_REJECTION_STAGES = [
  'S2',
  'S3',
  'S4',
  'S5',
  'S6',
  'S8',
  'S9',
  'S10',
  'S11',
  'S12',
  'S13',
  'S14',
] as const;
export type CommandRejectionStage = (typeof COMMAND_REJECTION_STAGES)[number];

/** PDL node keys (S00 §8.1). */
const NODE_KEY_PATTERN = /^[a-z][a-zA-Z0-9_]{0,63}$/;

const anyId = z
  .string()
  .max(32)
  .refine((value) => parseId(value).ok, 'Expected a prefixed ULID');

/**
 * The only kernel-produced domain event (S02-DR-103, S00 §19.7). Carries no payload values and no
 * raw principal: `principalPseudonym` is a 16-hex HMAC of the principal key.
 */
export const CommandRejected = defineEvent({
  type: 'CommandRejected',
  schemaVersion: 1,
  producer: 'S02',
  data: z.strictObject({
    command: z.string().max(64).regex(OPERATION_NAME_PATTERN),
    code: z.enum(ERROR_CODES as [ErrorCode, ...ErrorCode[]]),
    stage: z.enum(COMMAND_REJECTION_STAGES),
    target: z
      .strictObject({ type: z.string().max(64).regex(AGGREGATE_NAME_PATTERN), id: anyId })
      .optional(),
    principalPseudonym: z
      .string()
      .length(16)
      .regex(/^[0-9a-f]{16}$/),
    surface: z.enum(SURFACES),
    runId: anyId.refine((value) => parseId(value, 'run').ok, 'Expected a run_ id').optional(),
    nodeId: z.string().max(64).regex(NODE_KEY_PATTERN).optional(),
  }),
});

/**
 * Envelope aggregate for a rejection: the target, or the tenant when there is none. Rejections
 * change nothing, so the revision is always 0.
 */
export function commandRejectedAggregate(
  tenantId: TenantId,
  target?: { type: string; id: string },
): EventAggregate {
  return target === undefined
    ? { type: 'tenant', id: tenantId, revision: 0 }
    : { type: target.type, id: target.id, revision: 0 };
}
