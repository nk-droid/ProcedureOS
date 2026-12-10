import type { Surface } from '@procedureos/contracts';

/**
 * Module type → surface mapping. [VERIFY: SPK-01 Q01/Q02] module type strings as they appear in
 * real FITs. Unknown types return 'UNKNOWN' rather than guessing (S02 finalizes derivation).
 */
const MODULE_SURFACES: Readonly<Record<string, Surface>> = {
  'jira:globalPage': 'UI_GLOBAL_PAGE',
  'jira:projectPage': 'UI_PROJECT_PAGE',
  'jira:issuePanel': 'UI_ISSUE_PANEL',
  'confluence:macro': 'UI_MACRO',
  macro: 'UI_MACRO',
  'jira:adminPage': 'UI_ADMIN',
  'confluence:globalSettings': 'UI_ADMIN',
  'rovo:action': 'ROVO_ACTION',
  action: 'ROVO_ACTION',
  trigger: 'PRODUCT_TRIGGER',
  scheduledTrigger: 'SCHEDULED',
};

export function surfaceFromModuleType(moduleType: string | null): Surface | 'UNKNOWN' {
  if (moduleType === null) return 'UNKNOWN';
  return MODULE_SURFACES[moduleType] ?? 'UNKNOWN';
}
