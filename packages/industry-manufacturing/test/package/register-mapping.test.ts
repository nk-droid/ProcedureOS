import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  bindJqlTemplate,
  JIRA_FIELD_ID,
  RegisterMappingProfile,
} from '../../src/package-loader/register-mapping.js';

const path = fileURLToPath(
  new URL('../../package/register-mappings/jira-quality-register@1.0.0.yaml', import.meta.url),
);
const profile = RegisterMappingProfile.parse(parse(readFileSync(path, 'utf8')));
const issuesOf = (edit: (p: RegisterMappingProfile) => void): string[] => {
  const copy = structuredClone(profile);
  edit(copy);
  const r = RegisterMappingProfile.safeParse(copy);
  return r.success ? [] : r.error.issues.map((i) => i.message);
};
/** A manifest-like binding: every logical field on its own custom field. */
const fieldIds = Object.fromEntries(
  Object.keys(profile.fields).map((k, i) => [k, `customfield_${String(10100 + i)}`]),
);

describe('register-mapping:jira-quality-register@1.0.0 (T19-015)', () => {
  it('parses and binds every scope dimension to one field', () => {
    expect(profile.provisioning.r1).toBe('ADMIN_FIELDS');
    expect(
      Object.entries(profile.fields)
        .filter(([, f]) => f.target === 'scope')
        .map(([k, f]) => `${f.scopeDimension ?? ''}=${k}`),
    ).toEqual([
      'supplier=supplierId',
      'supplierSite=supplierSiteId',
      'receivingPlant=receivingPlantId',
      'component=componentId',
      'revision=componentRevision',
    ]);
  });

  it('S19-AC-004: CAPA Jira Done maps to correctiveActionState IMPLEMENTED only', () => {
    expect(profile.statusPolicy).toEqual({
      usedForFacts: false,
      rules: [
        {
          recordTypes: ['CAPA'],
          statusCategory: 'done',
          atMost: { field: 'correctiveActionState', value: 'IMPLEMENTED' },
        },
      ],
    });
    expect(
      issuesOf((p) => {
        p.statusPolicy.rules[0]!.atMost = {
          field: 'effectivenessState',
          value: 'VERIFIED_EFFECTIVE',
        };
      }).join(),
    ).toMatch(/S13-DR-015/);
  });

  it('effectiveness comes from its own CAPA field with the canonical values', () => {
    expect(profile.fields['effectivenessState']).toMatchObject({
      target: 'fact',
      required: true,
      recordTypes: ['CAPA'],
      values: [
        'NOT_REQUIRED',
        'PENDING_VERIFICATION',
        'VERIFIED_EFFECTIVE',
        'VERIFIED_INEFFECTIVE',
      ],
    });
    expect(
      issuesOf((p) => {
        p.fields['effectivenessState']!.values = ['DONE'];
      }),
    ).toEqual([
      'effectivenessState values must be NOT_REQUIRED, PENDING_VERIFICATION, VERIFIED_EFFECTIVE, VERIFIED_INEFFECTIVE',
    ]);
  });

  it('JQL templates resolve with manifest field IDs', () => {
    const qf = bindJqlTemplate(profile.jqlTemplates.qualityFindingRegister.template, {
      projectKey: 'NSQ',
      fieldIds,
      scope: { supplierSite: 'SUP-ACME-SITE-01', component: 'BRK-17' },
    });
    expect(qf).toBe(
      'project = "NSQ" AND cf[10100] in ("NCR", "INCOMING_INSPECTION") AND cf[10102] = "SUP-ACME-SITE-01" AND cf[10104] = "BRK-17"',
    );
    const ca = bindJqlTemplate(profile.jqlTemplates.correctiveActionRegister.template, {
      projectKey: 'NSQ',
      fieldIds,
      findingKey: 'NSQ-7',
    });
    expect(ca).toBe('project = "NSQ" AND cf[10100] = "CAPA" AND issue in linkedIssues("NSQ-7")');
    expect(Object.values(fieldIds).every((id) => JIRA_FIELD_ID.test(id))).toBe(true);
  });

  it('escapes literals, rejects control characters, bad field IDs and missing bindings', () => {
    const t = '{f.componentId} = {scope.component}';
    expect(bindJqlTemplate(t, { projectKey: 'P', fieldIds, scope: { component: 'a"b\\c' } })).toBe(
      'cf[10104] = "a\\"b\\\\c"',
    );
    expect(() =>
      bindJqlTemplate(t, { projectKey: 'P', fieldIds, scope: { component: 'x\n OR 1=1' } }),
    ).toThrow(/control character/);
    expect(() =>
      bindJqlTemplate(t, { projectKey: 'P', fieldIds: { componentId: 'cf[1] OR x' }, scope: {} }),
    ).toThrow(/no valid field ID/);
    expect(() => bindJqlTemplate(t, { projectKey: 'P', fieldIds })).toThrow(/not bound/);
  });

  it('rejects unknown placeholders and an ORDER BY in a template', () => {
    expect(
      issuesOf((p) => {
        p.jqlTemplates.qualityFindingRegister.template += ' AND {f.riskScore} = 1 ORDER BY key';
      }),
    ).toEqual([
      'unknown placeholder {f.riskScore}',
      'the adapter appends ORDER BY; templates must not',
    ]);
  });
});
