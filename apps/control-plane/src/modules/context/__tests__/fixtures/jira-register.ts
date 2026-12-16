/**
 * The JQL templates of `register-mapping:jira-quality-register@1.0.0` (S19,
 * packages/industry-manufacturing) and a site's field IDs for them.
 */
export const QUALITY_FINDING_TEMPLATE =
  'project = {projectKey} AND {f.recordType} in ("NCR", "INCOMING_INSPECTION") AND {f.supplierSiteId} = {scope.supplierSite} AND {f.componentId} = {scope.component}';
export const CORRECTIVE_ACTION_TEMPLATE =
  'project = {projectKey} AND {f.recordType} = "CAPA" AND issue in linkedIssues({findingKey})';
export const FIELD_IDS = {
  recordType: 'customfield_10100',
  supplierSiteId: 'customfield_10101',
  componentId: 'customfield_10103',
};
