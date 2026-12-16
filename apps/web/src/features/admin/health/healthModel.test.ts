import { AdminHealthOverview, OVERVIEW_MESSAGE_KEYS } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { isMessageId } from '../../../app/i18n/messages.js';
import { OVERVIEW_MESSAGES, failedSections, scopeGrantLabel } from './healthModel.js';

const NOW = '2026-12-11T12:00:00.000Z';
const UNAVAILABLE = {
  status: 'UNAVAILABLE',
  messageKey: OVERVIEW_MESSAGE_KEYS.providerUnavailable,
};
const FAILED = { status: 'UNAVAILABLE', messageKey: OVERVIEW_MESSAGE_KEYS.providerFailed };

const overview = AdminHealthOverview.parse({
  asOf: NOW,
  installation: {
    status: 'DEGRADED',
    asOf: NOW,
    messageKey: OVERVIEW_MESSAGE_KEYS.providerStale,
    environment: 'production',
    products: [],
    policyVersionNo: 1,
  },
  scopes: FAILED,
  integrations: UNAVAILABLE,
  failedIntegrationJobs: UNAVAILABLE,
  eventProcessingFailures: { status: 'OK', asOf: NOW, last24hCount: 0, latest: [] },
  backgroundJobs: FAILED,
  permissionGaps: UNAVAILABLE,
});

describe('health overview model (ADM-007)', () => {
  it('has catalog text for every reason the server may give', () => {
    for (const key of Object.values(OVERVIEW_MESSAGE_KEYS)) {
      expect(isMessageId(OVERVIEW_MESSAGES[key])).toBe(true);
    }
  });

  it('counts only failed providers as missing, in console order', () => {
    // Stale data and sections nothing serves in this release are not failures.
    expect(failedSections(overview)).toStrictEqual(['scopes', 'backgroundJobs']);
  });

  it('never reads an unknown scope grant as granted', () => {
    expect(scopeGrantLabel(true)).toBe('pos.admin.health.scopes.granted');
    expect(scopeGrantLabel(false)).toBe('pos.admin.health.scopes.notGranted');
    expect(scopeGrantLabel('UNKNOWN')).toBe('pos.admin.health.scopes.unknown');
  });
});
