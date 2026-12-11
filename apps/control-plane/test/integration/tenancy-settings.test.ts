import type { TenantId } from '@procedureos/contracts';
import { createTestDatabase } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startAdministrationApi } from './support/administration-api.js';
import type {
  AdministrationApi,
  ApiResponse,
  Caller,
  ScriptedSite,
} from './support/administration-api.js';

/**
 * T03-008: `updateTenantSettings` and `getTenantSettings` over HTTP (ADM-003; S03-DR-013–016;
 * S03-AC-007, S03-AC-008), composed as `main-api.ts` composes them. Every test takes a fresh site
 * whose tenant is provisioned on first request; the claimable flag follows the T03-016 rule.
 */
const NOW = '2026-12-11T11:00:00.000Z';
const ADMIN = '557058:settings-admin-0001';
const MEMBER = '557058:settings-member-0002';

let tdb: TestDatabase;
let api: AdministrationApi;
let site: ScriptedSite;
let admin: Caller;
let member: Caller;

beforeAll(async () => {
  tdb = await createTestDatabase();
  api = await startAdministrationApi(tdb, { now: NOW });
});

afterAll(async () => {
  await api.stop();
  await tdb.stop();
});

beforeEach(() => {
  site = api.site();
  site.accounts.set(ADMIN, 'Ada Admin');
  site.accounts.set(MEMBER, 'Mo Member');
  site.admins.add(ADMIN);
  admin = { site, accountId: ADMIN, userToken: true };
  member = { site, accountId: MEMBER, userToken: true };
});

const sql = <T extends Record<string, unknown>>(text: string, params: readonly unknown[] = []) =>
  tdb.postgres.sql<T>(text, params);

const settingsOf = (caller: Caller) => api.query(caller, 'getTenantSettings', {});

/** The administrator claims the fresh tenant; the policy cache then sees the grant. */
async function claimed(): Promise<TenantId> {
  const claim = await api.command(admin, 'claimTenantAdministration', {});
  if (!claim.body.ok) throw new Error(`the bootstrap claim failed: ${JSON.stringify(claim.body)}`);
  api.expirePolicyCache();
  return api.tenantOf(site);
}

const update = (patch: Record<string, unknown>, expected?: unknown, caller: Caller = admin) =>
  api.command(
    caller,
    'updateTenantSettings',
    { patch },
    expected === undefined ? {} : { expected },
  );

const at = (tenantId: TenantId, revision: number) => [
  { aggregate: 'tenant_settings', id: tenantId, revision },
];

/** S03-AC-007. */
const NORTHSTAR = {
  timezone: 'Asia/Kolkata',
  defaultLanguage: 'en',
  dateFormat: 'DMY',
  orgName: 'Northstar Industrial Systems (synthetic)',
};

const storedSettings = (tenantId: TenantId) =>
  sql<{ org_name: string; timezone: string; date_format: string; revision: string }>(
    `SELECT org_name, timezone, date_format, revision::text AS revision
       FROM public.tenant_settings WHERE tenant_id = $1`,
    [tenantId],
  );

const auditsOf = (tenantId: TenantId, response: ApiResponse) =>
  sql<{ kind: string; action: string; payload: unknown }>(
    `SELECT kind, action, payload FROM kernel.audit_events
      WHERE tenant_id = $1 AND correlation_id = $2 ORDER BY seq`,
    [tenantId, response.correlationId],
  );

const settingsEvents = (tenantId: TenantId) =>
  sql<{ data: unknown }>(
    `SELECT envelope->'data' AS data FROM kernel.outbox_events
      WHERE tenant_id = $1 AND event_type = 'TenantSettingsChanged' ORDER BY seq`,
    [tenantId],
  );

