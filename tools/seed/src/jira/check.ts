import { z } from 'zod';
import type { ValidationIssue } from '../validate/cross-refs.js';
import type { IdentifierRegistry, ScopeDimension } from '../validate/identifiers.js';
import type { ContentCheck } from '../validate/cross-refs.js';
import { buildJiraCsv } from './csv.js';
import {
  CSV_PATH,
  JIRA_DIR,
  loadJiraContent,
  RECORDS_DIR,
  TEXT_SUFFIX,
  type JiraContent,
} from './model.js';
import { evaluateTemplate } from './offline-jql.js';

/** Structured checks of the Jira records, links, project, bound queries and CSV (T19-016). */
export const jiraCheck: ContentCheck = ({ files, registry }) => {
  let content: JiraContent | null;
  try {
    content = loadJiraContent(files);
  } catch (e) {
    const message = e instanceof z.ZodError ? z.prettifyError(e) : String(e);
    return [{ code: 'CONTENT_INVALID', file: JIRA_DIR, line: null, message }];
  }
  if (content === null) return [];
  const issues: ValidationIssue[] = [];
  const fail = (file: string, message: string): void => {
    issues.push({ code: 'CONTENT_INVALID', file, line: null, message });
  };
  checkProject(content, (m) => {
    fail(`${JIRA_DIR}/project.yaml`, m);
  });
  for (const { path, record } of content.records)
    for (const m of recordErrors(record, content, registry)) fail(path, m);
  const keys = new Set(content.records.map((r) => r.record.fixtureKey));
  for (const r of registry.jiraRecords) {
    const expected = r.r1 !== false;
    if (expected !== keys.has(r.key))
      fail(
        RECORDS_DIR,
        expected ? `${r.key} has no record file` : `${r.key} is not in R1 (r1: false)`,
      );
  }
  const seen = new Set<string>();
  for (const l of content.links) {
    const id = `${l.from} ${l.type} ${l.to}`;
    if (!keys.has(l.from) || !keys.has(l.to))
      fail(`${JIRA_DIR}/links.yaml`, `${id}: unknown record`);
    if (seen.has(id)) fail(`${JIRA_DIR}/links.yaml`, `${id} is listed twice`);
    if ((l.fallbackType !== undefined) !== (l.type === 'Cause'))
      fail(`${JIRA_DIR}/links.yaml`, `${id}: only Cause links take a fallbackType`);
    seen.add(id);
  }
  for (const m of queryErrors(content, registry)) fail(`${JIRA_DIR}/jql.yaml`, m);
  if (content.records.length > 0) {
    const csv = files.get(CSV_PATH);
    if (csv !== buildJiraCsv(content))
      fail(CSV_PATH, 'out of date with the records; run `pnpm seed jira-csv`');
  }
  return issues;
};

function checkProject(c: JiraContent, fail: (m: string) => void): void {
  const ref = `register-mapping:${c.profile.key}@${c.profile.version}`;
  if (c.project.mappingProfile !== ref) fail(`mappingProfile must be ${ref}`);
  for (const [name, r] of Object.entries(c.project.registers))
    if (!(r.template in c.profile.jqlTemplates)) fail(`${name}: unknown template ${r.template}`);
}

const DIMENSION_OF_KIND: Record<
  ScopeDimension,
  'supplier' | 'supplierSite' | 'plant' | 'component' | null
> = {
  supplier: 'supplier',
  supplierSite: 'supplierSite',
  receivingPlant: 'plant',
  component: 'component',
  revision: null,
};

