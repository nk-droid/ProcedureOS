import { describe, expect, it } from 'vitest';
import {
  fixedDurationSeconds,
  I18nSchema,
  ImportsSchema,
  MetadataSchema,
  PoliciesSchema,
  RolesSchema,
} from '../../src/index.js';
import { issues } from './support.js';

const SNAPSHOT = 'snp_01JF000000000000000000000A';
const HASH = `sha256:${'a'.repeat(64)}`;

describe('roles (§4.1.6)', () => {
  it('accepts a role bound to a role mapping', () => {
    const roles = { inspector: { binding: 'role-mapping:quality-inspector', minMembers: 2 } };
    expect(issues(RolesSchema, roles)).toEqual([]);
  });

  it.each([
    [{ binding: 'group:inspectors' }, 'INVALID_VERSIONED_REF /qa/binding'],
    [{ binding: 'role-mapping:qa', minMembers: 0 }, 'VALUE_OUT_OF_RANGE /qa/minMembers'],
    [{ binding: 'role-mapping:qa', minMembers: 101 }, 'VALUE_OUT_OF_RANGE /qa/minMembers'],
    [{ binding: 'role-mapping:qa', minMembers: 1.5 }, 'INVALID_FIELD_TYPE /qa/minMembers'],
    [{}, 'REQUIRED_FIELD_MISSING /qa/binding'],
  ])('rejects %j', (role, expected) => {
    expect(issues(RolesSchema, { qa: role })).toEqual([expected]);
  });
});

describe('policies (§4.1.7)', () => {
  it('accepts every policy block', () => {
    const policies = {
      approvalAuthority: {
        requesterSelfApproval: 'forbidden',
        authorPublisherSeparation: 'required',
      },
      activatedObligations: {
        retirement: 'explicit_authorized_disposition',
        preserveOriginalDecision: true,
        defaultLifecycle: 'qualification_condition',
      },
      waivers: { requireExpiry: true, maxDuration: 'P52W', approverRole: 'qaLead' },
      separationOfDuties: [
        { id: 'sod1', kind: 'distinct_performers', nodes: ['inspect', 'approve'] },
      ],
    };
    expect(issues(PoliciesSchema, policies)).toEqual([]);
  });

  it.each([
    [{ waivers: { maxDuration: 'P366D' } }, 'VALUE_OUT_OF_RANGE /waivers/maxDuration'],
    [{ waivers: { maxDuration: 'P1Y' } }, 'INVALID_FIELD_TYPE /waivers/maxDuration'],
    [{ waivers: { requireExpiry: false } }, 'INVALID_ENUM_VALUE /waivers/requireExpiry'],
    [
      { activatedObligations: { retirement: 'auto' } },
      'INVALID_ENUM_VALUE /activatedObligations/retirement',
    ],
    [
      { approvalAuthority: { requesterSelfApproval: 'maybe' } },
      'INVALID_ENUM_VALUE /approvalAuthority/requesterSelfApproval',
    ],
    [{ escalation: {} }, 'UNKNOWN_FIELD /escalation'],
    [
      { separationOfDuties: [{ id: 's', kind: 'distinct_performers', nodes: ['a'] }] },
      'VALUE_OUT_OF_RANGE /separationOfDuties/0/nodes',
    ],
  ])('rejects %j', (policies, expected) => {
    expect(issues(PoliciesSchema, policies)).toEqual([expected]);
  });

  it('reports duplicate separation-of-duties IDs', () => {
    const rule = { id: 'sod', kind: 'distinct_performers', nodes: ['a', 'b'] };
    expect(issues(PoliciesSchema, { separationOfDuties: [rule, rule] })).toEqual([
      'DUPLICATE_IDENTIFIER /separationOfDuties/1/id',
    ]);
  });

  it('measures fixed-length durations', () => {
    expect(fixedDurationSeconds('P1W2DT3H4M5.5S')).toBe(604_800 + 172_800 + 10_800 + 240 + 5.5);
    expect(fixedDurationSeconds('P365D')).toBe(31_536_000);
    expect(fixedDurationSeconds('P1M')).toBeNull();
    expect(fixedDurationSeconds('P')).toBeNull();
    expect(fixedDurationSeconds('PT')).toBeNull();
  });
});

