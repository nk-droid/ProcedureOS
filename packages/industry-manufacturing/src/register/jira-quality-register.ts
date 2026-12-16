import { RegisterBindingV1 } from '@procedureos/contracts';
import type {
  AdapterCapabilities,
  ContextVersionedRef,
  RegisteredAdapter,
} from '@procedureos/contracts';
import type { ContextProfileV1, FieldMappingSetV1 } from '@procedureos/extension-sdk';

/**
 * The production data of `register-mapping:jira-quality-register@1.0.0` for the S05 register
 * adapter (S19 design §3.4.5, §3.6), as code so a deployed process needs no package files. The
 * YAML profile beside it (`package/register-mappings`) stays the authored source; a test keeps
 * the two equal.
 *
 * Physical Jira IDs are site-specific. Everything here names fields by their logical key, and the
 * adapter resolves each key to the site's `customfield_NNNNN` by the exact field name in
 * `QUALITY_REGISTER_FIELD_LABELS` at runtime, never by guessing.
 */

const ref = (value: string) => value as ContextVersionedRef;

export const QUALITY_REGISTER_PROJECT_KEY = 'NSQ';

/** Logical key to the exact Jira custom field name, and the field type an admin creates. */
export const QUALITY_REGISTER_FIELDS = {
  recordType: { label: 'POS Record Type', jiraType: 'Labels' },
  supplierId: { label: 'POS Supplier ID', jiraType: 'Labels' },
  supplierSiteId: { label: 'POS Supplier Site ID', jiraType: 'Labels' },
  receivingPlantId: { label: 'POS Receiving Plant ID', jiraType: 'Labels' },
  componentId: { label: 'POS Component ID', jiraType: 'Labels' },
  componentRevision: { label: 'POS Component Revision', jiraType: 'Labels' },
  supplierDisplayText: { label: 'POS Supplier Display Text', jiraType: 'Short text' },
  batchIds: { label: 'POS Batch IDs', jiraType: 'Labels' },
  severity: { label: 'POS Severity', jiraType: 'Labels' },
  nonWaivable: { label: 'POS Non-Waivable', jiraType: 'Labels' },
  dispositionState: { label: 'POS Disposition State', jiraType: 'Labels' },
  containmentState: { label: 'POS Containment State', jiraType: 'Labels' },
  correctiveActionState: { label: 'POS Corrective Action State', jiraType: 'Labels' },
  effectivenessState: { label: 'POS Effectiveness State', jiraType: 'Labels' },
  declaredCriticality: { label: 'POS Declared Criticality', jiraType: 'Labels' },
  supersedesRequestRef: { label: 'POS Supersedes Request', jiraType: 'Short text' },
  rootCauseHypothesis: { label: 'POS Root Cause Hypothesis', jiraType: 'Paragraph' },
  containmentActions: { label: 'POS Containment Actions', jiraType: 'Paragraph' },
  correctiveActions: { label: 'POS Corrective Actions', jiraType: 'Paragraph' },
  preventiveActions: { label: 'POS Preventive Actions', jiraType: 'Paragraph' },
  effectivenessMethod: { label: 'POS Effectiveness Method', jiraType: 'Labels' },
  effectivenessWindowDays: { label: 'POS Effectiveness Window Days', jiraType: 'Number' },
} as const;
export type QualityRegisterField = keyof typeof QUALITY_REGISTER_FIELDS;

export const FINDING_TEMPLATE_REF = 'jql:quality-finding-register@1.0.0';
export const CORRECTIVE_ACTION_TEMPLATE_REF = 'jql:corrective-action-by-scope@1.0.0';

/**
 * The registered JQL templates. The finding template is the profile's `qualityFindingRegister`.
 * The corrective-action template selects by scope (the resolver binds scope values only), where
 * the profile's `correctiveActionRegister` follows the finding's issue links.
 */
export const QUALITY_REGISTER_TEMPLATES: Readonly<Record<string, string>> = {
  [FINDING_TEMPLATE_REF]:
    'project = {projectKey} AND {f.recordType} in ("NCR", "INCOMING_INSPECTION") AND {f.supplierSiteId} = {scope.supplierSite} AND {f.componentId} = {scope.component}',
  [CORRECTIVE_ACTION_TEMPLATE_REF]:
    'project = {projectKey} AND {f.recordType} = "CAPA" AND {f.supplierSiteId} = {scope.supplierSite} AND {f.componentId} = {scope.component}',
};

/** Domain field mappings: each path is a logical key the adapter resolves per site. */
export const QUALITY_REGISTER_FIELD_MAPPING: FieldMappingSetV1 = {
  ref: 'fm:jira-quality-register@1.0.0',
  fields: {
    dispositionState: { path: 'dispositionState', type: 'string' },
    severity: { path: 'severity', type: 'string' },
    nonWaivable: { path: 'nonWaivable', type: 'boolean' },
    effectivenessState: { path: 'effectivenessState', type: 'string' },
  },
};

