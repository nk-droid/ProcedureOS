import type { ContextProfileV1 } from '../../src/context-profile.js';

/**
 * A test profile mirroring SRS §8.5: the two Jira registers the `contextContract` requires and
 * one derivation rule for every field of `schema:scoped-quality-context@1.0.0` (design §5.4
 * example rules). The reference industry package supplies the real one as data (D-24).
 */
const DIMENSIONS = ['supplierSite', 'receivingPlant', 'component', 'revision'] as const;
const applicability = {
  combine: 'ALL' as const,
  dimensions: DIMENSIONS.map((dimension) => ({
    dimension,
    recordScopeField: dimension,
    match: 'CANONICAL_EQUALS' as const,
    whenRecordValueMissing: 'UNRESOLVED' as const,
  })),
};
const open = { field: 'status', op: 'NOT_IN' as const, value: ['CLOSED', 'CANCELLED'] };

export const SCOPED_QUALITY_PROFILE = {
  ref: 'profile:scoped-quality@1.0.0',
  sources: [
    {
      key: 'qualityFindingRegister',
      adapterRef: 'adapter:jira-scoped-quality@1.0.0',
      objectType: 'JIRA_ISSUE',
      domainFields: ['status', 'severity'],
      scopeFields: ['supplier', ...DIMENSIONS],
      fieldMappingsRef: 'fm:quality-finding-register@1.0.0',
      jqlTemplateRefs: ['jql:quality-finding-register@1.0.0'],
    },
    {
      key: 'correctiveActionRegister',
      adapterRef: 'adapter:jira-scoped-quality@1.0.0',
      objectType: 'JIRA_ISSUE',
      domainFields: ['status', 'effectivenessRequired', 'effectivenessStatus'],
      scopeFields: ['supplier', ...DIMENSIONS],
      fieldMappingsRef: 'fm:corrective-action-register@1.0.0',
      jqlTemplateRefs: ['jql:corrective-action-register@1.0.0'],
    },
  ],
  fieldMappings: [
    {
      ref: 'fm:quality-finding-register@1.0.0',
      fields: {
        status: { path: 'status.name', type: 'string' },
        severity: { path: 'customfield_10051.value', type: 'string' },
      },
    },
    {
      ref: 'fm:corrective-action-register@1.0.0',
      fields: {
        status: { path: 'status.name', type: 'string' },
        effectivenessRequired: { path: 'customfield_10061', type: 'boolean' },
        effectivenessStatus: { path: 'customfield_10062.value', type: 'string' },
      },
    },
  ],
  factSchemas: [],
  deriverRules: [
    {
      schemaRef: 'schema:scoped-quality-context@1.0.0',
      rules: [
        { field: 'scopeResolved', rule: 'SCOPE_RESOLVED' },
        {
          field: 'applicableUnresolvedFinding',
          rule: 'EXISTS_APPLICABLE',
          source: 'qualityFindingRegister',
          recordFilter: open,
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
          recordFilter: { all: [open, { field: 'severity', op: 'IN', value: ['CRITICAL'] }] },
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
} as const;

/** A deep copy of the profile as plain JSON data, for tests that change it. */
export const profileCopy = (): ContextProfileV1 =>
  structuredClone(SCOPED_QUALITY_PROFILE) as unknown as ContextProfileV1;
