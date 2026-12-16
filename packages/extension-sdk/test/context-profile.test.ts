import { BUILTIN_FACT_SCHEMAS, SCOPED_QUALITY_CONTEXT_SCHEMA_V1 } from '@procedureos/contracts';
import type { FactSchemaV1 } from '@procedureos/contracts';
import { describe, expect, it } from 'vitest';
import {
  ContextProfileV1,
  predicateDepth,
  validateContextProfile,
} from '../src/context-profile.js';
import type { ContextProfileV1 as Profile, Predicate } from '../src/context-profile.js';
import { SCOPED_QUALITY_PROFILE, profileCopy } from './fixtures/scoped-quality-profile.js';

/** T05-006: the context profile model (P-05-09, S05-DR-064). */

const BUILTINS: ReadonlyMap<string, FactSchemaV1> = new Map(
  BUILTIN_FACT_SCHEMAS.map((s) => [s.ref, s]),
);

const issuesOf = (profile: unknown) => {
  const result = validateContextProfile(profile, BUILTINS);
  return result.ok ? [] : result.issues.map((i) => i.path);
};

/** The profile with the rules of its only rule set changed by `edit`. */
function withRules(edit: (rules: Profile['deriverRules'][number]['rules']) => void): Profile {
  const profile = profileCopy();
  const [set] = profile.deriverRules;
  if (set === undefined) throw new Error('fixture');
  edit(set.rules);
  return profile;
}

const ruleIndex = (field: string) =>
  SCOPED_QUALITY_PROFILE.deriverRules[0].rules.findIndex((r) => r.field === field);

describe('the SRS §8.5 test profile', () => {
  it('validates against the built-in schema', () => {
    expect(validateContextProfile(SCOPED_QUALITY_PROFILE, BUILTINS)).toEqual({
      ok: true,
      profile: SCOPED_QUALITY_PROFILE,
    });
  });

  it('derives every field of the schema except state', () => {
    const fields = SCOPED_QUALITY_PROFILE.deriverRules[0].rules.map((r) => r.field).sort();
    expect(fields).toEqual(
      Object.keys(SCOPED_QUALITY_CONTEXT_SCHEMA_V1.fields)
        .filter((f) => f !== 'state')
        .sort(),
    );
  });
});

describe('validateContextProfile', () => {
  it('refuses a rule for a field the schema does not declare (VALIDATION_FAILED)', () => {
    const profile = withRules((rules) => {
      rules.push({ field: 'supplierRiskScore', rule: 'SCOPE_RESOLVED' });
    });
    expect(issuesOf(profile)).toEqual(['deriverRules[0].rules[7].field']);
  });

  it('refuses a rule for state, a second rule and a missing rule', () => {
    expect(
      issuesOf(withRules((rules) => rules.push({ field: 'state', rule: 'SNAPSHOT_ID' }))),
    ).toEqual(['deriverRules[0].rules[7].field']);
    expect(
      issuesOf(withRules((rules) => rules.push({ field: 'snapshotId', rule: 'SNAPSHOT_ID' }))),
    ).toEqual(['deriverRules[0].rules[7].field']);
    expect(issuesOf(withRules((rules) => rules.splice(ruleIndex('scopeVersion'), 1)))).toEqual([
      'deriverRules[0].rules',
    ]);
  });

  it('matches rules to field types and to the sources the schema allows', () => {
    const at = ruleIndex('snapshotId');
    expect(
      issuesOf(withRules((rules) => (rules[at] = { field: 'snapshotId', rule: 'SCOPE_VERSION' }))),
    ).toEqual([`deriverRules[0].rules[${String(at)}].rule`]);
    const blocker = ruleIndex('nonWaivableBlocker');
    expect(
      issuesOf(
        withRules((rules) => {
          const rule = rules[blocker];
          if (rule?.rule === 'EXISTS_APPLICABLE') {
            rules[blocker] = {
              ...rule,
              source: 'correctiveActionRegister',
              recordFilter: { field: 'status', op: 'EQ', value: 'OPEN' },
            };
          }
        }),
      ),
    ).toEqual([`deriverRules[0].rules[${String(blocker)}].source`]);
    const scope = ruleIndex('scopeResolved');
    expect(
      issuesOf(
        withRules((rules) => (rules[scope] = { field: 'scopeResolved', rule: 'SNAPSHOT_ID' })),
      ),
    ).toEqual([
      `deriverRules[0].rules[${String(scope)}].rule`,
      `deriverRules[0].rules[${String(scope)}].rule`,
    ]);
  });

  it('reads only mapped domain fields and declared scope fields', () => {
    const at = ruleIndex('applicableUnresolvedFinding');
    const profile = withRules((rules) => {
      const rule = rules[at];
      if (rule?.rule !== 'EXISTS_APPLICABLE') return;
      rules[at] = {
        ...rule,
        recordFilter: { field: 'supplierName', op: 'EQ', value: 'Acme' },
        applicability: {
          combine: 'ALL',
          dimensions: [
            {
              dimension: 'supplierSite',
              recordScopeField: 'plantCode',
              match: 'CANONICAL_EQUALS',
              whenRecordValueMissing: 'UNRESOLVED',
            },
          ],
        },
      };
    });
    expect(issuesOf(profile)).toEqual([
      `deriverRules[0].rules[${String(at)}].recordFilter`,
      `deriverRules[0].rules[${String(at)}].applicability.dimensions[0].recordScopeField`,
    ]);
  });

  it('collects matches of EXISTS_APPLICABLE fields only', () => {
    const at = ruleIndex('sourceFindingIds');
    const profile = withRules((rules) => {
      const rule = rules[at];
      if (rule?.rule === 'COLLECT_IDS') rules[at] = { ...rule, fields: ['scopeResolved'] };
    });
    expect(issuesOf(profile)).toEqual([`deriverRules[0].rules[${String(at)}].fields[0]`]);
  });

  it('refuses rules for an unknown schema and sources of no profile', () => {
    const unknownSchema = profileCopy();
    const [set] = unknownSchema.deriverRules;
    if (set === undefined) throw new Error('fixture');
    unknownSchema.deriverRules[0] = { ...set, schemaRef: 'schema:supplier-risk@1.0.0' as never };
    expect(issuesOf(unknownSchema)).toEqual(['deriverRules[0].schemaRef']);

    const oneSource = profileCopy();
    oneSource.sources.pop();
    expect(issuesOf(oneSource)).toContain(
      `deriverRules[0].rules[${String(ruleIndex('requiredEffectivenessUnverified'))}].source`,
    );
  });

  it('accepts rules for a schema the profile itself adds', () => {
    const profile = profileCopy();
    const schema = { ...SCOPED_QUALITY_CONTEXT_SCHEMA_V1, ref: 'schema:supplier-quality@1.0.0' };
    const [set] = profile.deriverRules;
    if (set === undefined) throw new Error('fixture');
    const added = {
      ...profile,
      factSchemas: [schema],
      deriverRules: [{ ...set, schemaRef: schema.ref }],
    };
    expect(validateContextProfile(added, new Map()).ok).toBe(true);
  });
});

