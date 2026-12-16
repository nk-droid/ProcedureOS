import { parse } from 'yaml';
import type { ContentCheck, ValidationIssue } from '../validate/cross-refs.js';
import type { IdentifierRegistry } from '../validate/identifiers.js';
import { loadJiraContent } from '../jira/model.js';
import {
  ROLE_PROFILES_PATH,
  RoleProfilesFile,
  SUBJECT_MAPPINGS_PATH,
  SubjectMappingsFile,
} from './model.js';
import { checkRoleProfiles } from './role-profiles.js';

/** Register fields that carry canonical scope IDs, with the kind they map to. */
const SCOPE_FIELDS: Record<string, string> = {
  supplierId: 'SUPPLIER',
  supplierSiteId: 'SUPPLIER_SITE',
  receivingPlantId: 'RECEIVING_PLANT',
  componentId: 'COMPONENT',
  componentRevision: 'COMPONENT_REVISION',
};

/** Canonical IDs the registry declares, per canonical kind. */
function declaredIds(reg: IdentifierRegistry): Record<string, Set<string>> {
  return {
    SUPPLIER: new Set(reg.suppliers.map((s) => s.id)),
    SUPPLIER_SITE: new Set(reg.supplierSites.map((s) => s.id)),
    RECEIVING_PLANT: new Set(reg.plants.map((p) => p.id)),
    COMPONENT: new Set(reg.components.map((c) => c.id)),
    COMPONENT_REVISION: new Set(
      reg.components.flatMap((c) => c.revisions.map((r) => `${c.id}/${r}`)),
    ),
  };
}

/** Subject mappings and persona profiles (T19-017) against the registry and the Jira records. */
export const mappingsCheck: ContentCheck = ({ files, registry }) => {
  const issues: ValidationIssue[] = [];
  const fail = (file: string, message: string, code: ValidationIssue['code'] = 'CONTENT_INVALID') =>
    issues.push({ code, file, line: null, message });
  const mappingsText = files.get(SUBJECT_MAPPINGS_PATH);
  const profilesText = files.get(ROLE_PROFILES_PATH);
  if (mappingsText === undefined || profilesText === undefined) return issues;

  const profiles = RoleProfilesFile.safeParse(parse(profilesText));
  if (!profiles.success) fail(ROLE_PROFILES_PATH, profiles.error.message);
  else {
    for (const i of checkRoleProfiles(profiles.data)) {
      fail(ROLE_PROFILES_PATH, `${i.field}: ${i.message}`, i.code);
    }
  }

  const parsed = SubjectMappingsFile.safeParse(parse(mappingsText));
  if (!parsed.success) {
    fail(SUBJECT_MAPPINGS_PATH, parsed.error.message);
    return issues;
  }
  const { mappings, unmapped } = parsed.data;
  const declared = declaredIds(registry);
  const seen = new Set<string>();
  for (const m of mappings) {
    const key = `${m.externalFieldKey}=${m.externalValue}`;
    if (seen.has(key)) fail(SUBJECT_MAPPINGS_PATH, `${key} is mapped twice`);
    seen.add(key);
    if (!(declared[m.canonicalKind]?.has(m.canonicalId) ?? false)) {
      fail(SUBJECT_MAPPINGS_PATH, `${m.canonicalId} is not a declared ${m.canonicalKind}`);
    }
    const exact = m.mappingMethod === 'STABLE_ID_EXACT';
    const scopeKind = SCOPE_FIELDS[m.externalFieldKey];
    if (exact && scopeKind !== m.canonicalKind) {
      fail(
        SUBJECT_MAPPINGS_PATH,
        `${key}: a STABLE_ID_EXACT mapping needs a ${m.canonicalKind} field`,
      );
    }
    const value =
      m.canonicalKind === 'COMPONENT_REVISION' ? m.canonicalId.split('/')[1] : m.canonicalId;
    if (exact && value !== m.externalValue) {
      fail(SUBJECT_MAPPINGS_PATH, `${key}: STABLE_ID_EXACT needs the canonical ID as the value`);
    }
    if (!exact && m.reviewedBy === undefined) {
      fail(SUBJECT_MAPPINGS_PATH, `${key}: a REVIEWED_MAPPING names its reviewer`);
    }
  }
  const reviewed = mappings.filter((m) => m.mappingMethod === 'REVIEWED_MAPPING');
  if (reviewed.length !== 1 || reviewed[0]?.externalValue !== 'Acme Site A') {
    fail(SUBJECT_MAPPINGS_PATH, 'expected exactly one reviewed mapping, for "Acme Site A"');
  }
  for (const u of unmapped) {
    if (seen.has(`${u.externalFieldKey}=${u.externalValue}`)) {
      fail(SUBJECT_MAPPINGS_PATH, `${u.externalValue} is listed as unmapped but has a mapping`);
    }
  }

  let jira: ReturnType<typeof loadJiraContent>;
  try {
    jira = loadJiraContent(files);
  } catch {
    return issues; // the Jira check reports malformed records
  }
  for (const { record } of jira?.records ?? []) {
    const fields = record.fields;
    for (const field of Object.keys(SCOPE_FIELDS)) {
      const value = fields[field];
      if (typeof value === 'string' && !seen.has(`${field}=${value}`)) {
        fail(SUBJECT_MAPPINGS_PATH, `${record.fixtureKey}: ${field}=${value} has no mapping`);
      }
    }
    const text = fields['supplierDisplayText'];
    if (typeof text === 'string' && fields['supplierSiteId'] === undefined) {
      const listed = unmapped.some(
        (u) => u.externalValue === text && u.record === record.fixtureKey,
      );
      if (!seen.has(`supplierDisplayText=${text}`) && !listed) {
        fail(
          SUBJECT_MAPPINGS_PATH,
          `${record.fixtureKey}: "${text}" is neither mapped nor unmapped`,
        );
      }
    }
  }
  return issues;
};
