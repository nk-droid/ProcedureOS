import type { RoleProfilesFile } from './model.js';

/**
 * Separation-of-duties validation of the persona profiles (S19-DR-063, design §6.2). A profile
 * passes when it assigns every persona, uses exactly its declared users and no SoD pair shares a
 * user (group assignments count every member).
 */

export type ProfileIssue = {
  code: 'SOD_VIOLATION' | 'CONTENT_INVALID';
  /** Field path in role-profiles.yaml, e.g. `profiles.FULL_8.assignments.controlOwner`. */
  field: string;
  message: string;
};

const EXPECTED_USERS: Record<string, number> = { COMPACT_3: 3, FULL_8: 8 };

export function checkRoleProfiles(file: RoleProfilesFile): ProfileIssue[] {
  const issues: ProfileIssue[] = [];
  const personas = Object.keys(file.personas);
  for (const rule of file.separationOfDuties) {
    for (const p of rule.personas) {
      if (!personas.includes(p)) {
        issues.push({
          code: 'CONTENT_INVALID',
          field: `separationOfDuties.${rule.id}`,
          message: `unknown persona ${p}`,
        });
      }
    }
  }
  for (const [name, profile] of Object.entries(file.profiles)) {
    const at = (persona: string) => `profiles.${name}.assignments.${persona}`;
    const members = new Map<string, string[]>();
    for (const persona of personas) {
      const assignment = profile.assignments[persona];
      if (assignment === undefined) {
        issues.push({ code: 'CONTENT_INVALID', field: at(persona), message: 'not assigned' });
        continue;
      }
      const users =
        'user' in assignment ? [assignment.user] : (file.groups[assignment.group]?.members ?? []);
      if ('group' in assignment && users.length === 0) {
        issues.push({ code: 'CONTENT_INVALID', field: at(persona), message: 'unknown group' });
      }
      for (const u of users) {
        if (!profile.users.includes(u)) {
          issues.push({
            code: 'CONTENT_INVALID',
            field: at(persona),
            message: `${u} not in profile`,
          });
        }
      }
      members.set(persona, users);
    }
    for (const persona of Object.keys(profile.assignments)) {
      if (!personas.includes(persona)) {
        issues.push({ code: 'CONTENT_INVALID', field: at(persona), message: 'unknown persona' });
      }
    }
    const used = new Set([...members.values()].flat());
    if (used.size !== EXPECTED_USERS[name] || used.size !== profile.users.length) {
      issues.push({
        code: 'CONTENT_INVALID',
        field: `profiles.${name}.users`,
        message: `uses ${String(used.size)} distinct users, expected ${String(EXPECTED_USERS[name])}`,
      });
    }
    for (const rule of file.separationOfDuties) {
      const [a, b] = rule.personas;
      const shared = (members.get(a) ?? []).filter((u) => (members.get(b) ?? []).includes(u));
      if (shared.length > 0) {
        issues.push({
          code: 'SOD_VIOLATION',
          field: at(b),
          message: `${rule.id}: ${a} and ${b} share ${shared.join(', ')}`,
        });
      }
    }
  }
  return issues;
}
