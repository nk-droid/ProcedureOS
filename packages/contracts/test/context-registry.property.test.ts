import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalize } from '../src/canonical-json.js';
import { sha256Canonical } from '../src/hash.js';
import { SCOPED_QUALITY_CONTEXT_SCHEMA_V1 } from '../src/context/fact-schema.js';
import { ContextRegistrySnapshotV1, buildRegistrySnapshot } from '../src/context/registry.js';
import type { ContextSourceDeclaration, RegisteredAdapter } from '../src/context/registry.js';
import type { ContextVersionedRef } from '../src/context/ids.js';

/** T05-004/T05-005: the registry export is canonical, ordered and hashed (S05-DR-047). */

const adapter = (key: string, kind: 'DISCOVERY' | 'AUTHORITATIVE'): RegisteredAdapter => ({
  ref: `adapter:${key}@1.0.0` as ContextVersionedRef,
  kind,
  capabilities: {
    objectTypes: ['JIRA_ISSUE'],
    factFields: [],
    principals: ['INVOKING_USER'],
    callPaths: ['GATEWAY_USER'],
    supportsCompletenessAssertion: kind === 'AUTHORITATIVE',
    supportsDirectRead: true,
    maxRecords: 1000,
    live: true,
  },
});

const source = (key: string): ContextSourceDeclaration => ({
  key,
  adapterRef: 'adapter:jira-scoped-quality@1.0.0' as ContextVersionedRef,
  objectType: 'JIRA_ISSUE',
  domainFields: ['status'],
  scopeFields: ['supplierSite'],
  jqlTemplateRefs: [],
});

const parts = {
  factSchemas: [
    {
      ref: SCOPED_QUALITY_CONTEXT_SCHEMA_V1.ref,
      hash: sha256Canonical(SCOPED_QUALITY_CONTEXT_SCHEMA_V1),
      origin: 'BUILTIN' as const,
      providedBy: null,
      body: SCOPED_QUALITY_CONTEXT_SCHEMA_V1,
    },
  ],
  adapters: [
    adapter('teamwork-graph-supported-relations', 'DISCOVERY'),
    adapter('jira-scoped-quality', 'AUTHORITATIVE'),
    adapter('fixture-quality', 'AUTHORITATIVE'),
  ],
  sources: [source('qualityFindingRegister'), source('correctiveActionRegister')],
  contracts: [],
};

describe('buildRegistrySnapshot', () => {
  it('orders every list and hashes the canonical bytes', () => {
    const exported = buildRegistrySnapshot(parts);
    expect(exported.snapshot.adapters.map((a) => a.ref)).toEqual([
      'adapter:fixture-quality@1.0.0',
      'adapter:jira-scoped-quality@1.0.0',
      'adapter:teamwork-graph-supported-relations@1.0.0',
    ]);
    expect(exported.snapshot.sources.map((s) => s.key)).toEqual([
      'correctiveActionRegister',
      'qualityFindingRegister',
    ]);
    expect(exported.canonical).toBe(canonicalize(exported.snapshot));
    expect(exported.hash).toBe(sha256Canonical(exported.snapshot));
    expect(ContextRegistrySnapshotV1.parse(exported.snapshot)).toEqual(exported.snapshot);
  });

  it('is byte-identical for any input order', () => {
    const reference = buildRegistrySnapshot(parts).canonical;
    fc.assert(
      fc.property(
        fc.shuffledSubarray(parts.adapters, { minLength: 3, maxLength: 3 }),
        fc.shuffledSubarray(parts.sources, { minLength: 2, maxLength: 2 }),
        (adapters, sources) => {
          expect(buildRegistrySnapshot({ ...parts, adapters, sources }).canonical).toBe(reference);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('changes its hash when any part changes', () => {
    const before = buildRegistrySnapshot(parts).hash;
    const after = buildRegistrySnapshot({
      ...parts,
      sources: [source('qualityFindingRegister')],
    }).hash;
    expect(after).not.toBe(before);
  });
});
