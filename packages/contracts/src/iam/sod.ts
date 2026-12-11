/** Separation-of-duties rules (S03 design §5.4), in evaluation order: the first violation wins. */
export const SOD_RULE_KEYS = [
  'REQUESTER_SELF_APPROVAL',
  'PERFORMER_SOLE_APPROVER',
  'AUTHOR_SELF_PUBLISH',
  'GROUP_PROXY_WITHOUT_GRANT',
  'DISTINCT_APPROVERS',
  'WAIVER_SELF_DECISION',
  'MIGRATION_SELF_APPROVAL',
  'CHANGE_DISPOSITION_SELF_REVIEW',
  'ADMIN_SELF_GRANT_CONTROLLED',
  /** R2. */
  'DESTRUCTIVE_ACTION_SELF_CONFIRM',
] as const;
export type SodRuleKey = (typeof SOD_RULE_KEYS)[number];

export const SOD_MODES = ['ENFORCE', 'DISABLED'] as const;
export type SodMode = (typeof SOD_MODES)[number];

export type SodResult = 'PASS' | 'VIOLATION' | 'NOT_APPLICABLE';
