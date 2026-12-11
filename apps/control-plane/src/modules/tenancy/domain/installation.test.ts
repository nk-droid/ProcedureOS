import { INSTALLATION_STATUSES, TENANT_STATUSES } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { productOfModuleType, resolutionOutcome, siteContextAri } from './installation.js';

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
