import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UlidGenerator } from '../../src/ids/ulid-generator.js';
import type { TenantId } from '@procedureos/contracts';
import type { CrossTenantParent, CrossTenantTable } from '../../src/testing/cross-tenant.js';
import {
  CrossTenantIsolationError,
  checkCrossTenantIsolation,
  crossTenantHarness,
} from '../../src/testing/cross-tenant.js';
import { createTestDatabase } from '../../src/testing/db.js';
import type { TestDatabase } from '../../src/testing/db.js';

/** T02-011: tenant isolation on every tenant table (S02-AC-021, NFR-SEC-001, INV-01). */
const REFERENCE_SQL = readFileSync(
  new URL('../sql/kernel_test_rls_ref.sql', import.meta.url),
  'utf8',
);

/**
 * One entry per tenant table in the migrated schema. A migration that adds a tenant table fails
 * the coverage test below until the table is listed here.
 */
const ids = new UlidGenerator();

/** The `public.tenants` row that S03 tables reference (S03-DR-012). */
const tenantRow = (tenant: TenantId): readonly CrossTenantParent[] => [
  {
    table: 'public.tenants',
    row: {
      id: tenant,
      cloud_id: `cloud-${tenant.slice(4).toLowerCase()}`,
      environment: 'development',
      status: 'ACTIVE',
      provisioned_via: 'FIRST_INVOCATION',
      data_region: 'aws:us-west-2',
    },
  },
];

/** A live tenant and its SAMPLE tenant (migration 0032), for the sample workspace pointer. */
const sampleTenantIds = new Map<TenantId, string>();
const sampleTenantOf = (tenant: TenantId): string => {
  let id = sampleTenantIds.get(tenant);
  if (id === undefined) {
    id = ids.next('tnt');
    sampleTenantIds.set(tenant, id);
  }
  return id;
};
const sampleParents = (tenant: TenantId): readonly CrossTenantParent[] => [
  ...tenantRow(tenant),
  {
    table: 'public.tenants',
    row: {
      id: sampleTenantOf(tenant),
      cloud_id: `sample-${sampleTenantOf(tenant).slice(4).toLowerCase()}`,
      environment: 'development',
      status: 'ACTIVE',
      provisioned_via: 'SAMPLE_WORKSPACE',
      data_region: 'aws:us-west-2',
      kind: 'SAMPLE',
      sample_of_tenant_id: tenant,
    },
  },
];

/** One custom role per tenant, with an ID derived from the tenant's. */
const roleIdOf = (tenant: TenantId) => `rol_${tenant.slice(4)}`;
const roleRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.roles',
  row: {
    id: roleIdOf(tenant),
    tenant_id: tenant,
    key: 'MEMBER_TARGET',
    name: 'Member target',
    kind: 'CUSTOM',
    permissions: JSON.stringify([{ key: 'procedure.read', constraint: 'ANY' }]),
    created_by: 'user:557058:admin',
  },
});

/** A context contract, snapshot and two objects per tenant for the S05 store tables. */
const SHA = `sha256:${'0'.repeat(64)}`;
const T0 = new Date('2026-12-16T10:00:00.000Z');
const contractIdOf = (tenant: TenantId) => `cct_${tenant.slice(4)}`;
const contextSnapshotIdOf = (tenant: TenantId) => `css_${tenant.slice(4)}`;
const objectIdOf = (tenant: TenantId, suffix: string) =>
  `cob_${tenant.slice(4, 14)}${suffix}${tenant.slice(15)}`;
const contractRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.context_contracts',
  row: {
    id: contractIdOf(tenant),
    tenant_id: tenant,
    contract_key: 'probe',
    contract_version: '1.0.0',
    contract_ref: 'context-contract:probe@1.0.0',
    contract_hash: SHA,
    body: JSON.stringify({ key: 'probe', version: '1.0.0', noResultsMeansClear: false }),
    fact_schema_refs: ['schema:scoped-quality-context@1.0.0'],
    adapter_refs: [],
    data_origin: 'LIVE',
    created_by: 'user:557058:admin',
  },
});
const snapshotValues = (tenant: TenantId) => ({
  purpose: 'CHECKPOINT',
  checkpoint: 'RUN_START',
  run_id: ids.next('run'),
  contract_id: contractIdOf(tenant),
  contract_hash: SHA,
  scope_kind: 'GENERIC',
  scope_ref: '{}',
  scope_hash: SHA,
  scope_resolution: '{}',
  access_context: 'INVOKING_USER',
  principal_kind: 'USER',
  principal_ref: '557058:user',
  evaluation_time: T0,
  checked_at: T0,
  state: 'unknown',
  policy: JSON.stringify({ onIncomplete: 'hold', onConflict: 'hold', onStale: 'hold' }),
  versions: JSON.stringify({ deriverEngine: 'declarative@1.0.0' }),
  discovery_summary: '{}',
  consistency: JSON.stringify({
    model: 'READ_AT_CHECKPOINT',
    atomicExternalLock: false,
    maxAgeSeconds: 120,
  }),
  live: true,
  snapshot_hash: SHA,
  correlation_id: 'corr',
  created_at: T0,
});
const contextSnapshotRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.context_snapshots',
  row: { id: contextSnapshotIdOf(tenant), tenant_id: tenant, ...snapshotValues(tenant) },
});
const contextObjectRow = (
  tenant: TenantId,
  suffix: string,
  n: number,
): Record<string, unknown> => ({
  id: objectIdOf(tenant, suffix),
  canonical_key: `jira:issue:${String(n)}`,
  source_system: 'JIRA',
  object_type: 'JIRA_ISSUE',
  source_object_id: String(n),
  last_access_context: 'INVOKING_USER',
  last_retrieved_at: T0,
});
const objectParent = (tenant: TenantId, suffix: string, n: number): CrossTenantParent => ({
  table: 'public.context_objects',
  row: { ...contextObjectRow(tenant, suffix, n), tenant_id: tenant },
});

/** One integration connection per tenant, with an ID derived from the tenant's. */
const connectionIdOf = (tenant: TenantId) => `ixn_${tenant.slice(4)}`;
const connectionRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.integration_connections',
  row: {
    id: connectionIdOf(tenant),
    tenant_id: tenant,
    provider: 'JIRA',
    adapter_key: 'adapter:jira-work-items',
    adapter_version: '1.0.0',
    config_hash: `sha256:${'0'.repeat(64)}`,
    capabilities: JSON.stringify({}),
    created_by: 'app:LIFECYCLE',
    updated_by: 'app:LIFECYCLE',
  },
});

