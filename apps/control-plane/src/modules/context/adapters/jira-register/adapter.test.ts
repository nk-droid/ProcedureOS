import { AdapterQuery, AdapterResult, RegisterBindingV1 } from '@procedureos/contracts';
import type { AdapterContext, Instant } from '@procedureos/contracts';
import type { FieldMappingSetV1 } from '@procedureos/extension-sdk';
import { describe, expect, it } from 'vitest';
import { FakeJira, JiraRegisterError } from '../../__tests__/fakes/fake-jira.js';
import type { FakeJiraOptions } from '../../__tests__/fakes/fake-jira.js';
import { computeCoverage } from '../../domain/coverage.js';
import type { JiraIssue } from '../../ports/jira-register.port.js';
import { JIRA_REGISTER_CAPABILITIES, JiraRegisterAdapter } from './adapter.js';
import {
  CORRECTIVE_ACTION_TEMPLATE,
  FIELD_IDS,
  QUALITY_FINDING_TEMPLATE,
} from '../../__tests__/fixtures/jira-register.js';

/** T05-015: the authoritative Jira register adapter against the fake port (design §5.6). */

const NOW = '2026-12-16T10:00:00.000Z' as Instant;
const FINDINGS_TEMPLATE = 'jql:quality-finding-register@1.0.0';

const MAPPING: FieldMappingSetV1 = {
  ref: 'fm:jira-quality-register@1.0.0',
  fields: {
    severity: { path: 'customfield_10110', type: 'string' },
    dispositionState: { path: 'customfield_10111', type: 'string' },
    nonWaivable: { path: 'customfield_10112', type: 'boolean' },
  },
};

const BINDING = RegisterBindingV1.parse({
  registerKey: 'qualityFindingRegister',
  adapterRef: 'adapter:jira-scoped-quality@1.0.0',
  projectIds: ['10001'],
  jqlTemplateRef: FINDINGS_TEMPLATE,
  scopeFieldBindings: {
    supplierSite: { fieldId: 'customfield_10101', mappingKind: 'SUPPLIER_SITE' },
    component: { fieldId: 'customfield_10103', mappingKind: 'COMPONENT' },
  },
  domainFieldMappingsRef: MAPPING.ref,
  pageSize: 100,
  maxRecords: 1000,
  revision: 1,
});

const issue = (id: number, fields: Record<string, unknown> = {}): JiraIssue => ({
  id: String(id),
  key: `NSQ-${String(id)}`,
  projectId: '10001',
  version: '2026-12-16T09:00:00.000Z',
  fields: {
    customfield_10101: ['ACME-PLZ'],
    customfield_10103: ['BRK-17'],
    customfield_10110: ['CRITICAL'],
    customfield_10111: ['OPEN'],
    customfield_10112: ['true'],
    ...fields,
  },
  links: [{ issueId: '20001', type: 'relates to' }],
});

function context(
  clock: { now: () => Instant } = { now: () => NOW },
  deadlineMs = 8000,
): AdapterContext {
  return {
    tenantId: 'tnt_01KCN0000000000000000000TN',
    accessContext: 'INVOKING_USER',
    principal: { type: 'USER', accountId: '557058:evaluator' },
    deadline: new Date(Date.parse(NOW) + deadlineMs).toISOString() as Instant,
    correlationId: 'cor-adapter',
    clock,
    sandbox: false,
  };
}

function setup(options: FakeJiraOptions = {}) {
  const jira = new FakeJira(options);
  const adapter = new JiraRegisterAdapter({
    port: jira,
    templates: {
      [FINDINGS_TEMPLATE]: QUALITY_FINDING_TEMPLATE,
      'jql:corrective-actions@1.0.0': CORRECTIVE_ACTION_TEMPLATE,
    },
    fieldIds: FIELD_IDS,
    fieldMappings: { [MAPPING.ref]: MAPPING },
    sleep: () => Promise.resolve(),
  });
  return { jira, adapter };
}

const search = (overrides: Partial<RegisterBindingV1> = {}) => ({
  op: 'SEARCH' as const,
  sourceKey: 'qualityFindingRegister',
  binding: { ...BINDING, ...overrides },
  boundValues: { supplierSite: ['ACME-PLZ'], component: ['BRK-17'] },
});

const coverageOf = (result: AdapterResult) =>
  computeCoverage({
    principalApproved: true,
    scope: { state: 'RESOLVED' },
    adapter: { kind: 'AUTHORITATIVE', supportsCompletenessAssertion: true },
    result,
    verification: { unverifiable: 0, limitExceeded: false },
  }).coverage;

