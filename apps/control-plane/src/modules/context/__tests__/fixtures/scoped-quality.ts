import { normalizeContextDeclaration } from '@procedureos/contracts';
import type {
  AdapterCapabilities,
  ContextContractV1,
  ContextSourceDeclaration,
  ContextVersionedRef,
  RegisteredAdapter,
} from '@procedureos/contracts';
import type { ContextAdapter, ContextProfileV1 } from '@procedureos/extension-sdk';
import type { ContextRegistryCatalog } from '../../app/context-registry.js';

/**
 * The SRS §8.5 reference: its `contextContract`/`contextFacts` excerpt normalized into the
 * registered contract, and the adapters and profile source declarations it names.
 */

const ref = (value: string) => value as ContextVersionedRef;

export const JIRA_ADAPTER = ref('adapter:jira-scoped-quality@1.0.0');
export const GRAPH_ADAPTER = ref('adapter:teamwork-graph-supported-relations@1.0.0');
export const FIXTURE_ADAPTER = ref('adapter:fixture-quality@1.0.0');

const capabilities = (overrides: Partial<AdapterCapabilities> = {}): AdapterCapabilities => ({
  objectTypes: ['JIRA_ISSUE'],
  factFields: [
    'applicableUnresolvedFinding',
    'requiredEffectivenessUnverified',
    'nonWaivableBlocker',
    'sourceFindingIds',
  ],
  principals: ['INVOKING_USER'],
  callPaths: ['GATEWAY_USER'],
  supportsCompletenessAssertion: true,
  supportsDirectRead: true,
  maxRecords: 1000,
  live: true,
  ...overrides,
});

export const REFERENCE_ADAPTERS: readonly RegisteredAdapter[] = [
  { ref: JIRA_ADAPTER, kind: 'AUTHORITATIVE', capabilities: capabilities() },
  {
    ref: GRAPH_ADAPTER,
    kind: 'DISCOVERY',
    capabilities: capabilities({
      objectTypes: ['JIRA_ISSUE', 'CONFLUENCE_PAGE'],
      factFields: [],
      supportsCompletenessAssertion: false,
      supportsDirectRead: false,
      maxRecords: 200,
    }),
  },
  { ref: FIXTURE_ADAPTER, kind: 'AUTHORITATIVE', capabilities: capabilities({ live: false }) },
];

const register = (key: string): ContextSourceDeclaration => ({
  key,
  adapterRef: JIRA_ADAPTER,
  objectType: 'JIRA_ISSUE',
  domainFields: ['status', 'severity', 'waivable'],
  scopeFields: ['supplier', 'supplierSite', 'receivingPlant', 'component', 'revision'],
  jqlTemplateRefs: [],
});

export const REFERENCE_SOURCES: readonly ContextSourceDeclaration[] = [
  register('qualityFindingRegister'),
  register('correctiveActionRegister'),
];

export const referenceCatalog = (
  adapters: readonly RegisteredAdapter[] = REFERENCE_ADAPTERS,
  sources: readonly ContextSourceDeclaration[] = REFERENCE_SOURCES,
): ContextRegistryCatalog => ({
  adapters: () => adapters,
  sources: () => sources,
  factSchemas: () => [],
});

/** SRS §8.5, verbatim as YAML would load it. */
export const SRS_8_5_DECLARATION = {
  contextContract: {
    version: '1.0.0',
    discovery: GRAPH_ADAPTER,
    authoritativeRecords: JIRA_ADAPTER,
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

/** The registered contract the compiler derives from §8.5 for the reference procedure. */
export function scopedQualityContract(version = '1.0.0'): ContextContractV1 {
  const normalized = normalizeContextDeclaration(
    {
      ...SRS_8_5_DECLARATION,
      contextContract: { ...SRS_8_5_DECLARATION.contextContract, version },
    },
    {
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
      sources: Object.fromEntries(
        REFERENCE_SOURCES.map((s) => [s.key, { adapterRef: s.adapterRef }]),
      ),
    },
  );
  if (!normalized.ok) throw new Error('the §8.5 reference does not normalize');
  return normalized.contract;
}

const applicability = {
  combine: 'ALL' as const,
  dimensions: ['supplierSite', 'receivingPlant', 'component', 'revision'].map((dimension) => ({
    dimension,
    recordScopeField: dimension,
    match: 'CANONICAL_EQUALS' as const,
    whenRecordValueMissing: 'UNRESOLVED' as const,
  })),
};
const openFinding = { field: 'status', op: 'NOT_IN' as const, value: ['CLOSED', 'CANCELLED'] };

/** A profile mirroring SRS §8.5: the two registers and a rule per schema field (design §5.4). */
export const REFERENCE_PROFILE: ContextProfileV1 = {
  ref: ref('profile:scoped-quality@1.0.0'),
  sources: REFERENCE_SOURCES.map((s) => ({
    ...s,
    domainFields: ['status', 'severity', 'effectivenessRequired', 'effectivenessStatus'],
  })),
  fieldMappings: [],
  factSchemas: [],
  deriverRules: [
    {
      schemaRef: ref('schema:scoped-quality-context@1.0.0'),
      rules: [
        { field: 'scopeResolved', rule: 'SCOPE_RESOLVED' },
        {
          field: 'applicableUnresolvedFinding',
          rule: 'EXISTS_APPLICABLE',
          source: 'qualityFindingRegister',
          recordFilter: openFinding,
          applicability,
        },
        {
          field: 'requiredEffectivenessUnverified',
          rule: 'EXISTS_APPLICABLE',
          source: 'correctiveActionRegister',
          recordFilter: {
            all: [
              { field: 'effectivenessRequired', op: 'IS_TRUE' },
              { field: 'effectivenessStatus', op: 'NEQ', value: 'VERIFIED' },
            ],
          },
          applicability,
        },
        {
          field: 'nonWaivableBlocker',
          rule: 'EXISTS_APPLICABLE',
          source: 'qualityFindingRegister',
          recordFilter: {
            all: [openFinding, { field: 'severity', op: 'IN', value: ['CRITICAL'] }],
          },
          applicability,
        },
        {
          field: 'sourceFindingIds',
          rule: 'COLLECT_IDS',
          sources: ['qualityFindingRegister', 'correctiveActionRegister'],
          of: 'APPLICABLE_MATCHES_OF',
          fields: [
            'applicableUnresolvedFinding',
            'requiredEffectivenessUnverified',
            'nonWaivableBlocker',
          ],
        },
        { field: 'snapshotId', rule: 'SNAPSHOT_ID' },
        { field: 'scopeVersion', rule: 'SCOPE_VERSION' },
      ],
    },
  ],
};

/** A read-only stub adapter with a reference declaration; tests never call it. */
export const stubAdapter = (declaration: RegisteredAdapter): ContextAdapter => ({
  ...declaration,
  query: () => Promise.reject(new Error('stub adapter')),
});
