import { describe, expect, it } from 'vitest';
import { SourceBlock, SourceBlockModel } from './block-model.js';
import { ClauseSpan, ResolveSpanInput } from './clause.js';
import { zClsId, zSnpId, zSrcId } from './ids.js';
import { RecordClauseReviewInput } from './ledger.js';
import { SOURCE_LIMITS, TEXT_ORIGINS } from './limits.js';
import { ImportSourceInput, SetSourceMonitoringInput, SOURCE_FIELD_ERROR_CODES } from './source.js';
import { ConfluenceContentEventV1, SourceSyncView } from './sync.js';
import { CUSTOM_FIELD_ERROR_CODE_PATTERN } from '../errors.js';

const ULID = '01JF3Z8Q4M7N2P5R6S9T0V1W2X';

describe('source ids', () => {
  it('accept their own prefix only', () => {
    expect(zSrcId.safeParse(`src_${ULID}`).success).toBe(true);
    expect(zSrcId.safeParse(`snp_${ULID}`).success).toBe(false);
    expect(zSnpId.safeParse(`snp_${ULID}`).success).toBe(true);
    expect(zClsId.safeParse(`cls_${ULID.toLowerCase()}`).success).toBe(false);
  });
});

describe('source limits and labels', () => {
  it('match S04-DR-009', () => {
    expect(SOURCE_LIMITS).toEqual({
      rawBodyBytes: 5_242_880,
      blocks: 5_000,
      clauses: 2_000,
      clauseTextUnits: 20_000,
    });
  });

  it('label text origins as S04-DR-052 does', () => {
    expect(TEXT_ORIGINS).toEqual(['SOURCE_VERBATIM', 'REVIEWER', 'AI_SUGGESTION']);
  });

  it('use custom field error codes', () => {
    for (const code of Object.values(SOURCE_FIELD_ERROR_CODES)) {
      expect(code).toMatch(CUSTOM_FIELD_ERROR_CODE_PATTERN);
    }
  });
});

describe('ImportSourceInput', () => {
  it('accepts a page ID or a URL and an optional pattern and procedure', () => {
    expect(ImportSourceInput.parse({ source: { kind: 'CONFLUENCE_PAGE', pageId: '123' } })).toEqual(
      { source: { kind: 'CONFLUENCE_PAGE', pageId: '123' } },
    );
    expect(
      ImportSourceInput.safeParse({
        source: { kind: 'CONFLUENCE_URL', url: 'https://example.invalid/wiki/pages/1' },
        expectedVersion: 4,
        clauseIdPattern: '^(QS-\\d+)',
        procedureId: `prc_${ULID}`,
      }).success,
    ).toBe(true);
  });

  it.each([
    ['a non-numeric page ID', { source: { kind: 'CONFLUENCE_PAGE', pageId: '12a' } }],
    ['a 21-digit page ID', { source: { kind: 'CONFLUENCE_PAGE', pageId: '1'.repeat(21) } }],
    [
      'a client-supplied tenant',
      { source: { kind: 'CONFLUENCE_PAGE', pageId: '1' }, tenantId: 'x' },
    ],
    ['version 0', { source: { kind: 'CONFLUENCE_PAGE', pageId: '1' }, expectedVersion: 0 }],
    [
      'a 201-character pattern',
      { source: { kind: 'CONFLUENCE_PAGE', pageId: '1' }, clauseIdPattern: 'a'.repeat(201) },
    ],
    ['an unknown kind', { source: { kind: 'SHAREPOINT', pageId: '1' } }],
  ])('rejects %s', (_name, input) => {
    expect(ImportSourceInput.safeParse(input).success).toBe(false);
  });
});

describe('SetSourceMonitoringInput', () => {
  it.each([
    [299, false],
    [300, true],
    [86_400, true],
    [86_401, false],
  ])('interval %i → valid %s', (seconds, valid) => {
    expect(
      SetSourceMonitoringInput.safeParse({ sourceId: `src_${ULID}`, checkIntervalSeconds: seconds })
        .success,
    ).toBe(valid);
  });
});