/** One source per tenant and one snapshot of it, with IDs derived from the tenant's (S04). */
const SOURCE_HASH = `sha256:${'a'.repeat(64)}`;
const sourceIdOf = (tenant: TenantId) => `src_${tenant.slice(4)}`;
const snapshotIdOf = (tenant: TenantId) => `snp_${tenant.slice(4)}`;
const sourceRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.sources',
  row: {
    id: sourceIdOf(tenant),
    tenant_id: tenant,
    source_type: 'CONFLUENCE_PAGE',
    external_id: '10001',
    data_origin: 'SYNTHETIC',
    created_by_account_id: '557058:author',
  },
});
/** A snapshot without blob keys; the harness adds `tenant_id`. */
const snapshotRow = (tenant: TenantId, n: number, id: string) => ({
  id,
  source_id: sourceIdOf(tenant),
  source_version: n,
  retrieved_at: new Date(),
  retrieved_by_account_id: '557058:author',
  body_format: 'ADF',
  storage_mode: 'REFERENCE_ONLY',
  raw_hash: SOURCE_HASH,
  content_hash: SOURCE_HASH,
  normalizer_version: 'norm@1.0.0',
  segmenter_version: 'seg@1.0.0',
  matcher_version: 'match@1.0.0',
  size_bytes: 0,
  block_count: 0,
  clause_count: 0,
  data_origin: 'SYNTHETIC',
});

const HASH = `sha256:${'0'.repeat(64)}`;
const AT = '2026-12-10T12:00:00.000Z';
/** S10 runtime run columns (0022_runtime_tables); child tables reference the tenant's run. */
const runColumns = () => ({
  procedure_id: 'prc_01JF0000000000000000000001',
  procedure_key: 'incoming-inspection',
  procedure_version_id: 'pv_01JF0000000000000000000001',
  version_label: '1.0.0',
  artifact_hash: HASH,
  initiated_by: JSON.stringify({ type: 'SYSTEM_JOB' }),
  initiating_surface: 'UI_GLOBAL_PAGE',
  inputs_hash: HASH,
  data_origin: 'SYNTHETIC',
  correlation_id: ids.next('cor'),
});
const runIdOf = (tenant: TenantId) => `run_${tenant.slice(4)}`;
const runParents = (tenant: TenantId): readonly CrossTenantParent[] => [
  ...tenantRow(tenant),
  {
    table: 'public.execution_runs',
    row: { id: runIdOf(tenant), tenant_id: tenant, ...runColumns() },
  },
];

/** S11 work core (0026): a form per tenant for step inputs; assignments and records stand alone. */
const formIdOf = (tenant: TenantId) => `frm_${tenant.slice(4)}`;
const formColumns = (id: string, n: number) => ({
  id,
  form_key: `ir:pv_01JF0000000000000000000001:node${String(n)}`,
  form_version: `v${String(n)}`,
  origin: 'IR_INLINE',
  procedure_version_id: 'pv_01JF0000000000000000000001',
  node_id: `node${String(n)}`,
  definition: JSON.stringify({ schemaVersion: '1', fields: [] }),
  definition_hash: HASH,
  data_origin: 'SYNTHETIC',
});
const formParents = (tenant: TenantId): readonly CrossTenantParent[] => [
  ...tenantRow(tenant),
  { table: 'public.forms', row: { ...formColumns(formIdOf(tenant), 0), tenant_id: tenant } },
];

/** S13 qualification core (0029): one resolved scope and one record per tenant. */
const scopeIdOf = (tenant: TenantId) => `qsc_${tenant.slice(4)}`;
const qualificationRecordIdOf = (tenant: TenantId) => `qlr_${tenant.slice(4)}`;
const sha = (n: number) => `sha256:${n.toString(16).padStart(64, '0')}`;
const scopeColumns = (n: number) => ({
  scope_identity_key: sha(n),
  scope_hash: sha(n),
  supplier_legal_entity_id: 'supplier-1',
  supplier_site_id: 'site-1',
  receiving_plant_id: 'plant-1',
  subject_kind: 'COMPONENT_REVISION',
  subject_id: 'component-1',
  subject_revision: 'C',
  resolution_status: 'RESOLVED',
  resolution: JSON.stringify({}),
  review_status: 'AUTO_RESOLVED',
  created_by: JSON.stringify({ type: 'USER', accountId: '557058:decider' }),
  data_origin: 'SYNTHETIC',
});
const scopeParents = (tenant: TenantId): readonly CrossTenantParent[] => [
  ...tenantRow(tenant),
  {
    table: 'public.qualification_scopes',
    row: { id: scopeIdOf(tenant), tenant_id: tenant, ...scopeColumns(0) },
  },
];
const qualificationRecordColumns = (tenant: TenantId, n: number) => ({
  scope_id: scopeIdOf(tenant),
  scope_hash: sha(0),
  scope_identity_key: sha(n),
  procedure_version_id: 'pv_01JF0000000000000000000001',
  run_id: 'run_01JF0000000000000000000001',
  decision_id: ids.next('dec'),
  decision_revision: 1,
  obligation_revision: 1,
  decision_step_id: 'stp_01JF0000000000000000000001',
  route: 'STANDARD',
  disposition: 'QUALIFIED',
  issued_at: AT,
  effective_from: AT,
  valid_until: '2027-12-10T12:00:00.000Z',
  authority_mode: 'INTERNAL_RECORD',
  authority: JSON.stringify({}),
  external_status: 'NOT_APPLICABLE',
  evidence_bundle_hash: HASH,
  decision_basis: JSON.stringify({}),
  decision_basis_hash: HASH,
  disposition_input: JSON.stringify({}),
  decided_by: JSON.stringify({ type: 'USER', accountId: '557058:decider' }),
  data_origin: 'SYNTHETIC',
});
const qualificationRecordParents = (tenant: TenantId): readonly CrossTenantParent[] => [
  ...scopeParents(tenant),
  {
    table: 'public.qualification_records',
    row: {
      id: qualificationRecordIdOf(tenant),
      tenant_id: tenant,
      ...qualificationRecordColumns(tenant, 0),
    },
  },
];

