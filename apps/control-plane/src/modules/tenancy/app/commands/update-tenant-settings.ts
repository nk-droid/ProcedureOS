import {
  TENANT_SETTINGS_AGGREGATE,
  TENANT_SETTINGS_UPDATED_AUDIT_ACTION,
  TenantSettingsChanged,
  TenantSettingsUpdatedAuditPayload,
  UpdateTenantSettingsPayload,
  UpdateTenantSettingsResult,
} from '@procedureos/contracts';
import type {
  TenantSettingsUpdatedAuditPayload as UpdatedAudit,
  UpdateTenantSettingsResult as Result,
} from '@procedureos/contracts';
import {
  DomainRejection,
  KernelInvariantError,
  defineCommand,
  fieldError,
  tableAggregateLock,
} from '@procedureos/kernel';
import type { AuditPayloadRegistry, HandlerResult } from '@procedureos/kernel';
import { registerAuditPayloadOnce } from '../../../iam/index.js';
import { auditedChanges, changedValues, fullView, settingsChanges } from '../../domain/settings.js';
import { readTenantSettings, writeTenantSettings } from '../../infra/tenancy-repository.js';

/**
 * `tenant_settings` is one row per tenant, keyed by the tenant: `expected` names it with the
 * tenant's ID, which the full settings view carries. RLS and the lock's tenant predicate keep it
 * to the caller's tenant.
 */
export const TENANT_SETTINGS_LOCK = tableAggregateLock({
  aggregate: TENANT_SETTINGS_AGGREGATE,
  table: 'public.tenant_settings',
  idColumn: 'tenant_id',
});

export type UpdateTenantSettingsDeps = {
  /** The audit writer's payload registry; `tenancy.settings.updated` is registered with it once. */
  readonly payloads: AuditPayloadRegistry;
};

const COMMAND = 'updateTenantSettings';

/**
 * `updateTenantSettings` (S03 design §4.5, T03-008; ADM-003, S03-DR-013–015): changes the
 * organization name, time zone, language and formats. `tenant.settings.manage`, users only, with
 * the settings named in `expected` (S11 locks the row and compares the revision). The patch is
 * validated at S4 (IANA zone, supported locale, enums; an empty patch is `VALIDATION_FAILED`).
 * A patch that changes nothing writes nothing and answers the current settings and revision. A
 * change bumps the revision, writes an `ADMIN` audit row with the field-level diff and emits
 * `TenantSettingsChanged` with the field names. Settings are presentation only: no stored value
 * is converted (S03-DR-014).
 */
export function updateTenantSettingsCommand(deps: UpdateTenantSettingsDeps) {
  registerAuditPayloadOnce(
    deps.payloads,
    TENANT_SETTINGS_UPDATED_AUDIT_ACTION,
    TenantSettingsUpdatedAuditPayload,
  );
  return defineCommand({
    name: COMMAND,
    payload: UpdateTenantSettingsPayload,
    result: UpdateTenantSettingsResult,
    permission: 'tenant.settings.manage',
    requireExpected: true,

    async handler(ctx, { patch }): Promise<HandlerResult<Result>> {
      const { tenantId, environment } = ctx.trusted;
      const key = `${TENANT_SETTINGS_AGGREGATE}:${tenantId}`;
      const locked = ctx.locked.get(key);
      if (locked === undefined) {
        // `expected` named other aggregates only: the caller never read these settings.
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [fieldError(['expected'], 'REQUIRED')],
          reason: 'SETTINGS_NOT_EXPECTED',
        });
      }
      const current = await readTenantSettings(ctx.tx, tenantId);
      if (current === null) {
        throw new KernelInvariantError('tenancy.settings_missing', 'locked settings were not read');
      }

      const changes = settingsChanges(current, patch);
      if (changes.length === 0) {
        return {
          result: {
            settings: fullView(current, tenantId, environment),
            revision: current.revision,
          },
          revisions: {},
        };
      }
      const updated = await writeTenantSettings(ctx.tx, tenantId, {
        revision: locked.revision,
        values: changedValues(changes),
        now: ctx.now,
      });
      if (updated === null) {
        throw new KernelInvariantError('tenancy.settings_unlocked', 'locked settings changed');
      }

      const audit: UpdatedAudit = { revision: updated.revision, changes: auditedChanges(changes) };
      ctx.audit({
        kind: 'ADMIN',
        action: TENANT_SETTINGS_UPDATED_AUDIT_ACTION,
        aggregate: { type: TENANT_SETTINGS_AGGREGATE, id: tenantId, revision: updated.revision },
        payload: audit,
      });
      ctx.emit({
        eventType: TenantSettingsChanged.type,
        schemaVersion: TenantSettingsChanged.schemaVersion,
        aggregate: { type: TENANT_SETTINGS_AGGREGATE, id: tenantId, revision: updated.revision },
        data: { changedFields: changes.map((c) => c.field), revision: updated.revision },
      });
      return {
        result: { settings: fullView(updated, tenantId, environment), revision: updated.revision },
        revisions: { [key]: updated.revision },
      };
    },
  });
}