describe('the block model', () => {
  const block = {
    blockId: 'b3.2.1',
    kind: 'LIST_ITEM',
    headingPath: ['Scope'],
    listPath: [2, 1],
    text: 'Collect the registration certificate.',
    marks: [{ start: 0, end: 7, kind: 'STRONG' }],
    sourcePath: '/content/2/content/1',
  } as const;

  it('parses a normalized block', () => {
    expect(
      SourceBlockModel.parse({
        normalizerVersion: 'norm@1.0.0',
        bodyFormat: 'ADF',
        blocks: [block],
      }),
    ).toMatchObject({ blocks: [block] });
  });

  it('requires an href on links and only on links', () => {
    const link = { start: 0, end: 4, kind: 'LINK', href: 'https://example.invalid' };
    expect(SourceBlock.safeParse({ ...block, marks: [link] }).success).toBe(true);
    expect(SourceBlock.safeParse({ ...block, marks: [{ ...link, href: undefined }] }).success).toBe(
      false,
    );
    expect(
      SourceBlock.safeParse({ ...block, marks: [{ start: 0, end: 4, kind: 'EM', href: 'x' }] })
        .success,
    ).toBe(false);
  });

  it('rejects malformed block IDs, empty marks and unknown versions', () => {
    expect(SourceBlock.safeParse({ ...block, blockId: 'b0.1' }).success).toBe(false);
    expect(SourceBlock.safeParse({ ...block, blockId: '3.2' }).success).toBe(false);
    expect(
      SourceBlock.safeParse({ ...block, marks: [{ start: 3, end: 3, kind: 'EM' }] }).success,
    ).toBe(false);
    expect(
      SourceBlockModel.safeParse({ normalizerVersion: 'norm-1', bodyFormat: 'ADF', blocks: [] })
        .success,
    ).toBe(false);
  });
});

describe('spans', () => {
  it('order their offsets', () => {
    const span = { blockId: 'b1', charStart: 2, charEnd: 9, clauseOffset: 0 };
    expect(ClauseSpan.safeParse(span).success).toBe(true);
    expect(ClauseSpan.safeParse({ ...span, charEnd: 1 }).success).toBe(false);
    expect(
      ResolveSpanInput.safeParse({ clauseId: `cls_${ULID}`, charStart: 4, charEnd: 4 }).success,
    ).toBe(false);
  });
});

describe('RecordClauseReviewInput', () => {
  it('accepts decided statuses only', () => {
    const input = {
      reviewId: `clr_${ULID}`,
      status: 'OUT_OF_SCOPE',
      material: false,
      targets: [],
      rationale: 'Handled by tenant retention.',
    };
    expect(RecordClauseReviewInput.safeParse(input).success).toBe(true);
    expect(RecordClauseReviewInput.safeParse({ ...input, status: 'UNREVIEWED' }).success).toBe(
      false,
    );
    expect(
      RecordClauseReviewInput.safeParse({
        ...input,
        targets: Array.from({ length: 21 }, () => ({ kind: 'RULE', elementKey: 'r' })),
      }).success,
    ).toBe(false);
  });
});

describe('sync contracts', () => {
  it('state the eventual detection model', () => {
    const view = {
      sourceId: `src_${ULID}`,
      status: 'HEALTHY',
      freshness: 'CURRENT',
      latestKnownVersion: 3,
      lastImportedVersion: 3,
      nextCheckAt: '2026-12-11T09:45:00.000Z',
      checkIntervalSeconds: 900,
      detectionModel: 'EVENTUAL',
      maxExpectedEventDelaySeconds: 180,
    };
    expect(SourceSyncView.safeParse(view).success).toBe(true);
    expect(SourceSyncView.safeParse({ ...view, detectionModel: 'REAL_TIME' }).success).toBe(false);
  });

  it('drops unknown additive fields of forwarded content events', () => {
    expect(
      ConfluenceContentEventV1.parse({ kind: 'PAGE_UPDATED', pageId: '42', extra: { a: 1 } }),
    ).toEqual({ kind: 'PAGE_UPDATED', pageId: '42' });
    expect(ConfluenceContentEventV1.safeParse({ kind: 'PAGE_EDITED', pageId: '42' }).success).toBe(
      false,
    );
  });
});