/** S06 procedure core (0020/0021): one procedure, draft, version, review per tenant. */
const procedureIdOf = (tenant: TenantId) => `prc_${tenant.slice(4)}`;
const draftIdOf = (tenant: TenantId) => `drf_${tenant.slice(4)}`;
const versionIdOf = (tenant: TenantId) => `pv_${tenant.slice(4)}`;
const reviewIdOf = (tenant: TenantId) => `prv_${tenant.slice(4)}`;
const ACTOR = 'user:557058:author';
const procedureColumns = (tenant: TenantId, n: number) => ({
  id: procedureIdOf(tenant),
  tenant_id: tenant,
  key: `proc-${String(n)}`,
  name: 'Incoming inspection',
  owner_account_id: '557058:owner',
  created_by: ACTOR,
});
const procedureRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.procedures',
  row: procedureColumns(tenant, 0),
});
const draftColumns = () => ({
  origin: 'MANUAL',
  document: JSON.stringify({}),
  document_hash: HASH,
  schema_version: '1',
  last_saved_by: ACTOR,
  last_save_kind: 'EXPLICIT',
});
const draftRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.procedure_drafts',
  row: {
    id: draftIdOf(tenant),
    tenant_id: tenant,
    procedure_id: procedureIdOf(tenant),
    ...draftColumns(),
  },
});
/** A version as the application inserts it: IN_REVIEW and unpublished (versions_insert_guard). */
const versionColumns = (tenant: TenantId, id: string, n: number) => ({
  id,
  procedure_id: procedureIdOf(tenant),
  procedure_key: 'incoming-inspection',
  semver: `1.0.${String(n)}`,
  semver_sort: [1, 0, n],
  draft_id: draftIdOf(tenant),
  draft_revision: 1,
  pdl_document: JSON.stringify({}),
  pdl_hash: HASH,
  pdl_schema_version: '1',
  compilation_id: ids.next('cmp'),
  ir: JSON.stringify({}),
  ir_hash: HASH,
  ir_schema_version: '1',
  compiler_version: 'compiler@1.0.0',
  compiler_options_hash: HASH,
  candidate_hash: HASH,
  release_notes: 'Initial release',
  effective_from_mode: 'AT_PUBLICATION',
  applicability_hash: HASH,
  review_policy: JSON.stringify({}),
  gate_policy: JSON.stringify({}),
  contributors: JSON.stringify([]),
  submitted_by: ACTOR,
  submitted_at: new Date(),
});
const versionRow = (tenant: TenantId): CrossTenantParent => ({
  table: 'public.procedure_versions',
  row: { ...versionColumns(tenant, versionIdOf(tenant), 0), tenant_id: tenant },
});
const procedureParents = (tenant: TenantId): readonly CrossTenantParent[] => [
  ...tenantRow(tenant),
  procedureRow(tenant),
  draftRow(tenant),
];
const versionParents = (tenant: TenantId): readonly CrossTenantParent[] => [
  ...procedureParents(tenant),
  versionRow(tenant),
];
const reviewColumns = (tenant: TenantId, id: string, n: number) => ({
  id,
  version_id: versionIdOf(tenant),
  reviewer_account_id: `557058:reviewer-${String(n)}`,
  candidate_hash: HASH,
});
const reviewParents = (tenant: TenantId): readonly CrossTenantParent[] => [
  ...versionParents(tenant),
  {
    table: 'public.procedure_reviews',
    row: { ...reviewColumns(tenant, reviewIdOf(tenant), 0), tenant_id: tenant },
  },
];

/** S12 evidence core (0025): one contract and one evidence version per tenant as parents. */
const evcIdOf = (tenant: TenantId) => `evc_${tenant.slice(4)}`;
const evidenceIdOf = (tenant: TenantId) => `evd_${tenant.slice(4)}`;
const contractColumns = (tenant: TenantId, id: string, n: number) => ({
  id,
  tenant_id: tenant,
  contract_key: `quality-review-${String(n)}`,
  contract_version: `1.0.${String(n)}`,
  contract_ref: `evidence:quality-review-${String(n)}@1.0.${String(n)}`,
  definition: JSON.stringify({ schemaVersion: '1' }),
  definition_hash: HASH,
  correlation_id: ids.next('cor'),
});
const evidenceColumns = (tenant: TenantId, id: string) => ({
  id,
  tenant_id: tenant,
  lineage_id: id,
  version_no: 1,
  record_kind: 'SUBMISSION',
  run_id: runIdOf(tenant),
  procedure_version_id: 'pv_01JF0000000000000000000001',
  obligation_id: 'obl_01JF0000000000000000000001',
  obligation_key: 'qualityReview',
  decision_id: 'dec_01JF0000000000000000000001',
  decision_revision: 1,
  obligation_revision: 1,
  contract_id: evcIdOf(tenant),
  contract_ref: 'evidence:quality-review@1.0.0',
  evidence_type: 'STRUCTURED_VALUE',
  payload: JSON.stringify({ reviewed: true }),
  content_hash: HASH,
  run_scope: JSON.stringify({ scopeHash: HASH }),
  submitted_by: JSON.stringify({ type: 'USER', accountId: '557058:submitter' }),
  submitted_at: '2026-12-10T12:00:00.000Z',
  correlation_id: ids.next('cor'),
});
const withoutTenant = <T extends { tenant_id: string }>(row: T) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => key !== 'tenant_id')) as Omit<
    T,
    'tenant_id'
  >;
const contractParents = (tenant: TenantId): readonly CrossTenantParent[] => [
  ...tenantRow(tenant),
  { table: 'public.evidence_contracts', row: contractColumns(tenant, evcIdOf(tenant), 0) },
];
const evidenceParents = (tenant: TenantId): readonly CrossTenantParent[] => [
  ...contractParents(tenant),
  { table: 'public.evidence_records', row: evidenceColumns(tenant, evidenceIdOf(tenant)) },
];

