import type { ResourceKind } from './resource.js';
import type { SodRuleKey } from './sod.js';

/**
 * Permission catalog (S00 §13, S03-DR-030–035; semantics normative in S03 design §4.4). This is
 * the single source: `PermissionKey`, the controlled and delegable sets and the default role
 * templates are all derived from it. New keys go through PRG-CC.
 */

export const GRANT_CONSTRAINTS = ['ANY', 'OWNED', 'PARTICIPATING', 'ASSIGNED', 'SELF'] as const;
export type GrantConstraint = (typeof GRANT_CONSTRAINTS)[number];

/** The 11 default role templates (S00 §13, ADM-005). */
export const ROLE_TEMPLATE_KEYS = [
  'ORG_ADMIN',
  'INTEGRATION_ADMIN',
  'PROCEDURE_OWNER',
  'PROCEDURE_AUTHOR',
  'PROCEDURE_REVIEWER',
  'PUBLISHER_CONTROL_OWNER',
  'OPERATIONS_MANAGER',
  'PARTICIPANT',
  'APPROVER',
  'AUDITOR',
  'PROCESS_ANALYST',
] as const;
export type RoleTemplateKey = (typeof ROLE_TEMPLATE_KEYS)[number];

export type PermissionMeta = {
  readonly key: string;
  readonly meaning: string;
  readonly resourceKinds: readonly ResourceKind[];
  /** Constraints a grant of this key may carry (S03-DR-031). */
  readonly constraints: readonly GrantConstraint[];
  /** SoD rules evaluated for this permission (S03 design §5.4). */
  readonly sodRules: readonly SodRuleKey[];
  /** A controlled business decision: `USER` only, never an agent (S03-DR-034). */
  readonly controlled: boolean;
  /** Default template grants with their constraint. */
  readonly templates: Readonly<Partial<Record<RoleTemplateKey, GrantConstraint>>>;
};

const ALL_TEMPLATES = Object.fromEntries(ROLE_TEMPLATE_KEYS.map((k) => [k, 'ANY'])) as Readonly<
  Record<RoleTemplateKey, 'ANY'>
>;

