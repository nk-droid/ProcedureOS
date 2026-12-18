import {
  GetSampleTourProgressParams,
  GetSampleWorkspaceParams,
  SAMPLE_CONTEXT_LABEL,
  SAMPLE_TOUR_STEPS,
  SAMPLE_WORKSPACE_LABEL,
  SampleTourProgress,
  SampleWorkspaceView,
} from '@procedureos/contracts';
import type {
  SampleTourProgress as Progress,
  SampleWorkspaceView as View,
  TrustedContext,
  Tx,
} from '@procedureos/contracts';
import { AUTHENTICATED_ONLY, DomainRejection, defineQuery } from '@procedureos/kernel';
import { personaViews } from '../../domain/personas.js';
import {
  countSampleRows,
  readPointer,
  readState,
  tourEvidence,
} from '../../infra/sample-repository.js';

/**
 * Whether the person drafted a procedure with the AI drafter (tour step 6). Part B is not wired
 * yet, so this hook answers `false` until the drafter records its drafts (judge path B5).
 */
export type AiDraftedProcedureHook = (tx: Tx, ctx: TrustedContext) => Promise<boolean>;
export const aiDraftedProcedureNotWired: AiDraftedProcedureHook = () => Promise.resolve(false);

const LABELS = { label: SAMPLE_WORKSPACE_LABEL, contextLabel: SAMPLE_CONTEXT_LABEL } as const;

/**
 * `getSampleWorkspace` (judge path A1/A2): in LIVE, whether the tenant has a sample workspace and
 * its state; in SAMPLE, also what it holds and which SOP revision its fixture serves. Both list
 * the personas for the switcher, with the labels the UI shows on sample screens and on context
 * that came from fixtures. Any user who can open the app may read it (`AUTHENTICATED_ONLY`).
 */
export function getSampleWorkspaceQuery() {
  return defineQuery({
    name: 'getSampleWorkspace',
    params: GetSampleWorkspaceParams,
    kind: 'GET',
    result: SampleWorkspaceView,
    permission: AUTHENTICATED_ONLY,
    allowedPrincipals: ['USER'],

    async handler({ trusted, tx }): Promise<View> {
      const personas = personaViews();
      if (trusted.workspace === 'SAMPLE') {
        const state = await readState(tx, trusted.tenantId);
        return {
          workspace: 'SAMPLE',
          status: state === null ? 'LOADING' : 'READY',
          sampleTenantId: trusted.tenantId,
          ...(state === null ? {} : { loadedAt: state.createdAt }),
          ...LABELS,
          personas,
          counts: await countSampleRows(tx, trusted.tenantId),
          ...(state === null ? {} : { sopPageVersion: state.sopPageVersion }),
        };
      }
      const pointer = await readPointer(tx, trusted.tenantId);
      const loadedAt = pointer?.loadedAt ?? null;
      return {
        workspace: 'LIVE',
        status: pointer?.status ?? 'NONE',
        ...(pointer === null ? {} : { sampleTenantId: pointer.sampleTenantId }),
        ...(loadedAt === null ? {} : { loadedAt }),
        ...LABELS,
        personas,
      };
    },
  });
}

/**
 * `getSampleTourProgress` (judge path A3): the six tour steps, each done when the sample tenant's
 * own records written after loading show it (audit rows, a v1.1 snapshot), never from UI clicks.
 * Sample workspaces only.
 */
export function getSampleTourProgressQuery(
  aiDrafted: AiDraftedProcedureHook = aiDraftedProcedureNotWired,
) {
  return defineQuery({
    name: 'getSampleTourProgress',
    params: GetSampleTourProgressParams,
    kind: 'GET',
    result: SampleTourProgress,
    permission: AUTHENTICATED_ONLY,
    allowedPrincipals: ['USER'],

    async handler({ trusted, tx }): Promise<Progress> {
      if (trusted.workspace !== 'SAMPLE') {
        throw new DomainRejection('PRECONDITION_FAILED', { reason: 'SAMPLE_WORKSPACE_REQUIRED' });
      }
      const state = await readState(tx, trusted.tenantId);
      if (state === null) {
        throw new DomainRejection('PRECONDITION_FAILED', { reason: 'SAMPLE_WORKSPACE_NOT_READY' });
      }
      const done = new Set(await tourEvidence(tx, trusted.tenantId, state));
      if (await aiDrafted(tx, trusted)) done.add('DRAFT_WITH_AI');
      const steps = SAMPLE_TOUR_STEPS.map((key) => ({ key, done: done.has(key) }));
      return { steps, completed: steps.filter((s) => s.done).length };
    },
  });
}
