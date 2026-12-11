import { gunzipSync } from 'node:zlib';
import {
  IAM_EVENTS,
  buildEventRegistry,
  canonicalize,
  formatInstant,
  sha256Of,
} from '@procedureos/contracts';
import type { PrefixedId, TenantId, Tx } from '@procedureos/contracts';
import { KernelOutboxWriter, UlidGenerator, moduleDb } from '@procedureos/kernel';
import { createTestDatabase, trustedContext } from '@procedureos/kernel/testing';
import type { TestDatabase } from '@procedureos/kernel/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bumpPolicyVersion } from '../../src/modules/iam/app/policy-versioning.js';
import type { PolicyVersioningDeps } from '../../src/modules/iam/app/policy-versioning.js';
import { seedTenantAuthorization } from '../../src/modules/iam/app/seeding.js';
import type { IamTables } from '../../src/modules/iam/infra/schema.js';

/**
 * T03-009: template and SoD seeding and the policy version writer (S03 design §5.5, S03-DR-047,
 * S03-AC-043).
 */
const ADMIN = 'user:557058:admin';
const ids = new UlidGenerator();
const deps: PolicyVersioningDeps = {
  ids,
  outbox: new KernelOutboxWriter({ ids, events: buildEventRegistry(IAM_EVENTS) }),
};

let tdb: TestDatabase;
let tenantId: TenantId;

type VersionRow = {
  id: string;
  version_no: string;
  content_hash: string;
  content: unknown;
  content_gzip: Buffer | null;
  cause: string;
};

function inTenant<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const correlationId = ids.next('cor');
  return tdb.db.withTenantTx(trustedContext({ tenantId, correlationId }), {}, fn);
}

function change() {
  return {
    tenantId,
    command: 'provisionTenant',
    correlationId: ids.next('cor'),
    createdBy: ADMIN,
    now: formatInstant(new Date()),
  };
}

function seed() {
  return inTenant((tx) => seedTenantAuthorization(tx, deps, change()));
}

function versions() {
  return tdb.postgres.sql<VersionRow>(
    `SELECT id, version_no, content_hash, content, content_gzip, cause
       FROM public.authorization_policy_versions WHERE tenant_id = $1 ORDER BY version_no`,
    [tenantId],
  );
}

/** Recomputes a version's hash from its stored content (S03-AC-043). */
function recomputedHash(row: VersionRow): string {
  return row.content_gzip === null
    ? sha256Of(canonicalize(row.content))
    : sha256Of(gunzipSync(row.content_gzip).toString('utf8'));
}

beforeAll(async () => {
  tdb = await createTestDatabase();
});

afterAll(async () => {
  await tdb.stop();
});

beforeEach(async () => {
  await tdb.reset();
  const [row] = await tdb.postgres.sql<{ tenant_id: TenantId }>(
    `SELECT tenant_id FROM tenancy.provision_tenant($1, 'cloud-a', 'development', 'aws:us-west-2',
       NULL, $2, 'installation-a', 'ari:cloud:jira::site/cloud-a', 'JIRA',
       'ari:cloud:ecosystem::app/pos', 'env-1', '1.0.0', NULL, 'FIRST_INVOCATION')`,
    [ids.next('tnt'), ids.next('ins')],
    'pos_app',
  );
  if (row === undefined) throw new Error('provision_tenant returned no row');
  tenantId = row.tenant_id;
  await tdb.postgres.sql(
    'INSERT INTO public.tenant_settings (tenant_id, demo_data_enabled) VALUES ($1, true)',
    [tenantId],
  );
});

