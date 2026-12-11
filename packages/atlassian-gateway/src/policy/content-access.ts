import type { GatewayCall } from '../call.js';
import { GatewayError } from '../errors/gateway-error.js';
import { POLICY_VIOLATION_EVENT, emit } from '../hooks.js';
import type { GatewayHooks } from '../hooks.js';
import type { GatewayOperationClass } from './operation-class.js';
import type { PolicyAllow } from './principal-policy.js';

/**
 * Content access (S15-DR-016, S15-DR-040): what an upstream request reads beyond identifiers and
 * metadata. A Confluence page body is `BODY`, and only user-mode `SOURCE_IMPORT` and
 * `DISPLAY_READ` calls may read one. Clients enforce this at the type level; the request pipeline
 * checks it again after the principal policy and before any I/O.
 */

export const CONTENT_ACCESSES = ['METADATA', 'BODY'] as const;
export type ContentAccess = (typeof CONTENT_ACCESSES)[number];

/** Operation classes whose user-mode calls may read a body. */
export const BODY_READ_CLASSES = [
  'SOURCE_IMPORT',
  'DISPLAY_READ',
] as const satisfies readonly GatewayOperationClass[];
export type BodyReadClass = (typeof BODY_READ_CLASSES)[number];

/** The only call shape that may read a body; clients narrow their method types with it. */
export type BodyReadCall = { readonly operationClass: BodyReadClass; readonly as: 'USER' };

export function isBodyReadClass(
  operationClass: GatewayOperationClass,
): operationClass is BodyReadClass {
  return (BODY_READ_CLASSES as readonly GatewayOperationClass[]).includes(operationClass);
}

/**
 * Whether an allowed call may read `access`. Anything other than `METADATA` counts as a body, and
 * a grant with a field restriction never reads one.
 */
export function contentAccessAllowed(
  call: Pick<GatewayCall, 'operationClass' | 'as'>,
  decision: Pick<PolicyAllow, 'as' | 'restriction'>,
  access: ContentAccess,
): boolean {
  if (access === 'METADATA') return true;
  return (
    call.as === 'USER' &&
    decision.as === 'USER' &&
    decision.restriction === 'NONE' &&
    isBodyReadClass(call.operationClass)
  );
}

/**
 * Throws `FORBIDDEN` with a `gateway.policy_violation` signal (reason `FIELD_RESTRICTION`) when an
 * allowed call asks for content its class and mode may not read.
 */
export function enforceContentAccess(
  call: GatewayCall,
  decision: PolicyAllow,
  access: ContentAccess,
  hooks: GatewayHooks = {},
): void {
  if (contentAccessAllowed(call, decision, access)) return;
  emit(hooks.onPolicyViolation, {
    event: POLICY_VIOLATION_EVENT,
    tenantId: call.ctx.tenantId,
    correlationId: call.ctx.correlationId,
    surface: call.ctx.surface,
    principalType: call.ctx.principal.type,
    operationClass: call.operationClass,
    as: call.as,
    reason: 'FIELD_RESTRICTION',
    code: 'FORBIDDEN',
  });
  throw new GatewayError('FORBIDDEN', { detail: { policyReason: 'FIELD_RESTRICTION' } });
}
