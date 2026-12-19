import { PROCEDURE_DRAFT_AGGREGATE } from '@procedureos/contracts';
import type { Instant } from '@procedureos/contracts';
import { DomainRejection, fieldError, tableAggregateLock } from '@procedureos/kernel';
import type { HandlerContext, ResolvedResource } from '@procedureos/kernel';
import { parsePdl } from '@procedureos/pdl';
import type { StoredDraft } from '../infra/draft-repository.js';
import type { StoredProcedure } from '../infra/procedure-repository.js';

/* What the draft commands share (T09-007): the `procedure_draft` lock and the draft as a resource. */

export const DRAFT_LOCK = tableAggregateLock({
  aggregate: PROCEDURE_DRAFT_AGGREGATE,
  table: 'public.procedure_drafts',
});

/** Facts of the `PROCEDURE_DRAFT` kind: authors are the accounts that saved the draft. */
export function draftResource(
  draft: StoredDraft,
  procedure: StoredProcedure,
  loadedAt: Instant,
): ResolvedResource {
  return {
    ref: { kind: 'PROCEDURE_DRAFT', id: draft.id },
    facts: {
      kind: 'PROCEDURE_DRAFT',
      procedureId: procedure.id,
      draftId: draft.id,
      ownerAccountIds: [procedure.ownerAccountId],
      authorAccountIds: draft.contributors.map((c) => c.accountId),
      loadedAt,
      loadedBy: 'procedure',
    },
  };
}

/** The revision `expected` named for the draft, or `CONFLICT_STALE_REVISION` (S02-DR-020). */
export function lockedDraftRevision(ctx: HandlerContext, draftId: string): number {
  const locked = ctx.locked.get(`${PROCEDURE_DRAFT_AGGREGATE}:${draftId}`);
  if (locked === undefined) {
    throw new DomainRejection('CONFLICT_STALE_REVISION', {
      fieldErrors: [fieldError(['expected'], 'STALE')],
      reason: 'DRAFT_NOT_EXPECTED',
    });
  }
  return locked.revision;
}

/** `PRECONDITION_FAILED(DRAFT_LOCKED | DRAFT_CLOSED)` unless the draft is open. */
export function assertOpen(draft: Pick<StoredDraft, 'status'>): void {
  if (draft.status === 'OPEN') return;
  const code = draft.status === 'LOCKED_IN_REVIEW' ? 'DRAFT_LOCKED' : 'DRAFT_CLOSED';
  throw new DomainRejection('PRECONDITION_FAILED', {
    fieldErrors: [fieldError(['payload', 'draftId'], `CUSTOM:${code}`)],
    reason: code,
  });
}

/**
 * The document of PDL text an author typed. Text that does not parse is `VALIDATION_FAILED`
 * (`YAML_INVALID`); the second field error names the line: `payload.yamlText.lines[12]`.
 */
export function documentFromText(yamlText: string): Record<string, unknown> {
  const parsed = parsePdl(yamlText);
  if (parsed.ok) return structuredClone(parsed.value) as Record<string, unknown>;
  const line = parsed.diagnostics.find((d) => d.severity === 'ERROR')?.location.range?.start.line;
  const path = ['payload', 'yamlText'];
  throw new DomainRejection('VALIDATION_FAILED', {
    fieldErrors: [
      fieldError(path, 'CUSTOM:YAML_INVALID'),
      ...(line === undefined ? [] : [fieldError([...path, 'lines', line], 'CUSTOM:YAML_INVALID')]),
    ],
    reason: 'YAML_INVALID',
  });
}
