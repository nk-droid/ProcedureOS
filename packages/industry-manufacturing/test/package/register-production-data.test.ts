import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { RegisterMappingProfile } from '../../src/package-loader/register-mapping.js';
import {
  QUALITY_REGISTER_BINDINGS,
  QUALITY_REGISTER_FIELDS,
  QUALITY_REGISTER_FIELD_MAPPING,
  QUALITY_REGISTER_TEMPLATES,
  FINDING_TEMPLATE_REF,
} from '../../src/register/jira-quality-register.js';

const profile = RegisterMappingProfile.parse(
  parse(
    readFileSync(
      fileURLToPath(
        new URL(
          '../../package/register-mappings/jira-quality-register@1.0.0.yaml',
          import.meta.url,
        ),
      ),
      'utf8',
    ),
  ),
);

describe('register production data matches the authored profile', () => {
  it('names every field exactly as the YAML does, with its admin field type', () => {
    const typeOf = {
      LABELS: 'Labels',
      TEXT: 'Short text',
      PARAGRAPH: 'Paragraph',
      NUMBER: 'Number',
    };
    expect(Object.keys(QUALITY_REGISTER_FIELDS).sort()).toEqual(Object.keys(profile.fields).sort());
    for (const [key, field] of Object.entries(profile.fields)) {
      const coded = QUALITY_REGISTER_FIELDS[key as keyof typeof QUALITY_REGISTER_FIELDS];
      expect(coded.label).toBe(field.label);
      expect(coded.jiraType).toBe(typeOf[field.adminFieldType]);
    }
  });

  it('uses the profile finding template, collapsed to one line', () => {
    const yaml = profile.jqlTemplates.qualityFindingRegister.template.replace(/\s+/g, ' ').trim();
    expect(QUALITY_REGISTER_TEMPLATES[FINDING_TEMPLATE_REF]).toBe(yaml);
  });

  it('binds only logical fields of the profile', () => {
    const keys = new Set(Object.keys(profile.fields));
    for (const field of Object.values(QUALITY_REGISTER_FIELD_MAPPING.fields)) {
      expect(keys.has(field.path)).toBe(true);
    }
    for (const b of Object.values(QUALITY_REGISTER_BINDINGS)) {
      for (const s of Object.values(b.scopeFieldBindings)) expect(keys.has(s.fieldId)).toBe(true);
    }
  });

  it('lists every field name and type in the demo fixtures guide, character for character', () => {
    const guide = readFileSync(
      fileURLToPath(new URL('../../../../docs/DEMO-FIXTURES.md', import.meta.url)),
      'utf8',
    );
    for (const { label, jiraType } of Object.values(QUALITY_REGISTER_FIELDS)) {
      const row = guide.split('\n').find((line) => line.trim().startsWith(`| ${label} `));
      expect(row !== undefined).toBe(true);
      expect(row?.split('|')[2]?.trim()).toBe(jiraType);
    }
  });
});
