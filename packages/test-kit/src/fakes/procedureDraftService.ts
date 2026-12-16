import { sha256Canonical } from '@procedureos/contracts';
import type {
  CreateProcedureDraftPayload,
  JsonPatchOp,
  ProcedureDraftService,
  ProcedureDraftView,
  SaveKind,
  SaveProcedureDraftResult,
  Tx,
  TrustedContext,
} from '@procedureos/contracts';
import { refuseOutsideDevelopment, trackFake } from './guard.js';

type DraftId = `drf_${string}`;

/** The revision the caller expected is no longer the draft's (`CONFLICT_STALE_REVISION`). */
export class FakeStaleRevisionError extends Error {
  constructor(draftId: string, expected: number, actual: number) {
    super(`draft ${draftId} is at revision ${String(actual)}, not ${String(expected)}`);
    this.name = 'FakeStaleRevisionError';
  }
}

export class FakeDraftNotFoundError extends Error {
  constructor(draftId: string) {
    super(`draft ${draftId} does not exist`);
    this.name = 'FakeDraftNotFoundError';
  }
}

type Stored = { view: ProcedureDraftView; history: Record<string, unknown>[] };

/** Documents are JSON, so a JSON round trip is a deep copy. */
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function pointerSegments(path: string): string[] {
  if (!path.startsWith('/')) throw new Error(`not a JSON pointer: ${path}`);
  return path
    .slice(1)
    .split('/')
    .map((s) => s.replaceAll('~1', '/').replaceAll('~0', '~'));
}

/** Applies add, replace and remove at a JSON pointer, in place. */
function applyOp(root: Record<string, unknown>, op: JsonPatchOp): void {
  const segments = pointerSegments(op.path);
  const last = segments.pop();
  if (last === undefined) throw new Error('cannot patch the document root');
  let target: unknown = root;
  for (const segment of segments) {
    target = (target as Record<string, unknown>)[segment];
    if (typeof target !== 'object' || target === null) throw new Error(`no path ${op.path}`);
  }
  if (Array.isArray(target)) {
    const index = last === '-' ? target.length : Number(last);
    if (op.op === 'add') target.splice(index, 0, clone(op.value));
    else if (op.op === 'replace') target[index] = clone(op.value);
    else target.splice(index, 1);
    return;
  }
  const object = target as Record<string, unknown>;
  if (op.op === 'remove') Reflect.deleteProperty(object, last);
  else object[last] = clone(op.value);
}

/**
 * In-memory {@link ProcedureDraftService} for S07, S08 and S10 tests: stores documents verbatim,
 * counts revisions, applies JSON patches and refuses a stale revision. No tenant isolation or
 * limits: the real module enforces those.
 */
export class FakeProcedureDraftService implements ProcedureDraftService {
  readonly #drafts = new Map<string, Stored>();
  #next = 0;

  constructor() {
    trackFake('FakeProcedureDraftService');
  }

  /** The documents saved so far, oldest first; for assertions. */
  history(draftId: string): readonly Record<string, unknown>[] {
    return this.#drafts.get(draftId)?.history ?? [];
  }

  createDraft(
    _tx: Tx,
    ctx: TrustedContext,
    p: CreateProcedureDraftPayload,
  ): Promise<{ draftId: DraftId; revision: number }> {
    refuseOutsideDevelopment('FakeProcedureDraftService', ctx.environment);
    this.#next += 1;
    const draftId: DraftId = `drf_${String(this.#next).padStart(26, '0')}`;
    const document = clone(p.document ?? {});
    const now = new Date().toISOString() as ProcedureDraftView['updatedAt'];
    const view: ProcedureDraftView = {
      id: draftId,
      procedureId: p.procedureId,
      status: 'OPEN',
      origin: p.origin,
      baseVersionId: p.baseVersionId ?? null,
      document,
      documentHash: sha256Canonical(document),
      yamlText: p.yamlText ?? null,
      yamlValid: true,
      schemaVersion: typeof document['pdlVersion'] === 'string' ? document['pdlVersion'] : '1.0',
      nodeCount: 0,
      lastCompilationErrorCount: null,
      contributors: [],
      revision: 1,
      updatedAt: now,
    };
    this.#drafts.set(draftId, { view, history: [clone(document)] });
    return Promise.resolve({ draftId, revision: 1 });
  }

  getDraft(_tx: Tx, ctx: TrustedContext, draftId: DraftId): Promise<ProcedureDraftView> {
    refuseOutsideDevelopment('FakeProcedureDraftService', ctx.environment);
    const stored = this.#drafts.get(draftId);
    if (stored === undefined) return Promise.reject(new FakeDraftNotFoundError(draftId));
    return Promise.resolve(clone(stored.view));
  }

  applyDraftPatch(
    _tx: Tx,
    ctx: TrustedContext,
    p: {
      draftId: DraftId;
      expectedRevision: number;
      ops: readonly JsonPatchOp[];
      saveKind: SaveKind;
      reason: string;
    },
  ): Promise<SaveProcedureDraftResult> {
    refuseOutsideDevelopment('FakeProcedureDraftService', ctx.environment);
    const stored = this.#drafts.get(p.draftId);
    if (stored === undefined) return Promise.reject(new FakeDraftNotFoundError(p.draftId));
    if (stored.view.revision !== p.expectedRevision) {
      return Promise.reject(
        new FakeStaleRevisionError(p.draftId, p.expectedRevision, stored.view.revision),
      );
    }
    const document = clone(stored.view.document);
    for (const op of p.ops) applyOp(document, op);
    const savedAt = new Date().toISOString() as ProcedureDraftView['updatedAt'];
    stored.view = {
      ...stored.view,
      document,
      documentHash: sha256Canonical(document),
      revision: stored.view.revision + 1,
      updatedAt: savedAt,
    };
    stored.history.push(clone(document));
    return Promise.resolve({
      draftId: p.draftId,
      revision: stored.view.revision,
      documentHash: stored.view.documentHash,
      savedAt,
    });
  }
}
