import { OVERVIEW_MESSAGE_KEYS, OVERVIEW_SECTIONS } from '@procedureos/contracts';
import type {
  AdapterHealthStatus,
  AdminHealthOverview,
  OverviewSection,
  OverviewSectionStatus,
  PermissionGapSeverity,
} from '@procedureos/contracts';
import type { MessageId } from '../../../app/i18n/messages.js';

/*
 * What the health overview (ADM-007, S03 `getAdminHealthOverview`) shows besides the data: a title
 * and a status per section, the text for the server's message keys, and which sections failed.
 */

export const SECTION_TITLES: Readonly<Record<OverviewSection, MessageId>> = {
  installation: 'pos.admin.health.section.installation',
  scopes: 'pos.admin.health.section.scopes',
  integrations: 'pos.admin.health.section.integrations',
  failedIntegrationJobs: 'pos.admin.health.section.failedIntegrationJobs',
  eventProcessingFailures: 'pos.admin.health.section.eventProcessingFailures',
  backgroundJobs: 'pos.admin.health.section.backgroundJobs',
  permissionGaps: 'pos.admin.health.section.permissionGaps',
};

export const SECTION_STATUS_LABELS: Readonly<Record<OverviewSectionStatus, MessageId>> = {
  OK: 'pos.admin.health.status.ok',
  DEGRADED: 'pos.admin.health.status.degraded',
  UNAVAILABLE: 'pos.admin.health.status.unavailable',
};

type OverviewMessageKey = (typeof OVERVIEW_MESSAGE_KEYS)[keyof typeof OVERVIEW_MESSAGE_KEYS];

/** The server's reasons for a section without current data; the contract allows only these. */
export const OVERVIEW_MESSAGES: Readonly<Record<OverviewMessageKey, MessageId>> = {
  'pos.admin.providerUnavailable': 'pos.admin.providerUnavailable',
  'pos.admin.providerFailed': 'pos.admin.providerFailed',
  'pos.admin.providerStale': 'pos.admin.providerStale',
};

export const ADAPTER_HEALTH_LABELS: Readonly<Record<AdapterHealthStatus, MessageId>> = {
  HEALTHY: 'pos.admin.health.adapter.healthy',
  DEGRADED: 'pos.admin.health.adapter.degraded',
  FAILING: 'pos.admin.health.adapter.failing',
  UNKNOWN: 'pos.admin.health.adapter.unknown',
  NOT_APPLICABLE: 'pos.admin.health.adapter.notApplicable',
};

export const SEVERITY_LABELS: Readonly<Record<PermissionGapSeverity, MessageId>> = {
  HIGH: 'pos.admin.health.severity.high',
  MEDIUM: 'pos.admin.health.severity.medium',
  LOW: 'pos.admin.health.severity.low',
};

/** A scope grant as the provider reports it; `UNKNOWN` is said, never read as granted. */
export function scopeGrantLabel(granted: boolean | 'UNKNOWN'): MessageId {
  if (granted === 'UNKNOWN') return 'pos.admin.health.scopes.unknown';
  return granted ? 'pos.admin.health.scopes.granted' : 'pos.admin.health.scopes.notGranted';
}

/**
 * Sections whose provider failed and left nothing to show (S17-DR-024's missing sections). A
 * section no provider serves in this release is not a failure: it says so in place.
 */
export function failedSections(overview: AdminHealthOverview): readonly OverviewSection[] {
  return OVERVIEW_SECTIONS.filter((name) => {
    const value = overview[name];
    return (
      value.status === 'UNAVAILABLE' && value.messageKey === OVERVIEW_MESSAGE_KEYS.providerFailed
    );
  });
}