export function recordErrors(
  record: JiraContent['records'][number]['record'],
  c: JiraContent,
  reg: IdentifierRegistry,
): string[] {
  const errors: string[] = [];
  const key = record.fixtureKey;
  const declared = reg.jiraRecords.find((r) => r.key === key);
  const rt = record.fields['recordType'];
  if (declared === undefined) return [`${key} is not declared in identifiers.yaml`];
  if (rt !== declared.recordType) errors.push(`recordType must be ${declared.recordType}`);
  if (!record.summary.startsWith(`${key} `) || !record.summary.endsWith(` ${TEXT_SUFFIX}`))
    errors.push(`summary must start with ${key} and end with ${TEXT_SUFFIX} (S19-DR-050)`);
  const labels = [
    c.project.labels.namespace,
    `${c.project.labels.fixturePrefix}${key.toLowerCase()}`,
  ];
  if (record.labels.join(' ') !== labels.join(' '))
    errors.push(`labels must be ${labels.join(', ')}`);

  const ids = {
    supplier: new Set(reg.suppliers.map((s) => s.id)),
    supplierSite: new Set(reg.supplierSites.map((s) => s.id)),
    plant: new Set(reg.plants.map((p) => p.id)),
    component: new Set(reg.components.map((p) => p.id)),
  };
  const f = record.fields;
  for (const [name, value] of Object.entries(f)) {
    const field = c.profile.fields[name];
    if (field === undefined) {
      errors.push(`${name} is not a field of the mapping profile`);
      continue;
    }
    if (!field.recordTypes.includes(declared.recordType))
      errors.push(`${name} is not a ${declared.recordType} field`);
    const text = String(value);
    if ((field.valueType === 'INTEGER') !== (typeof value === 'number'))
      errors.push(`${name} has the wrong type`);
    if (field.values !== undefined && !field.values.includes(text))
      errors.push(`${name}=${text} is not one of ${field.values.join(', ')}`);
    const kind =
      field.scopeDimension === undefined ? null : DIMENSION_OF_KIND[field.scopeDimension];
    if (kind !== null && !ids[kind].has(text))
      errors.push(`${name}=${text} is not a declared ${kind}`);
    if (field.valueType === 'ISSUE_KEY' && !reg.jiraRecords.some((r) => r.key === text))
      errors.push(`${name}=${text} is not a declared record`);
    if (field.valueType === 'ID_LIST')
      for (const id of text.split(/[\s,]+/)) {
        const batch = reg.batches.find((b) => b.id === id);
        if (batch === undefined) errors.push(`${name}: ${id} is not a declared batch`);
        else if (
          (f['supplierSiteId'] !== undefined && f['supplierSiteId'] !== batch.supplierSite) ||
          (f['componentId'] !== undefined && f['componentId'] !== batch.component) ||
          (f['componentRevision'] !== undefined && f['componentRevision'] !== batch.revision)
        )
          errors.push(`${name}: ${id} belongs to another site, component or revision`);
      }
  }
  const site = reg.supplierSites.find((s) => s.id === f['supplierSiteId']);
  if (site !== undefined && f['supplierId'] !== undefined && site.supplier !== f['supplierId'])
    errors.push(`supplierSiteId ${site.id} does not belong to ${String(f['supplierId'])}`);
  const component = reg.components.find((p) => p.id === f['componentId']);
  if (
    f['componentRevision'] !== undefined &&
    !(component?.revisions.includes(String(f['componentRevision'])) ?? false)
  )
    errors.push(
      `componentRevision ${String(f['componentRevision'])} is not a revision of ${String(f['componentId'])}`,
    );
  if (
    (declared.recordType === 'NCR' || declared.recordType === 'INCOMING_INSPECTION') &&
    (f['supplierId'] === undefined || f['supplierSiteId'] === undefined) &&
    f['supplierDisplayText'] === undefined
  )
    errors.push('a finding without supplier and site IDs needs supplierDisplayText');
  if (declared.scope !== undefined) {
    const scope = reg.scopes.find((s) => s.key === declared.scope);
    const fieldOf: Record<ScopeDimension, string> = {
      supplier: 'supplierId',
      supplierSite: 'supplierSiteId',
      receivingPlant: 'receivingPlantId',
      component: 'componentId',
      revision: 'componentRevision',
    };
    for (const [dim, name] of Object.entries(fieldOf))
      if (scope !== undefined && f[name] !== scope[dim as ScopeDimension])
        errors.push(`${name} must be ${scope[dim as ScopeDimension]} (${scope.key})`);
  }
  return errors;
}

function queryErrors(c: JiraContent, reg: IdentifierRegistry): string[] {
  if (c.jql === null) return [];
  const errors: string[] = [];
  if (c.jql.projectKey !== c.project.project.key)
    errors.push('projectKey differs from project.yaml');
  const records = c.records.map((r) => r.record);
  for (const q of c.jql.queries) {
    const template = c.profile.jqlTemplates[q.template];
    const scope = reg.scopes.find((s) => s.key === q.scope);
    if (q.scope !== undefined && scope === undefined) {
      errors.push(`${q.key}: unknown scope ${q.scope}`);
      continue;
    }
    try {
      const got = evaluateTemplate(template.template, records, c.links, {
        ...(scope === undefined ? {} : { scope }),
        ...(q.finding === undefined ? {} : { findingKey: q.finding }),
      });
      if (got.join(' ') !== q.expect.join(' '))
        errors.push(`${q.key}: returns [${got.join(' ')}], expected [${q.expect.join(' ')}]`);
    } catch (e) {
      errors.push(`${q.key}: ${String(e)}`);
    }
  }
  return errors;
}
