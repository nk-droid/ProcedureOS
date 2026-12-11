import {
  AppContextGrant,
  DEFAULT_PUBLICATION_POLICY,
  GRANT_CONSTRAINTS,
  PublicationPolicy,
  SOD_MODES,
  SOD_RULE_KEYS,
  TENANT_STATUSES,
  formatInstant,
  isPermissionKey,
  parseId,
} from '@procedureos/contracts';
import type {
  DelegationScope,
  Instant,
  PermissionKey,
  PolicyChangeCause,
  PolicySnapshotDelegation,
  PolicySnapshotMember,
  PolicySnapshotRole,
  PolicySnapshotRoleMapping,
  PolicySnapshotSodPolicy,
  PrefixedId,
  TenantId,
  TenantStatus,
  Tx,
} from '@procedureos/contracts';
import { KernelInvariantError, moduleDb } from '@procedureos/kernel';
import { z } from 'zod';
import type { PolicySnapshotInput } from '../domain/policy-snapshot.js';
import type { SodPolicySeed, TemplateRoleSeed } from '../domain/seed-defaults.js';
import type { IamTables } from './schema.js';

/** NOTIFY channel for policy cache invalidation; payload `<tenantId>:<versionNo>`. */
export const POLICY_CHANGED_CHANNEL = 'pos_policy_changed';

const db = (tx: Tx) => moduleDb<IamTables>(tx);

/** A stored value the migrations' CHECKs allow but the catalog does not: fail closed. */
function invalid(what: string, value: unknown): never {
  throw new KernelInvariantError(
    'iam.stored_policy_invalid',
    `stored ${what} is not in the catalog: ${String(value)}`,
  );
}

function oneOf<const T extends string>(values: readonly T[], value: string, what: string): T {
  return (values as readonly string[]).includes(value) ? (value as T) : invalid(what, value);
}

function permissionKey(value: string): PermissionKey {
  return isPermissionKey(value) ? value : invalid('permission key', value);
}

function prefixed<P extends 'rol' | 'rmp' | 'rmb' | 'dlg' | 'apv'>(
  prefix: P,
  value: string,
): PrefixedId<P> {
  return value.startsWith(`${prefix}_`) ? (value as PrefixedId<P>) : invalid(`${prefix} id`, value);
}

const instant = (value: Date): Instant => formatInstant(value);

const DelegationScopeSchema: z.ZodType<DelegationScope> = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('TENANT') }),
  z.strictObject({
    kind: z.enum(['PROCEDURE', 'EXECUTION']),
    ids: z.array(z.string().max(64)).min(1).max(50),
  }),
  z.strictObject({
    kind: z.literal('ROLE_MAPPING'),
    keys: z.array(z.string().max(64)).min(1).max(20),
  }),
]);

const AppContextGrants = z.array(AppContextGrant).max(100);

export type TenantPolicyPointer = {
  readonly templateVersion: number;
  readonly versionId: PrefixedId<'apv'> | null;
  readonly versionNo: number;
  /** The tenant row's revision, which every pointer move increments. */
  readonly revision: number;
};

/**
 * Locks the tenant row for the rest of the transaction (S03 design §5.5): IAM writes for one
 * tenant serialize here, and controlled evaluations take `FOR SHARE` on the same row. `NO KEY
 * UPDATE` rather than `UPDATE`, so it does not wait on the key-share locks that inserts
 * referencing the tenant take (which would deadlock two concurrent IAM writes).
 */
export async function lockTenantPolicy(tx: Tx, tenantId: TenantId): Promise<TenantPolicyPointer> {
  const row = await db(tx)
    .selectFrom('tenants')
    .select([
      'template_version',
      'current_policy_version_id',
      'current_policy_version_no',
      'revision',
    ])
    .where('id', '=', tenantId)
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (row === undefined) {
    throw new KernelInvariantError('iam.tenant_missing', 'the bound tenant has no tenants row');
  }
  return {
    templateVersion: row.template_version,
    versionId:
      row.current_policy_version_id === null
        ? null
        : prefixed('apv', row.current_policy_version_id),
    versionNo: Number(row.current_policy_version_no),
    revision: Number(row.revision),
  };
}

export type PolicyPointer = {
  readonly status: TenantStatus;
  readonly templateVersion: number;
  readonly versionId: PrefixedId<'apv'> | null;
  readonly versionNo: number;
};

/**
 * The tenant's status and current policy version for an evaluation. `SHARE` holds the row until
 * the transaction ends, so no policy bump commits in between (S03-DR-048); a read-only
 * transaction must use `NONE`.
 */
export async function readPolicyPointer(
  tx: Tx,
  tenantId: TenantId,
  lock: 'SHARE' | 'NONE',
): Promise<PolicyPointer> {
  const query = db(tx)
    .selectFrom('tenants')
    .select([
      'status',
      'template_version',
      'current_policy_version_id',
      'current_policy_version_no',
    ])
    .where('id', '=', tenantId);
  const row = await (lock === 'SHARE' ? query.forShare() : query).executeTakeFirst();
  if (row === undefined) {
    throw new KernelInvariantError('iam.tenant_missing', 'the bound tenant has no tenants row');
  }
  return {
    status: oneOf(TENANT_STATUSES, row.status, 'tenant status'),
    templateVersion: row.template_version,
    versionId:
      row.current_policy_version_id === null
        ? null
        : prefixed('apv', row.current_policy_version_id),
    versionNo: Number(row.current_policy_version_no),
  };
}