describe('getTenantSettings (S03-DR-016)', () => {
  it('says a fresh tenant can be claimed, to every active principal, in the subset', async () => {
    const view = await settingsOf(member);
    expect(view.status).toBe(200);
    expect(view.body.result).toEqual({
      view: 'PRESENTATION',
      orgName: '',
      timezone: 'UTC',
      defaultLanguage: 'en',
      dateFormat: 'ISO_8601',
      timeFormat: 'H24',
      environment: 'development',
      demoDataEnabled: true,
      administrationClaimable: true,
    });
  });

  it('gives the administrator the full document, and nobody the claim once it is made', async () => {
    const tenantId = await claimed();
    const full = await settingsOf(admin);
    expect(full.body.result).toMatchObject({
      view: 'FULL',
      tenantId,
      revision: 1,
      weekStart: 1,
      appContextGrants: [],
      environmentOverrides: {},
      publicationPolicy: { requireIndependentReview: true, minIndependentApprovals: 1 },
      administrationClaimable: false,
    });
    expect((await settingsOf(member)).body.result).toMatchObject({
      view: 'PRESENTATION',
      administrationClaimable: false,
    });
  });

  it('gives a participant the subset only, and a holder of tenant.settings.manage alone the full document', async () => {
    const tenantId = await claimed();
    const participant = await api.command(admin, 'assignRole', {
      roleKey: 'PARTICIPANT',
      principal: { type: 'USER', id: MEMBER },
    });
    expect(participant.body.ok).toBe(true);
    api.expirePolicyCache();
    const subset = (await settingsOf(member)).body.result;
    expect(subset?.['view']).toBe('PRESENTATION');
    for (const field of ['tenantId', 'revision', 'appContextGrants', 'environmentOverrides']) {
      expect(subset).not.toHaveProperty(field);
    }

    await sql(
      `INSERT INTO public.roles (id, tenant_id, key, name, kind, permissions, created_by)
       VALUES ($1, $2, 'SETTINGS_EDITOR', 'Settings editor', 'CUSTOM', $3, $4)`,
      [
        api.ids.next('rol'),
        tenantId,
        JSON.stringify([{ key: 'tenant.settings.manage', constraint: 'ANY' }]),
        `user:${ADMIN}`,
      ],
    );
    const editor = await api.command(admin, 'assignRole', {
      roleKey: 'SETTINGS_EDITOR',
      principal: { type: 'USER', id: MEMBER },
    });
    expect(editor.body.ok).toBe(true);
    api.expirePolicyCache();
    expect((await settingsOf(member)).body.result).toMatchObject({ view: 'FULL', tenantId });
  });

  it('refuses an account that is not active in the tenant', async () => {
    expect((await settingsOf(member)).status).toBe(200);
    await sql(
      `UPDATE public.tenant_users SET status = 'INACTIVE' WHERE tenant_id = $1 AND account_id = $2`,
      [await api.tenantOf(site), MEMBER],
    );
    const refused = await settingsOf(member);
    expect([refused.status, refused.body.error?.code]).toEqual([403, 'FORBIDDEN']);
  });
});

describe('updateTenantSettings (S03-AC-007, S03-DR-013/015)', () => {
  it('persists the settings, audits the field diff and emits TenantSettingsChanged', async () => {
    const tenantId = await claimed();
    const view = (await settingsOf(admin)).body.result;
    // The client names the aggregate the full view gave it.
    const expected = at(view?.['tenantId'] as TenantId, Number(view?.['revision']));
    const updated = await update(NORTHSTAR, expected);
    expect(updated.status).toBe(200);
    expect(updated.body.result).toMatchObject({
      revision: 2,
      settings: {
        view: 'FULL',
        tenantId,
        orgName: 'Northstar Industrial Systems (synthetic)',
        timezone: 'Asia/Kolkata',
        defaultLanguage: 'en',
        dateFormat: 'DMY',
        revision: 2,
      },
    });
    expect(updated.body.result?.['settings']).not.toHaveProperty('administrationClaimable');
    expect(updated.body.revisions).toEqual({ [`tenant_settings:${tenantId}`]: 2 });
    expect(await storedSettings(tenantId)).toEqual([
      {
        org_name: 'Northstar Industrial Systems (synthetic)',
        timezone: 'Asia/Kolkata',
        date_format: 'DMY',
        revision: '2',
      },
    ]);

    // `defaultLanguage` was already `en`: only what changed is audited and announced.
    expect(await auditsOf(tenantId, updated)).toEqual([
      expect.objectContaining({ kind: 'COMMAND', action: 'updateTenantSettings', payload: null }),
      {
        kind: 'ADMIN',
        action: 'tenancy.settings.updated',
        payload: {
          revision: 2,
          changes: [
            { field: 'orgName', before: '', after: 'Northstar Industrial Systems (synthetic)' },
            { field: 'timezone', before: 'UTC', after: 'Asia/Kolkata' },
            { field: 'dateFormat', before: 'ISO_8601', after: 'DMY' },
          ],
        },
      },
    ]);
    expect(await settingsEvents(tenantId)).toEqual([
      { data: { changedFields: ['orgName', 'timezone', 'dateFormat'], revision: 2 } },
    ]);

    // Every principal reads the new presentation settings.
    expect((await settingsOf(member)).body.result).toMatchObject({
      view: 'PRESENTATION',
      orgName: 'Northstar Industrial Systems (synthetic)',
      timezone: 'Asia/Kolkata',
    });
  });

  it('refuses an unknown zone at the timezone field, and unsupported values', async () => {
    const tenantId = await claimed();
    const mars = await update({ timezone: 'Mars/Base' }, at(tenantId, 1));
    expect(mars.status).toBe(400);
    expect(mars.body.error?.code).toBe('VALIDATION_FAILED');
    // Field paths run from the envelope root (S02-DR-014).
    expect(mars.body.error?.fieldErrors?.[0]?.path).toBe('payload.patch.timezone');
    for (const patch of [{ defaultLanguage: 'de' }, { dateFormat: 'YMD' }, { orgName: '   ' }]) {
      expect((await update(patch, at(tenantId, 1))).body.error?.code).toBe('VALIDATION_FAILED');
    }
    expect(await storedSettings(tenantId)).toMatchObject([{ timezone: 'UTC', revision: '1' }]);
  });

  it('refuses an empty patch and a request that names no settings revision', async () => {
    const tenantId = await claimed();
    const empty = await update({}, at(tenantId, 1));
    expect([empty.status, empty.body.error?.code]).toEqual([400, 'VALIDATION_FAILED']);
    const unnamed = await update({ timeFormat: 'H12' });
    expect([unnamed.status, unnamed.body.error?.code]).toEqual([400, 'VALIDATION_FAILED']);
    // Naming only another aggregate (the administrator's assignment) is not naming the settings.
    const [assignment] = await sql<{ id: string }>(
      `SELECT id FROM public.role_members WHERE tenant_id = $1 AND principal_id = $2`,
      [tenantId, ADMIN],
    );
    const other = await update({ timeFormat: 'H12' }, [
      { aggregate: 'role_member', id: assignment?.id, revision: 1 },
    ]);
    expect(other.body.error).toMatchObject({
      code: 'VALIDATION_FAILED',
      fieldErrors: [expect.objectContaining({ path: 'expected', code: 'REQUIRED' })],
    });
    expect(await storedSettings(tenantId)).toMatchObject([{ revision: '1' }]);
  });

  it('answers a patch of the stored values without a new revision, audit or event', async () => {
    const tenantId = await claimed();
    const same = await update({ timezone: 'UTC', weekStart: 1 }, at(tenantId, 1));
    expect(same.status).toBe(200);
    expect(same.body.result).toMatchObject({ revision: 1, settings: { revision: 1 } });
    expect(same.body.revisions).toEqual({});
    expect((await auditsOf(tenantId, same)).map((a) => a.kind)).toEqual(['COMMAND']);
    expect(await settingsEvents(tenantId)).toEqual([]);
    expect(await storedSettings(tenantId)).toMatchObject([{ revision: '1' }]);
  });

  it('refuses a stale revision and a caller without tenant.settings.manage', async () => {
    const tenantId = await claimed();
    expect((await update({ timeFormat: 'H12' }, at(tenantId, 1))).body.ok).toBe(true);
    const stale = await update({ weekStart: 7 }, at(tenantId, 1));
    expect([stale.status, stale.body.error?.code]).toEqual([409, 'CONFLICT_STALE_REVISION']);
    const forbidden = await update({ weekStart: 7 }, at(tenantId, 2), member);
    expect([forbidden.status, forbidden.body.error?.code]).toEqual([403, 'FORBIDDEN']);
    expect(await storedSettings(tenantId)).toMatchObject([{ revision: '2' }]);
  });
});

