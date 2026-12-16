import type { RegisterMappingProfile } from '@procedureos/industry-manufacturing';
import type { JiraContent } from './model.js';

/**
 * Jira CSV for the manual R1 import (PRG-DEC-02: no write scopes). Columns use the admin field
 * labels of the mapping profile, so the importer's field mapping is a by-name match. Fields that
 * reference another issue (ISSUE_KEY) are left empty: Jira assigns keys at import, so they are set
 * by hand afterwards. CAPA narrative fields are repeated in the description in case the optional
 * fields were not created.
 */

const ORDER = [
  'QUALIFICATION_REQUEST',
  'INCOMING_INSPECTION',
  'NCR',
  'CAPA',
  'SUPPLIER_PROFILE',
] as const;

function cell(value: string): string {
  return /[",\n\r]|^\s|\s$/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function usedFields(profile: RegisterMappingProfile, content: JiraContent): string[] {
  const used = new Set(content.records.flatMap((r) => Object.keys(r.record.fields)));
  return Object.keys(profile.fields).filter((k) => used.has(k));
}

export function buildJiraCsv(content: JiraContent): string {
  const { profile } = content;
  const fields = usedFields(profile, content);
  const header = [
    'Issue Id',
    'Summary',
    'Issue Type',
    'Status',
    'Labels',
    'Labels',
    'Description',
    ...fields.map((k) => profile.fields[k]?.label ?? k),
  ];
  const records = [...content.records].sort((a, b) => {
    const ta = ORDER.indexOf(a.record.fields['recordType'] as (typeof ORDER)[number]);
    const tb = ORDER.indexOf(b.record.fields['recordType'] as (typeof ORDER)[number]);
    return (
      ta - tb || a.record.fixtureKey.localeCompare(b.record.fixtureKey, 'en', { numeric: true })
    );
  });
  const rows = records.map(({ record }, i) => {
    const narrative = fields
      .filter((k) => profile.fields[k]?.target === 'capaRecord' && record.fields[k] !== undefined)
      .map(
        (k) => `${profile.fields[k]?.label.replace(/^POS /, '') ?? k}: ${String(record.fields[k])}`,
      );
    const description = [
      record.description,
      ...(narrative.length > 0 ? ['', ...narrative] : []),
    ].join('\n');
    return [
      String(i + 1),
      record.summary,
      content.project.project.issueType,
      record.jiraStatus,
      ...record.labels,
      description,
      ...fields.map((k) => {
        const v = record.fields[k];
        return v === undefined || profile.fields[k]?.valueType === 'ISSUE_KEY' ? '' : String(v);
      }),
    ];
  });
  return [header, ...rows].map((row) => row.map(cell).join(',')).join('\n') + '\n';
}
