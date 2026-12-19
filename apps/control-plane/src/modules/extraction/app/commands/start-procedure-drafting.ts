import {
  StartProcedureDraftingPayload,
  StartProcedureDraftingResult,
} from '@procedureos/contracts';
import type {
  Instant,
  StartProcedureDraftingResult as Result,
  TrustedContext,
} from '@procedureos/contracts';
import { DomainRejection, defineCommand, fieldError } from '@procedureos/kernel';
import type { HandlerResult } from '@procedureos/kernel';
import { z } from 'zod';
import { readDraftingBaseVersion, readDraftingProcedure } from '../../../procedure/index.js';
import {
  readLatestSnapshot,
  readPreviousSnapshot,
  readSnapshotHead,
  readSourcePage,
} from '../../../source/index.js';
import { EXTRACTION_RUN_AGGREGATE, findActiveRun, insertRun } from '../../infra/run-repository.js';

/** The drafting job's task key; its jobKey is the run ID, so a run is queued once. */
export const RUN_DRAFTING_TASK = 'extraction.run-drafting';

export type StartDraftingDeps = {
  /** The S04 viewer re-check (S04-DR-131): the requester must be able to read the page now. */
  readonly viewer: { canRead(ctx: TrustedContext, pageId: string, now: Instant): Promise<boolean> };
};

/** The request as audited: IDs and the mode (the run, its snapshot and kind are refs). */
const StartDraftingAudit = z.object({
  sourceId: StartProcedureDraftingPayload.shape.sourceId,
  snapshotId: StartProcedureDraftingPayload.shape.snapshotId,
  procedureId: StartProcedureDraftingPayload.shape.procedureId,
  mode: StartProcedureDraftingPayload.shape.mode,
  baseVersionId: StartProcedureDraftingPayload.shape.baseVersionId,
});

const refuse = (path: string, code: string, reason: string) =>
  new DomainRejection('PRECONDITION_FAILED', {
    fieldErrors: [fieldError(['payload', path], `CUSTOM:${code}`)],
    reason,
  });

/**
 * `startProcedureDrafting` (judge-path plan §4 B2; S07 design §4.1, trimmed): queues a drafting
 * run of one source snapshot (the latest when none is named) into a new draft of a procedure, as
 * the requesting author. With `baseVersionId` it is a patch run: only the clauses that changed
 * since the snapshot the base version was drafted from are read, and the draft is the base's next
 * version. The requester must be able to read the page now. One queued or running run per
 * procedure, snapshot and mode; the worker's `extraction.run-drafting` job does the work, outside
 * this transaction.
 */
