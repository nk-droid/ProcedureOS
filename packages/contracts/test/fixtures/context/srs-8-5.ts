import type { ContextDeclarationBinding } from '../../../src/context/declaration.js';

/**
 * The SRS §8.5 `contextContract` and `contextFacts` blocks, verbatim as YAML would load them
 * (S05-AC-001), and what the compiler and the reference profile add to them. The binding's
 * source declarations are profile data (P-05-09); the checkpoints are the sample's
 * `revalidationCheckpoints`.
 */
export const SRS_8_5_DECLARATION = {
  contextContract: {
    version: '1.0.0',
    discovery: 'adapter:teamwork-graph-supported-relations@1.0.0',
    authoritativeRecords: 'adapter:jira-scoped-quality@1.0.0',
    identityMapping: 'reviewed_stable_ids',
    requiredSources: ['qualityFindingRegister', 'correctiveActionRegister'],
    requiredFacts: [
      'scopeResolved',
      'applicableUnresolvedFinding',
      'requiredEffectivenessUnverified',
      'nonWaivableBlocker',
    ],
    requiredCoverage: 'COMPLETE_WITHIN_DECLARED_SCOPE',
    maxAgeSeconds: 120,
    onIncomplete: 'context_review_and_hold',
    onConflict: 'context_review_and_hold',
    noResultsMeansClear: false,
    negativeFactRule: 'approved_coverage_and_source_verification',
  },
  contextFacts: {
    qualityContext: {
      type: 'schema:scoped-quality-context@1.0.0',
      fields: {
        state: { type: 'enum', values: ['known', 'unknown', 'stale', 'conflict'] },
        scopeResolved: { type: 'nullable_boolean' },
        applicableUnresolvedFinding: { type: 'nullable_boolean' },
        requiredEffectivenessUnverified: { type: 'nullable_boolean' },
        nonWaivableBlocker: { type: 'nullable_boolean' },
        sourceFindingIds: { type: 'array_of_string' },
        snapshotId: { type: 'string' },
        scopeVersion: { type: 'string' },
      },
    },
  },
} as const;

export const REFERENCE_BINDING: ContextDeclarationBinding = {
  key: 'manufacturing.scoped-supplier-qualification',
  checkpoints: [
    'run_start',
    'controlled_approval',
    'qualification_decision',
    'external_application_if_configured',
  ],
  subjectScope: {
    kind: 'QUALIFICATION_SCOPE',
    dimensions: ['supplier', 'supplierSite', 'receivingPlant', 'component', 'revision'],
  },
  sources: {
    qualityFindingRegister: { adapterRef: 'adapter:jira-scoped-quality@1.0.0' },
    correctiveActionRegister: { adapterRef: 'adapter:jira-scoped-quality@1.0.0' },
    graphRelations: { adapterRef: 'adapter:teamwork-graph-supported-relations@1.0.0' },
  },
};

/** A copy of the declaration with `contextContract` changed by `patch` (`undefined` removes). */
export function declarationWith(patch: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...SRS_8_5_DECLARATION.contextContract, ...patch };
  const contract = Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  );
  return { ...SRS_8_5_DECLARATION, contextContract: contract };
}
