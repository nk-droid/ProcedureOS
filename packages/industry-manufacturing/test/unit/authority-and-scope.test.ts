import { describe, expect, it } from 'vitest';
import { publicationCheck } from '../../src/domain/authority/authority-model.js';
import { decisionView } from '../../src/domain/disposition/decision-view.js';
import { manufacturingQualificationEngine } from '../../src/domain/engine.js';
import { identityComplete, scopeIdentity } from '../../src/domain/scope/scope-identity.js';
import { referenceIR } from '../fixtures/qualification.js';

/**
 * T13-023 publication check (BND-001, S13-AC-034), the R1 scope identity (S13-DR-002) and the IR
 * view of a runtime decision (T13-018).
 */
type IR = Record<string, unknown>;
const withAuthority = (patch: Record<string, unknown> | null): IR => {
  const ir = referenceIR();
  return {
    ...ir,
    decisionAuthority: patch === null ? null : { ...(ir['decisionAuthority'] as object), ...patch },
  };
};
const check = (ir: IR, externalAuthorityEnabled = false) =>
  publicationCheck(ir, { externalAuthorityEnabled }).map((d) => [d.code, d.severity, d.path]);

describe('publicationCheck', () => {
  it('lets the reference procedure publish, noting it names no consuming process', () => {
    expect(check(referenceIR())).toEqual([
      ['QUALIFICATION_CONSUMING_PROCESS_MISSING', 'WARNING', '/decisionAuthority/consumingProcess'],
    ]);
    expect(check(withAuthority({ consumingProcess: 'process:supplier-onboarding' }))).toEqual([]);
  });

  it('blocks a qualification procedure without a decision authority (S13-AC-034)', () => {
    expect(check(withAuthority(null))).toEqual([
      ['QUALIFICATION_AUTHORITY_MISSING', 'ERROR', '/decisionAuthority'],
    ]);
    const diagnostics = publicationCheck(withAuthority(null), { externalAuthorityEnabled: false });
    expect(diagnostics[0]?.messageKey).toBe(
      'pos.qualification.publication.QUALIFICATION_AUTHORITY_MISSING',
    );
  });

  it('blocks external authority while the flag is off and without a consuming process', () => {
    const external = withAuthority({ mode: 'EXTERNAL_SYSTEM' });
    expect(check(external)).toEqual([
      ['QUALIFICATION_EXTERNAL_AUTHORITY_DISABLED', 'ERROR', '/decisionAuthority/mode'],
      ['QUALIFICATION_CONSUMING_PROCESS_MISSING', 'ERROR', '/decisionAuthority/consumingProcess'],
    ]);
    expect(
      check(withAuthority({ mode: 'EXTERNAL_SYSTEM', consumingProcess: 'process:erp-avl' }), true),
    ).toEqual([]);
  });

  it('reports a restriction policy R1 cannot enforce', () => {
    const ir = referenceIR();
    const unsupported = {
      ...ir,
      restrictionPolicy: {
        ...(ir['restrictionPolicy'] as object),
        sampleEffectiveFrom: 'separately_authorized_effective_time',
      },
    };
    expect(check(unsupported)).toContainEqual([
      'QUALIFICATION_POLICY_UNSUPPORTED',
      'ERROR',
      '/restrictionPolicy/sampleEffectiveFrom',
    ]);
  });

  it('leaves procedures that grant no qualification alone', () => {
    const ir = referenceIR();
    expect(
      check({ ...ir, qualificationScope: null, decisionRules: null, decisionAuthority: null }),
    ).toEqual([]);
    expect(check({ nodes: [] })).toEqual([]);
  });
});

describe('scopeIdentity', () => {
  const dims = [
    { dimension: 'supplier', canonicalKind: 'SUPPLIER', canonicalId: 'SUP-1' },
    { dimension: 'supplierSite', canonicalKind: 'SUPPLIER_SITE', canonicalId: 'SUP-1-SITE-1' },
    { dimension: 'receivingPlant', canonicalKind: 'RECEIVING_PLANT', canonicalId: 'PLANT-1' },
    { dimension: 'component', canonicalKind: 'COMPONENT_REVISION', canonicalId: 'PART-9/C' },
  ];

  it('splits the component revision and binds the key to the tenant', () => {
    const identity = scopeIdentity('tnt_a', dims);
    expect(identity).toMatchObject({
      supplierLegalEntityId: 'SUP-1',
      supplierSiteId: 'SUP-1-SITE-1',
      receivingPlantId: 'PLANT-1',
      subjectKind: 'COMPONENT_REVISION',
      subjectId: 'PART-9',
      subjectRevision: 'C',
    });
    expect(identity.identityKey).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(identityComplete(identity)).toBe(true);
    expect(scopeIdentity('tnt_b', dims).identityKey).not.toBe(identity.identityKey);
    expect(scopeIdentity('tnt_a', [...dims].reverse()).identityKey).toBe(identity.identityKey);
  });

  it('is incomplete without a dimension or a revision', () => {
    expect(identityComplete(scopeIdentity('tnt_a', dims.slice(1)))).toBe(false);
    const noRevision = dims.map((d) =>
      d.canonicalKind === 'COMPONENT_REVISION' ? { ...d, canonicalId: 'PART-9' } : d,
    );
    expect(identityComplete(scopeIdentity('tnt_a', noRevision))).toBe(false);
  });

  it('takes the subject kind the IR scope declares', () => {
    const family = scopeIdentity('tnt_a', dims, 'COMPONENT_FAMILY');
    expect(family).toMatchObject({ subjectKind: 'COMPONENT_FAMILY', subjectId: null });
    expect(identityComplete(family)).toBe(false);
  });

  it('is what the engine exposes', () => {
    expect(manufacturingQualificationEngine.scopeIdentity('tnt_a', dims)).toEqual(
      scopeIdentity('tnt_a', dims),
    );
    expect(manufacturingQualificationEngine.key).toBe('industry/manufacturing');
  });
});

describe('decisionView', () => {
  it('reads the permitted dispositions of the matched rule for the route', () => {
    expect(
      decisionView(referenceIR(), { matchedRuleIds: ['applicableQualityRisk'], route: 'ENHANCED' }),
    ).toEqual({
      route: 'ENHANCED',
      permittedDispositions: ['QUALIFIED_WITH_RESTRICTIONS'],
      subjectKind: 'COMPONENT_REVISION',
    });
    expect(
      decisionView(referenceIR(), {
        matchedRuleIds: ['verifiedOrdinaryContext'],
        route: 'STANDARD',
      })?.permittedDispositions,
    ).toEqual(['QUALIFIED']);
    expect(
      decisionView(referenceIR(), { matchedRuleIds: [], route: 'CONTEXT_REVIEW' })
        ?.permittedDispositions,
    ).toEqual([]);
  });

  it('fails closed on a route the matched rules do not produce or an unreadable IR', () => {
    expect(
      decisionView(referenceIR(), {
        matchedRuleIds: ['verifiedOrdinaryContext'],
        route: 'ENHANCED',
      }),
    ).toBeNull();
    expect(decisionView(referenceIR(), { matchedRuleIds: [], route: 'STANDARD' })).toBeNull();
    expect(decisionView({ nodes: [] }, { matchedRuleIds: [], route: 'STANDARD' })).toBeNull();
    expect(
      decisionView(
        { ...referenceIR(), decisionRules: null },
        { matchedRuleIds: [], route: 'STANDARD' },
      ),
    ).toBeNull();
  });
});
