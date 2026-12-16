import { describe, expect, it } from 'vitest';
import {
  EvidenceContractsSchema,
  ExceptionsSchema,
  FeaturesSchema,
  FormsSchema,
  PdlDocumentSchema,
  SlaSchema,
} from '../../src/index.js';
import { fullDocument, issues } from './support.js';

const CONTRACT = {
  key: 'batch-record',
  version: '1.0.0',
  title: 'Batch record',
  evidenceTypes: ['structured_value', 'document_reference'],
  fields: { lotId: { type: 'string', required: true }, expires: { type: 'datetime_utc' } },
  acceptableVerificationMethods: ['HUMAN_ATTESTED'],
  reviewerRole: 'qaLead',
  applicability: { scopeDimensions: ['component'], subjectRevisionRequired: true },
  freshness: { maxAgeDays: 30, expiryField: 'expires' },
  integrity: { hashRequired: true },
  'x-owner': 'quality',
};

const FORM = {
  id: 'batchForm',
  version: '1.0.0',
  title: 'Batch',
  fields: [
    { key: 'lotId', type: 'string', required: true, label: 'Lot', validation: { maxLength: 20 } },
    {
      key: 'grade',
      type: 'enum',
      values: ['A', 'B'],
      label: 'Grade',
      visibleWhen: 'lotId != null',
    },
  ],
};

const EXCEPTION = {
  classification: 'NONCONFORMANCE',
  severity: 'major',
  handler: 'review',
  waivable: true,
  waiver: { permits: ['containment'], approverRole: 'qaLead', maxDuration: 'P30D' },
};

describe('evidence contracts (§4.1.16)', () => {
  it('accepts an inline contract', () => {
    expect(issues(EvidenceContractsSchema, [CONTRACT])).toEqual([]);
  });

  it.each([
    [{ ...CONTRACT, key: 'Batch Record' }, 'INVALID_IDENTIFIER /0/key'],
    [{ ...CONTRACT, evidenceTypes: ['photo'] }, 'INVALID_ENUM_VALUE /0/evidenceTypes/0'],
    [{ ...CONTRACT, evidenceTypes: [] }, 'VALUE_OUT_OF_RANGE /0/evidenceTypes'],
    [
      { ...CONTRACT, acceptableVerificationMethods: ['NOT_VERIFIABLE_BY_CONFIGURED_METHOD'] },
      'INVALID_ENUM_VALUE /0/acceptableVerificationMethods/0',
    ],
    [
      { ...CONTRACT, acceptableVerificationMethods: ['HUMAN_ATTESTED', 'HUMAN_ATTESTED'] },
      'DUPLICATE_IDENTIFIER /0/acceptableVerificationMethods/1',
    ],
    [{ ...CONTRACT, freshness: { maxAgeDays: 0 } }, 'VALUE_OUT_OF_RANGE /0/freshness/maxAgeDays'],
    [
      { ...CONTRACT, applicability: { scopeDimensions: [] } },
      'REQUIRED_FIELD_MISSING /0/applicability/subjectRevisionRequired',
    ],
  ])('rejects %j', (contract, expected) => {
    expect(issues(EvidenceContractsSchema, [contract])).toEqual([expected]);
  });

  it('rejects the same key and version twice', () => {
    expect(issues(EvidenceContractsSchema, [CONTRACT, CONTRACT])).toEqual([
      'DUPLICATE_IDENTIFIER /1/key',
    ]);
    expect(issues(EvidenceContractsSchema, [CONTRACT, { ...CONTRACT, version: '1.1.0' }])).toEqual(
      [],
    );
  });
});

describe('forms (§4.1.17)', () => {
  it('accepts a form', () => {
    expect(issues(FormsSchema, [FORM])).toEqual([]);
  });

  it.each([
    [{ ...FORM, fields: [] }, 'VALUE_OUT_OF_RANGE /0/fields'],
    [
      { ...FORM, fields: [{ key: 'grade', type: 'enum', label: 'Grade' }] },
      'REQUIRED_FIELD_MISSING /0/fields/0/values',
    ],
    [
      { ...FORM, fields: [{ key: 'lot', type: 'string' }] },
      'REQUIRED_FIELD_MISSING /0/fields/0/label',
    ],
    [{ ...FORM, fields: [FORM.fields[0], FORM.fields[0]] }, 'DUPLICATE_IDENTIFIER /0/fields/1/key'],
    [
      { ...FORM, fields: [{ ...FORM.fields[0], validation: { maxLength: 5000 } }] },
      'VALUE_OUT_OF_RANGE /0/fields/0/validation/maxLength',
    ],
  ])('rejects %j', (form, expected) => {
    expect(issues(FormsSchema, [form])).toEqual([expected]);
  });

  it('rejects duplicate form IDs but allows a field named like a variable', () => {
    expect(issues(FormsSchema, [FORM, FORM])).toEqual(['DUPLICATE_IDENTIFIER /1/id']);
    const document = fullDocument({ forms: [FORM], variables: { lotId: { type: 'string' } } });
    expect(issues(PdlDocumentSchema, document)).toEqual([]);
  });
});

describe('exceptions, SLA and features (§4.1.18, S06-DR-021, S06-DR-022)', () => {
  it('accepts an exception with a waiver', () => {
    expect(issues(ExceptionsSchema, { batchDeviation: EXCEPTION })).toEqual([]);
  });

  it.each([
    [{ ...EXCEPTION, classification: 'DEFECT' }, 'INVALID_ENUM_VALUE /e/classification'],
    [{ ...EXCEPTION, severity: 'low' }, 'INVALID_ENUM_VALUE /e/severity'],
    [{ ...EXCEPTION, handler: undefined }, 'REQUIRED_FIELD_MISSING /e/handler'],
    [
      { ...EXCEPTION, waiver: { ...EXCEPTION.waiver, permits: [] } },
      'VALUE_OUT_OF_RANGE /e/waiver/permits',
    ],
    [
      { ...EXCEPTION, waiver: { ...EXCEPTION.waiver, maxDuration: 'P400D' } },
      'VALUE_OUT_OF_RANGE /e/waiver/maxDuration',
    ],
  ])('rejects %j', (exception, expected) => {
    const value = JSON.parse(JSON.stringify({ e: exception })) as unknown;
    expect(issues(ExceptionsSchema, value)).toEqual([expected]);
  });

  it('checks the SLA and feature containers', () => {
    expect(issues(SlaSchema, { target: 'P2D', escalations: [{ after: 'PT4H' }] })).toEqual([]);
    expect(issues(SlaSchema, { target: 'soon' })).toEqual(['INVALID_FIELD_TYPE /target']);
    expect(issues(FeaturesSchema, ['pdl.timers', 'pdl.compensation'])).toEqual([]);
    expect(issues(FeaturesSchema, ['pdl.loops'])).toEqual(['INVALID_ENUM_VALUE /0']);
  });
});
