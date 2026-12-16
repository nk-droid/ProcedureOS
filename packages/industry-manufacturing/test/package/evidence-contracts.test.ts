import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { EvidenceContractDefinition } from '../../src/package-loader/evidence-contract.js';
import { assess, type RunContext, type Submission } from './support/evidence-oracle.js';

const DIR = fileURLToPath(new URL('../../package/evidence/', import.meta.url));
const CLAUSE_MAP = fileURLToPath(
  new URL(
    '../../../../fixtures/manufacturing/sources/confluence/sop-sq-001/clause-map.v1.0.yaml',
    import.meta.url,
  ),
);
const raw = Object.fromEntries(
  readdirSync(DIR)
    .filter((f) => f.endsWith('@1.0.0.yaml'))
    .map((f) => [`evidence:${f.replace(/\.yaml$/, '')}`, parse(readFileSync(DIR + f, 'utf8'))]),
) as Record<string, unknown>;
const contracts = Object.fromEntries(
  Object.entries(raw).map(([ref, value]) => [ref, EvidenceContractDefinition.parse(value)]),
);
const contract = (key: string) => {
  const found = contracts[`evidence:${key}@1.0.0`];
  if (found === undefined) throw new Error(`no contract ${key}`);
  return found;
};

/** Design §3.4.4: scope binding, reviewer role mapping and clauses per contract. */
const TABLE = {
  'supplier-identity': ['supplier,supplierSite', 'compliance', 'SQ-3.1,SQ-3.2'],
  'scoped-containment': [
    'supplier,supplierSite,receivingPlant,component,revision',
    'supplier-quality',
    'SQ-5.1',
  ],
  'quality-review': [
    'supplier,supplierSite,receivingPlant,component,revision',
    'supplier-quality',
    'SQ-5.2',
  ],
  'compliance-review': ['supplier,supplierSite', 'compliance', 'SQ-5.2'],
  'restricted-disposition': [
    'supplier,supplierSite,receivingPlant,component,revision',
    'qualification-control-owner',
    'SQ-5.3,SQ-5.4',
  ],
  'capa-effectiveness': ['supplierSite,component,revision', 'supplier-quality', 'SQ-5.4'],
} as const;

const SCOPE = {
  supplier: 'SUP-ACME',
  supplierSite: 'SUP-ACME-SITE-01',
  receivingPlant: 'NS-PLANT-01',
  component: 'BRK-17',
  revision: 'C',
};
const CTX: RunContext = {
  scope: SCOPE,
  evaluationTime: '2026-12-18T10:00:00Z',
  effectiveFrom: '2026-12-18T10:00:00Z',
  qualityContext: { sourceFindingIds: ['NCR-204'] },
  roleMembers: { 'role-mapping:supplier-quality': ['persona-u2'] },
  reviewer: 'persona-u2',
};
const accepted = (fields: Record<string, unknown>): Submission => ({
  method: 'HUMAN_ATTESTED',
  acceptance: 'ACCEPTED',
  integrity: 'PASS',
  fields,
});
const scopeFields = {
  supplierId: 'SUP-ACME',
  supplierSiteId: 'SUP-ACME-SITE-01',
  receivingPlantId: 'NS-PLANT-01',
  componentId: 'BRK-17',
  componentRevision: 'C',
};
const containment = {
  ...scopeFields,
  findingRefs: ['NCR-204'],
  containmentActions: 'Sorted and quarantined LOT-2611-047 at the receiving plant.',
  suspectBatchIds: ['LOT-2611-047'],
  quarantinedQuantity: 480,
  sortInspectionReportRef: 'eob_01JFD8ZQ4V6M0Z7K3T9W2C5B1A',
  containmentEffectiveAt: '2026-12-10T08:00:00Z',
  containmentStatus: 'CONTAINED',
};
const document = (documentType: string, expiryDate: string | null) => ({
  documentType,
  issuer: 'Synthetic Registry Office',
  issueDate: '2026-01-15',
  expiryDate,
  documentRef: 'eob_01JFD8ZQ4V6M0Z7K3T9W2C5B1B',
  appliesToSupplierId: 'SUP-ACME',
  appliesToSiteId: 'SUP-ACME-SITE-01',
});
const identity = {
  legalName: 'Acme Industrial Components Ltd (SYNTHETIC)',
  registrationId: 'SYN-REG-0001',
  appliesToSupplierId: 'SUP-ACME',
  appliesToSiteId: 'SUP-ACME-SITE-01',
  documents: [
    document('REGISTRATION_CERTIFICATE', null),
    document('TAX_CERTIFICATE', '2027-01-14'),
    document('BANK_VERIFICATION', null),
  ],
};
const disposition = {
  ...scopeFields,
  permittedUse: 'PILOT_SUPPLY_ONLY',
  receivingInspectionRequired: true,
  namedQualityOwnerAccountId: 'persona-u2',
  requestedValidityDays: 7,
  openFindingRefs: ['NCR-204'],
  followUpCaseRef: 'CAPA-88',
  followUpOwnerAccountId: 'persona-u3',
  followUpDueDate: '2026-12-25',
  breachPolicy: 'HOLD_AND_REQUALIFY',
  rationale: 'Open NCR-204 is contained; CAPA-88 effectiveness is still pending (synthetic).',
};

