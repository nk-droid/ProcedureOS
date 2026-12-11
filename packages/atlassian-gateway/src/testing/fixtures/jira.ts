/**
 * Hand-written Jira responses in the shapes `src/jira/schemas.ts` and `src/jira/fields.ts` assume.
 * They are not recordings: SPK-03's sanitized recordings replace them once captured. IDs, accounts
 * and hosts are placeholders (`example.invalid`); nothing here comes from a real site.
 */

type Json = Readonly<Record<string, unknown>>;

/** A Jira issue body as `GET /issue` or search returns it. [VERIFY: SPK-03 Q02] */
export function issueJson(
  id: number | string,
  overrides: { readonly fields?: Json; readonly key?: string } = {},
) {
  return {
    id: String(id),
    key: overrides.key ?? `QA-${String(id)}`,
    self: `https://example.invalid/rest/api/3/issue/${String(id)}`,
    fields: {
      project: { id: '10000', key: 'QA', name: 'Quality' },
      status: {
        name: 'In Review',
        id: '3',
        statusCategory: { id: 4, key: 'indeterminate', name: 'In Progress' },
      },
      updated: '2026-12-10T13:30:00.000+0100',
      ...overrides.fields,
    },
  };
}

/** The selectable standard fields with plausible values, for reads that select some of them. */
export const STANDARD_FIELD_VALUES: Json = Object.freeze({
  summary: 'Torque wrench out of calibration',
  issuetype: { id: '10002', name: 'Nonconformance', subtask: false },
  assignee: null,
  reporter: { accountId: 'acc-synthetic-reporter', displayName: 'Synthetic Reporter' },
  priority: { id: '3', name: 'Medium' },
  labels: ['calibration'],
  created: '2026-12-01T08:15:00.000+0000',
  resolution: null,
  duedate: '2026-12-20',
  parent: null,
});

/** `GET /project/{idOrKey}`. */
export function projectJson(overrides: Json = {}): Json {
  return {
    id: '10000',
    key: 'QA',
    name: 'Quality',
    projectTypeKey: 'software',
    self: 'https://example.invalid/rest/api/3/project/10000',
    ...overrides,
  };
}

/** `GET /user?accountId=`. */
export function userJson(accountId: string, overrides: Json = {}): Json {
  return {
    accountId,
    accountType: 'atlassian',
    active: true,
    displayName: `Synthetic user ${accountId}`,
    self: `https://example.invalid/rest/api/3/user?accountId=${accountId}`,
    ...overrides,
  };
}

/** One group as `GET /groups/picker` lists it. */
export function groupJson(groupId: string | null, name: string): Json {
  return { groupId, name, html: `<b>${name}</b>`, labels: [] };
}

/** `GET /field`: system fields and one custom field. */
export function fieldsJson(): readonly Json[] {
  return [
    {
      id: 'summary',
      name: 'Summary',
      custom: false,
      schema: { type: 'string', system: 'summary' },
    },
    { id: 'status', name: 'Status', custom: false, schema: { type: 'status', system: 'status' } },
    { id: 'labels', name: 'Labels', custom: false, schema: { type: 'array', system: 'labels' } },
    {
      id: 'customfield_10010',
      name: 'Supplier',
      custom: true,
      schema: {
        type: 'option',
        custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select',
      },
    },
  ];
}
