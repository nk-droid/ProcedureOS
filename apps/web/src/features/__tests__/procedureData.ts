import { HASH, NOW, uid } from './harness.js';

export const PROCEDURE_ID = uid('prc', '01JPRC1');
export const COMPILATION_ID = uid('cmp', '01JCMP1');
export const DRAFT_ID = uid('drf', '01JDRF1');
export const VERSION_ID = uid('pv', '01JPV1');

export const PROCEDURE = {
  id: PROCEDURE_ID,
  key: 'manufacturing.scoped-supplier-qualification',
  name: 'Scoped supplier qualification',
  description: null,
  domain: 'manufacturing',
  processArea: null,
  department: null,
  criticality: 'HIGH',
  ownerAccountId: 'acct-author',
  status: 'ACTIVE',
  templateRef: null,
  policyOverrides: {},
  latestPublishedVersionId: null,
  latestPublishedSemver: null,
  createdBy: 'acct-author',
  createdAt: NOW,
  updatedAt: NOW,
  revision: 2,
};

export const VERSION_DRAFT = {
  versionId: VERSION_ID,
  semver: '1.0.0',
  state: 'DRAFT',
  candidateHash: HASH,
  authorAccountId: 'acct-author',
  createdAt: NOW,
  draftId: DRAFT_ID,
  draftRevision: 4,
  compilationId: COMPILATION_ID,
};

/** An IR as the compiler emits it, reduced to what the screens read (`provenance[]`). */
export const IR = {
  provenance: [
    {
      id: 'rule:applicableQualityRisk',
      target: { kind: 'rule', id: 'applicableQualityRisk', pointer: '/decisionRules/rules/2' },
      clauses: [{ anchor: 'id:SQ-4.5', snapshotId: null, span: null }],
      config: null,
      grounding: 'AUTHOR',
      extractionItemId: null,
    },
    {
      id: 'evidence:containmentRecord',
      target: { kind: 'evidence', id: 'containmentRecord', pointer: '/evidence/0' },
      clauses: [{ anchor: 'id:SQ-4.5', snapshotId: null, span: null }],
      config: null,
      grounding: 'AUTHOR',
      extractionItemId: null,
    },
    {
      id: 'role:qualityEngineer',
      target: { kind: 'role', id: 'qualityEngineer', pointer: '/roles/1' },
      clauses: [{ anchor: 'id:SQ-4.5', snapshotId: null, span: null }],
      config: null,
      grounding: 'AUTHOR',
      extractionItemId: null,
    },
  ],
};

export const SUMMARY_BASE = {
  compilationId: COMPILATION_ID,
  procedureId: PROCEDURE_ID,
  draftId: DRAFT_ID,
  draftRevision: 4,
  purpose: 'DRAFT',
  status: 'SUCCEEDED',
  counts: { error: 0, warning: 0, info: 0, hint: 0 },
  hashes: { sourceHash: HASH, semanticHash: HASH, irHash: HASH, artifactHash: null },
  compilerVersion: '1.0.0',
  irVersion: '1.0.0',
  durationMs: 12,
  createdAt: NOW,
  semanticBoundaryNotice: ['pos', 'compiler', 'semanticBoundary'].join('.'),
  deduplicated: false,
  diagnosticsTotal: 0,
  diagnosticsTruncated: false,
};
