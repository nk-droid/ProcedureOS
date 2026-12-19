import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildEventRegistry } from '../event-registry.js';
import {
  AbandonProcedureDraftPayload,
  ArchiveProcedurePayload,
  CreateProcedureDraftPayload,
  CreateProcedurePayload,
  DEFAULT_GATE_POLICY,
  DEFAULT_REVIEW_POLICY,
  GetProcedureDraftParams,
  GetProcedureParams,
  ListProcedureDraftsParams,
  ListProcedureDraftsResult,
  ProcedureDraftView,
  GateResult,
  ListProceduresParams,
  PROCEDURE_EVENTS,
  PUBLICATION_GATE_CODES,
  PublicationGatePolicy,
  PublishProcedureVersionPayload,
  RecordProcedureReviewPayload,
  ReviewPolicy,
  SaveProcedureDraftPayload,
  SubmitProcedureForReviewPayload,
  SuspendProcedureVersionPayload,
  UpdateProcedureMetadataPayload,
  semverSort,
  zProcedureKey,
} from './index.js';

const ULID = '01JF0000000000000000000009';
const DRF = `drf_${ULID}`;
const PRC = `prc_${ULID}`;
const PV = `pv_${ULID}`;
const HASH = `sha256:${'a'.repeat(64)}`;
const NOW = '2026-12-16T10:00:00.000Z';

const SCHEMAS = {
  CreateProcedurePayload,
  UpdateProcedureMetadataPayload,
  ArchiveProcedurePayload,
  ListProceduresParams,
  CreateProcedureDraftPayload,
  SaveProcedureDraftPayload,
  GetProcedureDraftParams,
  ProcedureDraftView,
  ListProcedureDraftsParams,
  ListProcedureDraftsResult,
  AbandonProcedureDraftPayload,
  SubmitProcedureForReviewPayload,
  RecordProcedureReviewPayload,
  PublishProcedureVersionPayload,
  SuspendProcedureVersionPayload,
  ReviewPolicy,
  PublicationGatePolicy,
  GateResult,
};

describe('JSON Schema snapshot (T09-001)', () => {
  it.each(Object.entries(SCHEMAS))('%s keeps its shape', (_name, schema) => {
    expect(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' })).toMatchSnapshot();
  });
});

describe('draft documents', () => {
  it('keeps unknown keys unchanged (S09-AC-002 precondition)', () => {
    const document = {
      pdlVersion: '1.0',
      key: 'supplier.qualification',
      futureField: { nested: [1, 'two', { three: true }] },
      'x-vendor': 'kept',
    };
    const parsed = SaveProcedureDraftPayload.parse({
      draftId: DRF,
      document,
      saveKind: 'EXPLICIT',
    });
    expect(parsed.document).toEqual(document);
  });

  it('rejects a document that is not an object or exceeds 2 MiB', () => {
    const save = (document: unknown) =>
      SaveProcedureDraftPayload.safeParse({ draftId: DRF, document, saveKind: 'AUTOSAVE' });
    expect(save([1, 2]).success).toBe(false);
    expect(save('text').success).toBe(false);
    expect(save({ big: 'x'.repeat(2_100_000) }).success).toBe(false);
  });

  it('carries decimals as strings and leaves numbers to the PDL schema', () => {
    const document = { inputs: { limit: '12.50' } };
    expect(
      SaveProcedureDraftPayload.parse({ draftId: DRF, document, saveKind: 'EXPLICIT' }).document,
    ).toEqual(document);
  });
});

describe('payloads reject identity fields (S02-DR-008)', () => {
  it.each([
    ['createProcedure', CreateProcedurePayload, { key: 'a.b', name: 'N' }],
    [
      'saveProcedureDraft',
      SaveProcedureDraftPayload,
      { draftId: DRF, document: {}, saveKind: 'EXPLICIT' },
    ],
    [
      'publishProcedureVersion',
      PublishProcedureVersionPayload,
      { versionId: PV, candidateHash: HASH },
    ],
    ['archiveProcedure', ArchiveProcedurePayload, { procedureId: PRC }],
  ] as const)('%s', (_name, schema, valid) => {
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse({ ...valid, tenantId: 'tnt_x' }).success).toBe(false);
    expect(schema.safeParse({ ...valid, accountId: 'acc' }).success).toBe(false);
  });
});

describe('procedure key (S09-DR-001)', () => {
  it.each(['supplier-qualification', 'a.b.c', 'qms.supplier-qual'])('accepts %s', (key) => {
    expect(zProcedureKey.safeParse(key).success).toBe(true);
  });
  it.each([
    'Supplier.Qual',
    '1abc',
    'a..b',
    'a.',
    'a_b',
    '',
    'a.b.c.d.e.f.g.h.i',
    `a${'b'.repeat(128)}`,
  ])('rejects %s', (key) => {
    expect(zProcedureKey.safeParse(key).success).toBe(false);
  });
});

describe('semver and submission', () => {
  it('sorts numerically and rejects non-strict versions', () => {
    expect(semverSort('1.10.2')).toEqual([1, 10, 2]);
    expect(semverSort('01.0.0')).toBeNull();
    expect(semverSort('1.0')).toBeNull();
    expect(semverSort('1.0.0-rc1')).toBeNull();
  });

  it('accepts a submission with fixed effectivity and rejects a bad one', () => {
    const base = {
      draftId: DRF,
      semver: '1.0.0',
      releaseNotes: 'First release',
      effectivity: { effectiveFrom: { mode: 'FIXED', at: NOW } },
      applicability: { kind: 'ALL_SCOPES' },
    };
    expect(SubmitProcedureForReviewPayload.safeParse(base).success).toBe(true);
    expect(SubmitProcedureForReviewPayload.safeParse({ ...base, semver: '1.0' }).success).toBe(
      false,
    );
    expect(
      SubmitProcedureForReviewPayload.safeParse({
        ...base,
        applicability: { kind: 'DIMENSIONS', constraints: [] },
      }).success,
    ).toBe(false);
  });
});

describe('policies and gates', () => {
  it('defaults satisfy their schemas', () => {
    expect(ReviewPolicy.safeParse(DEFAULT_REVIEW_POLICY).success).toBe(true);
    expect(PublicationGatePolicy.safeParse(DEFAULT_GATE_POLICY).success).toBe(true);
  });

  it('lists the 17 gate codes of S09-DR-031', () => {
    expect(PUBLICATION_GATE_CODES).toHaveLength(17);
    expect(
      GateResult.safeParse({
        gate: 'GATE_DIAGNOSTICS_ERRORS',
        status: 'PASS',
        details: {},
        evaluatedAt: NOW,
      }).success,
    ).toBe(true);
  });
});

describe('events', () => {
  it('registers under producer S09 without clashes', () => {
    expect(buildEventRegistry(PROCEDURE_EVENTS).size).toBe(PROCEDURE_EVENTS.length);
  });
});

describe('getProcedure params', () => {
  it('takes exactly one of the id and the key', () => {
    expect(GetProcedureParams.safeParse({ procedureId: PRC }).success).toBe(true);
    expect(GetProcedureParams.safeParse({ key: 'a.b' }).success).toBe(true);
    expect(GetProcedureParams.safeParse({}).success).toBe(false);
    expect(GetProcedureParams.safeParse({ key: 'a.b', procedureId: PRC }).success).toBe(false);
  });
});
