import {
  RefreshSourceInput,
  RefreshSourceResult,
  SOURCE_FIELD_ERROR_CODES,
  SourceVersionDetected,
} from '@procedureos/contracts';
import type { RefreshSourceResult as Result } from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerContext, HandlerResult } from '@procedureos/kernel';
import {
  SOURCE_AGGREGATE,
  advanceKnownVersion,
  findSource,
  findSyncState,
  recordCheck,
} from '../../infra/source-repository.js';
import { viaGateway } from '../source-errors.js';
import { importPage } from './import-source.js';
import type { ImportSourceDeps } from './import-source.js';

/** The same ports as `importSource`: version metadata for the check, the page read for the import. */
export type RefreshSourceDeps = ImportSourceDeps;

const addSeconds = (instant: string, seconds: number): string =>
  new Date(Date.parse(instant) + seconds * 1000).toISOString();

/**
 * `refreshSource` (S04 design §4.1, §5.5; T04-020): checks the page's current version now, as the
 * invoking user, and with `CHECK_AND_IMPORT` imports it when it is newer than the last import.
 * Users only, `source.refresh`. A page the user cannot read is `SOURCE_ACCESS_DENIED` and changes
 * nothing, sync status included. A newer version is recorded once on the sync row and announced
 * with `SourceVersionDetected` (`observedVia: MANUAL_REFRESH`); an import reuses the `importSource`
 * code. Not built here: the per-user rate limit and the event sink (S04-DR-090).
 */
export function refreshSourceCommand(deps: RefreshSourceDeps) {
  return defineCommand({
    name: 'refreshSource',
    payload: RefreshSourceInput,
    result: RefreshSourceResult,
    permission: 'source.refresh',
    allowedPrincipals: ['USER'],
    timeoutMs: 30_000,
    resource: async (tx, payload, trusted) => {
      const source = await findSource(tx, trusted.tenantId, payload.sourceId);
      if (source === null) return null;
      return {
        ref: { kind: 'SOURCE', id: source.id },
        facts: {
          kind: 'SOURCE',
          sourceId: source.id,
          procedureIds: [],
          loadedAt: trusted.receivedAt,
          loadedBy: 'source',
        },
      };
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const tenantId = ctx.trusted.tenantId;
      const source = await findSource(ctx.tx, tenantId, payload.sourceId);
      if (source === null) throw new DomainRejection('NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      const sync = await findSyncState(ctx.tx, tenantId, source.id);
      if (sync === null) throw new DomainRejection('NOT_FOUND', { reason: 'SYNC_STATE_MISSING' });

      const meta = await viaGateway(() =>
        deps.confluence.getPageVersionMetadata(ctx.trusted, 'USER', source.external_id),
      );
      if (meta.status !== 'CURRENT' && meta.status !== 'ARCHIVED') {
        throw new DomainRejection('VALIDATION_FAILED', {
          fieldErrors: [
            fieldError(['payload', 'sourceId'], SOURCE_FIELD_ERROR_CODES.SOURCE_NOT_PUBLISHED),
          ],
          reason: `SOURCE_NOT_PUBLISHED:${meta.status}`,
        });
      }

      const locked = await ctx.lock(SOURCE_AGGREGATE, source.id);
      const won = await advanceKnownVersion(ctx.tx, tenantId, {
        sourceId: source.id,
        version: meta.version,
        editedAt: meta.editedAt,
        now: ctx.now,
        via: 'MANUAL_REFRESH',
      });
      if (won === null) {
        await recordCheck(ctx.tx, tenantId, {
          sourceId: source.id,
          via: 'MANUAL_REFRESH',
          now: ctx.now,
          nextCheckAt: addSeconds(ctx.now, sync.check_interval_seconds) as never,
        });
      } else {
        ctx.emit({
          eventType: SourceVersionDetected.type,
          schemaVersion: SourceVersionDetected.schemaVersion,
          aggregate: { type: SOURCE_AGGREGATE, id: source.id, revision: locked.revision },
          data: {
            sourceId: source.id,
            sourceType: 'CONFLUENCE_PAGE',
            externalId: source.external_id,
            priorVersion: won.priorVersion,
            newVersion: meta.version,
            skippedVersions: Math.max(0, meta.version - won.priorVersion - 1),
            lastImportedVersion: source.latest_imported_version,
            editedAt: meta.editedAt,
            detectedAt: ctx.now,
            observedVia: 'MANUAL_REFRESH',
            ...(meta.minorEdit === undefined ? {} : { minorEdit: meta.minorEdit }),
          },
        });
      }
      const latestKnownVersion = Math.max(sync.latest_known_version, meta.version);

      const behind =
        source.latest_imported_version === null || source.latest_imported_version < meta.version;
      if (payload.mode === 'CHECK_AND_IMPORT' && behind) {
        const imported = await importPage(ctx, deps, {
          source: { kind: 'CONFLUENCE_PAGE', pageId: source.external_id },
          expectedVersion: meta.version,
        });
        return {
          result: refreshed(ctx, source.id, latestKnownVersion, meta.version, won !== null, {
            snapshotId: imported.result.snapshotId,
          }),
          revisions: imported.revisions,
        };
      }
      return {
        result: refreshed(
          ctx,
          source.id,
          latestKnownVersion,
          source.latest_imported_version,
          won !== null,
          {},
        ),
        revisions: {},
      };
    },
  });
}

function refreshed(
  ctx: HandlerContext,
  sourceId: string,
  latestKnownVersion: number,
  lastImportedVersion: number | null,
  detected: boolean,
  imported: { readonly snapshotId?: Result['snapshotId'] },
): Result {
  return {
    sourceId: sourceId as Result['sourceId'],
    latestKnownVersion,
    lastImportedVersion,
    detected,
    ...(imported.snapshotId === undefined ? {} : { snapshotId: imported.snapshotId }),
    lastSuccessfulCheckAt: ctx.now,
    detectionModel: 'EVENTUAL',
  };
}
