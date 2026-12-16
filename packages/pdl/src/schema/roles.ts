import { DOCUMENT_LIMITS } from '../common/limits.js';
import { z } from '../common/zod.js';
import {
  DescriptionSchema,
  extensibleObject,
  idRecord,
  keyRefSchema,
  LabelSchema,
} from './refine.js';

/** Roles (design §4.1.6, T06-005); `binding` is resolved against tenant role mappings (S03). */
export const RoleDeclSchema = extensibleObject({
  binding: keyRefSchema(['role-mapping']),
  label: LabelSchema.optional(),
  description: DescriptionSchema.optional(),
  minMembers: z.int().min(1).max(100).optional(),
  allowGroups: z.boolean().optional(),
});
export type RoleDecl = z.output<typeof RoleDeclSchema>;

export const RolesSchema = idRecord(RoleDeclSchema, DOCUMENT_LIMITS.roles);
