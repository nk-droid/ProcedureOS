import { z } from 'zod';

/** What a permission is checked against (S03 design §4.1, proposed canonical enum §12). */
export const RESOURCE_KINDS = [
  'TENANT',
  'PROCEDURE',
  'PROCEDURE_DRAFT',
  'PROCEDURE_VERSION',
  'SOURCE',
  'EXECUTION',
  'STEP',
  'APPROVAL',
  'EVIDENCE',
  'DEVIATION',
  'WAIVER',
  'QUALIFICATION_SCOPE',
  'QUALIFICATION_RECORD',
  'CHANGE_REVIEW',
  'CHANGE_IMPACT',
  'HOLD',
  'MIGRATION_PLAN',
  'DOSSIER',
  'ANALYTICS',
  'CLAIM',
  'INTEGRATION',
  'ROLE',
  'ROLE_MAPPING',
  'DELEGATION',
  'AGENT_DRAFT',
] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/** A resource in the caller's tenant; the tenant is implied by the trusted context. */
export const ResourceRef = z.strictObject({
  kind: z.enum(RESOURCE_KINDS),
  id: z.string().min(1).max(128),
});
export type ResourceRef = z.infer<typeof ResourceRef>;
