import { DEFAULT_ROLE_TEMPLATES, ROLE_TEMPLATE_KEYS } from '@procedureos/contracts';
import type { PermissionGrant, RoleTemplateKey, SodMode, SodRuleKey } from '@procedureos/contracts';

/** Display names of the template roles; clients localize by key (S03-DR-032). */
export const TEMPLATE_ROLE_NAMES: Readonly<Record<RoleTemplateKey, string>> = Object.freeze({
  ORG_ADMIN: 'Organization admin',
  INTEGRATION_ADMIN: 'Integration admin',
  PROCEDURE_OWNER: 'Procedure owner',
  PROCEDURE_AUTHOR: 'Procedure author',
  PROCEDURE_REVIEWER: 'Procedure reviewer',
  PUBLISHER_CONTROL_OWNER: 'Publisher and control owner',
  OPERATIONS_MANAGER: 'Operations manager',
  PARTICIPANT: 'Participant',
  APPROVER: 'Approver',
  AUDITOR: 'Auditor',
  PROCESS_ANALYST: 'Process analyst',
});

export type TemplateRoleSeed = {
  readonly key: RoleTemplateKey;
  readonly name: string;
  readonly permissions: readonly PermissionGrant[];
};

/** The 11 template roles a new tenant starts with, in catalog order. */
export const TEMPLATE_ROLE_SEEDS: readonly TemplateRoleSeed[] = Object.freeze(
  ROLE_TEMPLATE_KEYS.map((key) => ({
    key,
    name: TEMPLATE_ROLE_NAMES[key],
    permissions: DEFAULT_ROLE_TEMPLATES[key],
  })),
);

export type SodPolicySeed = {
  readonly ruleKey: SodRuleKey;
  readonly mode: SodMode;
  /** Procedures cannot relax a locked rule. */
  readonly locked: boolean;
  readonly parameters: Readonly<Record<string, unknown>>;
};

/** Tenant-wide SoD defaults seeded at provisioning (S03 design §5.4 table). */
export const DEFAULT_SOD_POLICIES: readonly SodPolicySeed[] = Object.freeze([
  {
    ruleKey: 'REQUESTER_SELF_APPROVAL',
    mode: 'ENFORCE',
    locked: true,
    parameters: { includeInitiator: true },
  },
  { ruleKey: 'PERFORMER_SOLE_APPROVER', mode: 'ENFORCE', locked: true, parameters: {} },
  {
    ruleKey: 'AUTHOR_SELF_PUBLISH',
    mode: 'ENFORCE',
    locked: false,
    parameters: { minIndependentApprovals: 1 },
  },
  { ruleKey: 'GROUP_PROXY_WITHOUT_GRANT', mode: 'ENFORCE', locked: true, parameters: {} },
  { ruleKey: 'DISTINCT_APPROVERS', mode: 'ENFORCE', locked: false, parameters: {} },
  { ruleKey: 'WAIVER_SELF_DECISION', mode: 'ENFORCE', locked: false, parameters: {} },
  { ruleKey: 'MIGRATION_SELF_APPROVAL', mode: 'ENFORCE', locked: false, parameters: {} },
  { ruleKey: 'CHANGE_DISPOSITION_SELF_REVIEW', mode: 'ENFORCE', locked: false, parameters: {} },
  // Flagged off in R1; enforced from R2.
  { ruleKey: 'ADMIN_SELF_GRANT_CONTROLLED', mode: 'DISABLED', locked: false, parameters: {} },
  // R2 rule; seeded now so later releases need no backfill.
  { ruleKey: 'DESTRUCTIVE_ACTION_SELF_CONFIRM', mode: 'ENFORCE', locked: true, parameters: {} },
]);
