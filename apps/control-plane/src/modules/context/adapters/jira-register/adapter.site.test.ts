import {
  canonicalRecordScopeValue,
  QUALITY_REGISTER_BINDINGS,
  QUALITY_REGISTER_FIELDS,
  QUALITY_REGISTER_FIELD_MAPPING,
  QUALITY_REGISTER_TEMPLATES,
} from '../../../../composition/industry.js';
import type { AdapterContext, Instant } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import { FakeJira } from '../../__tests__/fakes/fake-jira.js';
import type { JiraIssue } from '../../ports/jira-register.port.js';
import { JiraRegisterAdapter } from './adapter.js';
import { createSiteResolver } from './site-resolver.js';

/** The S19 register data against a site whose field IDs are only known by name (runtime resolution). */

const NOW = '2026-12-19T10:00:00.000Z' as Instant;
const clock = { now: () => NOW };
const ctx: AdapterContext = {
  tenantId: 'tnt_01KCN0000000000000000000TN',
  accessContext: 'INVOKING_USER',
  principal: { type: 'USER', accountId: '557058:u1' },
  deadline: new Date(Date.parse(NOW) + 8000).toISOString() as Instant,
  correlationId: 'cor-site',
  clock,
  sandbox: false,
};

/** Logical key → the made-up site ID. */
const SITE_IDS = Object.fromEntries(
  Object.keys(QUALITY_REGISTER_FIELDS).map((key, i) => [key, `customfield_${String(10500 + i)}`]),
);
const siteFields = (skip: string[] = []) =>
  Object.entries(QUALITY_REGISTER_FIELDS)
    .filter(([key]) => !skip.includes(key))
    .map(([key, f]) => ({ id: SITE_IDS[key] ?? '', name: f.label }));

const ncr204: JiraIssue = {
  id: '10204',
  key: 'NSQ-4',
  projectId: '10077',
  version: '2026-12-19T09:00:00.000Z',
  fields: {
    [SITE_IDS['supplierId'] ?? '']: ['SUP-ACME'],
    [SITE_IDS['supplierSiteId'] ?? '']: ['SUP-ACME-SITE-01'],
    [SITE_IDS['receivingPlantId'] ?? '']: ['NS-PLANT-01'],
    [SITE_IDS['componentId'] ?? '']: ['BRK-17'],
    [SITE_IDS['componentRevision'] ?? '']: ['C'],
    [SITE_IDS['severity'] ?? '']: ['MAJOR'],
    [SITE_IDS['nonWaivable'] ?? '']: ['false'],
    [SITE_IDS['dispositionState'] ?? '']: ['OPEN'],
  },
  links: [],
};

function setup(skip: string[] = []) {
  const jira = new FakeJira({ issues: [ncr204] });
  const adapter = new JiraRegisterAdapter({
    port: jira,
    templates: QUALITY_REGISTER_TEMPLATES,
    fieldIds: {},
    scopeValue: canonicalRecordScopeValue,
    fieldMappings: { [QUALITY_REGISTER_FIELD_MAPPING.ref]: QUALITY_REGISTER_FIELD_MAPPING },
    sleep: () => Promise.resolve(),
    site: {
      projectKey: 'NSQ',
      resolver: createSiteResolver({
        clock,
        labels: Object.fromEntries(
          Object.entries(QUALITY_REGISTER_FIELDS).map(([key, f]) => [key, f.label]),
        ),
        source: {
          fieldList: () => Promise.resolve(siteFields(skip)),
          projectId: () => Promise.resolve('10077'),
        },
      }),
    },
  });
  const binding = QUALITY_REGISTER_BINDINGS['qualityFindingRegister'];
  if (binding === undefined) throw new Error('binding missing');
  const query = {
    op: 'SEARCH' as const,
    sourceKey: 'qualityFindingRegister',
    binding,
    boundValues: { supplierSite: ['SUP-ACME-SITE-01'], component: ['BRK-17'] },
  };
  return { jira, adapter, query };
}

describe('JiraRegisterAdapter over the S19 register data', () => {
  it('renders the JQL with the site IDs of the named fields and the project resolved by key', async () => {
    const { jira, adapter, query } = setup();
    const result = await adapter.query(ctx, query);
    const cf = (key: string) => `cf[${(SITE_IDS[key] ?? '').replace('customfield_', '')}]`;
    expect(jira.searches[0]?.jql).toBe(
      `project = 10077 AND ${cf('recordType')} in ("NCR", "INCOMING_INSPECTION") AND ${cf('supplierSiteId')} = "SUP-ACME-SITE-01" AND ${cf('componentId')} = "BRK-17" ORDER BY id ASC`,
    );
    expect(result.outcome).toBe('OK');
    // Not the placeholder of the package's binding: who may see the facts is checked against this.
    expect(query.binding.projectIds).toEqual(['0']);
    expect(result.projectIds).toEqual(['10077']);
    expect(result.records[0]).toMatchObject({
      objectKey: 'jira:issue:10204',
      fields: { dispositionState: 'OPEN', severity: 'MAJOR', nonWaivable: false },
      scopeValues: {
        supplier: 'SUP-ACME',
        supplierSite: 'SUP-ACME-SITE-01',
        receivingPlant: 'NS-PLANT-01',
        component: 'BRK-17',
        revision: 'BRK-17/C',
      },
    });
  });

  it('is unsupported, naming the field, when a required field is not on the site', async () => {
    const { jira, adapter, query } = setup(['severity']);
    const result = await adapter.query(ctx, query);
    expect(result.outcome).toBe('UNSUPPORTED_SOURCE');
    expect(result.unsupportedFields).toEqual(['severity']);
    expect(result.records).toEqual([]);
    expect(jira.searches).toHaveLength(0);
  });
});