describe('seedTenantAuthorization', () => {
  it('gives a fresh tenant policy version 1 with the templates and locked SoD defaults', async () => {
    const ref = await seed();
    expect(ref).toMatchObject({ versionNo: 1, created: true });

    const roles = await tdb.postgres.sql<{ key: string; kind: string; template_version: number }>(
      'SELECT key, kind, template_version FROM public.roles WHERE tenant_id = $1',
      [tenantId],
    );
    expect(roles).toHaveLength(11);
    expect(roles.every((r) => r.kind === 'TEMPLATE' && r.template_version === 1)).toBe(true);

    const locked = await tdb.postgres.sql<{ rule_key: string }>(
      `SELECT rule_key FROM public.sod_policies WHERE tenant_id = $1 AND locked ORDER BY rule_key`,
      [tenantId],
    );
    expect(locked.map((r) => r.rule_key)).toEqual(
      expect.arrayContaining(['PERFORMER_SOLE_APPROVER', 'REQUESTER_SELF_APPROVAL']),
    );

    const [v1] = await versions();
    expect(v1).toMatchObject({
      id: ref.policyVersionId,
      version_no: '1',
      cause: 'TENANT_PROVISIONED',
    });
    expect(v1 && recomputedHash(v1)).toBe(v1?.content_hash);
    expect((v1?.content as { roles: unknown[] }).roles).toHaveLength(11);

    const [tenant] = await tdb.postgres.sql(
      'SELECT current_policy_version_id AS id, current_policy_version_no AS no FROM public.tenants',
    );
    expect(tenant).toEqual({ id: ref.policyVersionId, no: '1' });

    const events = await tdb.postgres.sql<{ event_type: string; data: unknown }>(
      `SELECT event_type, envelope -> 'data' AS data FROM kernel.outbox_events WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(events).toEqual([
      {
        event_type: 'AuthorizationPolicyChanged',
        data: { policyVersionId: ref.policyVersionId, versionNo: 1, cause: 'TENANT_PROVISIONED' },
      },
    ]);
  });

  it('is idempotent: a second seed adds no rows and no version', async () => {
    const first = await seed();
    const second = await seed();
    expect(second).toEqual({ ...first, created: false });
    expect(await versions()).toHaveLength(1);
    const [counts] = await tdb.postgres.sql(
      `SELECT (SELECT count(*) FROM public.roles) AS roles,
              (SELECT count(*) FROM public.sod_policies) AS sod`,
    );
    expect(counts).toEqual({ roles: '11', sod: '10' });
  });
});

describe('bumpPolicyVersion', () => {
  it('writes gap-free versions under 50 concurrent role changes (S03-AC-043)', async () => {
    await seed();
    const [role] = await tdb.postgres.sql<{ id: PrefixedId<'rol'> }>(
      `SELECT id FROM public.roles WHERE key = 'APPROVER'`,
    );
    if (role === undefined) throw new Error('APPROVER role missing');

    await Promise.all(
      Array.from({ length: 50 }, (_, i) =>
        inTenant(async (tx) => {
          const input = change();
          await moduleDb<IamTables>(tx)
            .insertInto('role_members')
            .values({
              id: ids.next('rmb'),
              tenant_id: tenantId,
              role_id: role.id,
              role_mapping_id: null,
              principal_type: 'USER',
              principal_id: `557058:user-${String(i)}`,
              scope_id: null,
              valid_from: input.now,
              valid_until: null,
              granted_by: ADMIN,
              granted_at: input.now,
            })
            .execute();
          return bumpPolicyVersion(tx, deps, {
            ...input,
            cause: 'MEMBER_CHANGED',
            command: 'assignRole',
          });
        }),
      ),
    );

    const all = await versions();
    expect(all.map((v) => Number(v.version_no))).toEqual(
      Array.from({ length: 51 }, (_, i) => i + 1),
    );
    for (const v of all) expect(recomputedHash(v)).toBe(v.content_hash);
    const last = all.at(-1);
    expect((last?.content as { members: unknown[] }).members).toHaveLength(50);
    const [tenant] = await tdb.postgres.sql(
      'SELECT current_policy_version_no AS no FROM public.tenants',
    );
    expect(tenant).toEqual({ no: '51' });
  });

  it('stores snapshots over 1 MB gzipped and keeps them verifiable', async () => {
    await seed();
    await tdb.postgres.sql(
      `INSERT INTO public.role_members (id, tenant_id, role_id, principal_type, principal_id,
         granted_by, granted_at)
       SELECT 'rmb_01JG' || lpad(g::text, 22, '0'), $1, r.id, 'USER', '557058:user-' || g, $2, now()
         FROM generate_series(1, 6000) AS g, public.roles r
        WHERE r.tenant_id = $1 AND r.key = 'PARTICIPANT'`,
      [tenantId, ADMIN],
    );
    const ref = await inTenant((tx) =>
      bumpPolicyVersion(tx, deps, { ...change(), cause: 'MEMBER_CHANGED', command: 'assignRole' }),
    );
    expect(ref).toMatchObject({ versionNo: 2, created: true });

    const v2 = (await versions()).at(-1);
    expect(v2?.content).toBeNull();
    expect(v2?.content_gzip?.length).toBeGreaterThan(0);
    expect(v2 && recomputedHash(v2)).toBe(v2?.content_hash);
    const canonical = gunzipSync(v2?.content_gzip ?? Buffer.alloc(0)).toString('utf8');
    expect(new TextEncoder().encode(canonical).length).toBeGreaterThan(1_048_576);
  });
});
