import { DOCUMENT_LIMITS } from '../common/limits.js';
import { z } from '../common/zod.js';
import { addPdlIssue, checkUnique, closedObject, IdSchema, SemVerSchema } from './refine.js';

/** Imports (design §4.1.2, S06-DR-025, T06-005); resolution and integrity are checked later. */

export const PACKAGE_NAME_PATTERN = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
export const DEFERRED_INTEGRITY = 'resolved-and-recorded-at-publication';
export const INTEGRITY_PATTERN = /^sha256:[0-9a-f]{64}$/;

export const ImportSchema = closedObject({
  package: z.string().check(
    z.superRefine<string>((value, ctx) => {
      if (!PACKAGE_NAME_PATTERN.test(value)) {
        addPdlIssue(
          ctx,
          'INVALID_IDENTIFIER',
          `"${value}" is not a package name such as "procedureos.core".`,
        );
      }
    }),
  ),
  version: SemVerSchema,
  integrity: z.string().check(
    z.superRefine<string>((value, ctx) => {
      if (value !== DEFERRED_INTEGRITY && !INTEGRITY_PATTERN.test(value)) {
        addPdlIssue(
          ctx,
          'INVALID_FIELD_TYPE',
          `Integrity is "sha256:" and 64 lowercase hex digits, or "${DEFERRED_INTEGRITY}".`,
          [],
          { expected: `"sha256:<64 hex digits>" or "${DEFERRED_INTEGRITY}"` },
        );
      }
    }),
  ),
  as: IdSchema.optional(),
});
export type Import = z.output<typeof ImportSchema>;

export const ImportsSchema = z
  .array(ImportSchema)
  .max(DOCUMENT_LIMITS.imports)
  .check(
    z.superRefine((imports, ctx) => {
      checkUnique(ctx, imports, (entry) => entry.package, 'package', 'imports');
      checkUnique(ctx, imports, (entry) => entry.as, 'as', 'import aliases');
    }),
  );
