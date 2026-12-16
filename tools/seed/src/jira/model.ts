import { RegisterMappingProfile } from '@procedureos/industry-manufacturing';
import { parse } from 'yaml';
import { z } from 'zod';
import { FIXTURE_ROOT, PACKAGE_CONTENT_ROOT } from '../paths.js';
import type { ContentFiles } from '../validate/cross-refs.js';

/** Northstar Jira content (T19-015/T19-016): records, links, project and bound queries. */

export const JIRA_DIR = `${FIXTURE_ROOT}/jira`;
export const RECORDS_DIR = `${JIRA_DIR}/records`;
export const PROFILE_PATH = `${PACKAGE_CONTENT_ROOT}/register-mappings/jira-quality-register@1.0.0.yaml`;
export const CSV_PATH = `${JIRA_DIR}/import/nsq-records.csv`;
export const TEXT_SUFFIX = '(SYNTHETIC — Northstar demo)';

export const JiraRecordFile = z.strictObject({
  fixtureKey: z.string(),
  summary: z.string().min(10).max(255),
  jiraStatus: z.enum(['To Do', 'In Progress', 'Done']),
  labels: z.array(z.string()).length(2),
  fields: z.record(z.string(), z.union([z.string().min(1), z.number().int()])),
  description: z.string().min(20).max(4000),
});
export type JiraRecordFile = z.infer<typeof JiraRecordFile>;

export const LinksFile = z.strictObject({
  schemaVersion: z.literal(1),
  links: z.array(
    z.strictObject({
      from: z.string(),
      type: z.enum(['Relates', 'Cause']),
      fallbackType: z.literal('Relates').optional(),
      to: z.string(),
    }),
  ),
});
export type JiraLink = z.infer<typeof LinksFile>['links'][number];

export const ProjectFile = z.strictObject({
  schemaVersion: z.literal(1),
  project: z.strictObject({
    key: z.string().regex(/^[A-Z][A-Z0-9]{1,9}$/),
    name: z.string().endsWith('(SYNTHETIC)'),
    style: z.literal('COMPANY_MANAGED'),
    issueType: z.string(),
  }),
  mappingProfile: z.string(),
  fieldProvisioning: z.literal('ADMIN_FIELDS'),
  labels: z.strictObject({ namespace: z.string(), fixturePrefix: z.string() }),
  registers: z.record(
    z.string(),
    z.strictObject({
      template: z.string(),
      pageSize: z.number().int().min(1).max(100),
      maxRecords: z.number().int().min(1).max(1000),
    }),
  ),
});
export type ProjectFile = z.infer<typeof ProjectFile>;

export const JqlFile = z.strictObject({
  schemaVersion: z.literal(1),
  projectKey: z.string(),
  queries: z.array(
    z.strictObject({
      key: z.string(),
      template: z.enum(['qualityFindingRegister', 'correctiveActionRegister']),
      scope: z.string().optional(),
      finding: z.string().optional(),
      expect: z.array(z.string()),
    }),
  ),
});
export type JqlFile = z.infer<typeof JqlFile>;

export type JiraContent = {
  profile: RegisterMappingProfile;
  project: ProjectFile;
  /** Records in file-name order, keyed by path. */
  records: { path: string; record: JiraRecordFile }[];
  links: JiraLink[];
  jql: JqlFile | null;
};

/** Parses the Jira content; throws a ZodError or YAML error on the first malformed file. */
export function loadJiraContent(files: ContentFiles): JiraContent | null {
  const text = (path: string): string | undefined => files.get(path);
  const profileText = text(PROFILE_PATH);
  const projectText = text(`${JIRA_DIR}/project.yaml`);
  if (profileText === undefined || projectText === undefined) return null;
  const linksText = text(`${JIRA_DIR}/links.yaml`);
  const jqlText = text(`${JIRA_DIR}/jql.yaml`);
  return {
    profile: RegisterMappingProfile.parse(parse(profileText)),
    project: ProjectFile.parse(parse(projectText)),
    records: [...files]
      .filter(([p]) => p.startsWith(`${RECORDS_DIR}/`) && p.endsWith('.yaml'))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([path, t]) => ({ path, record: JiraRecordFile.parse(parse(t)) })),
    links: linksText === undefined ? [] : LinksFile.parse(parse(linksText)).links,
    jql: jqlText === undefined ? null : JqlFile.parse(parse(jqlText)),
  };
}