export const PERMISSION_CATALOG = [
  {
    key: 'tenant.admin',
    meaning: 'Administer the tenant; implies the five administrative-area permissions',
    resourceKinds: ['TENANT'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { ORG_ADMIN: 'ANY' },
  },
  {
    key: 'tenant.settings.manage',
    meaning: 'Edit tenant settings, calendar and environment overrides',
    resourceKinds: ['TENANT'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { ORG_ADMIN: 'ANY' },
  },
  {
    key: 'roles.manage',
    meaning: 'Manage roles, assignments, role mappings, SoD configuration and delegations',
    resourceKinds: ['TENANT', 'ROLE', 'ROLE_MAPPING', 'DELEGATION'],
    constraints: ['ANY'],
    sodRules: ['ADMIN_SELF_GRANT_CONTROLLED'],
    controlled: false,
    templates: { ORG_ADMIN: 'ANY' },
  },
  {
    key: 'integrations.manage',
    meaning: 'Manage connections, adapter configuration, health and dead-letter retries',
    resourceKinds: ['TENANT', 'INTEGRATION'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { ORG_ADMIN: 'ANY', INTEGRATION_ADMIN: 'ANY' },
  },
  {
    key: 'retention.manage',
    meaning: 'Manage retention policies and purge runs',
    resourceKinds: ['TENANT'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { ORG_ADMIN: 'ANY' },
  },
  {
    key: 'demo.manage',
    meaning: 'Enable demo data, allow namespaces, seed and reset',
    resourceKinds: ['TENANT'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { ORG_ADMIN: 'ANY' },
  },
  {
    key: 'procedure.read',
    meaning: 'View the procedure library, versions and published content',
    resourceKinds: ['PROCEDURE', 'PROCEDURE_VERSION', 'PROCEDURE_DRAFT'],
    constraints: ['ANY', 'OWNED'],
    sodRules: [],
    controlled: false,
    templates: ALL_TEMPLATES,
  },
  {
    key: 'procedure.create',
    meaning: 'Create a procedure shell',
    resourceKinds: ['TENANT'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { PROCEDURE_OWNER: 'ANY', PROCEDURE_AUTHOR: 'ANY' },
  },
  {
    key: 'procedure.author',
    meaning: 'Edit, compile, validate and save drafts',
    resourceKinds: ['PROCEDURE', 'PROCEDURE_DRAFT'],
    constraints: ['ANY', 'OWNED'],
    sodRules: [],
    controlled: false,
    templates: { PROCEDURE_OWNER: 'OWNED', PROCEDURE_AUTHOR: 'ANY' },
  },
  {
    key: 'procedure.review',
    meaning: 'Record a review outcome on a submitted version',
    resourceKinds: ['PROCEDURE_VERSION'],
    constraints: ['ANY'],
    sodRules: ['AUTHOR_SELF_PUBLISH'],
    controlled: true,
    templates: { PROCEDURE_REVIEWER: 'ANY', PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    key: 'procedure.publish',
    meaning: 'Publish an approved version',
    resourceKinds: ['PROCEDURE_VERSION'],
    constraints: ['ANY'],
    sodRules: ['AUTHOR_SELF_PUBLISH'],
    controlled: true,
    templates: { PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    // Suspend and retire are controlled through their command registrations (S03-DR-034).
    key: 'procedure.own',
    meaning: 'Submit for review, suspend, retire and classify drift for owned procedures',
    resourceKinds: ['PROCEDURE', 'PROCEDURE_VERSION'],
    constraints: ['OWNED', 'ANY'],
    sodRules: [],
    controlled: false,
    templates: { PROCEDURE_OWNER: 'OWNED', PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    key: 'source.import',
    meaning: 'Import Confluence source content',
    resourceKinds: ['TENANT', 'SOURCE'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { PROCEDURE_OWNER: 'ANY', PROCEDURE_AUTHOR: 'ANY' },
  },
  {
    key: 'source.refresh',
    meaning: 'Refresh a source or check it for drift',
    resourceKinds: ['SOURCE'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { PROCEDURE_OWNER: 'ANY', PROCEDURE_AUTHOR: 'ANY', INTEGRATION_ADMIN: 'ANY' },
  },
  {
    key: 'source.clause.review',
    meaning: 'Record coverage-ledger decisions',
    resourceKinds: ['SOURCE', 'PROCEDURE_DRAFT'],
    constraints: ['ANY', 'OWNED'],
    sodRules: [],
    controlled: false,
    templates: { PROCEDURE_OWNER: 'ANY', PROCEDURE_AUTHOR: 'ANY' },
  },
  {
    key: 'test.run',
    meaning: 'Run sandbox tests',
    resourceKinds: ['PROCEDURE_DRAFT', 'PROCEDURE_VERSION'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { PROCEDURE_OWNER: 'ANY', PROCEDURE_AUTHOR: 'ANY', PROCEDURE_REVIEWER: 'ANY' },
  },
  {
    key: 'sandbox.compare',
    meaning: 'Run a counterfactual comparison',
    resourceKinds: ['PROCEDURE_VERSION'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: {
      PROCEDURE_OWNER: 'ANY',
      PROCEDURE_AUTHOR: 'ANY',
      PROCEDURE_REVIEWER: 'ANY',
      PROCESS_ANALYST: 'ANY',
    },
  },
  {
    key: 'decision.replay',
    meaning: 'Replay historical decisions (never current authorization)',
    resourceKinds: ['EXECUTION'],
    constraints: ['ANY', 'OWNED', 'PARTICIPATING'],
    sodRules: [],
    controlled: false,
    templates: {
      PROCEDURE_OWNER: 'OWNED',
      PROCEDURE_REVIEWER: 'ANY',
      AUDITOR: 'ANY',
      PROCESS_ANALYST: 'ANY',
    },
  },
  {
    key: 'execution.start',
    meaning: 'Start a version-pinned execution',
    resourceKinds: ['PROCEDURE_VERSION'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { PROCEDURE_OWNER: 'ANY', OPERATIONS_MANAGER: 'ANY', PARTICIPANT: 'ANY' },
  },
  {
    key: 'execution.read',
    meaning: 'View executions, steps, approvals and evidence metadata',
    resourceKinds: ['EXECUTION', 'STEP', 'APPROVAL', 'EVIDENCE', 'DEVIATION', 'WAIVER'],
    constraints: ['ANY', 'OWNED', 'PARTICIPATING'],
    sodRules: [],
    controlled: false,
    templates: {
      PROCEDURE_OWNER: 'OWNED',
      PUBLISHER_CONTROL_OWNER: 'ANY',
      OPERATIONS_MANAGER: 'ANY',
      PARTICIPANT: 'PARTICIPATING',
      APPROVER: 'PARTICIPATING',
      AUDITOR: 'ANY',
      PROCESS_ANALYST: 'ANY',
    },
  },
  {
    key: 'execution.manage',
    meaning: 'Assign, reassign, pause, resume and cancel executions',
    resourceKinds: ['EXECUTION', 'STEP'],
    constraints: ['ANY', 'OWNED'],
    sodRules: [],
    controlled: false,
    templates: { OPERATIONS_MANAGER: 'ANY', PROCEDURE_OWNER: 'OWNED' },
  },
  {
    key: 'execution.terminate',
    meaning: 'Terminate an execution',
    resourceKinds: ['EXECUTION'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: true,
    templates: { OPERATIONS_MANAGER: 'ANY' },
  },
  {
    key: 'approval.decide',
    meaning: 'Decide an approval node',
    resourceKinds: ['APPROVAL'],
    constraints: ['ANY'],
    sodRules: [
      'REQUESTER_SELF_APPROVAL',
      'PERFORMER_SOLE_APPROVER',
      'GROUP_PROXY_WITHOUT_GRANT',
      'DISTINCT_APPROVERS',
    ],
    controlled: true,
    templates: { APPROVER: 'ANY', PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    // The design table allows ASSIGNED and PARTICIPATING but grants OPERATIONS_MANAGER unconstrained;
    // ANY is accepted so the template matches the table.
    key: 'evidence.submit',
    meaning: 'Submit evidence or step input',
    resourceKinds: ['STEP', 'EVIDENCE'],
    constraints: ['ASSIGNED', 'PARTICIPATING', 'ANY'],
    sodRules: [],
    controlled: false,
    templates: { PARTICIPANT: 'ASSIGNED', APPROVER: 'ASSIGNED', OPERATIONS_MANAGER: 'ANY' },
  },
  {
    key: 'evidence.assess',
    meaning: 'Record an evidence assessment',
    resourceKinds: ['EVIDENCE'],
    constraints: ['ANY'],
    sodRules: ['PERFORMER_SOLE_APPROVER'],
    controlled: true,
    templates: { APPROVER: 'ANY' },
  },
  {
    key: 'evidence.replace',
    meaning: 'Supersede evidence before acceptance',
    resourceKinds: ['EVIDENCE'],
    constraints: ['SELF', 'ANY'],
    sodRules: [],
    controlled: false,
    templates: { PARTICIPANT: 'SELF', OPERATIONS_MANAGER: 'ANY' },
  },
  {
    key: 'evidence.delete',
    meaning: 'Withdraw unassessed evidence (history retained)',
    resourceKinds: ['EVIDENCE'],
    constraints: ['SELF', 'ANY'],
    sodRules: [],
    controlled: false,
    templates: { PARTICIPANT: 'SELF', OPERATIONS_MANAGER: 'ANY' },
  },
  {
    key: 'deviation.raise',
    meaning: 'Raise a deviation',
    resourceKinds: ['EXECUTION', 'STEP'],
    constraints: ['PARTICIPATING', 'ANY'],
    sodRules: [],
    controlled: false,
    templates: {
      PARTICIPANT: 'PARTICIPATING',
      APPROVER: 'PARTICIPATING',
      OPERATIONS_MANAGER: 'ANY',
      PROCEDURE_OWNER: 'ANY',
    },
  },
  {
    key: 'deviation.classify',
    meaning: 'Classify a deviation',
    resourceKinds: ['DEVIATION'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: true,
    templates: { PUBLISHER_CONTROL_OWNER: 'ANY', OPERATIONS_MANAGER: 'ANY' },
  },
  {
    key: 'waiver.request',
    meaning: 'Request a waiver',
    resourceKinds: ['DEVIATION'],
    constraints: ['PARTICIPATING', 'ANY'],
    sodRules: [],
    controlled: false,
    templates: { PARTICIPANT: 'PARTICIPATING', OPERATIONS_MANAGER: 'ANY' },
  },
  {
    key: 'waiver.decide',
    meaning: 'Approve or reject a waiver',
    resourceKinds: ['WAIVER'],
    constraints: ['ANY'],
    sodRules: ['WAIVER_SELF_DECISION', 'REQUESTER_SELF_APPROVAL'],
    controlled: true,
    templates: { PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    key: 'qualification.read',
    meaning: 'View qualification scopes, records, dispositions and restrictions',
    resourceKinds: ['QUALIFICATION_SCOPE', 'QUALIFICATION_RECORD'],
    constraints: ['ANY', 'PARTICIPATING'],
    sodRules: [],
    controlled: false,
    templates: {
      PROCEDURE_OWNER: 'ANY',
      PUBLISHER_CONTROL_OWNER: 'ANY',
      OPERATIONS_MANAGER: 'ANY',
      PARTICIPANT: 'PARTICIPATING',
      APPROVER: 'PARTICIPATING',
      AUDITOR: 'ANY',
      PROCESS_ANALYST: 'ANY',
    },
  },
  {
    key: 'qualification.decide',
    meaning: 'Record a scoped qualification decision',
    resourceKinds: ['QUALIFICATION_RECORD', 'EXECUTION'],
    constraints: ['ANY'],
    sodRules: ['REQUESTER_SELF_APPROVAL', 'PERFORMER_SOLE_APPROVER', 'GROUP_PROXY_WITHOUT_GRANT'],
    controlled: true,
    templates: { APPROVER: 'ANY', PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    key: 'qualification.apply',
    meaning: 'Apply a recorded decision to the external authority',
    resourceKinds: ['QUALIFICATION_RECORD'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: true,
    templates: { PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    key: 'qualification.reconcile',
    meaning: 'Trigger or record reconciliation of an application',
    resourceKinds: ['QUALIFICATION_RECORD'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { INTEGRATION_ADMIN: 'ANY', OPERATIONS_MANAGER: 'ANY' },
  },
  {
    key: 'scope.resolve.override',
    meaning: 'Resolve an ambiguous scope identity',
    resourceKinds: ['QUALIFICATION_SCOPE'],
    constraints: ['ANY'],
    sodRules: ['REQUESTER_SELF_APPROVAL'],
    controlled: true,
    templates: { PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    key: 'change.classify',
    meaning: 'Classify a source change (materiality, effectivity)',
    resourceKinds: ['CHANGE_REVIEW'],
    constraints: ['ANY', 'OWNED'],
    sodRules: [],
    controlled: true,
    templates: { PROCEDURE_OWNER: 'OWNED', PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    key: 'change.assess',
    meaning: 'Compute or record change impact',
    resourceKinds: ['CHANGE_REVIEW', 'CHANGE_IMPACT'],
    constraints: ['ANY', 'OWNED'],
    sodRules: [],
    controlled: false,
    templates: { PROCEDURE_OWNER: 'OWNED', PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    key: 'change.dispose',
    meaning: 'Record a change disposition',
    resourceKinds: ['CHANGE_IMPACT'],
    constraints: ['ANY'],
    sodRules: ['CHANGE_DISPOSITION_SELF_REVIEW'],
    controlled: true,
    templates: { PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    key: 'hold.place',
    meaning: 'Place an operational hold',
    resourceKinds: ['HOLD', 'EXECUTION', 'QUALIFICATION_RECORD'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: true,
    templates: { PUBLISHER_CONTROL_OWNER: 'ANY', OPERATIONS_MANAGER: 'ANY' },
  },
  {
    key: 'hold.release',
    meaning: 'Release a hold through a permitted path',
    resourceKinds: ['HOLD'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: true,
    templates: { PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    key: 'migration.plan',
    meaning: 'Create a migration plan',
    resourceKinds: ['EXECUTION'],
    constraints: ['ANY', 'OWNED'],
    sodRules: [],
    controlled: false,
    templates: { PROCEDURE_OWNER: 'OWNED', PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    key: 'migration.approve',
    meaning: 'Approve a migration plan',
    resourceKinds: ['MIGRATION_PLAN'],
    constraints: ['ANY'],
    sodRules: ['MIGRATION_SELF_APPROVAL'],
    controlled: true,
    templates: { PUBLISHER_CONTROL_OWNER: 'ANY' },
  },
  {
    // The design lists "TENANT, EXECUTION, PROCEDURE, …"; S12 extends the kinds through PRG-CC.
    key: 'audit.read',
    meaning: 'View audit timelines and history (records re-checked per viewer)',
    resourceKinds: ['TENANT', 'EXECUTION', 'PROCEDURE'],
    constraints: ['ANY', 'OWNED'],
    sodRules: [],
    controlled: false,
    templates: { AUDITOR: 'ANY', PUBLISHER_CONTROL_OWNER: 'ANY', PROCEDURE_OWNER: 'OWNED' },
  },
  {
    key: 'dossier.export',
    meaning: 'Export a dossier (records re-checked per viewer)',
    resourceKinds: ['EXECUTION', 'QUALIFICATION_RECORD'],
    constraints: ['ANY', 'OWNED'],
    sodRules: [],
    controlled: false,
    templates: { AUDITOR: 'ANY', PUBLISHER_CONTROL_OWNER: 'ANY', OPERATIONS_MANAGER: 'ANY' },
  },
  {
    key: 'analytics.read',
    meaning: 'View analytics',
    resourceKinds: ['TENANT', 'PROCEDURE', 'ANALYTICS'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: {
      PROCEDURE_OWNER: 'ANY',
      OPERATIONS_MANAGER: 'ANY',
      AUDITOR: 'ANY',
      PROCESS_ANALYST: 'ANY',
    },
  },
  {
    key: 'analytics.propose',
    meaning: 'Create an improvement proposal (never publishes)',
    resourceKinds: ['PROCEDURE'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { PROCESS_ANALYST: 'ANY' },
  },
  {
    key: 'validation.manage',
    meaning: 'Manage validation sessions and authoring-measure exports',
    resourceKinds: ['TENANT'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { PROCESS_ANALYST: 'ANY' },
  },
  {
    key: 'claims.publish',
    meaning: 'Publish a claim publicly',
    resourceKinds: ['CLAIM'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: { PROCESS_ANALYST: 'ANY' },
  },
  {
    key: 'agent.use',
    meaning: 'Use ProcedureOS tools through Rovo or MCP (tool permissions still apply)',
    resourceKinds: ['TENANT'],
    constraints: ['ANY'],
    sodRules: [],
    controlled: false,
    templates: {
      PROCEDURE_OWNER: 'ANY',
      PROCEDURE_AUTHOR: 'ANY',
      PROCEDURE_REVIEWER: 'ANY',
      PUBLISHER_CONTROL_OWNER: 'ANY',
      OPERATIONS_MANAGER: 'ANY',
      PARTICIPANT: 'ANY',
      APPROVER: 'ANY',
      AUDITOR: 'ANY',
      PROCESS_ANALYST: 'ANY',
    },
  },
] as const satisfies readonly PermissionMeta[];

export type PermissionKey = (typeof PERMISSION_CATALOG)[number]['key'];

export const PERMISSION_KEYS: readonly PermissionKey[] = PERMISSION_CATALOG.map((p) => p.key);

const BY_KEY: ReadonlyMap<string, PermissionMeta> = new Map(
  PERMISSION_CATALOG.map((p) => [p.key, p]),
);

export function isPermissionKey(value: string): value is PermissionKey {
  return BY_KEY.has(value);
}

export function permissionMeta(key: PermissionKey): PermissionMeta {
  const meta = BY_KEY.get(key);
  if (meta === undefined) throw new RangeError(`unknown permission ${key}`);
  return meta;
}

/** Controlled business decisions (S03-DR-034). */
export const CONTROLLED_PERMISSIONS: readonly PermissionKey[] = PERMISSION_CATALOG.filter(
  (p) => p.controlled,
).map((p) => p.key);

/** What `tenant.admin` implies (S03-DR-035): administrative areas, nothing controlled. */
export const TENANT_ADMIN_IMPLIES = [
  'tenant.settings.manage',
  'roles.manage',
  'integrations.manage',
  'retention.manage',
  'demo.manage',
] as const satisfies readonly PermissionKey[];

const NOT_DELEGABLE: ReadonlySet<PermissionKey> = new Set([
  'tenant.admin',
  ...TENANT_ADMIN_IMPLIES,
  'claims.publish',
  'agent.use',
]);

/** Permissions a delegation may carry (S03-DR-063). */
export const DELEGABLE_PERMISSIONS: readonly PermissionKey[] = PERMISSION_KEYS.filter(
  (key) => !NOT_DELEGABLE.has(key),
);

/**
 * What a caller needs to learn that a resource exists (S03 design §4.4, IAM-009): without it a
 * denial is answered as `NOT_FOUND`. `null`: any active principal of the tenant.
 */
export const READ_PERMISSION_BY_RESOURCE_KIND: Readonly<
  Record<ResourceKind, PermissionKey | null>
> = Object.freeze({
  TENANT: null,
  PROCEDURE: 'procedure.read',
  PROCEDURE_DRAFT: 'procedure.read',
  PROCEDURE_VERSION: 'procedure.read',
  SOURCE: 'procedure.read',
  CHANGE_REVIEW: 'procedure.read',
  CHANGE_IMPACT: 'procedure.read',
  HOLD: 'procedure.read',
  EXECUTION: 'execution.read',
  STEP: 'execution.read',
  APPROVAL: 'execution.read',
  EVIDENCE: 'execution.read',
  DEVIATION: 'execution.read',
  WAIVER: 'execution.read',
  MIGRATION_PLAN: 'execution.read',
  DOSSIER: 'execution.read',
  AGENT_DRAFT: 'execution.read',
  QUALIFICATION_SCOPE: 'qualification.read',
  QUALIFICATION_RECORD: 'qualification.read',
  ANALYTICS: 'analytics.read',
  CLAIM: 'validation.manage',
  INTEGRATION: 'integrations.manage',
  ROLE: 'roles.manage',
  ROLE_MAPPING: 'roles.manage',
  // Delegators and delegates always see their own delegations (S03 design §4.4).
  DELEGATION: 'roles.manage',
});
