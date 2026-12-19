/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buttonNamed, click, find, findField, setFieldValue } from '../../../test/input.js';
import { waitFor } from '../../../test/render.js';
import { errResponse, okResponse } from '../../../test/transport.js';
import {
  HASH,
  NOW,
  baseRoutes,
  bodyOf,
  main,
  mountShell,
  named,
  uid,
  unmountShell,
} from '../../__tests__/harness.js';
import {
  DRAFT_ID,
  PROCEDURE,
  PROCEDURE_ID,
  SUMMARY_BASE,
  VERSION_ID,
} from '../../__tests__/procedureData.js';

beforeEach(() => {
  // jsdom lays nothing out.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(unmountShell);

const RUN_ID = uid('exr', '01JEXR1');
const mark = (extra = {}) => ({ provenanceClass: 'AI_SUGGESTION', status: 'PROPOSED', ...extra });

const DOCUMENT = {
  schemaVersion: '1.1',
  key: PROCEDURE.key,
  releaseVersion: '1.1.0',
  roles: {
    buyer: {
      binding: 'role-mapping:unmapped-buyer',
      label: 'Buyer',
      'x-pos-extraction': mark({ placeholder: 'ROLE_MAPPING' }),
    },
  },
  steps: [
    {
      id: 'collect',
      type: 'human_task',
      name: 'Collect identity',
      instructions: 'Ask the supplier.',
      assignment: { role: 'buyer' },
      provenance: [{ clause: 'source-clause:id:SQ-3.1' }],
      'x-pos-extraction': mark(),
    },
  ],
  'x-pos-extraction': mark({ runId: RUN_ID, mode: 'AI' }),
};
const TEXT = [
  "schemaVersion: '1.1'",
  `key: ${PROCEDURE.key}`,
  'steps:',
  '  - id: collect',
  '    name: Collect identity',
  '',
].join('\n');

const draftView = (extra = {}) => ({
  id: DRAFT_ID,
  procedureId: PROCEDURE_ID,
  status: 'OPEN',
  origin: 'EXTRACTION',
  baseVersionId: null,
  document: DOCUMENT,
  documentHash: HASH,
  yamlText: TEXT,
  yamlValid: true,
  schemaVersion: '1.1',
  nodeCount: 1,
  lastCompilationErrorCount: null,
  contributors: [{ accountId: 'acct-author', firstAt: NOW, lastAt: NOW, saves: 2 }],
  revision: 2,
  updatedAt: NOW,
  ...extra,
});

const SAVED = okResponse({ draftId: DRAFT_ID, revision: 3, documentHash: HASH, savedAt: NOW });
const CHECKED_ID = uid('cmp', '01JCMP7');
const checkResult = (revision: number, error = 0) =>
  okResponse({
    ...SUMMARY_BASE,
    compilationId: CHECKED_ID,
    draftRevision: revision,
    status: error === 0 ? 'SUCCEEDED' : 'FAILED',
    counts: { error, warning: 0, info: 0, hint: 0 },
    diagnostics: [],
    diagnosticsTotal: error,
  });
const PROBLEM = {
  code: 'ROLE_UNKNOWN',
  severity: 'ERROR',
  stage: 'RESOLVE',
  message: 'The step names a role that does not exist.',
  pointer: '/steps/0/assignment/role',
  fixHint: null,
  docsAnchor: 'role-unknown',
};

const routes = (extra = {}) =>
  baseRoutes({
    getProcedure: okResponse(PROCEDURE),
    getProcedureDraft: (call: number) =>
      okResponse(call === 1 ? draftView() : draftView({ revision: 3 })),
    saveProcedureDraft: SAVED,
    validateProcedure: checkResult(3),
    getCompilationResult: okResponse({ ...SUMMARY_BASE, diagnostics: [], diagnosticsTotal: 0 }),
    ...extra,
  });

async function open(extra = {}) {
  const shell = await mountShell(`/procedures/${PROCEDURE_ID}/drafts/${DRAFT_ID}`, routes(extra));
  const screen = main(shell.container);
  await waitFor(() => {
    expect(screen.querySelector('[data-testid="draft-steps"]')).not.toBeNull();
  });
  return { ...shell, screen };
}
const area = (screen: ParentNode) =>
  find(screen, 'textarea[name="draftText"]') as HTMLTextAreaElement;
const selected = (field: HTMLTextAreaElement) =>
  field.value.slice(field.selectionStart, field.selectionEnd);

describe('the draft editor', () => {
  it('shows what the AI proposed and what still needs a person', async () => {
    const { screen } = await open();
    expect(screen.textContent).toContain('Drafted from an SOP');
    expect(find(screen, '[data-testid="draft-left"]').textContent).toBe(
      '2 suggestions to look at. 1 needs something from you.',
    );
    expect(find(screen, '[data-path="steps/0"] > summary').textContent).toContain('AI suggestion');
    expect(find(screen, '[data-path="steps/0"] > summary').textContent).toContain('SQ-3.1');
    expect(find(screen, '[data-path="roles/buyer"]').textContent).toContain('Needs you');
  });

  it('saves an edited step and checks it, then submits that revision for review', async () => {
    const { screen, requests } = await open({
      submitProcedureForReview: okResponse({
        versionId: VERSION_ID,
        candidateHash: HASH,
        state: 'IN_REVIEW',
        reviewPolicy: {
          minApprovals: 1,
          requireIndependentReviewer: true,
          requiredReviewerRoleKeys: [],
          publisherMayBeContributor: false,
        },
        gateResults: [],
      }),
    });
    await setFieldValue(findField(screen, 'input[name="steps/0/name"]'), 'Collect the identity');
    await setFieldValue(findField(screen, 'input[name="roles/buyer/binding"]'), 'procurement');
    expect(find(screen, '[data-testid="draft-save-state"]').textContent).toBe('Not saved yet');
    await click(buttonNamed(screen, 'Save and check'));
    await waitFor(() => {
      expect(screen.querySelector('[data-testid="draft-submit-form"]')).not.toBeNull();
    });
    expect(bodyOf(named(requests, 'saveProcedureDraft')[0])).toMatchObject({
      payload: {
        draftId: DRAFT_ID,
        saveKind: 'EXPLICIT',
        document: {
          ...DOCUMENT,
          roles: { buyer: { binding: 'role-mapping:procurement', label: 'Buyer' } },
          steps: [
            {
              id: 'collect',
              type: 'human_task',
              name: 'Collect the identity',
              instructions: 'Ask the supplier.',
              assignment: { role: 'buyer' },
              provenance: [{ clause: 'source-clause:id:SQ-3.1' }],
            },
          ],
        },
      },
      expected: [{ aggregate: 'procedure_draft', id: DRAFT_ID, revision: 2 }],
    });
    expect(JSON.stringify(bodyOf(named(requests, 'saveProcedureDraft')[0])?.payload)).not.toContain(
      'placeholder',
    );
    expect(bodyOf(named(requests, 'validateProcedure')[0])?.payload).toEqual({
      draftId: DRAFT_ID,
      expectedDraftRevision: 3,
    });
    expect(findField(screen, 'input[name="semver"]').value).toBe('1.1.0');
    await setFieldValue(findField(screen, 'textarea[name="releaseNotes"]'), 'First cut.');
    await click(buttonNamed(screen, 'Submit for review'));
    await waitFor(() => {
      expect(named(requests, 'submitProcedureForReview')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'submitProcedureForReview')[0])?.expected).toEqual([
      { aggregate: 'procedure_draft', id: DRAFT_ID, revision: 3 },
    ]);
  });

  it('says what is unfinished when a draft that compiles can be submitted', async () => {
    const { screen } = await open({ validateProcedure: checkResult(2) });
    await click(buttonNamed(screen, 'Check draft'));
    await waitFor(() => {
      expect(screen.querySelector('[data-testid="draft-submit-form"]')).not.toBeNull();
    });
    expect(find(screen, '[data-testid="draft-unfinished"]').textContent).toContain(
      '1 thing still needs you',
    );
  });

  it('keeps a suggestion as it is and can drop the changes', async () => {
    const { screen } = await open();
    await click(buttonNamed(find(screen, '[data-path="steps/0"]'), 'Keep as it is'));
    expect(find(screen, '[data-path="steps/0"]').textContent).not.toContain('AI suggestion');
    await click(buttonNamed(screen, 'Discard changes'));
    expect(find(screen, '[data-path="steps/0"]').textContent).toContain('AI suggestion');
  });

  it('edits the full text and hides the submission once the text changes again', async () => {
    const { screen, requests } = await open();
    await click(buttonNamed(screen, 'Full text'));
    expect(area(screen).value).toBe(TEXT);
    await click(buttonNamed(screen, 'Check draft'));
    await waitFor(() => {
      expect(named(requests, 'validateProcedure')).toHaveLength(1);
    });
    expect(named(requests, 'saveProcedureDraft')).toHaveLength(0);
    await setFieldValue(area(screen), `${TEXT}name: Edited\n`);
    await waitFor(() => {
      expect(screen.querySelector('[data-testid="draft-check-old"]')).not.toBeNull();
    });
    expect(screen.querySelector('[data-testid="draft-submit-form"]')).toBeNull();
    await click(buttonNamed(screen, 'Save and check'));
    await waitFor(() => {
      expect(named(requests, 'validateProcedure')).toHaveLength(2);
    });
    expect(bodyOf(named(requests, 'saveProcedureDraft')[0])?.payload).toEqual({
      draftId: DRAFT_ID,
      saveKind: 'EXPLICIT',
      yamlText: `${TEXT}name: Edited\n`,
    });
  });

  it('keeps text that cannot be read and leads to its line', async () => {
    const { screen } = await open({
      saveProcedureDraft: errResponse('VALIDATION_FAILED', {
        fieldErrors: [
          { path: 'payload.yamlText', code: 'CUSTOM:YAML_INVALID', message: 'x' },
          { path: 'payload.yamlText.lines[4]', code: 'CUSTOM:YAML_INVALID', message: 'x' },
        ],
      }),
    });
    await click(buttonNamed(screen, 'Full text'));
    const broken = TEXT.replace('- id: collect', '- id: [collect');
    await setFieldValue(area(screen), broken);
    await click(buttonNamed(screen, 'Save and check'));
    await waitFor(() => {
      expect(screen.textContent).toContain("The text can't be read, so it wasn't saved.");
    });
    expect(area(screen).value).toBe(broken);
    await click(buttonNamed(screen, 'Go to line 4'));
    expect(selected(area(screen))).toBe('  - id: [collect');
  });

  it('shows a problem where it is, in the steps and in the text', async () => {
    const { screen } = await open({
      validateProcedure: checkResult(2, 1),
      getCompilationResult: okResponse({
        ...SUMMARY_BASE,
        status: 'FAILED',
        counts: { error: 1, warning: 0, info: 0, hint: 0 },
        diagnostics: [PROBLEM],
        diagnosticsTotal: 1,
      }),
    });
    await click(buttonNamed(screen, 'Check draft'));
    await waitFor(() => {
      expect(buttonNamed(screen, 'Show in the draft')).toBeDefined();
    });
    const row = find(screen, '[data-path="steps/0"]') as HTMLDetailsElement;
    expect(row.open).toBe(false);
    await click(buttonNamed(screen, 'Show in the draft'));
    expect(row.open).toBe(true);
    await click(buttonNamed(screen, 'Full text'));
    await click(buttonNamed(screen, 'Show in the draft'));
    expect(selected(area(screen))).toBe('  - id: collect');
  });

  it('lets the author choose when someone else saved first, and saves over theirs', async () => {
    const { screen, requests } = await open({
      getProcedureDraft: (call: number) =>
        okResponse(call === 1 ? draftView() : draftView({ revision: call === 2 ? 5 : 6 })),
      saveProcedureDraft: (call: number) =>
        call === 1
          ? errResponse('CONFLICT_STALE_REVISION')
          : okResponse({ draftId: DRAFT_ID, revision: 6, documentHash: HASH, savedAt: NOW }),
      validateProcedure: checkResult(6),
    });
    await setFieldValue(findField(screen, 'input[name="steps/0/name"]'), 'Mine');
    await click(buttonNamed(screen, 'Save and check'));
    await waitFor(() => {
      expect(screen.querySelector('[data-testid="draft-conflict"]')).not.toBeNull();
    });
    expect(findField(screen, 'input[name="steps/0/name"]').value).toBe('Mine');
    await click(buttonNamed(screen, 'Save mine over it'));
    await waitFor(() => {
      expect(named(requests, 'validateProcedure')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'saveProcedureDraft')[1])?.expected).toEqual([
      { aggregate: 'procedure_draft', id: DRAFT_ID, revision: 5 },
    ]);
  });

  it('is read only while the draft is in review', async () => {
    const { screen } = await open({
      getProcedureDraft: okResponse(draftView({ status: 'LOCKED_IN_REVIEW' })),
    });
    expect(find(screen, '[data-testid="draft-read-only"]').textContent).toContain('in review');
    expect((findField(screen, 'input[name="steps/0/name"]') as HTMLInputElement).readOnly).toBe(
      true,
    );
    expect(buttonNamed(screen, 'Check draft')).toBeUndefined();
  });
});

describe('the drafts of a procedure', () => {
  it('lists the open drafts on the procedure page with a way to edit each', async () => {
    const { container } = await mountShell(
      `/procedures/${PROCEDURE_ID}`,
      baseRoutes({
        getProcedure: okResponse(PROCEDURE),
        listProcedureVersions: okResponse({ items: [] }),
        listProcedureDrafts: okResponse({
          items: [
            {
              draftId: DRAFT_ID,
              origin: 'EXTRACTION',
              baseVersionId: null,
              stepCount: 12,
              lastEditedBy: 'acct-author',
              revision: 2,
              updatedAt: NOW,
            },
          ],
        }),
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="open-drafts"]')).not.toBeNull();
    });
    const card = find(main(container), '[data-testid="open-drafts"]');
    expect(card.textContent).toContain('12 steps');
    expect(find(card, 'a').getAttribute('href')).toBe(
      `/procedures/${PROCEDURE_ID}/drafts/${DRAFT_ID}`,
    );
  });
});
