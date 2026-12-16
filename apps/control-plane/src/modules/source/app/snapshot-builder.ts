import { decodeJsonBody } from '@procedureos/atlassian-gateway';
import {
  SNAPSHOT_WARNINGS_MAX,
  SOURCE_FIELD_ERROR_CODES,
  SOURCE_LIMITS,
  canonicalize,
  sha256Of,
} from '@procedureos/contracts';
import type {
  ErrorCode,
  FieldErrorCode,
  Sha256,
  SnapshotWarning,
  SourceBlockModel,
  SourceLimitName,
} from '@procedureos/contracts';
import { normalizeBody } from '../domain/normalize/block-model.js';
import type { ClauseIdMatcher } from '../domain/segment/clause-id.js';
import { segment } from '../domain/segment/segmenter.js';
import type { SegmentedClause } from '../domain/segment/segmenter.js';
import type { ConfluencePageContent } from '../ports/confluence-source.port.js';

/** A normalized, segmented page, ready to store (S04 design §5.4). */
export type BuiltSnapshot = {
  readonly model: SourceBlockModel;
  /** The JCS bytes of `model`; `contentHash` is their hash. */
  readonly normalizedBytes: Uint8Array;
  readonly contentHash: Sha256;
  readonly rawHash: Sha256;
  readonly clauses: readonly SegmentedClause[];
  readonly warnings: readonly SnapshotWarning[];
};

/** Why a page cannot become a snapshot; `limit` names the exceeded limit (S04-AC-026). */
export type BuildFailure = {
  readonly code: ErrorCode;
  readonly fieldError?: FieldErrorCode;
  readonly reason: string;
  readonly limit?: SourceLimitName;
};

export type BuildResult =
  | { readonly ok: true; readonly snapshot: BuiltSnapshot }
  | { readonly ok: false; readonly failure: BuildFailure };

const tooLarge = (limit: SourceLimitName): BuildResult => ({
  ok: false,
  failure: {
    code: 'VALIDATION_FAILED',
    fieldError: SOURCE_FIELD_ERROR_CODES.SOURCE_TOO_LARGE,
    reason: `SOURCE_TOO_LARGE:${limit}`,
    limit,
  },
});

const invalidBody = (reason: string): BuildResult => ({
  ok: false,
  failure: { code: 'SOURCE_UNAVAILABLE', reason: `INVALID_BODY:${reason}` },
});

/**
 * Normalizes and segments a fetched page (pure apart from hashing). The body is at most 5 MiB,
 * an ADF body must be a JSON document, the model at most 5,000 blocks and the page at most 2,000
 * clauses; an archived page is imported with a `SOURCE_ARCHIVED` warning. Warnings are kept in
 * document order and capped at {@link SNAPSHOT_WARNINGS_MAX}.
 */
export function buildSnapshot(page: ConfluencePageContent, matcher: ClauseIdMatcher): BuildResult {
  if (page.body.byteLength > SOURCE_LIMITS.rawBodyBytes) return tooLarge('rawBodyBytes');
  let normalized;
  if (page.representation === 'ADF') {
    const decoded = decodeJsonBody(page.body);
    if (!decoded.ok) return invalidBody('NOT_JSON');
    normalized = normalizeBody({ format: 'ADF', document: decoded.value });
  } else {
    normalized = normalizeBody({ format: 'STORAGE', xhtml: new TextDecoder().decode(page.body) });
  }
  if (!normalized.ok) {
    const { failure } = normalized;
    return failure.kind === 'SOURCE_TOO_LARGE'
      ? tooLarge(failure.limit)
      : invalidBody(failure.reason);
  }
  const segmented = segment(normalized.model, matcher);
  if (!segmented.ok) return tooLarge(segmented.failure.limit);

  const normalizedBytes = new TextEncoder().encode(canonicalize(normalized.model));
  const archived: SnapshotWarning[] =
    page.status === 'ARCHIVED' ? [{ code: 'SOURCE_ARCHIVED' }] : [];
  return {
    ok: true,
    snapshot: {
      model: normalized.model,
      normalizedBytes,
      contentHash: sha256Of(normalizedBytes),
      rawHash: sha256Of(page.body),
      clauses: segmented.clauses,
      warnings: [...archived, ...normalized.warnings, ...segmented.warnings].slice(
        0,
        SNAPSHOT_WARNINGS_MAX,
      ),
    },
  };
}