export async function versionHash(tx: Tx, tenantId: TenantId, versionId: string): Promise<string> {
  const row = await db(tx)
    .selectFrom('authorization_policy_versions')
    .select('content_hash')
    .where('tenant_id', '=', tenantId)
    .where('id', '=', versionId)
    .executeTakeFirstOrThrow();
  return row.content_hash;
}

/** Active policy rows of the tenant (revoked members and delegations are history only). */
export async function loadPolicyRows(
  tx: Tx,
  tenantId: TenantId,
  templateVersion: number,
): Promise<PolicySnapshotInput> {
  // Sequential: one transaction is one connection.
  const q = db(tx);
  const roles = await q
    .selectFrom('roles')
    .select(['id', 'key', 'kind', 'status', 'permissions'])
    .where('tenant_id', '=', tenantId)
    .execute();
  const mappings = await q
    .selectFrom('role_mappings')
    .select(['id', 'key', 'purpose', 'required_permissions', 'status'])
    .where('tenant_id', '=', tenantId)
    .execute();
  const members = await q
    .selectFrom('role_members')
    .select([
      'id',
      'role_id',
      'role_mapping_id',
      'principal_type',
      'principal_id',
      'scope_kind',
      'scope_id',
      'member_decision_grant',
      'valid_from',
      'valid_until',
    ])
    .where('tenant_id', '=', tenantId)
    .where('status', '=', 'ACTIVE')
    .execute();
  const sod = await q
    .selectFrom('sod_policies')
    .select(['rule_key', 'scope_kind', 'scope_id', 'mode', 'locked', 'parameters'])
    .where('tenant_id', '=', tenantId)
    .execute();
  const delegations = await q
    .selectFrom('delegations')
    .select([
      'id',
      'delegator_account_id',
      'delegate_account_id',
      'permissions',
      'resource_scope',
      'valid_from',
      'valid_until',
    ])
    .where('tenant_id', '=', tenantId)
    .where('status', '=', 'ACTIVE')
    .execute();
  const settings = await q
    .selectFrom('tenant_settings')
    .select(['app_context_grants', 'publication_policy'])
    .where('tenant_id', '=', tenantId)
    .executeTakeFirst();

  return {
    tenantId,
    templateVersion,
    roles: roles.map((r): PolicySnapshotRole => ({
      id: prefixed('rol', r.id),
      key: r.key,
      kind: r.kind,
      status: r.status,
      permissions: r.permissions.map((p) => ({
        key: permissionKey(p.key),
        constraint: oneOf(GRANT_CONSTRAINTS, p.constraint, 'grant constraint'),
      })),
    })),
    roleMappings: mappings.map((m): PolicySnapshotRoleMapping => ({
      id: prefixed('rmp', m.id),
      key: m.key,
      purpose: m.purpose,
      requiredPermissions: m.required_permissions.map(permissionKey),
      status: m.status,
    })),
    members: members.map((m): PolicySnapshotMember => ({
      id: prefixed('rmb', m.id),
      target:
        m.role_id === null
          ? { kind: 'ROLE_MAPPING', id: prefixed('rmp', m.role_mapping_id ?? '') }
          : { kind: 'ROLE', id: prefixed('rol', m.role_id) },
      principal: { type: m.principal_type, id: m.principal_id },
      scope:
        m.scope_kind === 'TENANT'
          ? { kind: 'TENANT' }
          : { kind: m.scope_kind, id: m.scope_id ?? invalid('member scope', null) },
      validFrom: instant(m.valid_from),
      validUntil: m.valid_until === null ? null : instant(m.valid_until),
      memberDecisionGrant: m.member_decision_grant,
    })),
    sodPolicies: sod.map((p): PolicySnapshotSodPolicy => ({
      ruleKey: oneOf(SOD_RULE_KEYS, p.rule_key, 'SoD rule'),
      scope:
        p.scope_kind === 'TENANT'
          ? { kind: 'TENANT' }
          : { kind: 'PROCEDURE', id: p.scope_id ?? invalid('SoD scope', null) },
      mode: oneOf(SOD_MODES, p.mode, 'SoD mode'),
      locked: p.locked,
      parameters: p.parameters,
    })),
    delegations: delegations.map((d): PolicySnapshotDelegation => ({
      id: prefixed('dlg', d.id),
      delegatorAccountId: d.delegator_account_id,
      delegateAccountId: d.delegate_account_id,
      permissions: d.permissions.map(permissionKey),
      resourceScope: DelegationScopeSchema.parse(d.resource_scope),
      validFrom: instant(d.valid_from),
      validUntil: instant(d.valid_until),
    })),
    // Settings are seeded before the first version; until then the defaults apply.
    appContextGrants:
      settings === undefined ? [] : AppContextGrants.parse(settings.app_context_grants),
    publicationPolicy:
      settings === undefined
        ? DEFAULT_PUBLICATION_POLICY
        : PublicationPolicy.parse(settings.publication_policy),
  };
}

