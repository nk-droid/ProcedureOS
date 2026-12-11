import {
  FEATURE_FLAG_AGGREGATE,
  FlagSetAuditPayload,
  SetFeatureFlagPayload,
  SetFeatureFlagResult,
  evaluatedPrincipalOf,
} from '@procedureos/contracts';
import type {
  FieldError,
  FlagSetAuditPayload as FlagSetAudit,
  FlagValue,
  SetFeatureFlagResult as Result,
} from '@procedureos/contracts';
import type { AuditPayloadRegistry } from '../audit/payload-registry.js';
import { defineCommand } from '../pipeline/define-command.js';
import { DomainRejection } from '../pipeline/domain-rejection.js';
import { fieldError } from '../pipeline/field-errors.js';
import type { HandlerContext, HandlerResult } from '../pipeline/handler-context.js';
import { STALE_REVISION_REMEDIATION } from '../pipeline/stages/s11-occ.js';
import type { FlagDefinition, FlagRegistry } from './define-flag.js';
import type { StoredFlag } from './evaluator.js';
import { deleteOverride, insertOverride, lockOverride, updateOverride } from './store.js';

/** The `ADMIN` audit action of every successful `setFeatureFlag` (S02 design §4.4, §6.3). */
export const FLAG_SET_AUDIT_ACTION = 'kernel.flag.set';

export type SetFeatureFlagDeps = {
  /** The flags tenants may override; any other key → `UNKNOWN_FLAG`. */
  readonly flags: Pick<FlagRegistry, 'get'>;
  /** The audit writer's payload registry; `kernel.flag.set` is registered with it once. */
  readonly payloads: AuditPayloadRegistry;
};

const invalid = (fieldErrors: readonly FieldError[], reason: string) =>
  new DomainRejection('VALIDATION_FAILED', { fieldErrors, reason });

/** `VALIDATION_FAILED` unless `value` fits the flag: its type, and a variant it offers. */
function checkValue(definition: FlagDefinition, value: FlagValue): void {
  if (value.type !== definition.type) {
    throw invalid([fieldError(['payload', 'value', 'type'], 'INVALID_ENUM')], 'FLAG_TYPE_MISMATCH');
  }
  if (value.type === 'variant' && !definition.variants.includes(value.variant)) {
    throw invalid(
      [fieldError(['payload', 'value', 'variant'], 'INVALID_ENUM')],
      'FLAG_UNKNOWN_VARIANT',
    );
  }
}

/**
 * Optimistic concurrency on the override (S02-DR-020): S11 already locked and compared every
 * `expected` entry, so what is left is whether the caller named exactly the override that exists.
 * Naming none while one exists, or naming one that is not this key's, means the caller's view is
 * stale → `CONFLICT_STALE_REVISION` with a `REFRESH` remediation.
 */
function checkExpected(ctx: HandlerContext, current: StoredFlag | null): void {
  const named = [...ctx.locked.values()].filter((l) => l.aggregate === FEATURE_FLAG_AGGREGATE);
  const matches =
    current === null ? named.length === 0 : named.length === 1 && named[0]?.id === current.id;
  if (!matches) {
    throw new DomainRejection('CONFLICT_STALE_REVISION', {
      fieldErrors: [fieldError(['expected'], 'STALE')],
      remediation: STALE_REVISION_REMEDIATION,
      reason: current === null ? 'FLAG_OVERRIDE_ABSENT' : 'FLAG_OVERRIDE_NOT_EXPECTED',
    });
  }
}

/** Registers the `kernel.flag.set` audit payload once per registry, as the bus does for commands. */
function registerAuditPayload(payloads: AuditPayloadRegistry): void {
  const known = payloads
    .entries()
    .some(([key, schema]) => schema === FlagSetAuditPayload && key.startsWith('kernel.flag.set@'));
  if (!known) payloads.register(FLAG_SET_AUDIT_ACTION, FlagSetAuditPayload);
}

/**
 * `setFeatureFlag` (IF-05 reference command; S02-DR-111, design §4.4): sets or, with `value: null`,
 * deletes the caller's tenant override of a flag. `tenant.settings.manage` on the tenant, USER
 * principals only, OCC on the override's revision. Every success writes the kernel's `COMMAND` row
 * and an `ADMIN` row `kernel.flag.set` with the values before and after; the row trigger notifies
 * `pos_flags`, so every process evicts the key from its flag cache on commit.
 *
 * The command declares no gating flag: flags must never gate the control that manages them, or a
 * tenant could switch off its own way back.
 */
export function setFeatureFlagCommand(deps: SetFeatureFlagDeps) {
  registerAuditPayload(deps.payloads);
  return defineCommand({
    name: 'setFeatureFlag',
    payload: SetFeatureFlagPayload,
    result: SetFeatureFlagResult,
    permission: 'tenant.settings.manage',

    async handler(ctx, { key, value, reason }): Promise<HandlerResult<Result>> {
      const definition = deps.flags.get(key);
      if (definition === undefined) {
        throw invalid([fieldError(['payload', 'key'], 'UNKNOWN_FLAG')], 'UNKNOWN_FLAG');
      }
      if (value !== null) checkValue(definition, value);

      const current = await lockOverride(ctx.tx, key);
      checkExpected(ctx, current);

      const write = {
        reason,
        updatedBy: evaluatedPrincipalOf(ctx.trusted.principal),
        now: ctx.now,
      };
      let after: StoredFlag | null = null;
      if (value === null) {
        if (current !== null) await deleteOverride(ctx.tx, current);
      } else if (current === null) {
        after = await insertOverride(ctx.tx, ctx.ids.nextAt('ffl', ctx.now), key, {
          ...write,
          value,
        });
        // Another request created the override after this one looked: its view is stale.
        if (after === null) {
          throw new DomainRejection('CONFLICT_STALE_REVISION', {
            fieldErrors: [fieldError(['expected'], 'STALE')],
            remediation: STALE_REVISION_REMEDIATION,
            reason: 'FLAG_OVERRIDE_CREATED_CONCURRENTLY',
          });
        }
      } else {
        after = await updateOverride(ctx.tx, current, { ...write, value });
      }

      const changed = after ?? current;
      const audit: FlagSetAudit = {
        key,
        before: current?.value ?? null,
        after: after?.value ?? null,
        reason,
      };
      ctx.audit({
        kind: 'ADMIN',
        action: FLAG_SET_AUDIT_ACTION,
        ...(changed === null
          ? {}
          : {
              aggregate: {
                type: FEATURE_FLAG_AGGREGATE,
                id: changed.id,
                ...(after === null ? {} : { revision: after.revision }),
              },
            }),
        payload: audit,
      });

      if (after === null) return { result: { flagId: null, revision: 0 }, revisions: {} };
      return {
        result: { flagId: after.id, revision: after.revision },
        revisions: { [`${FEATURE_FLAG_AGGREGATE}:${after.id}`]: after.revision },
      };
    },
  });
}
