import { z } from 'zod';
import { CanonicalKind, MappingMethod } from '@procedureos/contracts';
import { FIXTURE_ROOT } from '../paths.js';

/** Subject mappings and role-assignment profiles of the Northstar fixtures (T19-017). */

export const SUBJECT_MAPPINGS_PATH = `${FIXTURE_ROOT}/mappings/subject-mappings.yaml`;
export const ROLE_PROFILES_PATH = `${FIXTURE_ROOT}/mappings/role-profiles.yaml`;

const Key = z.string().regex(/^[a-z][a-zA-Z]{1,40}$/);

export const SubjectMappingsFile = z.strictObject({
  schemaVersion: z.literal(1),
  dataOrigin: z.literal('SYNTHETIC'),
  defaults: z.strictObject({
    externalSystem: z.literal('JIRA'),
    externalRefType: z.literal('JIRA_FIELD_VALUE'),
    validFrom: z.iso.datetime(),
    validUntil: z.null(),
    status: z.literal('ACTIVE'),
  }),
  mappings: z
    .array(
      z.strictObject({
        canonicalKind: CanonicalKind,
        canonicalId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/),
        externalFieldKey: Key,
        externalValue: z.string().min(1).max(512),
        mappingMethod: MappingMethod.exclude(['UNREVIEWED_CANDIDATE']),
        reviewedBy: Key.optional(),
        reviewNote: z.string().max(500).optional(),
      }),
    )
    .min(1),
  unmapped: z.array(
    z.strictObject({
      externalFieldKey: Key,
      externalValue: z.string().min(1).max(512),
      record: z.string(),
      reason: z.string().min(1).max(500),
    }),
  ),
});
export type SubjectMappingsFile = z.infer<typeof SubjectMappingsFile>;

const Persona = z.string().regex(/^[a-z][a-zA-Z]{1,40}$/);
const UserId = z.string().regex(/^U\d{1,2}$/);
const Assignment = z.union([
  z.strictObject({ user: UserId }),
  z.strictObject({ group: z.string().regex(/^G-[A-Z0-9-]{1,40}$/) }),
]);

export const RoleProfilesFile = z.strictObject({
  schemaVersion: z.literal(1),
  dataOrigin: z.literal('SYNTHETIC'),
  personas: z.record(
    Persona,
    z.strictObject({
      label: z.string(),
      roleMapping: z
        .string()
        .regex(/^[a-z][a-z-]+$/)
        .nullable(),
    }),
  ),
  separationOfDuties: z.array(
    z.strictObject({
      id: z.string().regex(/^[a-z][a-zA-Z]{1,63}$/),
      personas: z.tuple([Persona, Persona]),
      source: z.string().min(1),
    }),
  ),
  users: z.record(UserId, z.strictObject({ label: z.string().includes('SYNTHETIC') })),
  groups: z.record(z.string(), z.strictObject({ members: z.array(UserId).min(1) })),
  profiles: z.record(
    z.enum(['COMPACT_3', 'FULL_8']),
    z.strictObject({ users: z.array(UserId).min(1), assignments: z.record(Persona, Assignment) }),
  ),
});
export type RoleProfilesFile = z.infer<typeof RoleProfilesFile>;
