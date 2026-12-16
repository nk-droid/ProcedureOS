import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { repoRoot } from '../src/paths.js';
import { validateContent, type ContentFiles } from '../src/validate/index.js';
import { loadContentFiles } from '../src/validate/load.js';
import {
  ROLE_PROFILES_PATH,
  RoleProfilesFile,
  SUBJECT_MAPPINGS_PATH,
} from '../src/mappings/model.js';
import { checkRoleProfiles } from '../src/mappings/role-profiles.js';

const files = loadContentFiles(repoRoot);
const profiles = RoleProfilesFile.parse(parse(files.get(ROLE_PROFILES_PATH) ?? ''));
const edited = (edit: (p: RoleProfilesFile) => void) => {
  const copy = structuredClone(profiles);
  edit(copy);
  return checkRoleProfiles(copy);
};
const issuesWith = (path: string, edit: (t: string) => string): string[] =>
  validateContent(new Map([...files, [path, edit(files.get(path) ?? '')]]) as ContentFiles).map(
    (i) => `${i.code} ${i.message}`,
  );

describe('role-assignment profiles (T19-017, S19-DR-063)', () => {
  it('COMPACT_3 and FULL_8 pass the SoD validator', () => {
    expect(checkRoleProfiles(profiles)).toEqual([]);
    expect(Object.keys(profiles.profiles).sort()).toEqual(['COMPACT_3', 'FULL_8']);
  });

  it('a profile with requester = quality reviewer fails SOD_VIOLATION', () => {
    expect(
      edited((p) => {
        p.profiles.COMPACT_3 = {
          ...p.profiles.COMPACT_3,
          assignments: {
            ...p.profiles.COMPACT_3.assignments,
            supplierQualityReviewer: { user: 'U1' },
          },
        };
      }),
    ).toEqual([
      {
        code: 'SOD_VIOLATION',
        field: 'profiles.COMPACT_3.assignments.supplierQualityReviewer',
        message:
          'requesterNotQualityReviewer: procurementRequester and supplierQualityReviewer share U1',
      },
    ]);
  });

  it('expands group assignments and rejects quality reviewer = control owner', () => {
    expect(
      edited((p) => {
        p.groups['G-SUPPLIER-QUALITY'] = { members: ['U2', 'U4'] };
      }).map((i) => `${i.code} ${i.field}`),
    ).toEqual(['SOD_VIOLATION profiles.FULL_8.assignments.controlOwner']);
  });

  it('allows one user in two personas only where no rule separates them', () => {
    // COMPACT_3 gives U2 quality review, finance approval and procedure review.
    const u2 = Object.entries(profiles.profiles.COMPACT_3.assignments)
      .filter(([, a]) => 'user' in a && a.user === 'U2')
      .map(([persona]) => persona);
    expect(u2).toEqual(['supplierQualityReviewer', 'financeApprover', 'procedureReviewer']);
    expect(
      edited((p) => {
        delete p.profiles.FULL_8.assignments['publisher'];
      }).map((i) => `${i.code} ${i.field} ${i.message}`),
    ).toEqual([
      'CONTENT_INVALID profiles.FULL_8.assignments.publisher not assigned',
      'CONTENT_INVALID profiles.FULL_8.users uses 7 distinct users, expected 8',
    ]);
  });
});

describe('subject mappings (T19-017)', () => {
  it('validate against the registry and the Jira records', () => {
    expect(validateContent(files)).toEqual([]);
  });

  it('keep exactly one reviewed mapping and no mapping for NCR-226', () => {
    expect(
      issuesWith(SUBJECT_MAPPINGS_PATH, (t) =>
        t.replace('mappingMethod: REVIEWED_MAPPING', 'mappingMethod: STABLE_ID_EXACT'),
      ),
    ).toContain('CONTENT_INVALID expected exactly one reviewed mapping, for "Acme Site A"');
    expect(
      issuesWith(SUBJECT_MAPPINGS_PATH, (t) =>
        t.replace('externalValue: Acme Site A', 'externalValue: Acme Industrial'),
      ),
    ).toContain('CONTENT_INVALID Acme Industrial is listed as unmapped but has a mapping');
  });

  it('report record values without a mapping and undeclared canonical IDs', () => {
    expect(
      issuesWith(SUBJECT_MAPPINGS_PATH, (t) =>
        t.replace(
          /^ {2}- canonicalKind: COMPONENT_REVISION\n {4}canonicalId: BRK-17\/C\n(?: {4}.*\n)+/m,
          '',
        ),
      ),
    ).toContain('CONTENT_INVALID QR-101: componentRevision=C has no mapping');
    expect(
      issuesWith(SUBJECT_MAPPINGS_PATH, (t) =>
        t.replace('canonicalId: BRK-22/A', 'canonicalId: BRK-22/B'),
      ),
    ).toEqual(
      expect.arrayContaining(['CONTENT_INVALID BRK-22/B is not a declared COMPONENT_REVISION']),
    );
  });
});