describe('imports (§4.1.2, S06-DR-025)', () => {
  const core = { package: 'procedureos.core', version: '1.1.0', integrity: HASH };

  it('accepts explicit and deferred integrity', () => {
    const deferred = {
      package: 'procedureos.manufacturing',
      version: '1.0.0',
      integrity: 'resolved-and-recorded-at-publication',
      as: 'mfg',
    };
    expect(issues(ImportsSchema, [core, deferred])).toEqual([]);
  });

  it.each([
    [{ ...core, package: 'core' }, 'INVALID_IDENTIFIER /0/package'],
    [{ ...core, version: '^1.1.0' }, 'INVALID_FIELD_TYPE /0/version'],
    [{ ...core, integrity: 'sha256:ABC' }, 'INVALID_FIELD_TYPE /0/integrity'],
    [{ ...core, as: 'Core' }, 'INVALID_IDENTIFIER /0/as'],
    [{ package: 'procedureos.core', version: '1.1.0' }, 'REQUIRED_FIELD_MISSING /0/integrity'],
  ])('rejects %j', (entry, expected) => {
    expect(issues(ImportsSchema, [entry])).toEqual([expected]);
  });

  it('rejects duplicates and more than 20 imports', () => {
    expect(issues(ImportsSchema, [core, { ...core, version: '1.2.0' }])).toEqual([
      'DUPLICATE_IDENTIFIER /1/package',
    ]);
    const many = Array.from({ length: 21 }, (_, i) => ({ ...core, package: `p${String(i)}.core` }));
    expect(issues(ImportsSchema, many)).toEqual(['LIMIT_EXCEEDED ']);
  });
});

describe('metadata and provenance (§4.1.19)', () => {
  it('accepts every provenance form', () => {
    const metadata = {
      owner: { role: 'qaLead' },
      tags: ['release'],
      sourceRefs: [
        { sourceId: 'src_01JF000000000000000000000A', snapshotId: SNAPSHOT, version: '7' },
      ],
      sourceMap: {
        entries: [
          {
            pointer: '/steps/0',
            clauses: [
              'source-clause:SOP-12.4',
              'config:release.threshold',
              {
                clause: 'source-clause:SOP-12.4',
                snapshot: SNAPSHOT,
                span: { start: 0, end: 12 },
                grounding: 'EXPLICIT_SOURCE',
                note: 'verbatim',
              },
            ],
          },
        ],
      },
      origin: 'EXTRACTION',
      'x-pos-extraction': { run: 1 },
    };
    expect(issues(MetadataSchema, metadata)).toEqual([]);
  });

  it.each([
    [{ origin: 'IMPORTED' }, 'INVALID_ENUM_VALUE /origin'],
    [{ tags: Array.from({ length: 21 }, () => 't') }, 'LIMIT_EXCEEDED /tags'],
    [{ tags: ['x'.repeat(51)] }, 'LIMIT_EXCEEDED /tags/0'],
    [{ owner: { role: 'QA' } }, 'INVALID_IDENTIFIER /owner/role'],
    [
      { sourceRefs: [{ sourceId: 'src_1', snapshotId: SNAPSHOT, version: '1' }] },
      'INVALID_FIELD_TYPE /sourceRefs/0/sourceId',
    ],
    [
      { sourceMap: { entries: [{ pointer: 'steps/0', clauses: [] }] } },
      'INVALID_FIELD_TYPE /sourceMap/entries/0/pointer',
    ],
    [
      { sourceMap: { entries: [{ pointer: '', clauses: ['clause:1'] }] } },
      'INVALID_VERSIONED_REF /sourceMap/entries/0/clauses/0',
    ],
    [
      {
        sourceMap: {
          entries: [
            { pointer: '', clauses: [{ clause: 'source-clause:a', span: { start: 5, end: 1 } }] },
          ],
        },
      },
      'VALUE_OUT_OF_RANGE /sourceMap/entries/0/clauses/0/span/end',
    ],
    [
      {
        sourceMap: {
          entries: [
            {
              pointer: '',
              clauses: [{ clause: 'source-clause:a', snapshot: 'src_01JF000000000000000000000A' }],
            },
          ],
        },
      },
      'INVALID_FIELD_TYPE /sourceMap/entries/0/clauses/0/snapshot',
    ],
    [{ owner: 'qa' }, 'INVALID_FIELD_TYPE /owner'],
  ])('rejects %j', (metadata, expected) => {
    expect(issues(MetadataSchema, metadata)).toEqual([expected]);
  });
});

describe('i18n (S06-DR-024)', () => {
  it('accepts label bundles', () => {
    const i18n = { defaultLocale: 'en-US', bundles: { 'de-DE': { name: 'Charge freigeben' } } };
    expect(issues(I18nSchema, i18n)).toEqual([]);
  });

  it('limits locales, label length and keys', () => {
    const bundles = Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`l${String(i)}`, {}]));
    expect(issues(I18nSchema, { bundles })).toEqual(['LIMIT_EXCEEDED /bundles']);
    expect(issues(I18nSchema, { bundles: { en: { name: 'x'.repeat(4001) } } })).toEqual([
      'LIMIT_EXCEEDED /bundles/en/name',
    ]);
    expect(issues(I18nSchema, { locales: [] })).toEqual(['UNKNOWN_FIELD /locales']);
  });
});