describe('ContextProfileV1', () => {
  const parses = (profile: unknown) => ContextProfileV1.safeParse(profile).success;

  it('ties sources to field mapping sets that map their domain fields', () => {
    const unknownSet = profileCopy();
    const [first] = unknownSet.sources;
    if (first === undefined) throw new Error('fixture');
    unknownSet.sources[0] = { ...first, fieldMappingsRef: 'fm:other@1.0.0' };
    expect(parses(unknownSet)).toBe(false);
    const unmapped = profileCopy();
    unmapped.sources[0] = { ...first, domainFields: ['status', 'waivable'] };
    expect(parses(unmapped)).toBe(false);
  });

  it('refuses repeated source keys and rule sets', () => {
    const profile = profileCopy();
    expect(parses({ ...profile, sources: [...profile.sources, ...profile.sources] })).toBe(false);
    expect(
      parses({ ...profile, deriverRules: [...profile.deriverRules, ...profile.deriverRules] }),
    ).toBe(false);
  });

  it('checks predicate operands and depth', () => {
    const filter = (recordFilter: unknown) =>
      parses(
        withRules((rules) => {
          const at = ruleIndex('applicableUnresolvedFinding');
          const rule = rules[at];
          if (rule?.rule === 'EXISTS_APPLICABLE') {
            rules[at] = { ...rule, recordFilter: recordFilter as Predicate };
          }
        }),
      );
    expect(filter({ field: 'status', op: 'IN', value: 'OPEN' })).toBe(false);
    expect(filter({ field: 'status', op: 'EQ', value: ['OPEN'] })).toBe(false);
    expect(filter({ field: 'status', op: 'IS_NULL', value: null })).toBe(false);
    expect(filter({ field: 'status', op: 'IS_NULL' })).toBe(true);
    let deep: Predicate = { field: 'status', op: 'IS_NULL' };
    for (let i = 0; i < 6; i += 1) deep = { not: deep };
    expect(predicateDepth(deep)).toBe(7);
    expect(filter(deep)).toBe(false);
  });

  it('accepts only Jira field paths in mappings', () => {
    const profile = profileCopy();
    const [set] = profile.fieldMappings;
    if (set === undefined) throw new Error('fixture');
    profile.fieldMappings[0] = {
      ...set,
      fields: { ...set.fields, status: { path: 'fields["status"]', type: 'string' } },
    };
    expect(parses(profile)).toBe(false);
  });
});
