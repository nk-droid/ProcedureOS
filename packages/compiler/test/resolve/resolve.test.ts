import { describe, expect, it } from 'vitest';
import {
  collectReferences,
  createResolutionEnvironment,
  type ResolutionEnvironment,
  type ResolvedPackage,
} from '../../src/index.js';
import { codes, compileDoc, ENVIRONMENT, hash, procedure } from '../support.js';

type Item = Record<string, unknown>;

const PACKAGE: ResolvedPackage = {
  name: 'procedureos.manufacturing.supplier-quality',
  version: '1.0.0',
  integrity: hash('package'),
  exports: {
    schemas: {
      'schema:qualification-route@1.0.0': {
        hash: hash('2'),
        content: { fields: { route: { type: 'string' } } },
      },
    },
    actions: { 'action:qualification.record@1.0.0': { hash: hash('action'), content: {} } },
  },
};

const importing = (integrity: string, extra: Item = {}) =>
  procedure({
    imports: [{ package: PACKAGE.name, version: '1.0.0', integrity }],
    ...extra,
  });

const withAction = (action: string) => {
  const steps = [...(procedure()['steps'] as Item[])];
  steps.splice(1, 0, { id: 'record', type: 'service_action', name: 'Record', action });
  const transitions = (procedure()['transitions'] as Item[]).map((edge) =>
    edge['id'] === 't01' ? { ...edge, to: 'record' } : edge,
  );
  const exits = [
    { id: 't00', from: 'record', to: 'triage', on: 'SUCCEEDED' },
    { id: 't0f', from: 'record', to: 'held', on: 'FAILED' },
  ];
  return { steps, transitions: [...transitions, ...exits] };
};

const env = (overrides: Partial<ResolutionEnvironment>): ResolutionEnvironment => ({
  ...ENVIRONMENT,
  ...overrides,
});

describe('reference collection (T06-018)', () => {
  it('collects versioned refs with pointers and keeps tenant inputs apart', () => {
    const request = collectReferences(
      importing(
        'resolved-and-recorded-at-publication',
        withAction('action:qualification.record@1.0.0'),
      ),
    );
    expect(request.refs).toEqual({
      action: ['action:qualification.record@1.0.0'],
      adapter: ['adapter:jira-scoped-quality@1.0.0'],
      schema: ['schema:qualification-route@1.0.0', 'schema:scoped-quality-context@1.0.0'],
    });
    expect(request.uses).toContainEqual({
      ref: 'schema:scoped-quality-context@1.0.0',
      kind: 'schema',
      pointer: '/contextFacts/qualityContext/type',
    });
    expect(request.imports).toEqual([
      {
        package: PACKAGE.name,
        version: '1.0.0',
        integrity: 'resolved-and-recorded-at-publication',
        pointer: '/imports/0',
      },
    ]);
    expect(request.clauseAnchors).toEqual(['quality-context-and-qualification']);
  });

  it('builds an environment from injected lookups', () => {
    const document = importing(PACKAGE.integrity, withAction('action:qualification.record@1.0.0'));
    const built = createResolutionEnvironment(collectReferences(document), {
      package: (name, version) => (name === PACKAGE.name && version === '1.0.0' ? PACKAGE : null),
      factSchema: (ref) => ENVIRONMENT.factSchemas[ref] ?? null,
    });
    expect(built.packages).toEqual([PACKAGE]);
    expect(Object.keys(built.factSchemas)).toEqual([
      'schema:qualification-route@1.0.0',
      'schema:scoped-quality-context@1.0.0',
    ]);
    expect(compileDoc(document, built).diagnostics).toEqual([]);
  });
});

describe('resolution diagnostics (T06-018)', () => {
  it('reports a missing action', () => {
    const output = compileDoc(procedure(withAction('action:qualification.unknown@1.0.0')));
    expect(output.diagnostics.map((d) => [d.code, d.location.pointer, d.params['ref']])).toEqual([
      ['ACTION_UNRESOLVED', '/steps/1/action', 'action:qualification.unknown@1.0.0'],
    ]);
  });

  it('reports a tampered, a deferred and an unknown import', () => {
    const packages = { packages: [PACKAGE] };
    expect(codes(compileDoc(importing(hash('tampered')), env(packages)))).toEqual([
      'IMPORT_INTEGRITY_MISMATCH',
    ]);
    expect(
      codes(compileDoc(importing('resolved-and-recorded-at-publication'), env(packages))),
    ).toEqual(['IMPORT_INTEGRITY_DEFERRED']);
    expect(codes(compileDoc(importing(PACKAGE.integrity)))).toEqual(['IMPORT_UNRESOLVED']);
  });

  it('reports an unresolved fact schema at its reference', () => {
    const output = compileDoc(procedure(), env({ factSchemas: {} }));
    expect(output.diagnostics.map((d) => [d.code, d.location.pointer])).toEqual([
      ['REFERENCE_UNRESOLVED', '/contextFacts/qualityContext/type'],
      ['REFERENCE_UNRESOLVED', '/decisionRules/output/type'],
    ]);
  });

  it('reports a ref with two different contents as ambiguous', () => {
    const conflicting = env({
      packages: [PACKAGE],
      factSchemas: {
        ...ENVIRONMENT.factSchemas,
        'schema:qualification-route@1.0.0': { hash: hash('other'), content: { fields: {} } },
      },
    });
    const output = compileDoc(importing(PACKAGE.integrity), conflicting);
    expect(output.diagnostics.map((d) => [d.code, d.params['origins']])).toEqual([
      ['REFERENCE_AMBIGUOUS', 'PACKAGE:procedureos.manufacturing.supplier-quality@1.0.0, REGISTRY'],
    ]);
  });

  it('does not check tenant inputs (role keys, clause anchors) at compile time', () => {
    const output = compileDoc(procedure(), env({ roleMappingKeys: [], anchors: new Map() }));
    expect(output.diagnostics).toEqual([]);
  });
});
