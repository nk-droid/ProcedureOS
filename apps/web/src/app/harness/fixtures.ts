import type { Entry } from '../surface.js';

/** Marks a fixture context, so the shell uses the harness transport (development builds only). */
export const HARNESS_MARKER = '__posHarness';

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
    extension: {
      type: MODULE_BY_ENTRY[entry],
      ...(entry === 'issue-panel' ? { issue: { id: '10101', key: 'QR-101' } } : {}),
    },
    locale: 'en-US',
    timezone: 'UTC',
    environmentType: 'DEVELOPMENT',
    moduleKey: `harness-${entry}`,
    [HARNESS_MARKER]: true,
  };
}
