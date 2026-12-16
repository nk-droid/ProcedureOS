import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { CANONICAL_ENUMS, SCOPED_QUALITY_CONTEXT_SCHEMA_V1 } from '@procedureos/contracts';

type Json = Record<string, unknown>;
const DIR = fileURLToPath(new URL('../../package/schemas/', import.meta.url));
const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));
const schemas = Object.fromEntries(
  files.map((f) => [f.replace(/\.json$/, ''), JSON.parse(readFileSync(DIR + f, 'utf8')) as Json]),
);
const ajv = new Ajv2020({
  strict: true,
  strictRequired: false,
  allErrors: true,
  allowUnionTypes: true,
});
addFormats.default(ajv);
const validators = Object.fromEntries(
  Object.entries(schemas).map(([ref, schema]) => [ref, ajv.compile(schema)]),
);
const valid = (ref: string, value: unknown): boolean => {
  const validate = validators[ref];
  if (validate === undefined) throw new Error(`no schema ${ref}`);
  return validate(value);
};
const props = (ref: string): Record<string, Json> =>
  (schemas[ref]?.['properties'] ?? {}) as Record<string, Json>;
const enumOf = (ref: string, field: string): unknown => props(ref)[field]?.['enum'];

const without = (value: Json, key: string): Json =>
  Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));

const ULID = '01JFD8ZQ4V6M0Z7K3T9W2C5B1A';
const context = (over: Json = {}): Json => ({
  state: 'known',
  scopeResolved: true,
  applicableUnresolvedFinding: true,
  requiredEffectivenessUnverified: true,
  nonWaivableBlocker: false,
  sourceFindingIds: ['NCR-204'],
  snapshotId: `css_${ULID}`,
  scopeVersion: `qsc_${ULID}`,
  ...over,
});
const route = (over: Json = {}): Json => ({
  route: 'ENHANCED',
  reasonCodes: ['APPLICABLE_UNRESOLVED_FINDING', 'EFFECTIVENESS_UNVERIFIED'],
  matchedRuleIds: ['applicableQualityRisk'],
  permittedDispositions: ['QUALIFIED_WITH_RESTRICTIONS'],
  obligationRevision: 1,
  decisionId: `dec_${ULID}`,
  ...over,
});
const doc = (over: Json = {}): Json => ({
  documentType: 'TAX_CERTIFICATE',
  issuer: 'Synthetic Revenue Office',
  issueDate: '2026-01-15',
  expiryDate: '2027-01-14',
  documentRef: 'eob_01JFD8ZQ4V6M0Z7K3T9W2C5B1A',
  appliesToSupplierId: 'SUP-ACME',
  appliesToSiteId: 'SUP-ACME-SITE-01',
  ...over,
});