describe('JiraRegisterAdapter SEARCH', () => {
  it('asserts completeness after the last page and maps domain and scope values', async () => {
    const { jira, adapter } = setup({
      issues: [issue(10042), issue(10043, { customfield_10112: ['maybe'] })],
    });
    const result = await adapter.query(context(), search());
    expect(AdapterResult.safeParse(result).success).toBe(true);
    expect(result).toMatchObject({
      outcome: 'OK',
      access: { permissionLimited: 'NO', issueSecurity: 'NONE_CONFIRMED' },
      completeness: {
        assertedComplete: true,
        pagesFetched: 1,
        recordsReturned: 2,
        truncated: false,
        paginationConsistent: true,
      },
      callPath: 'GATEWAY_USER',
      unsupportedFields: [],
    });
    expect(result.records[0]).toEqual({
      objectKey: 'jira:issue:10042',
      displayKey: 'NSQ-10042',
      version: '2026-12-16T09:00:00.000Z',
      projectId: '10001',
      objectType: 'JIRA_ISSUE',
      fields: { severity: 'CRITICAL', dispositionState: 'OPEN', nonWaivable: true },
      scopeValues: { supplierSite: 'ACME-PLZ', component: 'BRK-17' },
      links: [
        { to: 'jira:issue:20001', nativeType: 'relates to', nativeSource: 'JIRA_ISSUE_LINK' },
      ],
    });
    // An unmapped value is null, never a guess (DOMAIN_VALUE_UNMAPPED).
    expect(result.records[1]?.fields['nonWaivable']).toBeNull();
    expect(jira.searches[0]?.jql).toMatch(/cf\[10101\] = "ACME-PLZ" .* ORDER BY id ASC$/);
    expect(jira.searches[0]?.principal).toEqual({
      kind: 'USER',
      accountId: '557058:evaluator',
      accessContext: 'INVOKING_USER',
    });
    expect(coverageOf(result)).toBe('COMPLETE_WITHIN_DECLARED_SCOPE');
  });

  it('truncates 1,050 matches at maxRecords 1,000 (S05-AC-013 adapter part)', async () => {
    const { adapter } = setup({ issues: Array.from({ length: 1050 }, (_, i) => issue(10000 + i)) });
    const result = await adapter.query(context(), search());
    expect(result.records).toHaveLength(1000);
    expect(result.completeness).toEqual({
      assertedComplete: false,
      pagesFetched: 10,
      recordsReturned: 1000,
      truncated: true,
      truncationReason: 'MAX_RECORDS',
      paginationConsistent: true,
    });
    expect(coverageOf(result)).toBe('PARTIAL');
  });

  it('reports a missing Browse permission and missing fields', async () => {
    const { adapter } = setup({
      issues: [issue(1)],
      browse: { '10001': false },
      fields: ['customfield_10101', 'customfield_10103', 'customfield_10110', 'customfield_10111'],
    });
    const result = await adapter.query(context(), search());
    expect(result.access.permissionLimited).toBe('YES');
    expect(result.unsupportedFields).toEqual(['nonWaivable']);
    expect(coverageOf(result)).toBe('ACCESS_LIMITED');
  });

  it('leaves issue security unverified when a project has a scheme [VERIFY: SPK-03]', async () => {
    const { adapter } = setup({ issues: [issue(1)], security: { '10001': 'PRESENT' } });
    expect((await adapter.query(context(), search())).access.issueSecurity).toBe('UNVERIFIED');
  });

  it('takes an admin attestation on the binding as verified issue security (T05-016)', async () => {
    const { adapter } = setup({ issues: [issue(1)], security: { '10001': 'UNKNOWN' } });
    const result = await adapter.query(
      context(),
      search({
        issueSecurityAttestation: {
          attested: true,
          attestedBy: '557058:admin',
          attestedAt: NOW,
          verifiedViaApi: true,
        },
      }),
    );
    expect(result.access).toEqual({ permissionLimited: 'NO', issueSecurity: 'ATTESTED' });
    expect(coverageOf(result)).toBe('COMPLETE_WITHIN_DECLARED_SCOPE');
  });

  it('ignores an attestation that is not attested', async () => {
    const { adapter } = setup({ issues: [issue(1)], security: { '10001': 'UNKNOWN' } });
    const result = await adapter.query(
      context(),
      search({
        issueSecurityAttestation: {
          attested: false,
          attestedBy: '557058:admin',
          attestedAt: NOW,
          verifiedViaApi: false,
        },
      }),
    );
    expect(result.access.issueSecurity).toBe('UNVERIFIED');
    expect(coverageOf(result)).toBe('UNKNOWN');
  });

  it('marks pagination inconsistent when an ID repeats across pages (E3)', async () => {
    const { adapter } = setup({
      issues: Array.from({ length: 150 }, (_, i) => issue(i + 1)),
      repeatOnPage: { 1: ['5'] },
    });
    const result = await adapter.query(context(), search());
    expect(result.records).toHaveLength(150);
    expect(result.completeness).toMatchObject({
      paginationConsistent: false,
      assertedComplete: false,
    });
  });

  it('retries an outage twice, then reports it, partial when pages were read', async () => {
    const down = () => new JiraRegisterError('SOURCE_UNAVAILABLE');
    const once = await setup({ issues: [issue(1)], failures: { 0: down() } }).adapter.query(
      context(),
      search(),
    );
    expect(once.outcome).toBe('OK');
    const out = await setup({
      issues: [issue(1)],
      failures: { 0: down(), 1: down(), 2: down() },
    }).adapter.query(context(), search());
    expect(out).toMatchObject({ outcome: 'UNAVAILABLE', records: [] });
    expect(coverageOf(out)).toBe('UNAVAILABLE');
    const partial = await setup({
      issues: Array.from({ length: 150 }, (_, i) => issue(i + 1)),
      failures: { 1: down(), 2: down(), 3: down() },
    }).adapter.query(context(), search());
    expect(partial).toMatchObject({
      outcome: 'PARTIAL',
      completeness: { assertedComplete: false },
    });
    expect(coverageOf(partial)).toBe('PARTIAL');
  });

  it('gives up on a 429 whose retryAfter passes the deadline', async () => {
    const { adapter } = setup({
      issues: [issue(1)],
      failures: { 0: new JiraRegisterError('RATE_LIMITED', 9000) },
    });
    const result = await adapter.query(context(), search());
    expect(result.outcome).toBe('TIMEOUT');
  });

  it('stops at the deadline with what it has', async () => {
    let t = Date.parse(NOW);
    const clock = {
      now: () => {
        t += 3000;
        return new Date(t).toISOString() as Instant;
      },
    };
    const { adapter } = setup({ issues: Array.from({ length: 450 }, (_, i) => issue(i + 1)) });
    const result = await adapter.query(context(clock, 8000), search());
    expect(result).toMatchObject({
      outcome: 'PARTIAL',
      completeness: { truncated: true, truncationReason: 'DEADLINE' },
    });
  });

  it('maps a denied search to DENIED', async () => {
    const { adapter } = setup({ failures: { 0: new JiraRegisterError('SOURCE_ACCESS_DENIED') } });
    const result = await adapter.query(context(), search());
    expect(result.outcome).toBe('DENIED');
    expect(coverageOf(result)).toBe('ACCESS_LIMITED');
  });

  it('runs registered templates only; no query carries JQL', async () => {
    const { jira, adapter } = setup({ issues: [issue(1)] });
    const result = await adapter.query(
      context(),
      search({ jqlTemplateRef: 'jql:not-registered@1.0.0' }),
    );
    expect(result.outcome).toBe('UNSUPPORTED_SOURCE');
    expect(jira.searches).toEqual([]);
    expect(AdapterQuery.safeParse({ ...search(), jql: 'project = SECRET' }).success).toBe(false);
  });

  it('renders the corrective actions of one finding', async () => {
    const { jira, adapter } = setup({ issues: [issue(88)] });
    await adapter.query(context(), {
      ...search({ jqlTemplateRef: 'jql:corrective-actions@1.0.0' }),
      boundValues: { findingKey: ['NSQ-204'] },
    });
    expect(jira.searches[0]?.jql).toContain('issue in linkedIssues("NSQ-204")');
  });
});

describe('JiraRegisterAdapter READ', () => {
  it('reads issues directly for candidate verification', async () => {
    const { adapter } = setup({ issues: [issue(7)] });
    const result = await adapter.query(context(), {
      op: 'READ',
      sourceKey: 'qualityFindingRegister',
      objectKeys: ['jira:issue:7', 'jira:issue:8'] as never,
    });
    expect(result.readResults).toEqual([
      { objectKey: 'jira:issue:7', result: 'FOUND' },
      { objectKey: 'jira:issue:8', result: 'NOT_FOUND' },
    ]);
  });

  it('declares an authoritative, completeness-asserting capability', () => {
    expect(JIRA_REGISTER_CAPABILITIES).toMatchObject({
      supportsCompletenessAssertion: true,
      maxRecords: 1000,
    });
  });
});