export type PolicyVersionRow = {
  readonly id: PrefixedId<'apv'>;
  readonly tenantId: TenantId;
  readonly versionNo: number;
  readonly contentHash: string;
  /** Canonical JSON when stored inline. */
  readonly content: string | null;
  readonly contentGzip: Buffer | null;
  readonly cause: PolicyChangeCause;
  readonly causedByCommand: string;
  readonly correlationId: string;
  readonly createdBy: string;
};

/** Inserts the version and points the tenant at it (one statement each, same transaction). */
export async function writePolicyVersion(
  tx: Tx,
  row: PolicyVersionRow,
  tenantRevision: number,
  now: Instant,
) {
  const q = db(tx);
  await q
    .insertInto('authorization_policy_versions')
    .values({
      id: row.id,
      tenant_id: row.tenantId,
      version_no: row.versionNo,
      content_hash: row.contentHash,
      content: row.content,
      content_gzip: row.contentGzip,
      cause: row.cause,
      caused_by_command: row.causedByCommand,
      correlation_id: row.correlationId,
      created_by: row.createdBy,
    })
    .execute();
  await q
    .updateTable('tenants')
    .set({
      current_policy_version_id: row.id,
      current_policy_version_no: row.versionNo,
      revision: tenantRevision + 1,
      updated_at: now,
    })
    .where('id', '=', row.tenantId)
    .executeTakeFirstOrThrow();
}

/** Delivered on commit only, so listeners never see a version that rolled back. */
export async function notifyPolicyChanged(tx: Tx, tenantId: TenantId, versionNo: number) {
  await db(tx)
    .selectNoFrom((eb) =>
      eb
        .fn<string>('pg_notify', [
          eb.val(POLICY_CHANGED_CHANNEL),
          eb.val(`${tenantId}:${String(versionNo)}`),
        ])
        .as('notified'),
    )
    .execute();
}

const VERSION_NO = /^[1-9][0-9]{0,15}$/;

/** The tenant a {@link POLICY_CHANGED_CHANNEL} payload names; `null` for any other payload. */
export function policyChangedTenant(payload: string): TenantId | null {
  const [tenant = '', versionNo = '', ...rest] = payload.split(':');
  if (rest.length > 0 || !VERSION_NO.test(versionNo)) return null;
  const parsed = parseId(tenant, 'tnt');
  return parsed.ok ? parsed.value : null;
}

export async function existingRoleKeys(tx: Tx, tenantId: TenantId): Promise<Set<string>> {
  const rows = await db(tx)
    .selectFrom('roles')
    .select('key')
    .where('tenant_id', '=', tenantId)
    .execute();
  return new Set(rows.map((r) => r.key));
}

export async function insertTemplateRoles(
  tx: Tx,
  rows: readonly {
    readonly id: PrefixedId<'rol'>;
    readonly tenantId: TenantId;
    readonly seed: TemplateRoleSeed;
    readonly templateVersion: number;
    readonly createdBy: string;
    readonly now: Instant;
  }[],
) {
  if (rows.length === 0) return;
  await db(tx)
    .insertInto('roles')
    .values(
      rows.map((r) => ({
        id: r.id,
        tenant_id: r.tenantId,
        key: r.seed.key,
        name: r.seed.name,
        kind: 'TEMPLATE' as const,
        template_version: r.templateVersion,
        permissions: JSON.stringify(r.seed.permissions),
        namespace: null,
        created_by: r.createdBy,
        created_at: r.now,
        updated_at: r.now,
      })),
    )
    .execute();
}

/** Rule keys with a tenant-wide row. */
export async function existingTenantSodRules(tx: Tx, tenantId: TenantId): Promise<Set<string>> {
  const rows = await db(tx)
    .selectFrom('sod_policies')
    .select('rule_key')
    .where('tenant_id', '=', tenantId)
    .where('scope_kind', '=', 'TENANT')
    .execute();
  return new Set(rows.map((r) => r.rule_key));
}

export async function insertTenantSodPolicies(
  tx: Tx,
  rows: readonly {
    readonly id: PrefixedId<'sod'>;
    readonly tenantId: TenantId;
    readonly seed: SodPolicySeed;
    readonly now: Instant;
  }[],
) {
  if (rows.length === 0) return;
  await db(tx)
    .insertInto('sod_policies')
    .values(
      rows.map((r) => ({
        id: r.id,
        tenant_id: r.tenantId,
        rule_key: r.seed.ruleKey,
        mode: r.seed.mode,
        locked: r.seed.locked,
        parameters: JSON.stringify(r.seed.parameters),
        scope_id: null,
        created_at: r.now,
        updated_at: r.now,
      })),
    )
    .execute();
}