const SCOPE_BINDINGS = {
  supplier: { fieldId: 'supplierId', mappingKind: 'SUPPLIER' },
  supplierSite: { fieldId: 'supplierSiteId', mappingKind: 'SUPPLIER_SITE' },
  receivingPlant: { fieldId: 'receivingPlantId', mappingKind: 'RECEIVING_PLANT' },
  component: { fieldId: 'componentId', mappingKind: 'COMPONENT' },
  revision: { fieldId: 'componentRevision', mappingKind: 'COMPONENT_REVISION' },
} as const;

const binding = (
  registerKey: string,
  template: string,
  dimensions: readonly (keyof typeof SCOPE_BINDINGS)[],
): RegisterBindingV1 =>
  RegisterBindingV1.parse({
    registerKey,
    adapterRef: 'adapter:jira-scoped-quality@1.0.0',
    // The placeholder is replaced at runtime by the id of project `QUALITY_REGISTER_PROJECT_KEY`.
    projectIds: ['0'],
    jqlTemplateRef: template,
    scopeFieldBindings: Object.fromEntries(
      dimensions.map((d) => [d, { ...SCOPE_BINDINGS[d], stableIdExact: true }]),
    ),
    domainFieldMappingsRef: QUALITY_REGISTER_FIELD_MAPPING.ref,
    pageSize: 50,
    maxRecords: 200,
    revision: 1,
  });

/** The default register bindings of a tenant, by source key (S05-DR-070). */
export const QUALITY_REGISTER_BINDINGS: Readonly<Record<string, RegisterBindingV1>> = {
  qualityFindingRegister: binding('qualityFindingRegister', FINDING_TEMPLATE_REF, [
    'supplier',
    'supplierSite',
    'receivingPlant',
    'component',
    'revision',
  ]),
  correctiveActionRegister: binding('correctiveActionRegister', CORRECTIVE_ACTION_TEMPLATE_REF, [
    'supplier',
    'supplierSite',
    'component',
    'revision',
  ]),
};

const capabilities: AdapterCapabilities = {
  objectTypes: ['JIRA_ISSUE', 'CONFLUENCE_PAGE'],
  factFields: [],
  principals: ['INVOKING_USER'],
  callPaths: ['GATEWAY_USER'],
  supportsCompletenessAssertion: false,
  supportsDirectRead: false,
  maxRecords: 200,
  live: true,
};

/** Teamwork Graph discovery: declared for the context contract, not wired in R1 (PRG-DEC-02). */
export const GRAPH_DISCOVERY_ADAPTER: RegisteredAdapter = {
  ref: ref('adapter:teamwork-graph-supported-relations@1.0.0'),
  kind: 'DISCOVERY',
  capabilities,
};

const source = (key: string) => ({
  key,
  adapterRef: ref('adapter:jira-scoped-quality@1.0.0'),
  objectType: 'JIRA_ISSUE' as const,
  domainFields: ['dispositionState', 'severity', 'nonWaivable', 'effectivenessState'],
  scopeFields: ['supplier', 'supplierSite', 'receivingPlant', 'component', 'revision'],
  jqlTemplateRefs: [],
});

/** Dimensions of the finding applicability policy (QLF-004): a missing record value is unresolved. */
const applicability = {
  combine: 'ALL' as const,
  dimensions: ['supplier', 'supplierSite', 'component', 'revision'].map((dimension) => ({
    dimension,
    recordScopeField: dimension,
    match: 'CANONICAL_EQUALS' as const,
    whenRecordValueMissing: 'UNRESOLVED' as const,
  })),
};
const notClosed = { field: 'dispositionState', op: 'NOT_IN' as const, value: ['CLOSED'] };

/**
 * The scoped-quality context profile: two registers and a rule per schema field (S05 design
 * §5.4). Jira status is never an input (QLF-005): only the domain-state fields decide.
 */
export const QUALITY_CONTEXT_PROFILE: ContextProfileV1 = {
  ref: ref('profile:scoped-quality@1.0.0'),
  sources: [source('qualityFindingRegister'), source('correctiveActionRegister')],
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
          recordFilter: notClosed,
          applicability,
        },
        {
          field: 'requiredEffectivenessUnverified',
          rule: 'EXISTS_APPLICABLE',
          source: 'correctiveActionRegister',
          recordFilter: {
            field: 'effectivenessState',
            op: 'IN',
            value: ['PENDING_VERIFICATION', 'VERIFIED_INEFFECTIVE'],
          },
          applicability,
        },
        {
          field: 'nonWaivableBlocker',
          rule: 'EXISTS_APPLICABLE',
          source: 'qualityFindingRegister',
          recordFilter: { all: [notClosed, { field: 'nonWaivable', op: 'IS_TRUE' }] },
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
