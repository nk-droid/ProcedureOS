import type { Entry } from '../surface.js';

/**
 * Local harness (`pnpm --filter @procedureos/web dev`, outside a Forge iframe): a fixture view
 * context per entry (T17-001 edge case). Loaded only in development builds.
 */
const MODULE_BY_ENTRY: Readonly<Record<Entry, string>> = {
  workspace: 'jira:globalPage',
  'issue-panel': 'jira:issuePanel',
  macro: 'macro',
  admin: 'jira:adminPage',
};

export function harnessContext(entry: Entry): unknown {
  return {
    extension: { type: MODULE_BY_ENTRY[entry] },
    locale: 'en-US',
    timezone: 'UTC',
    environmentType: 'DEVELOPMENT',
    moduleKey: `harness-${entry}`,
  };
}
