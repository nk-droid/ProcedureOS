import {
  INSTALLATION_STATUSES,
  InstallationDetails,
  TENANT_STATUSES,
} from '@procedureos/contracts';
import type { Instant, PrefixedId } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import {
  installationDetailsView,
  installationOverview,
  productOfModuleType,
  resolutionOutcome,
  siteContextAri,
} from './installation.js';
import type { InstallationFacts } from './installation.js';

describe('productOfModuleType', () => {
  it.each([
    ['jira:globalPage', 'JIRA'],
    ['jira:issuePanel', 'JIRA'],
    ['jiraServiceManagement:queuePage', 'JSM'],
    ['confluence:macro', 'CONFLUENCE'],
    ['rovo:action', 'OTHER'],
    [null, 'OTHER'],
  ] as const)('maps %s to %s', (moduleType, product) => {
    expect(productOfModuleType(moduleType)).toBe(product);
  });
});

describe('siteContextAri', () => {
  it('is the platform site ARI, which the installation context CHECK accepts', () => {
    const ari = siteContextAri('a436116f-02ce-4520-8fbb-7301462a1674');
    expect(ari).toBe('ari:cloud:platform::site/a436116f-02ce-4520-8fbb-7301462a1674');
    expect(ari).toMatch(/^ari:cloud:[A-Za-z0-9:/._-]+$/);
  });
});

describe('resolutionOutcome', () => {
  it('binds only active tenants with an active installation', () => {
    for (const tenantStatus of TENANT_STATUSES) {
      for (const installationStatus of INSTALLATION_STATUSES) {
        const expected =
          installationStatus !== 'ACTIVE'
            ? 'REFUSED'
            : tenantStatus === 'ACTIVE'
              ? 'BOUND'
              : tenantStatus === 'PROVISIONING'
                ? 'RESEED'
                : 'REFUSED';
        expect(resolutionOutcome({ tenantStatus, installationStatus })).toBe(expected);
      }
    }
  });
});

describe('installation details (S03 design §4.6, §5.8)', () => {
  const ins: PrefixedId<'ins'> = 'ins_01JF3Z8Q4M7N2P5R6S9T0V1W2X';
  const facts: InstallationFacts = {
    tenantId: 'tnt_01JF3Z8Q4M7N2P5R6S9T0V1W2Y',
    cloudId: 'cloud-1',
    environment: 'staging',
    siteUrl: 'https://acme.atlassian.net',
    dataRegion: 'aws:us-west-2',
    policyVersionNo: 4,
    installations: [
      {
        id: ins,
        product: 'JIRA',
        appVersion: '2.1.0',
        status: 'ACTIVE',
        installedAt: '2026-12-01T10:00:00.000Z' as Instant,
        lastSeenAt: null,
      },
    ],
  };

  it('reports what the tables hold and leaves out what they do not', () => {
    const view = installationDetailsView(facts);
    expect(InstallationDetails.parse(view)).toEqual(view);
    expect(view).toEqual({
      tenantId: facts.tenantId,
      environment: 'staging',
      cloudId: 'cloud-1',
      siteUrl: 'https://acme.atlassian.net',
      installations: [
        {
          installationId: ins,
          product: 'JIRA',
          appVersion: '2.1.0',
          status: 'ACTIVE',
          installedAt: '2026-12-01T10:00:00.000Z',
        },
      ],
      dataRegion: 'aws:us-west-2',
      policyVersionNo: 4,
    });
  });

  it('leaves out a stored site URL or version the contract does not admit', () => {
    const odd = {
      ...facts,
      siteUrl: 'https://example.com/jira',
      installations: [{ ...facts.installations[0]!, appVersion: 'nightly' }],
    } satisfies InstallationFacts;
    const view = installationDetailsView(odd);
    expect(view).not.toHaveProperty('siteUrl');
    expect(view.installations[0]).not.toHaveProperty('appVersion');
    expect(InstallationDetails.safeParse(view).success).toBe(true);
  });

  it('gives the overview codes and counts only', () => {
    expect(installationOverview({ ...facts, siteUrl: null })).toEqual({
      environment: 'staging',
      products: [{ product: 'JIRA', appVersion: '2.1.0', status: 'ACTIVE' }],
      policyVersionNo: 4,
    });
  });
});
