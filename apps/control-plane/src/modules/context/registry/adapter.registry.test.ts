import { SCOPED_QUALITY_CONTEXT_SCHEMA_V1 } from '@procedureos/contracts';
import type { ContextVersionedRef } from '@procedureos/contracts';
import { DomainRejection } from '@procedureos/kernel';
import { describe, expect, it } from 'vitest';
import {
  GRAPH_ADAPTER,
  JIRA_ADAPTER,
  REFERENCE_ADAPTERS,
  REFERENCE_PROFILE,
  stubAdapter,
} from '../__tests__/fixtures/scoped-quality.js';
import { ContextExtensionCatalog } from './adapter.registry.js';

/** T05-006: adapter and profile registration with the capability lint (S05-DR-060, -063). */

const loaded = () => {
  const catalog = new ContextExtensionCatalog();
  for (const adapter of REFERENCE_ADAPTERS) catalog.registerContextAdapter(stubAdapter(adapter));
  return catalog;
};

function rejectionOf(fn: () => void) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainRejection);
    const { code, fieldErrors } = error as DomainRejection;
    return { code, paths: fieldErrors.map((f) => f.path) };
  }
  throw new Error('expected a rejection');
}

const graph = REFERENCE_ADAPTERS.find((a) => a.ref === GRAPH_ADAPTER);
const jira = REFERENCE_ADAPTERS.find((a) => a.ref === JIRA_ADAPTER);
if (graph === undefined || jira === undefined) throw new Error('fixture');

describe('registerContextAdapter', () => {
  it('registers adapters and exposes their declarations only', () => {
    const catalog = loaded();
    expect(catalog.adapters()).toEqual(REFERENCE_ADAPTERS);
    expect(catalog.adapter(JIRA_ADAPTER)?.kind).toBe('AUTHORITATIVE');
  });

  it('refuses a DISCOVERY adapter that declares completeness', () => {
    const claims = {
      ...graph,
      capabilities: { ...graph.capabilities, supportsCompletenessAssertion: true },
    };
    expect(
      rejectionOf(() => {
        new ContextExtensionCatalog().registerContextAdapter(stubAdapter(claims));
      }),
    ).toEqual({
      code: 'VALIDATION_FAILED',
      paths: ['adapter.capabilities'],
    });
  });

  it('is idempotent by content and refuses other capabilities under the same ref', () => {
    const catalog = loaded();
    catalog.registerContextAdapter(stubAdapter(jira));
    expect(catalog.adapters()).toHaveLength(REFERENCE_ADAPTERS.length);
    const changed = { ...jira, capabilities: { ...jira.capabilities, maxRecords: 10 } };
    expect(
      rejectionOf(() => {
        catalog.registerContextAdapter(stubAdapter(changed));
      }).paths,
    ).toEqual(['adapter.ref']);
  });

  it('refuses malformed declarations', () => {
    const bad = { ...jira, ref: 'jira' as ContextVersionedRef };
    expect(
      rejectionOf(() => {
        loaded().registerContextAdapter(stubAdapter(bad));
      }).code,
    ).toBe('VALIDATION_FAILED');
  });
});

describe('registerContextProfile', () => {
  it('registers the SRS §8.5 profile and exposes its sources', () => {
    const catalog = loaded();
    catalog.registerContextProfile(REFERENCE_PROFILE);
    catalog.registerContextProfile(structuredClone(REFERENCE_PROFILE));
    expect(catalog.sources().map((s) => s.key)).toEqual([
      'qualityFindingRegister',
      'correctiveActionRegister',
    ]);
    expect(catalog.factSchemas()).toEqual([]);
  });

  it('refuses a rule for a field the schema does not declare (VALIDATION_FAILED)', () => {
    const [set] = REFERENCE_PROFILE.deriverRules;
    if (set === undefined) throw new Error('fixture');
    const profile = {
      ...REFERENCE_PROFILE,
      deriverRules: [
        { ...set, rules: [...set.rules, { field: 'riskScore', rule: 'SCOPE_RESOLVED' as const }] },
      ],
    };
    expect(
      rejectionOf(() => {
        loaded().registerContextProfile(profile);
      }),
    ).toEqual({
      code: 'VALIDATION_FAILED',
      paths: ['profile.deriverRules[0].rules[7].field'],
    });
  });

  it('needs registered adapters that read the source object type', () => {
    expect(
      rejectionOf(() => {
        new ContextExtensionCatalog().registerContextProfile(REFERENCE_PROFILE);
      }).paths,
    ).toEqual(['profile.sources[0].adapterRef', 'profile.sources[1].adapterRef']);
    const pages = {
      ...REFERENCE_PROFILE,
      sources: REFERENCE_PROFILE.sources.map((s) => ({
        ...s,
        objectType: 'CONFLUENCE_PAGE' as const,
      })),
    };
    expect(
      rejectionOf(() => {
        loaded().registerContextProfile(pages);
      }).paths,
    ).toEqual(['profile.sources[0].objectType', 'profile.sources[1].objectType']);
  });

  it('refuses a source another profile declares and a changed profile under the same ref', () => {
    const catalog = loaded();
    catalog.registerContextProfile(REFERENCE_PROFILE);
    const second = { ...REFERENCE_PROFILE, ref: 'profile:other@1.0.0' as ContextVersionedRef };
    expect(
      rejectionOf(() => {
        catalog.registerContextProfile(second);
      }).paths,
    ).toEqual(['profile.sources[0].key', 'profile.sources[1].key']);
    const changed = {
      ...REFERENCE_PROFILE,
      fieldMappings: [],
      factSchemas: [],
      sources: [...REFERENCE_PROFILE.sources].reverse(),
    };
    expect(
      rejectionOf(() => {
        catalog.registerContextProfile(changed);
      }).paths,
    ).toEqual(['profile.ref']);
  });

  it('provides the schemas a profile adds and refuses a built-in ref with other content', () => {
    const catalog = loaded();
    const added = {
      ...SCOPED_QUALITY_CONTEXT_SCHEMA_V1,
      ref: 'schema:supplier-quality@1.0.0' as ContextVersionedRef,
    };
    const [set] = REFERENCE_PROFILE.deriverRules;
    if (set === undefined) throw new Error('fixture');
    catalog.registerContextProfile({
      ...REFERENCE_PROFILE,
      factSchemas: [added],
      deriverRules: [...REFERENCE_PROFILE.deriverRules, { ...set, schemaRef: added.ref }],
    });
    expect(catalog.factSchemas()).toEqual([{ schema: added, providedBy: REFERENCE_PROFILE.ref }]);

    const shadow = {
      ...SCOPED_QUALITY_CONTEXT_SCHEMA_V1,
      knownRequires: { ...SCOPED_QUALITY_CONTEXT_SCHEMA_V1.knownRequires, nonNullFields: [] },
    };
    expect(
      rejectionOf(() => {
        loaded().registerContextProfile({ ...REFERENCE_PROFILE, factSchemas: [shadow] });
      }).paths,
    ).toEqual(['profile.factSchemas[0].ref']);
  });
});
