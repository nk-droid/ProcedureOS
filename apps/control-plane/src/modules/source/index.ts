/**
 * Module `source` public service interface (S00 §6). Owner: S04.
 * Other modules may import ONLY this file (R-DEP-01).
 */
export { importSourceCommand, MATCHER_VERSION } from './app/commands/import-source.js';
export type { ImportSourceDeps, SourceSiteDirectory } from './app/commands/import-source.js';
export { refreshSourceCommand } from './app/commands/refresh-source.js';
export type { RefreshSourceDeps } from './app/commands/refresh-source.js';
export {
  getSourceClausesQuery,
  getSourceQuery,
  diffSourceSnapshotsQuery,
  getSourceSnapshotQuery,
  listSourcesQuery,
  resolveSpanQuery,
  sourceQueries,
} from './app/queries/source-queries.js';
export type { SourceQueryDeps } from './app/queries/source-queries.js';
export { readClauseRefs, readSnapshotRef } from './app/source-service.js';
export {
  diffClauseTexts,
  readLatestSnapshot,
  readPreviousSnapshot,
  readSnapshotClauses,
  readSnapshotHead,
  readSourcePage,
  segmentStorageXhtml,
} from './app/drafting-reads.js';
export type { SnapshotClauseText, SnapshotHead } from './app/drafting-reads.js';
export { ViewerAccessService } from './app/viewer-access.js';
export { GatewayConfluenceSource } from './adapters/confluence-source.adapter.js';
export { ContentAddressedSnapshotStore } from './adapters/snapshot-blob.store.js';
export type { IntegrityCounter } from './adapters/snapshot-blob.store.js';
export { PgObjectStore } from './infra/pg-object-store.js';
export { sourceLock } from './infra/source-repository.js';
export type { ConfluenceSourcePort } from './ports/confluence-source.port.js';
export type { ObjectStore, SnapshotBlobStore } from './ports/snapshot-blob.port.js';
