import { z } from '../../common/zod.js';
import {
  checkUnique,
  closedObject,
  extensibleObject,
  IdSchema,
  versionedRefSchema,
} from '../refine.js';
import {
  BindingsSchema,
  NODE_BASE,
  RetryPolicySchema,
  SetSchema,
  TimeoutSchema,
} from './common.js';

/** Service actions, validation, subprocedures and compensation (design §4.2, S06-DR-017). */

const IdempotencySchema = closedObject({ scope: z.enum(['run_node', 'run_node_attempt']) });

export const ServiceActionNodeSchema = extensibleObject({
  type: z.literal('service_action'),
  ...NODE_BASE,
  action: versionedRefSchema(['action']),
  inputs: BindingsSchema.optional(),
  set: SetSchema.optional(),
  retry: RetryPolicySchema.optional(),
  timeout: TimeoutSchema.optional(),
  idempotency: IdempotencySchema.optional(),
  compensation: IdSchema.optional(),
});

export const ValidationCheckSchema = closedObject({
  id: IdSchema,
  when: z.string().min(1),
  message: z.string().max(500),
  severity: z.enum(['error', 'warning']),
});

export const ValidationNodeSchema = extensibleObject({
  type: z.literal('validation'),
  ...NODE_BASE,
  checks: z
    .array(ValidationCheckSchema)
    .min(1)
    .max(50)
    .check(
      z.superRefine((checks, ctx) => {
        checkUnique(ctx, checks, (check) => check.id, 'id', 'validation checks');
      }),
    ),
});

/** R2 (`pdl.subprocedures`). */
export const SubprocedureNodeSchema = extensibleObject({
  type: z.literal('subprocedure'),
  ...NODE_BASE,
  procedure: versionedRefSchema(['procedure']),
  inputs: BindingsSchema.optional(),
  set: SetSchema.optional(),
  cancellation: z.enum(['cascade', 'detach']).optional(),
});

/** R2 (`pdl.compensation`). */
export const CompensationNodeSchema = extensibleObject({
  type: z.literal('compensation'),
  ...NODE_BASE,
  compensates: IdSchema,
  action: versionedRefSchema(['action']),
  inputs: BindingsSchema.optional(),
  authorizationRole: IdSchema,
  trigger: z.union([
    z.literal('manual_authorized'),
    closedObject({ on: z.array(IdSchema).min(1).max(50) }),
  ]),
  idempotency: IdempotencySchema.optional(),
});