/** Every `timestamptz` value stored in the kernel and module tables, as UTC text, by column. */
async function storedInstants(): Promise<Map<string, string[]>> {
  const columns = await sql<{ table_schema: string; table_name: string; column_name: string }>(
    `SELECT c.table_schema, c.table_name, c.column_name
       FROM information_schema.columns c
       JOIN information_schema.tables t
         ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema IN ('public', 'kernel') AND t.table_type = 'BASE TABLE'
        AND c.data_type = 'timestamp with time zone'
      ORDER BY 1, 2, 3`,
  );
  const instants = new Map<string, string[]>();
  for (const { table_schema: schema, table_name: table, column_name: column } of columns) {
    const rows = await sql<{ v: string }>(
      `SELECT ("${column}" AT TIME ZONE 'UTC')::text AS v FROM "${schema}"."${table}"
        WHERE "${column}" IS NOT NULL ORDER BY 1`,
    );
    instants.set(
      `${schema}.${table}.${column}`,
      rows.map((r) => r.v),
    );
  }
  return instants;
}

describe('S03-AC-008: settings are presentation only (S03-DR-014)', () => {
  it('leaves every stored instant as it was when the time zone changes', async () => {
    const tenantId = await claimed();
    const before = await storedInstants();
    expect([...before.values()].flat().length).toBeGreaterThan(20);
    const changed = await update(
      { timezone: 'Pacific/Chatham', dateFormat: 'MDY' },
      at(tenantId, 1),
    );
    expect(changed.body.ok).toBe(true);
    const after = await storedInstants();
    for (const [column, values] of before) {
      // The command adds rows (audit, outbox, idempotency) and stamps the settings row it changed.
      if (column === 'public.tenant_settings.updated_at') continue;
      const remaining = [...(after.get(column) ?? [])];
      for (const value of values) {
        const at = remaining.indexOf(value);
        expect(at, `${column} ${value}`).toBeGreaterThanOrEqual(0);
        remaining.splice(at, 1);
      }
    }
  });
});