describe('evidence contracts v1.0 (T19-005)', () => {
  it('declares the six contracts of design §3.4.4 in the S12 definition shape', () => {
    expect(Object.keys(contracts).sort()).toEqual(
      Object.keys(TABLE)
        .map((k) => `evidence:${k}@1.0.0`)
        .sort(),
    );
    for (const [ref, c] of Object.entries(contracts)) expect(c.ref).toBe(ref);
  });

  it('binds scope, reviewer authority and clauses as in the design table', () => {
    const map = parse(readFileSync(CLAUSE_MAP, 'utf8')) as {
      clauses: { clause: string; artifacts?: string[] }[];
    };
    for (const [key, [dims, role, clauses]] of Object.entries(TABLE)) {
      const c = contract(key);
      expect([key, c.scopeBinding.dimensions.map((d) => d.dimension).join(',')]).toEqual([
        key,
        dims,
      ]);
      expect([key, c.verification.reviewerAuthority.roleBinding]).toEqual([
        key,
        `role-mapping:${role}`,
      ]);
      const cited = map.clauses
        .filter((e) => (e.artifacts ?? []).includes(`evidence:${key}@1.0.0`))
        .map((e) => e.clause);
      expect([key, cited.join(',')]).toEqual([key, clauses]);
    }
  });

  it('never lets SUBMITTED_UNVERIFIED or NOT_VERIFIABLE satisfy a contract', () => {
    for (const c of Object.values(contracts)) {
      expect(c.verification.acceptableMethods).not.toContain('SUBMITTED_UNVERIFIED');
      expect(c.verification.acceptableMethods).not.toContain('NOT_VERIFIABLE_BY_CONFIGURED_METHOD');
    }
    const tampered = structuredClone(raw['evidence:scoped-containment@1.0.0']) as {
      verification: { acceptableMethods: string[] };
    };
    tampered.verification.acceptableMethods.push('SUBMITTED_UNVERIFIED');
    const parsed = EvidenceContractDefinition.safeParse(tampered);
    expect(parsed.success ? [] : parsed.error.issues.map((i) => i.message)).toEqual([
      'SUBMITTED_UNVERIFIED never satisfies a contract',
    ]);
    const unverified = { ...accepted(containment), method: 'SUBMITTED_UNVERIFIED' };
    expect(assess(contract('scoped-containment'), unverified, CTX).outcome).toBe(
      'EVIDENCE_NOT_ACCEPTED',
    );
  });

  it('rejects SOURCE_CONFIRMED without a verifier and claims from undeclared fields', () => {
    const c = structuredClone(raw['evidence:compliance-review@1.0.0']) as {
      verification: { acceptableMethods: string[] };
      scopeBinding: { dimensions: { claimFrom: string }[] };
    };
    c.verification.acceptableMethods.push('SOURCE_CONFIRMED');
    const first = c.scopeBinding.dimensions[0];
    if (first !== undefined) first.claimFrom = 'fields.siteCode';
    const parsed = EvidenceContractDefinition.safeParse(c);
    expect(parsed.success ? [] : parsed.error.issues.map((i) => i.message)).toEqual([
      'SOURCE_CONFIRMED needs a declared verifier',
      'fields.siteCode is not a field',
    ]);
  });

  it('accepts valid evidence and classifies wrong scope as EVIDENCE_NOT_APPLICABLE (S19-AC-018)', () => {
    expect(assess(contract('scoped-containment'), accepted(containment), CTX).outcome).toBe(
      'SATISFIED',
    );
    const wrongSite = { ...containment, supplierSiteId: 'SUP-ACME-SITE-02' };
    expect(assess(contract('scoped-containment'), accepted(wrongSite), CTX)).toEqual({
      outcome: 'EVIDENCE_NOT_APPLICABLE',
      integrity: 'PASS',
      reasons: ['supplierSite'],
    });
    const certificate = {
      qualificationRequestRef: 'QR-101',
      qualityCertification: {
        ...document('QUALITY_CERTIFICATION', '2027-06-30'),
        appliesToSiteId: 'SUP-ACME-SITE-02',
      },
      outcome: 'COMPLIANT',
    };
    expect(assess(contract('compliance-review'), accepted(certificate), CTX).outcome).toBe(
      'EVIDENCE_NOT_APPLICABLE',
    );
  });

  it('keeps integrity apart from acceptance for hash-only evidence', () => {
    const hashOnly: Submission = {
      method: 'SUBMITTED_UNVERIFIED',
      acceptance: 'PENDING',
      integrity: 'PASS',
      fields: identity,
    };
    expect(assess(contract('supplier-identity'), hashOnly, CTX)).toEqual({
      outcome: 'EVIDENCE_NOT_ACCEPTED',
      integrity: 'PASS',
      reasons: ['SUBMITTED_UNVERIFIED'],
    });
  });

  it('handles expiry, non-expiring documents and containment age', () => {
    expect(assess(contract('supplier-identity'), accepted(identity), CTX).outcome).toBe(
      'SATISFIED',
    );
    const expired = {
      ...identity,
      documents: [...identity.documents.slice(0, 2), document('BANK_VERIFICATION', '2026-12-01')],
    };
    expect(assess(contract('supplier-identity'), accepted(expired), CTX).outcome).toBe(
      'EVIDENCE_EXPIRED',
    );
    const noBank = { ...identity, documents: identity.documents.slice(0, 2) };
    expect(assess(contract('supplier-identity'), accepted(noBank), CTX).outcome).toBe(
      'EVIDENCE_INVALID',
    );
    const stale = { ...containment, containmentEffectiveAt: '2026-11-01T08:00:00Z' };
    expect(assess(contract('scoped-containment'), accepted(stale), CTX).outcome).toBe(
      'EVIDENCE_EXPIRED',
    );
    const missed = { ...containment, findingRefs: ['NCR-219'] };
    expect(assess(contract('scoped-containment'), accepted(missed), CTX)).toMatchObject({
      outcome: 'EVIDENCE_INVALID',
      reasons: ['coversApplicableFindings'],
    });
  });

  it('limits a restricted disposition to 7 days and a follow-up due within them', () => {
    const c = contract('restricted-disposition');
    expect(assess(c, accepted(disposition), CTX).outcome).toBe('SATISFIED');
    expect(assess(c, accepted({ ...disposition, requestedValidityDays: 8 }), CTX)).toMatchObject({
      outcome: 'EVIDENCE_INVALID',
      reasons: ['requestedValidityDays is above 7'],
    });
    expect(
      assess(c, accepted({ ...disposition, followUpDueDate: '2026-12-26' }), CTX),
    ).toMatchObject({ outcome: 'EVIDENCE_INVALID', reasons: ['followUpWithinValidity'] });
    expect(
      assess(c, accepted({ ...disposition, namedQualityOwnerAccountId: 'persona-u3' }), CTX),
    ).toMatchObject({ outcome: 'EVIDENCE_INVALID', reasons: ['ownerIsSupplierQuality'] });
  });
});

describe('first-article inspection contract v1.1.0 (T19-024)', () => {
  it('parses in the S12 definition shape and binds the exact scope', () => {
    const file = readdirSync(DIR).find((f) => f.startsWith('first-article-inspection@1.1.0'));
    expect(file).toBeDefined();
    const def = EvidenceContractDefinition.parse(parse(readFileSync(DIR + String(file), 'utf8')));
    expect(def.ref).toBe('evidence:first-article-inspection@1.1.0');
    expect(def.scopeBinding.match).toBe('EXACT');
    expect(def.scopeBinding.dimensions.map((d) => d.dimension)).toEqual([
      'supplier',
      'supplierSite',
      'receivingPlant',
      'component',
      'revision',
    ]);
    for (const field of ['drawingRevision', 'checklistRevision', 'gaugeCalibrationRefs']) {
      expect(Object.keys(def.fields)).toContain(field);
    }
  });
});
