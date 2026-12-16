import { canonicalize, sha256Of } from '@procedureos/contracts';
import type { DraftContributor, Instant, SaveKind, Sha256 } from '@procedureos/contracts';

/*
 * Draft rules that need no database (S09 design §5.3, T09-007). The document is stored as the
 * client sent it: nothing here rewrites it, and equality is defined on its JCS form (S09-DR-010).
 */

export const MAX_OPEN_DRAFTS = 5;
export const MAX_DOCUMENT_NODES = 1000;
export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
/** The PDL schema version a new empty draft carries. */
export const DEFAULT_SCHEMA_VERSION = '1.1';

export type PdlDocument = Readonly<Record<string, unknown>>;

/** `sha256(JCS(document))`. Throws `CanonicalJsonError` for a value that is not plain JSON. */
export const documentHash = (document: PdlDocument): Sha256 => sha256Of(canonicalize(document));

/** The size the 2 MiB limit applies to: the UTF-8 bytes of the canonical form. */
export const documentBytes = (document: PdlDocument): number =>
  new TextEncoder().encode(canonicalize(document)).length;

/** The steps of the document: its array entries, or the keys of a map. */
export function countNodes(document: PdlDocument): number {
  const steps = document['steps'];
  if (Array.isArray(steps)) return steps.length;
  if (typeof steps === 'object' && steps !== null) return Object.keys(steps).length;
  return 0;
}

export const schemaVersionOf = (document: PdlDocument): string => {
  const value = document['schemaVersion'];
  return typeof value === 'string' && value.length > 0 && value.length <= 32
    ? value
    : DEFAULT_SCHEMA_VERSION;
};

/** A new draft without a document starts from the smallest valid shell. */
export const emptyDocument = (key: string): PdlDocument => ({
  schemaVersion: DEFAULT_SCHEMA_VERSION,
  key,
});

/** Autosaves are not kept as revisions; every other save kind is (S09-DR-012). */
export const retainsRevision = (kind: SaveKind): boolean => kind !== 'AUTOSAVE';

/** Autosaves and checkpoints are too frequent to audit; the rest are decisions (design §5.3). */
export const isAudited = (kind: SaveKind): boolean => kind !== 'AUTOSAVE' && kind !== 'CHECKPOINT';

/** Adds the saving account, or bumps its count and last time. Order of first contribution. */
export function upsertContributor(
  contributors: readonly DraftContributor[],
  accountId: string,
  at: Instant,
): DraftContributor[] {
  const known = contributors.some((c) => c.accountId === accountId);
  if (!known) return [...contributors, { accountId, firstAt: at, lastAt: at, saves: 1 }];
  return contributors.map((c) =>
    c.accountId === accountId ? { ...c, lastAt: at, saves: c.saves + 1 } : c,
  );
}
