import { PERMISSION_CATALOG, ROLE_TEMPLATE_KEYS } from './permissions.js';
import type { GrantConstraint, PermissionKey, RoleTemplateKey } from './permissions.js';

export type PermissionGrant = { readonly key: PermissionKey; readonly constraint: GrantConstraint };

/** Bumped when a release changes a template; provisioning records it (S03-DR-032). */
export const ROLE_TEMPLATE_VERSION = 1;

/** The 11 default role templates, derived from the permission catalog in catalog order. */
export const DEFAULT_ROLE_TEMPLATES: Readonly<Record<RoleTemplateKey, readonly PermissionGrant[]>> =
  Object.freeze(
    Object.fromEntries(
      ROLE_TEMPLATE_KEYS.map((template) => [
        template,
        Object.freeze(
          PERMISSION_CATALOG.flatMap((p): PermissionGrant[] => {
            const constraint = (p.templates as Partial<Record<RoleTemplateKey, GrantConstraint>>)[
              template
            ];
            return constraint === undefined ? [] : [{ key: p.key, constraint }];
          }),
        ),
      ]),
    ) as Record<RoleTemplateKey, readonly PermissionGrant[]>,
  );
