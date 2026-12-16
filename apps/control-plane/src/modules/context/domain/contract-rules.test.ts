import {
  BUILTIN_FACT_SCHEMAS,
  SCOPED_QUALITY_CONTEXT_SCHEMA_REF,
  contractHashOf,
} from '@procedureos/contracts';
import type { ContextContractV1, RegisteredAdapter } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import {
  FIXTURE_ADAPTER,
  GRAPH_ADAPTER,
  JIRA_ADAPTER,
  REFERENCE_ADAPTERS,
  REFERENCE_SOURCES,
  scopedQualityContract,
} from '../__tests__/fixtures/scoped-quality.js';
import { contractRefsOf, registryProblems, validateContractWith } from './contract-rules.js';
import type { RegistryView } from './contract-rules.js';

/** T05-005 step 2: registry-backed contract validation (S05-AC-001 registry part). */

const view = (adapters: readonly RegisteredAdapter[] = REFERENCE_ADAPTERS): RegistryView => ({
  adapters: new Map(adapters.map((a) => [a.ref, a])),
  sources: new Map(REFERENCE_SOURCES.map((s) => [s.key, s])),
  factSchemas: new Map(BUILTIN_FACT_SCHEMAS.map((s) => [s.ref, s])),
});

const contract = scopedQualityContract();
const with_ = (patch: Partial<ContextContractV1>): ContextContractV1 => ({ ...contract, ...patch });
const codes = (c: ContextContractV1, v: RegistryView = view()) =>
  registryProblems(c, v).map((i) => [i.path, i.code]);

describe('validateContractWith', () => {
  it('accepts the SRS §8.5 contract and returns its ref and hash', () => {
    const result = validateContractWith(contract, view());
    expect(result).toEqual({
      ok: true,
      contract,
      ref: 'context-contract:manufacturing.scoped-supplier-qualification@1.0.0',
      hash: contractHashOf(contract),
    });
  });

  it('reports schema problems before registry problems', () => {
    const result = validateContractWith({ ...contract, noResultsMeansClear: true }, view());
    expect(result.ok).toBe(false);
    expect(!result.ok && result.issues.map((i) => i.code)).toEqual([
      'NO_RESULTS_MEANS_CLEAR_FORBIDDEN',
    ]);
  });
});

describe('registryProblems', () => {
  it('finds unknown adapters', () => {
    expect(codes(contract, view(REFERENCE_ADAPTERS.filter((a) => a.ref !== JIRA_ADAPTER)))).toEqual(
      [['authoritative[0]', 'ADAPTER_UNKNOWN']],
    );
    expect(
      codes(contract, view(REFERENCE_ADAPTERS.filter((a) => a.ref !== GRAPH_ADAPTER))),
    ).toEqual([['discovery[0]', 'ADAPTER_UNKNOWN']]);
  });

  it('refuses a DISCOVERY adapter as authoritative (S05-AC-001)', () => {
    const graphSource = contract.sources.required.map((s) => ({ ...s, adapterRef: GRAPH_ADAPTER }));
    expect(
      codes(
        with_({
          authoritative: [GRAPH_ADAPTER],
          discovery: [],
          sources: { ...contract.sources, required: graphSource },
        }),
      ),
    ).toEqual([
      ['authoritative[0]', 'REQUIRED_SOURCE_NOT_AUTHORITATIVE'],
      ['sources.required[0].adapterRef', null],
      ['sources.required[0].adapterRef', 'REQUIRED_SOURCE_NOT_AUTHORITATIVE'],
      ['sources.required[1].adapterRef', null],
      ['sources.required[1].adapterRef', 'REQUIRED_SOURCE_NOT_AUTHORITATIVE'],
    ]);
  });

  it('needs completeness assertion from the adapter of a required source', () => {
    const adapters = REFERENCE_ADAPTERS.map((a) =>
      a.ref === JIRA_ADAPTER
        ? { ...a, capabilities: { ...a.capabilities, supportsCompletenessAssertion: false } }
        : a,
    );
    expect(codes(contract, view(adapters))).toEqual([
      ['sources.required[0].adapterRef', 'REQUIRED_SOURCE_NOT_AUTHORITATIVE'],
      ['sources.required[1].adapterRef', 'REQUIRED_SOURCE_NOT_AUTHORITATIVE'],
    ]);
  });

  it('keeps AUTHORITATIVE adapters out of discovery', () => {
    expect(codes(with_({ discovery: [FIXTURE_ADAPTER] }))).toEqual([['discovery[0]', null]]);
  });

  it('needs sources a profile declares, through the declared adapter', () => {
    const [first, second] = contract.sources.required;
    if (first === undefined || second === undefined) throw new Error('fixture');
    expect(
      codes(
        with_({
          authoritative: [JIRA_ADAPTER, FIXTURE_ADAPTER],
          sources: {
            ...contract.sources,
            required: [
              { ...first, key: 'erpSupplierMaster' },
              { ...second, adapterRef: FIXTURE_ADAPTER },
            ],
          },
        }),
      ),
    ).toEqual([
      ['sources.required[0].key', null],
      ['sources.required[1].adapterRef', null],
    ]);
  });

  it('finds unknown fact schemas', () => {
    const facts = contract.facts.map((f) => ({
      ...f,
      schemaRef: 'schema:scoped-quality-context@2.0.0' as typeof f.schemaRef,
    }));
    expect(codes(with_({ facts }))).toEqual([['facts[0].schemaRef', 'SCHEMA_UNKNOWN']]);
  });

  it('accepts defaults on fields of optional facts only', () => {
    const facts = [
      ...contract.facts,
      {
        name: 'supplierContext',
        schemaRef: SCOPED_QUALITY_CONTEXT_SCHEMA_REF,
        required: false,
      },
    ];
    const rationale = 'Supplier context is advisory for this procedure only.';
    expect(
      codes(
        with_({
          facts,
          optionalDefaults: {
            'supplierContext.scopeResolved': { value: null, rationale },
            'supplierContext.ghost': { value: null, rationale },
            'supplierContext.state': { value: 'unknown', rationale },
          },
        }),
      ),
    ).toEqual([
      ['optionalDefaults.supplierContext.ghost', null],
      ['optionalDefaults.supplierContext.state', null],
    ]);
  });
});

describe('contractRefsOf', () => {
  it('lists distinct, sorted schema and adapter refs', () => {
    expect(contractRefsOf(contract)).toEqual({
      factSchemaRefs: ['schema:scoped-quality-context@1.0.0'],
      adapterRefs: [JIRA_ADAPTER, GRAPH_ADAPTER],
    });
  });
});
