import { HASH, NOW, uid } from '../../__tests__/harness.js';

export const SOURCE_ID = uid('src', '01JSRC1');
export const SNAPSHOT_ID = uid('snp', '01JSNP1');

export const SOURCE_SUMMARY = {
  sourceId: SOURCE_ID,
  sourceType: 'CONFLUENCE_PAGE',
  externalId: '123456',
  status: 'ACTIVE',
  title: 'Supplier Qualification SOP',
  url: null,
  currentSnapshotId: SNAPSHOT_ID,
  latestImportedVersion: 3,
  syncStatus: null,
  dataOrigin: 'LIVE',
  namespace: null,
  updatedAt: NOW,
  revision: 1,
};

export const SOURCE_VIEW = {
  ...SOURCE_SUMMARY,
  sync: null,
  snapshots: [
    {
      snapshotId: SNAPSHOT_ID,
      sourceVersion: 3,
      contentHash: HASH,
      clauseCount: 2,
      retrievedAt: NOW,
      normalizerVersion: 'norm@1.0.0',
      segmenterVersion: 'seg@1.0.0',
    },
  ],
};

function clause(seq: number, id: string, text: string, heading: string) {
  return {
    clauseId: uid('cls', `01JCLS${String(seq)}`),
    snapshotId: SNAPSHOT_ID,
    sourceId: SOURCE_ID,
    seq,
    anchor: `id:${id}`,
    lineageKey: `id:${id}`,
    explicitClauseId: id,
    ordinal: seq,
    structureKind: 'PARAGRAPH',
    blockIds: [`b${String(seq)}`],
    spans: [{ blockId: `b${String(seq)}`, charStart: 0, charEnd: text.length, clauseOffset: 0 }],
    textLength: text.length,
    contentHash: HASH,
    looseHash: HASH,
    operativeHint: 'OPERATIVE',
    predecessorClauseId: null,
    matchKind: null,
    matchSimilarity: null,
    textChange: null,
    origin: 'SOURCE_VERBATIM',
    headingPath: [heading],
    text,
  };
}

export const CLAUSES = [
  clause(1, 'SQ-4.4', 'Suppliers shall hold a current quality certificate.', 'Certification'),
  clause(
    2,
    'SQ-4.5',
    'Open findings or unverified effectiveness require enhanced review. <b>Containment</b> evidence is required.',
    'Open findings',
  ),
];

/** A paragraph the source gave no clause id: its anchor is a hash path. */
export const UNNUMBERED = {
  ...clause(3, 'x', 'A free paragraph without a number.', 'Intro'),
  anchor: 'h:_/p2~388badbf',
  lineageKey: 'h:_/p2~388badbf',
  explicitClauseId: null,
  headingPath: [],
};

export const PROCEDURE_ID = uid('prc', '01JPRC1');
export const COMPILATION_ID = uid('cmp', '01JCMP1');