export function startProcedureDraftingCommand(deps: StartDraftingDeps) {
  return defineCommand({
    name: 'startProcedureDrafting',
    payload: StartProcedureDraftingPayload,
    result: StartProcedureDraftingResult,
    permission: 'procedure.author',
    readPermission: 'procedure.read',
    // A Rovo agent or MCP client may start a run for its user; the draft is still a draft a
    // person reviews, and the job saves it as that user.
    allowedPrincipals: ['USER', 'AGENT_ON_BEHALF_OF_USER'],
    timeoutMs: 30_000,
    auditPayload: StartDraftingAudit,
    auditRefs: (payload, result) => ({
      procedureId: payload.procedureId,
      subjects: [
        { type: EXTRACTION_RUN_AGGREGATE, id: result.runId },
        { type: 'source', id: payload.sourceId },
      ],
    }),

    async resource(tx, { procedureId }, trusted) {
      const procedure = await readDraftingProcedure(
        tx,
        trusted.tenantId,
        procedureId,
        trusted.receivedAt,
      );
      return procedure?.resource ?? null;
    },

    async handler(ctx, payload): Promise<HandlerResult<Result>> {
      const { trusted, tx } = ctx;
      const tenantId = trusted.tenantId;
      if (
        trusted.principal.type !== 'USER' &&
        trusted.principal.type !== 'AGENT_ON_BEHALF_OF_USER'
      ) {
        throw new DomainRejection('FORBIDDEN', { reason: 'DRAFTING_REQUIRES_USER' });
      }
      const procedure = await readDraftingProcedure(tx, tenantId, payload.procedureId, ctx.now);
      if (procedure === null) {
        throw new DomainRejection('NOT_FOUND', { reason: 'PROCEDURE_NOT_FOUND' });
      }
      if (procedure.status === 'ARCHIVED') {
        throw refuse('procedureId', 'PROCEDURE_ARCHIVED', 'PROCEDURE_ARCHIVED');
      }
      const source = await readSourcePage(tx, tenantId, payload.sourceId);
      if (source === null) throw new DomainRejection('NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });

      const snapshot =
        payload.snapshotId === undefined
          ? await readLatestSnapshot(tx, tenantId, source.sourceId)
          : await readSnapshotHead(tx, tenantId, payload.snapshotId);
      if (snapshot?.sourceId !== source.sourceId) {
        throw refuse('snapshotId', 'SNAPSHOT_UNKNOWN', 'SNAPSHOT_NOT_OF_SOURCE');
      }

      let baseSnapshotId: string | null = null;
      if (payload.baseVersionId !== undefined) {
        const base = await readDraftingBaseVersion(tx, tenantId, payload.baseVersionId);
        if (base?.procedureId !== procedure.procedureId) {
          throw refuse('baseVersionId', 'BASE_VERSION_UNKNOWN', 'BASE_VERSION_UNKNOWN');
        }
        if (!base.published) {
          throw refuse('baseVersionId', 'BASE_VERSION_NOT_PUBLISHED', 'BASE_VERSION_NOT_PUBLISHED');
        }
        // The snapshot the base pinned at publication; else the source's previous snapshot.
        baseSnapshotId =
          base.sources.find((s) => s.sourceId === source.sourceId)?.snapshotId ??
          (await readPreviousSnapshot(tx, tenantId, snapshot));
        if (baseSnapshotId === null || baseSnapshotId === snapshot.snapshotId) {
          throw refuse('baseVersionId', 'NO_EARLIER_SNAPSHOT', 'NO_EARLIER_SNAPSHOT');
        }
      }

      const active = await findActiveRun(tx, tenantId, {
        procedureId: procedure.procedureId,
        snapshotId: snapshot.snapshotId,
        requestedMode: payload.mode,
      });
      if (active !== null) {
        throw refuse('procedureId', 'DRAFTING_RUN_ACTIVE', 'DRAFTING_RUN_ACTIVE');
      }
      // S04-DR-131: the run reads the page's text for this user, so they must be able to view it.
      if (!source.confluence || !(await deps.viewer.canRead(trusted, source.pageId, ctx.now))) {
        throw new DomainRejection('FORBIDDEN', { reason: 'SOURCE_ACCESS_DENIED' });
      }

      const runId = ctx.ids.nextAt('exr', ctx.now);
      const kind = baseSnapshotId === null ? 'FULL' : 'PATCH';
      await insertRun(tx, tenantId, {
        id: runId,
        sourceId: source.sourceId,
        snapshotId: snapshot.snapshotId,
        baseSnapshotId,
        procedureId: procedure.procedureId,
        baseVersionId: payload.baseVersionId ?? null,
        requestedMode: payload.mode,
        kind,
        requestedBy: trusted.principal.accountId,
        correlationId: trusted.correlationId,
        createdAt: new Date(Date.parse(ctx.now)),
      });
      ctx.transition({
        aggregate: { type: EXTRACTION_RUN_AGGREGATE, id: runId },
        before: null,
        after: { state: 'QUEUED', revision: 1 },
      });
      ctx.schedule({
        task: RUN_DRAFTING_TASK,
        payload: { runId },
        jobKey: runId,
      });
      return {
        result: {
          runId: runId,
          status: 'QUEUED',
          kind,
          snapshotId: snapshot.snapshotId as Result['snapshotId'],
        },
        revisions: { [`${EXTRACTION_RUN_AGGREGATE}:${runId}`]: 1 },
      };
    },
  });
}