describe('package schemas (T19-004)', () => {
  it('are JSON Schema 2020-12 documents with a urn $id matching the file name', () => {
    expect(files).toHaveLength(6);
    for (const [ref, schema] of Object.entries(schemas)) {
      expect(schema['$schema']).toBe('https://json-schema.org/draft/2020-12/schema');
      expect(schema['$id']).toBe(`urn:procedureos:schema:${ref}`);
    }
  });

  it('scoped-quality-context matches the S05 built-in fact schema (IF-14)', () => {
    const builtin = SCOPED_QUALITY_CONTEXT_SCHEMA_V1;
    const p = props('scoped-quality-context@1.0.0');
    expect(Object.keys(p).sort()).toEqual(Object.keys(builtin.fields).sort());
    for (const [name, spec] of Object.entries(builtin.fields)) {
      const type = p[name]?.['type'];
      const nullable = Array.isArray(type) && type.includes('null');
      expect([name, nullable]).toEqual([name, spec.nullable]);
    }
    expect(p['state']?.['enum']).toEqual(builtin.fields['state']?.values);
    const known = (schemas['scoped-quality-context@1.0.0']?.['allOf'] as Json[])[0]?.['then'];
    expect(Object.keys((known as Json)['properties'] as Json).sort()).toEqual(
      [...builtin.knownRequires.nonNullFields].sort(),
    );
  });

  it('scoped-quality-context accepts every state and rejects non-boolean values', () => {
    const ref = 'scoped-quality-context@1.0.0';
    const unknownish = {
      scopeResolved: null,
      applicableUnresolvedFinding: null,
      requiredEffectivenessUnverified: null,
      nonWaivableBlocker: null,
      sourceFindingIds: null,
    };
    expect(valid(ref, context())).toBe(true);
    for (const state of ['unknown', 'stale', 'conflict']) {
      expect(valid(ref, context({ state, ...unknownish }))).toBe(true);
    }
    expect(valid(ref, context({ applicableUnresolvedFinding: 'yes' }))).toBe(false);
    expect(valid(ref, context({ nonWaivableBlocker: 0 }))).toBe(false);
    expect(valid(ref, context({ scopeResolved: null }))).toBe(false);
    expect(valid(ref, context({ sourceFindingIds: [] }))).toBe(false);
    const ids = Array.from({ length: 101 }, (_, i) => `NCR-${String(1000 + i)}`);
    expect(valid(ref, context({ sourceFindingIds: ids.slice(0, 100) }))).toBe(true);
    expect(valid(ref, context({ sourceFindingIds: ids }))).toBe(false);
    expect(valid(ref, context({ snapshotId: 'snap-1' }))).toBe(false);
  });

  it('qualification-route permits only the four routes and two dispositions', () => {
    const ref = 'qualification-route@1.0.0';
    expect(enumOf(ref, 'route')).toEqual(CANONICAL_ENUMS.DecisionRoute);
    expect(valid(ref, route())).toBe(true);
    expect(valid(ref, route({ route: 'STANDARD', permittedDispositions: ['QUALIFIED'] }))).toBe(
      true,
    );
    expect(valid(ref, route({ route: 'QUARANTINE' }))).toBe(false);
    expect(valid(ref, route({ permittedDispositions: ['ON_HOLD'] }))).toBe(false);
    expect(valid(ref, route({ route: 'HOLD', permittedDispositions: ['QUALIFIED'] }))).toBe(false);
    expect(
      valid(
        ref,
        route({
          route: 'CONTEXT_REVIEW',
          reasonCodes: ['NO_RULE_MATCHED'],
          permittedDispositions: [],
        }),
      ),
    ).toBe(true);
    expect(valid(ref, route({ reasonCodes: [] }))).toBe(false);
    expect(valid(ref, route({ matchedRuleIds: [] }))).toBe(false);
  });

  it('supplier-profile has the MFG-001 fields; profileStatus is a summary only', () => {
    const ref = 'supplier-profile@1.0.0';
    const profile = {
      supplierId: 'SUP-ACME',
      legalName: 'Acme Industrial Components Ltd (SYNTHETIC)',
      registrationId: 'SYN-REG-0001',
      sites: [
        {
          siteId: 'SUP-ACME-SITE-01',
          displayName: 'Acme Site A',
          country: 'DE',
          addressLine: '1 Synthetic Way',
        },
      ],
      category: 'COMPONENT',
      declaredCriticality: 'medium',
      riskClass: 'R2_MEDIUM',
      profileStatus: 'ACTIVE',
      ownerAccountId: 'persona-procurement',
    };
    expect(valid(ref, profile)).toBe(true);
    expect(String(props(ref)['profileStatus']?.['description'])).toMatch(/summary only/i);
    expect(valid(ref, { ...profile, sites: [{ ...profile.sites[0], country: 'Germany' }] })).toBe(
      false,
    );
    expect(valid(ref, { ...profile, supplierId: 'acme' })).toBe(false);
    expect(valid(ref, without(profile, 'ownerAccountId'))).toBe(false);
  });

  it('supplier-document requires issuer, dates and reviewer per type, never a verified flag', () => {
    const ref = 'supplier-document@1.0.0';
    for (const documentType of enumOf(ref, 'documentType') as string[]) {
      const other = documentType === 'OTHER' ? { otherTypeKey: 'export-licence' } : {};
      expect(valid(ref, doc({ documentType, ...other }))).toBe(true);
      expect(valid(ref, without(doc({ documentType, ...other }), 'issuer'))).toBe(false);
    }
    expect(valid(ref, doc({ documentType: 'REGISTRATION_CERTIFICATE', expiryDate: null }))).toBe(
      true,
    );
    expect(valid(ref, doc({ expiryDate: null }))).toBe(false);
    expect(valid(ref, doc({ documentType: 'OTHER' }))).toBe(false);
    expect(valid(ref, doc({ otherTypeKey: 'export-licence' }))).toBe(false);
    expect(valid(ref, doc({ issueDate: '15/01/2026' }))).toBe(false);
    expect(valid(ref, doc({ verified: true }))).toBe(false);
    const verification = {
      method: 'HUMAN_ATTESTED',
      acceptance: 'ACCEPTED',
      checks: [{ dimension: 'supplierSite', result: 'PASS' }],
    };
    expect(valid(ref, doc({ verification }))).toBe(false);
    expect(
      valid(
        ref,
        doc({ verification: { ...verification, reviewerAccountId: 'persona-compliance' } }),
      ),
    ).toBe(true);
    const v = props(ref)['verification']?.['properties'] as Record<string, Json>;
    expect(v['method']?.['enum']).toEqual(CANONICAL_ENUMS.EvidenceVerificationMethod);
    expect(v['acceptance']?.['enum']).toEqual(CANONICAL_ENUMS.EvidenceAcceptance);
  });

  it('finding and CAPA records use the FindingDomainState values', () => {
    const finding = 'quality-finding-record@1.0.0';
    const capa = 'capa-record@1.0.0';
    expect(enumOf(finding, 'dispositionState')).toEqual(CANONICAL_ENUMS.FindingDisposition);
    expect(enumOf(finding, 'containmentState')).toEqual(CANONICAL_ENUMS.FindingContainment);
    expect(enumOf(capa, 'correctiveActionState')).toEqual(CANONICAL_ENUMS.FindingCorrectiveAction);
    expect(enumOf(capa, 'effectivenessState')).toEqual(CANONICAL_ENUMS.FindingEffectiveness);
    const ncr = {
      findingId: 'NCR-204',
      recordType: 'NCR',
      supplierId: 'SUP-ACME',
      supplierSiteId: 'SUP-ACME-SITE-01',
      receivingPlantId: 'NS-PLANT-01',
      componentId: 'BRK-17',
      componentRevision: 'C',
      batchIds: ['LOT-2611-047'],
      severity: 'MAJOR',
      nonWaivable: false,
      dispositionState: 'OPEN',
      containmentState: 'IN_PROGRESS',
      detectedAt: '2026-11-26T09:30:00Z',
      inspectionRef: 'INSP-311',
    };
    expect(valid(finding, ncr)).toBe(true);
    expect(valid(finding, { ...ncr, supplierId: null, supplierSiteId: null })).toBe(true);
    expect(valid(finding, { ...ncr, nonWaivable: 'false' })).toBe(false);
    const lots = Array.from({ length: 21 }, (_, i) => `LOT-${String(100 + i)}`);
    expect(valid(finding, { ...ncr, batchIds: lots })).toBe(false);
    expect(valid(finding, { ...ncr, dispositionState: 'Done' })).toBe(false);
    const record = {
      capaId: 'CAPA-88',
      findingIds: ['NCR-204'],
      rootCauseHypothesis: 'Worn boring tool on line 3 (synthetic).',
      containmentAction: 'Sort and quarantine LOT-2611-047.',
      correctiveAction: 'Replace tool and add a tool-life counter.',
      preventiveAction: 'Add bore checks to the control plan.',
      correctiveActionState: 'IMPLEMENTED',
      effectivenessState: 'PENDING_VERIFICATION',
      effectivenessMethod: 'REINSPECTION',
      effectivenessWindowDays: 30,
      ownerAccountId: 'persona-supplier-quality',
      jiraStatusCategory: 'done',
    };
    expect(valid(capa, record)).toBe(true);
    expect(valid(capa, { ...record, findingIds: [] })).toBe(false);
    expect(valid(capa, { ...record, effectivenessWindowDays: 366 })).toBe(false);
  });
});
