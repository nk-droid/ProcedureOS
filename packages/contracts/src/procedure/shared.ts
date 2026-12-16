import { z } from 'zod';
import { zJsonValue, zSafeText } from '../validation/index.js';

/** Largest stored PDL document or YAML text (design §3.2). */
export const DRAFT_DOCUMENT_MAX_BYTES = 2_097_152;
export const DRAFT_NODE_MAX = 1_000;

/** S09-DR-001: lowercase dotted segments, at most eight, 128 characters. */
export const PROCEDURE_KEY_PATTERN = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){0,7}$/;
export const zProcedureKey = z.string().min(1).max(128).regex(PROCEDURE_KEY_PATTERN);

/** Strict `MAJOR.MINOR.PATCH` (VER-001). */
export const SEMVER_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
export const zSemver = z.string().min(5).max(32).regex(SEMVER_PATTERN);

/** `[major, minor, patch]` as the selection index stores it. */
export function semverSort(semver: string): [number, number, number] | null {
  const match = SEMVER_PATTERN.exec(semver);
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** `sha256:<64 hex>` as a bounded string (hashes are compared by value only). */
export const zHashString = z
  .string()
  .max(71)
  .regex(/^sha256:[0-9a-f]{64}$/);

/**
 * A PDL document in a draft or version: any JSON object, kept verbatim. Unknown fields are never
 * stripped (S09-AC-002 precondition); the size limit is the canonical JSON bytes. Decimals are
 * carried as strings, which the PDL schema (S06) enforces per type.
 */
export const zPdlDocument = zJsonValue({ maxBytes: DRAFT_DOCUMENT_MAX_BYTES }).refine(
  (value) => typeof value === 'object' && value !== null && !Array.isArray(value),
  'Expected a JSON object',
) as unknown as z.ZodType<Record<string, unknown>, Record<string, unknown>>;

export const zYamlText = z.string().max(DRAFT_DOCUMENT_MAX_BYTES);

export const zReleaseNotes = zSafeText(20_000, { min: 1 });
export const zRationale = zSafeText(4_000);
export const zReason = zSafeText(2_000, { min: 10 });
export const zAccountId = z.string().min(1).max(128);

/** Page parameters shared by LIST queries (default 50, max 200; S09 design §4). */
export const PAGE_LIMIT_DEFAULT = 50;
export const PAGE_LIMIT_MAX = 200;