const TENANT_TABLES: readonly CrossTenantTable[] = [
  {
    table: 'public.procedures',
    parents: tenantRow,
    row: (n, tenant) => ({ ...procedureColumns(tenant, n), id: ids.next('prc') }),
  },
  {
    table: 'public.procedure_drafts',
    parents: (tenant) => [...tenantRow(tenant), procedureRow(tenant)],
    row: (_n, tenant) => ({
      id: ids.next('drf'),
      procedure_id: procedureIdOf(tenant),
      ...draftColumns(),
    }),
  },
  {
    // Insert-only: the update and delete probes are refused by grants.
    table: 'public.procedure_draft_revisions',
    parents: procedureParents,
    row: (n, tenant) => ({
      id: ids.next('drv'),
      draft_id: draftIdOf(tenant),
      draft_revision: n,
      kind: 'EXPLICIT',
      document: JSON.stringify({}),
      document_hash: HASH,
      saved_by: ACTOR,
    }),
  },
  {
    // Inserted IN_REVIEW only and content-immutable: the guard trigger refuses updates to
    // content columns and deletes; updates to other tenants' rows are filtered by RLS first.
    table: 'public.procedure_versions',
    parents: procedureParents,
    row: (n, tenant) => versionColumns(tenant, ids.next('pv'), n),
  },
  {
    // Insert-only: the update and delete probes are refused by grants.
    table: 'public.procedure_dependencies',
    parents: versionParents,
    row: (n, tenant) => ({
      version_id: versionIdOf(tenant),
      kind: 'FACT_SCHEMA',
      dep_key: `fact-${String(n)}`,
    }),
  },
  {
    // Insert-only: the update and delete probes are refused by grants.
    table: 'public.procedure_sources',
    parents: versionParents,
    row: (_n, tenant) => ({
      version_id: versionIdOf(tenant),
      source_id: ids.next('src'),
      snapshot_id: ids.next('snp'),
      clause_mappings: JSON.stringify([]),
      ledger_counts: JSON.stringify({}),
      mapping_hash: HASH,
    }),
  },
  {
    table: 'public.procedure_reviews',
    parents: versionParents,
    row: (n, tenant) => reviewColumns(tenant, ids.next('prv'), n),
  },
  {
    // Insert-only decisions; a counted approval must be an APPROVE.
    table: 'public.procedure_approvals',
    parents: reviewParents,
    row: (n, tenant) => ({
      id: ids.next('pap'),
      version_id: versionIdOf(tenant),
      review_id: reviewIdOf(tenant),
      reviewer_account_id: `557058:approver-${String(n)}`,
      outcome: 'APPROVE',
      candidate_hash: HASH,
      independence: 'INDEPENDENT',
      counted: true,
      authz_decision_id: 'dec-1',
      authz_policy_version: 'policy@1',
      decided_at: new Date(),
    }),
  },
  {
    // Append-only; pos_kernel's kernel_all policy reads every tenant by design, so it is not probed.
    table: 'kernel.audit_events',
    row: () => ({
      id: ids.next('aud'),
      occurred_at: new Date(),
      kind: 'SYSTEM',
      action: 'kernel.test.recorded',
      result: 'SUCCEEDED',
      principal_type: 'SYSTEM_JOB',
      principal_ref: 'SYSTEM_JOB:test',
      surface: 'WORKER',
      correlation_id: ids.next('cor'),
      data_origin: 'LIVE',
      event_hash: `sha256:${'0'.repeat(64)}`,
    }),
    roles: ['pos_app', 'pos_analytics_ro'],
  },
  {
    // Seeded completed: a placeholder cannot commit (S02-DR-043). pos_kernel purges every tenant.
    table: 'kernel.idempotency_records',
    row: (n) => ({
      principal_key: 'USER:557058:test',
      command: 'createProcedure',
      idempotency_key: `key-${String(n).padStart(8, '0')}`,
      request_hash: `sha256:${'0'.repeat(64)}`,
      command_id: ids.next('cor').slice(4),
      response_status: 200,
      response_body: { ok: true },
      response_bytes: 11,
      correlation_id: ids.next('cor'),
      expires_at: new Date(Date.now() + 7 * 86_400_000),
    }),
    roles: ['pos_app'],
  },
  {
    // pos_app inserts and reads; only pos_kernel (kernel_all) updates status columns.
    table: 'kernel.outbox_events',
    row: () => ({
      id: ids.next('obx'),
      event_type: 'ProcedureCreated',
      schema_version: '1',
      aggregate_type: 'procedure',
      aggregate_id: 'prc_1',
      aggregate_revision: 1,
      partition_key: 'procedure:prc_1',
      occurred_at: new Date(),
      correlation_id: ids.next('cor'),
      data_origin: 'LIVE',
      envelope: { eventType: 'ProcedureCreated' },
      envelope_bytes: 32,
    }),
    roles: ['pos_app'],
  },
  {
    // Global rows (tenant_id NULL) are readable by every tenant but none is seeded here; the app
    // can neither write them nor see other tenants' overrides (T02-021).
    table: 'kernel.feature_flags',
    row: (n) => ({
      id: ids.next('ffl'),
      key: `pos.harness.flag${String(n)}`,
      value: JSON.stringify({ type: 'boolean', enabled: true }),
      reason: 'Seeded by the harness',
      updated_by: 'user:557058:admin',
    }),
    roles: ['pos_app'],
  },
  {
    // pos_app records and settles receipts; pos_kernel (kernel_all) reads and purges every tenant.
    table: 'kernel.inbound_events',
    row: (n) => ({
      id: ids.next('ibe'),
      source: 'INTERNAL_EVENT',
      consumer_key: 'run-board',
      dedupe_key: `obx_probe_${String(n)}`,
      event_kind: 'ExecutionStarted@1',
      payload_hash: `sha256:${'0'.repeat(64)}`,
      correlation_id: ids.next('cor'),
    }),
    roles: ['pos_app'],
  },
  {
    // Tenant items only: platform items (tenant_id NULL) are probed in dlq-table.test.ts.
    // pos_kernel (kernel_all) records fan-outs, replays platform items and purges every tenant.
    table: 'kernel.dead_letter_items',
    row: () => ({
      id: ids.next('dlq'),
      source_kind: 'JOB',
      task: 'integration.dispatch',
      job_key: 'ijb_probe',
      original_payload: JSON.stringify({ jobId: 'ijb_probe' }),
      attempts: 10,
      first_failed_at: new Date(),
      last_failed_at: new Date(),
      last_error_code: 'DEPENDENCY_UNAVAILABLE',
      last_error_class: 'TRANSIENT',
      error_fingerprint: `sha256:${'0'.repeat(64)}`,
      correlation_id: ids.next('cor'),
    }),
    roles: ['pos_app'],
  },
  // S03 tenancy (T03-004): each references its tenant row. tenants itself is isolated by id and
  // probed in the control plane's tenancy tests.
  {
    table: 'public.tenant_installations',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('ins'),
      installation_id: `installation-${String(n)}`,
      installation_context: `ari:cloud:jira::site/cloud-${String(n)}`,
      product: 'JIRA',
      app_id: 'ari:cloud:ecosystem::app/test',
      environment_id: 'environment-1',
      environment_type: 'development',
      provisioned_via: 'FIRST_INVOCATION',
    }),
  },
  {
    // One row per tenant: the insert probes are refused before the primary key matters.
    table: 'public.tenant_settings',
    parents: tenantRow,
    row: () => ({ demo_data_enabled: true }),
  },
  {
    table: 'public.tenant_users',
    parents: tenantRow,
    row: (n) => ({ account_id: `557058:user-${String(n)}`, account_type: 'atlassian' }),
  },
  // S03 IAM (T03-005).
  {
    table: 'public.roles',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('rol'),
      key: `CUSTOM_${String(n)}`,
      name: `Custom ${String(n)}`,
      kind: 'CUSTOM',
      permissions: JSON.stringify([{ key: 'procedure.read', constraint: 'ANY' }]),
      created_by: 'user:557058:admin',
    }),
  },
  {
    table: 'public.role_mappings',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('rmp'),
      key: `mapping-${String(n)}`,
      name: `Mapping ${String(n)}`,
      required_permissions: ['approval.decide'],
      created_by: 'user:557058:admin',
    }),
  },
  {
    // Each member references its own tenant's role (composite foreign key, S03-DR-012).
    table: 'public.role_members',
    parents: (tenant) => [...tenantRow(tenant), roleRow(tenant)],
    row: (n, tenant) => ({
      id: ids.next('rmb'),
      role_id: roleIdOf(tenant),
      principal_type: 'USER',
      principal_id: `557058:user-${String(n)}`,
      granted_by: 'user:557058:admin',
      granted_at: new Date(),
    }),
  },
  {
    table: 'public.sod_policies',
    parents: tenantRow,
    row: () => ({
      id: ids.next('sod'),
      rule_key: 'REQUESTER_SELF_APPROVAL',
      scope_kind: 'PROCEDURE',
      scope_id: ids.next('prc'),
    }),
  },
  {
    table: 'public.delegations',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('dlg'),
      delegator_account_id: `557058:user-${String(n)}`,
      delegate_account_id: `557058:delegate-${String(n)}`,
      permissions: ['approval.decide'],
      resource_scope: JSON.stringify({ kind: 'TENANT' }),
      valid_from: new Date(),
      valid_until: new Date(Date.now() + 86_400_000),
      reason: 'Leave cover',
      created_by: 'user:557058:admin',
    }),
  },
  {
    // Insert-only (class I): the update probes are refused by grants and the trigger.
    table: 'public.authorization_policy_versions',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('apv'),
      version_no: n,
      content_hash: `sha256:${'0'.repeat(64)}`,
      content: JSON.stringify({ schemaVersion: '1' }),
      cause: 'ROLE_CHANGED',
      caused_by_command: 'assignRole',
      correlation_id: ids.next('cor'),
      created_by: 'user:557058:admin',
    }),
  },
  // S15 integration (T15-012); jobs and health reference their tenant's connection (composite).
  {
    table: 'public.integration_connections',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('ixn'),
      provider: 'JIRA',
      adapter_key: `adapter:probe-${String(n)}`,
      adapter_version: '1.0.0',
      config_hash: `sha256:${'0'.repeat(64)}`,
      capabilities: JSON.stringify({}),
      created_by: 'app:LIFECYCLE',
      updated_by: 'app:LIFECYCLE',
    }),
  },
  {
    table: 'public.integration_jobs',
    parents: (tenant) => [...tenantRow(tenant), connectionRow(tenant)],
    row: (n, tenant) => ({
      id: ids.next('ijb'),
      connection_id: connectionIdOf(tenant),
      adapter_key: 'adapter:jira-work-items',
      adapter_version: '1.0.0',
      operation: 'jira.issue.create',
      idempotency_key: `ik1:${n.toString(16).padStart(64, '0')}`,
      request_hash: `sha256:${'0'.repeat(64)}`,
      intent: JSON.stringify({ ruleKey: 'containment' }),
      principal_mode: 'APP',
      origin_module: 'runtime',
      origin_aggregate_type: 'execution_run',
      origin_aggregate_id: ids.next('run'),
      correlation_id: ids.next('cor'),
    }),
  },
  {
    table: 'public.execution_issue_links',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('ilk'),
      run_id: ids.next('run'),
      link_role: 'WORK_ITEM',
      jira_issue_id: String(10_000 + n),
      created_by: 'job:integration.dispatch',
    }),
  },
  {
    table: 'public.adapter_health',
    parents: (tenant) => [...tenantRow(tenant), connectionRow(tenant)],
    row: (n, tenant) => ({
      connection_id: connectionIdOf(tenant),
      check_key: `project_access:${String(n)}`,
      adapter_key: 'adapter:jira-work-items',
      checked_by: 'SCHEDULED',
    }),
  },
  {
    table: 'public.sources',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('src'),
      source_type: 'CONFLUENCE_PAGE',
      external_id: String(20_000 + n),
      data_origin: 'SYNTHETIC',
      created_by_account_id: '557058:author',
    }),
  },
  {
    // Insert-only: the update and delete probes are refused by grants.
    table: 'public.source_snapshots',
    parents: (tenant) => [...tenantRow(tenant), sourceRow(tenant)],
    row: (n, tenant) => snapshotRow(tenant, n + 1, ids.next('snp')),
  },
  {
    table: 'public.source_clauses',
    parents: (tenant) => [
      ...tenantRow(tenant),
      sourceRow(tenant),
      {
        table: 'public.source_snapshots',
        row: { ...snapshotRow(tenant, 1, snapshotIdOf(tenant)), tenant_id: tenant },
      },
    ],
    row: (n, tenant) => ({
      id: ids.next('cls'),
      snapshot_id: snapshotIdOf(tenant),
      source_id: sourceIdOf(tenant),
      seq: n,
      anchor: `h:scope/p${String(n)}~0a1b2c3d`,
      lineage_key: `ln:h:scope/p${String(n)}~0a1b2c3d@v1`,
      heading_path: ['Scope'],
      ordinal: 1,
      structure_kind: 'PARAGRAPH',
      block_ids: ['b1'],
      spans: JSON.stringify([{ blockId: 'b1', charStart: 0, charEnd: 1, clauseOffset: 0 }]),
      text_length: 0,
      content_hash: SOURCE_HASH,
      loose_hash: SOURCE_HASH,
      operative_hint: 'UNKNOWN',
    }),
  },
  {
    // One row per source: the probes are refused before the primary key matters.
    table: 'public.source_sync_state',
    parents: (tenant) => [...tenantRow(tenant), sourceRow(tenant)],
    row: (_n, tenant) => ({
      source_id: sourceIdOf(tenant),
      latest_known_version: 1,
      next_check_at: new Date(),
    }),
  },
  {
    table: 'public.fact_schemas',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('fsc'),
      schema_ref: `schema:probe-${String(n)}@1.0.0`,
      schema_key: `probe-${String(n)}`,
      schema_version: '1.0.0',
      body: JSON.stringify({ ref: `schema:probe-${String(n)}@1.0.0` }),
      body_hash: `sha256:${'0'.repeat(64)}`,
      origin: 'BUILTIN',
      created_by: 'app:CONTEXT_REGISTRY',
    }),
  },
  {
    table: 'public.context_contracts',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('cct'),
      contract_key: 'probe',
      contract_version: `1.0.${String(n)}`,
      contract_ref: `context-contract:probe@1.0.${String(n)}`,
      contract_hash: `sha256:${'0'.repeat(64)}`,
      body: JSON.stringify({
        key: 'probe',
        version: `1.0.${String(n)}`,
        noResultsMeansClear: false,
      }),
      fact_schema_refs: ['schema:scoped-quality-context@1.0.0'],
      adapter_refs: [],
      data_origin: 'LIVE',
      created_by: 'user:557058:admin',
    }),
  },
  {
    table: 'public.compilation_results',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('cmp'),
      purpose: 'TEST',
      status: 'FAILED',
      compiler_version: '0.1.0',
      options: JSON.stringify({}),
      options_hash: `sha256:${'0'.repeat(64)}`,
      error_count: 1,
      diagnostics_total: 1,
      analysis_summary: JSON.stringify({}),
      metrics: JSON.stringify({}),
      dedupe_key: `sha256:${String(n).padStart(64, '0')}`,
      created_by: 'user:557058:admin',
    }),
  },
  {
    table: 'public.subject_mappings',
    parents: tenantRow,
    row: (n) => {
      const id = ids.next('smp');
      return {
        id,
        lineage_id: id,
        canonical_kind: 'SUPPLIER_SITE',
        canonical_id: `SUP-${String(n)}`,
        external_system: 'JIRA',
        external_ref_type: 'JIRA_FIELD_VALUE',
        external_value: `SUP-${String(n)}`,
        external_value_norm: `SUP-${String(n)}`,
        mapping_method: 'STABLE_ID_EXACT',
        proposed_by: 'user:557058:admin',
        proposed_at: new Date(),
        valid_from: new Date(),
      };
    },
  },
  {
    table: 'public.execution_runs',
    parents: tenantRow,
    row: () => ({ id: ids.next('run'), ...runColumns() }),
  },
  {
    table: 'public.execution_variables',
    parents: runParents,
    row: (n, tenant) => ({
      run_id: runIdOf(tenant),
      key: `var${String(n)}`,
      version: 1,
      value_hash: HASH,
      sensitivity: 'INTERNAL',
      source: 'INPUT',
    }),
  },
  {
    table: 'public.step_executions',
    parents: runParents,
    row: (n, tenant) => ({
      id: ids.next('stp'),
      run_id: runIdOf(tenant),
      node_id: 'inspectBatch',
      node_type: 'human_task',
      token_key: `main${String(n)}`,
      data_origin: 'SYNTHETIC',
    }),
  },
  {
    table: 'public.decision_evaluations',
    parents: runParents,
    row: (n, tenant) => ({
      id: ids.next('dec'),
      run_id: runIdOf(tenant),
      evaluation_kind: 'CONTEXT_RULES',
      checkpoint_attempt_key: `attempt-${String(n)}`,
      execution_revision: 1,
      decision_revision: n,
      obligation_revision: n,
      procedure_version_id: 'pv_01JF0000000000000000000001',
      artifact_hash: HASH,
      rules_hash: HASH,
      rule_set_provenance: JSON.stringify({ provenance: 'source-clause:x' }),
      inputs: '[]',
      material_inputs_hash: HASH,
      evaluation_time: AT,
      principal: JSON.stringify({ type: 'SYSTEM_JOB' }),
      rule_results: '[]',
      matched_rule_ids: [],
      route: 'STANDARD',
      reason_codes: [],
      permitted_dispositions: [],
      activated_obligations: '[]',
      runtime_core_version: '0.1.0',
      evaluation_hash: HASH,
      data_origin: 'SYNTHETIC',
    }),
  },
  {
    table: 'public.execution_obligations',
    parents: runParents,
    row: (n, tenant) => ({
      id: ids.next('obl'),
      run_id: runIdOf(tenant),
      obligation_key: 'supplierCertificate',
      instance_seq: n,
      lifecycle: 'EXECUTION_GATE',
      applicability: 'ALWAYS',
      activated_by_decision_id: 'dec_01JF0000000000000000000001',
      activated_at: AT,
      activated_obligation_revision: 1,
      activating_facts: JSON.stringify({}),
      governing_source: JSON.stringify({}),
      waivable: false,
      reuse_policy: 'NEVER',
      current_decision_id: 'dec_01JF0000000000000000000001',
      status_changed_at: AT,
    }),
  },
  {
    table: 'public.execution_checkpoints',
    parents: runParents,
    row: (_n, tenant) => ({
      id: ids.next('chk'),
      run_id: runIdOf(tenant),
      kind: 'RUN_START',
      causation_id: ids.next('cor'),
      sources: '[]',
      checked_at: AT,
      freshness_ok: true,
      coverage_ok: true,
      block_codes: [],
      outcome: 'NOT_APPLICABLE',
      holds_evaluated: '[]',
      principal: JSON.stringify({ type: 'SYSTEM_JOB' }),
      consistency: JSON.stringify({ externalLock: 'NONE', adapterLimits: [] }),
      data_origin: 'SYNTHETIC',
    }),
  },
  {
    table: 'public.runtime_timers',
    parents: runParents,
    row: (_n, tenant) => {
      const id = ids.next('tmr');
      return {
        id,
        run_id: runIdOf(tenant),
        kind: 'RECONCILE',
        fire_at: AT,
        job_key: `rt:tmr:${id}`,
      };
    },
  },
  {
    // Insert-only: the update and delete probes are refused by grants.
    table: 'public.forms',
    parents: tenantRow,
    row: (n) => formColumns(ids.next('frm'), n),
  },
  {
    table: 'public.assignments',
    parents: tenantRow,
    row: (n) => ({
      id: ids.next('asg'),
      run_id: ids.next('run'),
      step_id: ids.next('stp'),
      node_id: `node${String(n)}`,
      attempt: 1,
      kind: 'PERFORMER',
      assignee_kind: 'USER',
      assignee_account_id: 'account-performer-01',
      status: 'ASSIGNED',
      source: 'POLICY',
      display: JSON.stringify({}),
      step_revision_seen: 1,
      decision_revision_at_activation: 1,
      data_origin: 'SYNTHETIC',
    }),
  },
  {
    // Insert-only: the update and delete probes are refused by grants.
    table: 'public.step_inputs',
    parents: formParents,
    row: (_n, tenant) => ({
      id: ids.next('sin'),
      run_id: ids.next('run'),
      step_id: ids.next('stp'),
      node_id: 'inspectBatch',
      attempt: 1,
      form_id: formIdOf(tenant),
      form_definition_hash: HASH,
      payload: JSON.stringify({ result: 'PASS' }),
      payload_hash: HASH,
      outputs: JSON.stringify({}),
      field_provenance: JSON.stringify({}),
      submitted_by_account_id: 'account-performer-01',
      authz_policy_version_id: 'stub-policy-1',
      decision_revision: 1,
      obligation_revision: 1,
      data_origin: 'SYNTHETIC',
    }),
  },
  {
    // Insert-only: the update and delete probes are refused by grants.
    table: 'public.approval_records',
    parents: tenantRow,
    row: () => ({
      id: ids.next('apr'),
      run_id: ids.next('run'),
      step_id: ids.next('stp'),
      node_id: 'approveBatch',
      attempt: 1,
      outcome: 'APPROVE',
      actor_account_id: 'account-approver-01',
      authz: JSON.stringify({}),
      sod: JSON.stringify({}),
      approval_policy_hash: HASH,
      decision_id: ids.next('dec'),
      decision_revision: 1,
      obligation_revision: 1,
      execution_revision: 1,
      step_revision: 1,
      checkpoint_id: ids.next('chk'),
      clearance_id: 'clr-1',
      holds_checked_at: new Date(),
      aggregate_after: JSON.stringify({}),
      decided_at: new Date(),
      correlation_id: ids.next('cor'),
      data_origin: 'SYNTHETIC',
    }),
  },
  {
    table: 'public.qualification_scopes',
    parents: tenantRow,
    row: (n) => ({ id: ids.next('qsc'), ...scopeColumns(n + 1) }),
  },
  {
    // Distinct scope identities: one current record per identity (exclusion and partial unique).
    table: 'public.qualification_records',
    parents: scopeParents,
    row: (n, tenant) => ({ id: ids.next('qlr'), ...qualificationRecordColumns(tenant, n + 1) }),
  },
  {
    table: 'public.qualification_restrictions',
    parents: qualificationRecordParents,
    row: (n, tenant) => ({
      id: ids.next('qrs'),
      record_id: qualificationRecordIdOf(tenant),
      ordinal: n,
      kind: 'PERMITTED_USE',
      parameters: JSON.stringify({ kind: 'PERMITTED_USE', use: 'PILOT_SUPPLY_ONLY' }),
      policy_rule_ref: 'restrictionPolicy.permittedUse',
      owner: JSON.stringify({ type: 'USER', accountId: '557058:decider' }),
      valid_until: '2027-12-10T12:00:00.000Z',
      data_origin: 'SYNTHETIC',
    }),
  },
  {
    table: 'public.context_objects',
    parents: tenantRow,
    row: (n, tenant) => ({ ...contextObjectRow(tenant, 'C', n), id: ids.next('cob') }),
  },
  {
    table: 'public.context_edges',
    parents: (tenant) => [
      ...tenantRow(tenant),
      objectParent(tenant, 'A', 1),
      objectParent(tenant, 'B', 2),
    ],
    row: (n, tenant) => ({
      id: ids.next('ced'),
      from_object_id: objectIdOf(tenant, 'A'),
      to_object_id: objectIdOf(tenant, 'B'),
      relationship: 'RELATED_TO',
      native_type: `relates-${String(n)}`,
      native_source: 'JIRA_ISSUE_LINK',
      relmap_version: 'relmap@1.0.0',
      verification_status: 'VERIFIED_BY_AUTHORITATIVE_SOURCE',
      discovered_via: 'DIRECT_SOURCE_API',
      first_seen_at: T0,
      last_seen_at: T0,
    }),
  },
  {
    table: 'public.context_snapshots',
    parents: (tenant) => [...tenantRow(tenant), contractRow(tenant)],
    row: (_n, tenant) => ({ id: ids.next('css'), ...snapshotValues(tenant) }),
  },
  {
    table: 'public.context_snapshot_sources',
    parents: (tenant) => [...tenantRow(tenant), contractRow(tenant), contextSnapshotRow(tenant)],
    row: (n, tenant) => ({
      snapshot_id: contextSnapshotIdOf(tenant),
      source_key: `register${String(n)}`,
      role: 'REQUIRED',
      adapter_ref: 'adapter:jira-scoped-quality@1.0.0',
      adapter_kind: 'AUTHORITATIVE',
      coverage: 'UNKNOWN',
      declared_scope: '{}',
      access_context: 'INVOKING_USER',
      principal_ref: '557058:user',
      checked_at: T0,
      duration_ms: 1,
      outcome: 'NOT_QUERIED',
      live: true,
    }),
  },
  {
    table: 'public.context_facts',
    parents: (tenant) => [...tenantRow(tenant), contractRow(tenant), contextSnapshotRow(tenant)],
    row: (n, tenant) => ({
      id: ids.next('cfa'),
      snapshot_id: contextSnapshotIdOf(tenant),
      fact_name: 'qualityContext',
      schema_ref: 'schema:scoped-quality-context@1.0.0',
      field_name: `field${String(n)}`,
      required: true,
      value_state: 'NULL_UNKNOWN',
      provenance_class: 'AUTHORITATIVE_SOURCE',
      verification_status: 'NOT_VERIFIABLE',
      created_at: T0,
    }),
  },
  {
    table: 'public.context_refresh_jobs',
    parents: (tenant) => [...tenantRow(tenant), contractRow(tenant)],
    row: (_n, tenant) => {
      const runId = ids.next('run');
      return {
        id: ids.next('crj'),
        job_key: `ctx-refresh:${tenant}:${runId}:${contractIdOf(tenant)}`,
        run_id: runId,
        contract_id: contractIdOf(tenant),
        scope_ref: '{}',
        scope_hash: SHA,
        trigger: 'MANUAL',
        principal_mode: 'NONE',
        requested_by: '557058:user',
      };
    },
  },
  {
    // Insert-only; the key must carry the row's tenant.
    table: 'public.source_blobs',
    parents: tenantRow,
    row: (n, tenant) => ({
      object_key: `t/${tenant}/sources/blob-${String(n)}.raw.json.gz`,
      content_type: 'application/gzip',
      size_bytes: 3,
      bytes: Buffer.from([1, 2, 3]),
    }),
  },
  {
    table: 'public.graph_query_registry',
    parents: tenantRow,
    row: (n) => ({
      query_key: `probe-${String(n)}`,
      query_version: '1.0.0',
      query_ref: `graph-query:probe-${String(n)}@1.0.0`,
      query_kind: 'CURATED',
      upstream_query_id: 'recorded',
      description_key: 'pos.context.graph.probe',
      object_scopes: [],
      manifest_scopes: [],
      variables_schema: '{}',
      output_mapping: '{}',
      max_results: 10,
      call_paths: ['BACKEND_AS_USER'],
    }),
  },
  {
    table: 'public.context_register_attestations',
    parents: tenantRow,
    row: (n) => ({
      register_key: `register${String(n)}`,
      project_ids: ['10234'],
      attested_by: '557058:admin',
      attested_at: new Date('2026-12-18T10:00:00.000Z'),
      verified_via_api: true,
    }),
  },
  {
    table: 'public.extraction_runs',
    parents: tenantRow,
    row: () => ({
      id: ids.next('exr'),
      source_id: ids.next('src'),
      snapshot_id: ids.next('snp'),
      procedure_id: ids.next('prc'),
      requested_mode: 'AI',
      mode: 'AI',
      kind: 'FULL',
      status: 'QUEUED',
      stage: 'QUEUED',
      requested_by: 'user:557058:admin',
      correlation_id: ids.next('cor'),
    }),
  },
  {
    table: 'public.extraction_ai_usage',
    parents: tenantRow,
    row: (n) => ({
      usage_date: new Date(Date.UTC(2026, 11, 1 + n)).toISOString().slice(0, 10),
      calls: n,
    }),
  },
  {
    // The live tenant's pointer names its sample tenant, seeded beside it.
    table: 'public.sample_workspaces',
    parents: sampleParents,
    row: (_n, tenant) => ({
      sample_tenant_id: sampleTenantOf(tenant),
      status: 'LOADING',
      loaded_by: '557058:admin',
    }),
  },
  {
    table: 'public.sample_workspace_state',
    parents: tenantRow,
    row: () => ({ sop_page_version: 1 }),
  },
  {
    table: 'public.kernel_test_rls_ref',
    row: (n) => ({ id: `ref_${String(n)}`, label: `row ${String(n)}` }),
    roles: ['pos_app', 'pos_analytics_ro'],
  },
  {
    // Insert-only (class I): update and delete probes are refused by grants.
    table: 'public.evidence_contracts',
    parents: tenantRow,
    row: (n, tenant) => {
      return withoutTenant(contractColumns(tenant, ids.next('evc'), n + 1));
    },
  },
  {
    table: 'public.evidence_records',
    parents: contractParents,
    row: (n, tenant) => {
      const columns = withoutTenant(evidenceColumns(tenant, ids.next('evd')));
      return { ...columns, lineage_id: columns.id, obligation_key: `key-${String(n)}` };
    },
  },
  {
    table: 'public.evidence_assessments',
    parents: evidenceParents,
    row: (_n, tenant) => ({
      id: ids.next('eva'),
      evidence_id: evidenceIdOf(tenant),
      contract_id: evcIdOf(tenant),
      run_id: runIdOf(tenant),
      obligation_id: 'obl_01JF0000000000000000000001',
      decision_id: 'dec_01JF0000000000000000000001',
      decision_revision: 1,
      obligation_revision: 1,
      scope_hash: HASH,
      assessment_kind: 'AUTOMATED_INTAKE',
      schema_result: 'PASS',
      applicability_result: 'NOT_EVALUATED',
      freshness_result: 'NOT_APPLICABLE',
      integrity_result: 'NOT_APPLICABLE',
      verification_method: 'SUBMITTED_UNVERIFIED',
      acceptance: 'PENDING',
      verifier: JSON.stringify({ kind: 'SYSTEM', verifierKey: 'intake', verifierVersion: '1' }),
      assessed_at: '2026-12-10T12:00:00.000Z',
      correlation_id: ids.next('cor'),
    }),
  },
];

let tdb: TestDatabase;

beforeAll(async () => {
  tdb = await createTestDatabase({ setupSql: [REFERENCE_SQL] });
});

afterAll(async () => {
  await tdb.stop();
});

describe('tenant tables', () => {
  it('every tenant table in the migrated schema has a harness entry', async () => {
    const tables = await tdb.postgres.sql<{ name: string }>(
      `SELECT n.nspname || '.' || c.relname AS name
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
        WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
          AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'graphile_worker')
        ORDER BY 1`,
    );
    expect(tables.map((t) => t.name)).toEqual(TENANT_TABLES.map((t) => t.table).sort());
  });

  it.each(TENANT_TABLES.map((spec) => [spec.table, spec] as const))(
    '%s is isolated across tenants and without a tenant',
    async (_table, spec) => {
      await expect(crossTenantHarness(tdb.postgres, spec)).resolves.toBeUndefined();
    },
  );
});

describe('the harness', () => {
  it('reports every probe for a leaky table', async () => {
    const scratch = await createTestDatabase({ setupSql: [REFERENCE_SQL] });
    try {
      await scratch.postgres.sql(
        `CREATE TABLE public.leaky (id text PRIMARY KEY, tenant_id text NOT NULL, label text);
         GRANT SELECT, INSERT, UPDATE, DELETE ON public.leaky TO pos_app;`,
        [],
        'pos_migrator',
      );
      const spec = { table: 'public.leaky', row: (n: number) => ({ id: `l_${String(n)}` }) };
      const failed = (await checkCrossTenantIsolation(scratch.postgres, spec))
        .filter((check) => !check.ok)
        .map((check) => check.name);
      expect(failed).toEqual([
        'rls_forced',
        'read_other_tenant',
        'read_without_tenant',
        'insert_other_tenant',
        'insert_without_tenant',
        'update_other_tenant',
        'move_row_to_other_tenant',
        'delete_other_tenant',
      ]);
      await expect(crossTenantHarness(scratch.postgres, spec)).rejects.toBeInstanceOf(
        CrossTenantIsolationError,
      );
    } finally {
      await scratch.stop();
    }
  });

  it('flags RLS that is enabled but not forced', async () => {
    await tdb.postgres.sql(
      `CREATE TABLE public.unforced (id text PRIMARY KEY, tenant_id text NOT NULL);
       SELECT kernel.apply_tenant_rls('public.unforced');
       SELECT kernel.apply_mutable('public.unforced');
       ALTER TABLE public.unforced NO FORCE ROW LEVEL SECURITY;`,
      [],
      'pos_migrator',
    );
    try {
      const checks = await checkCrossTenantIsolation(tdb.postgres, {
        table: 'public.unforced',
        row: (n) => ({ id: `u_${String(n)}` }),
      });
      expect(checks.filter((c) => !c.ok).map((c) => c.name)).toEqual(['rls_forced']);
    } finally {
      await tdb.reset();
    }
  });
});

describe('createTestDatabase', () => {
  it('applies the migrations and Graphile Worker, and reset restores the template', async () => {
    const applied = await tdb.postgres.sql<{ name: string }>(
      'SELECT name FROM kernel.schema_migrations ORDER BY version',
    );
    expect(applied.map((r) => r.name)).toContain('0001_kernel_bootstrap');
    const graphile = await tdb.postgres.sql<{ owner: string }>(
      "SELECT nspowner::regrole::text AS owner FROM pg_namespace WHERE nspname = 'graphile_worker'",
    );
    expect(graphile).toEqual([{ owner: 'pos_kernel' }]);

    await tdb.postgres.sql(
      `INSERT INTO public.kernel_test_rls_ref (id, tenant_id, label)
       VALUES ('scratch', 'tnt_01JF0000000000000000000000', 'gone after reset')`,
    );
    await tdb.reset();
    expect(await tdb.postgres.sql('SELECT id FROM public.kernel_test_rls_ref')).toEqual([]);
    expect(
      await tdb.postgres.sql('SELECT 1 FROM pg_class WHERE relname = $1', ['unforced']),
    ).toEqual([]);
  });
});
