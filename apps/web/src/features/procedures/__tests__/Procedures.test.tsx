/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from 'vitest';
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
  page,
  uid,
  unmountShell,
} from '../../__tests__/harness.js';
import {
  DRAFT_ID,
  PROCEDURE,
  PROCEDURE_ID,
  SUMMARY_BASE,
  VERSION_DRAFT,
  VERSION_ID,
} from '../../__tests__/procedureData.js';

afterEach(unmountShell);

const FIXED_ID = uid('cmp', '01JCMP2');

const ERROR_DIAGNOSTIC = {
  code: 'UNREACHABLE_UNKNOWN_PATH',
  severity: 'ERROR',
  stage: 'ANALYSIS',
  message: 'The unknown-context path has no outcome that ends the run safely.',
  pointer: '/decisionRules/rules/3',
  fixHint: 'Route the unknown outcome to CONTEXT_REVIEW.',
  docsAnchor: 'unreachable-unknown-path',
};

const FAILED = okResponse({
  ...SUMMARY_BASE,
  status: 'FAILED',
  counts: { error: 1, warning: 0, info: 0, hint: 0 },
  diagnostics: [ERROR_DIAGNOSTIC],
  diagnosticsTotal: 1,
});

const CLEAN = okResponse({ ...SUMMARY_BASE, compilationId: FIXED_ID, diagnostics: [] });

const VALIDATE_RESULT = okResponse({
  ...SUMMARY_BASE,
  compilationId: FIXED_ID,
  diagnostics: [],
  diagnosticsTotal: 0,
});

const versionsOf = (...items: unknown[]) => okResponse({ items });
const detailRoutes = (extra = {}) =>
  baseRoutes({
    getProcedure: okResponse(PROCEDURE),
    listProcedureVersions: versionsOf(VERSION_DRAFT),
    getCompilationResult: FAILED,
    ...extra,
  });
const path = `/procedures/${PROCEDURE_ID}`;

describe('Procedure library (T17-017)', () => {
  it('lists procedures with the latest published version and a link to the detail', async () => {
    const published = {
      ...PROCEDURE,
      latestPublishedVersionId: VERSION_ID,
      latestPublishedSemver: '1.0.0',
    };
    const { container } = await mountShell(
      '/procedures',
      baseRoutes({ listProcedures: page([published]) }),
    );
    await waitFor(() => {
      expect(main(container).textContent).toContain('Scoped supplier qualification');
    });
    expect(main(container).textContent).toContain('1.0.0');
    const link = [...main(container).querySelectorAll('a')].find(
      (a) => a.textContent === 'Scoped supplier qualification',
    );
    expect(link?.getAttribute('href')).toBe(path);
  });

  it('shows the empty and the error states', async () => {
    const empty = await mountShell('/procedures', baseRoutes({ listProcedures: page([]) }));
    await waitFor(() => {
      expect(main(empty.container).textContent).toContain('No procedures');
    });
    unmountShell();
    const failed = await mountShell(
      '/procedures',
      baseRoutes({ listProcedures: errResponse('INTERNAL_ERROR') }),
    );
    await waitFor(() => {
      expect(main(failed.container).querySelector('[data-pos-region="ERROR"]')).not.toBeNull();
    });
  });

  it('filters only from two characters', async () => {
    const { container, requests } = await mountShell(
      '/procedures',
      baseRoutes({ listProcedures: page([PROCEDURE]) }),
    );
    await waitFor(() => {
      expect(named(requests, 'listProcedures')).toHaveLength(1);
    });
    await setFieldValue(findField(main(container), 'input[name="search"]'), 's');
    expect(named(requests, 'listProcedures')).toHaveLength(1);
    await setFieldValue(findField(main(container), 'input[name="search"]'), 'su');
    await waitFor(() => {
      expect(named(requests, 'listProcedures')).toHaveLength(2);
    });
    expect(bodyOf(named(requests, 'listProcedures')[1])?.params).toEqual({ text: 'su' });
  });
});

describe('Procedure detail (T17-017, SEQ-03)', () => {
  it('shows a diagnostic with code, message, location and fix before the correction', async () => {
    const { container } = await mountShell(path, detailRoutes());
    await waitFor(() => {
      expect(
        main(container).querySelector('[data-testid="diagnostics"] .pos-diag__entries'),
      ).not.toBeNull();
    });
    const row = main(container).querySelector('[data-severity="ERROR"]');
    expect(row?.textContent).toContain('UNREACHABLE_UNKNOWN_PATH');
    expect(row?.textContent).toContain('no outcome that ends the run safely');
    expect(row?.textContent).toContain('/decisionRules/rules/3');
    expect(row?.textContent).toContain('Route the unknown outcome to CONTEXT_REVIEW.');
    expect(
      main(container).querySelector('[data-testid="diagnostics-summary"]')?.textContent,
    ).toContain('1 error');
    expect(main(container).querySelector('[data-testid="diagnostics-clean"]')).toBeNull();
    expect(main(container).textContent).toContain('does not decide whether the procedure is right');
  });

  it('shows zero errors after the check is run again', async () => {
    const { container, requests } = await mountShell(
      path,
      detailRoutes({
        validateProcedure: VALIDATE_RESULT,
        getCompilationResult: (call: number) => (call === 1 ? FAILED : CLEAN),
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-severity="ERROR"]')).not.toBeNull();
    });
    await click(buttonNamed(main(container), 'Check procedure'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="diagnostics-clean"]')).not.toBeNull();
    });
    expect(bodyOf(named(requests, 'validateProcedure')[0])?.payload).toEqual({
      draftId: DRAFT_ID,
      expectedDraftRevision: 4,
    });
    expect(main(container).querySelector('[data-severity="ERROR"]')).toBeNull();
    expect(
      main(container).querySelector('[data-testid="diagnostics-summary"]')?.textContent,
    ).toContain('0 errors');
  });

  it('submits a draft for review with the release notes', async () => {
    const { container, requests } = await mountShell(
      path,
      detailRoutes({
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
      }),
    );
    await waitFor(() => {
      expect(
        main(container).querySelector('form[aria-label="Submit version 1.0.0 for review"]'),
      ).not.toBeNull();
    });
    const submitButton = buttonNamed(main(container), 'Submit for review');
    await click(submitButton);
    expect(named(requests, 'submitProcedureForReview')).toHaveLength(0);
    await setFieldValue(
      findField(main(container), 'textarea[name="releaseNotes"]'),
      'First release.',
    );
    await click(buttonNamed(main(container), 'Submit for review'));
    await waitFor(() => {
      expect(main(container).textContent).toContain('Submitted for review.');
    });
    expect(bodyOf(named(requests, 'submitProcedureForReview')[0])?.payload).toEqual({
      draftId: DRAFT_ID,
      semver: '1.0.0',
      releaseNotes: 'First release.',
      effectivity: { effectiveFrom: { mode: 'AT_PUBLICATION' } },
      applicability: { kind: 'ALL_SCOPES' },
    });
  });

  it('records a review decision against the candidate hash', async () => {
    const inReview = {
      ...VERSION_DRAFT,
      state: 'IN_REVIEW',
      draftId: undefined,
      draftRevision: undefined,
    };
    const { container, requests } = await mountShell(
      path,
      detailRoutes({
        listProcedureVersions: versionsOf(inReview),
        recordProcedureReview: okResponse({
          approvalId: uid('pap', '01JPAP1'),
          counted: true,
          independence: 'INDEPENDENT',
          versionState: 'APPROVED',
          policyProgress: { counted: 1, required: 1, missingRoleKeys: [] },
        }),
      }),
    );
    await waitFor(() => {
      expect(buttonNamed(main(container), 'Record review')).toBeDefined();
    });
    await click(buttonNamed(main(container), 'Record review'));
    await waitFor(() => {
      expect(main(container).textContent).toContain('Review recorded.');
    });
    expect(bodyOf(named(requests, 'recordProcedureReview')[0])?.payload).toEqual({
      versionId: VERSION_ID,
      candidateHash: HASH,
      outcome: 'APPROVE',
    });
  });

  it('records a request for changes chosen from the outcome buttons', async () => {
    const inReview = {
      ...VERSION_DRAFT,
      state: 'IN_REVIEW',
      draftId: undefined,
      draftRevision: undefined,
    };
    const { container, requests } = await mountShell(
      path,
      detailRoutes({
        listProcedureVersions: versionsOf(inReview),
        recordProcedureReview: okResponse({
          approvalId: uid('pap', '01JPAP1'),
          counted: false,
          independence: 'INDEPENDENT',
          versionState: 'IN_REVIEW',
          policyProgress: { counted: 0, required: 1, missingRoleKeys: [] },
        }),
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('fieldset legend')?.textContent).toBe('Decision');
    });
    const labels = [...main(container).querySelectorAll('fieldset label')].map(
      (label) => label.textContent,
    );
    expect(labels).toEqual(['Approve', 'Request changes', 'Reject']);
    await click(find(main(container), 'input[type="radio"][value="REQUEST_CHANGES"]'));
    await setFieldValue(
      findField(main(container), 'textarea[name="rationale"]'),
      'SQ-5.2 is not cited.',
    );
    await click(buttonNamed(main(container), 'Record review'));
    await waitFor(() => {
      expect(named(requests, 'recordProcedureReview')).toHaveLength(1);
    });
    expect(bodyOf(named(requests, 'recordProcedureReview')[0])?.payload).toEqual({
      versionId: VERSION_ID,
      candidateHash: HASH,
      outcome: 'REQUEST_CHANGES',
      rationale: 'SQ-5.2 is not cited.',
    });
  });

  it('heads the page with the procedure and offers one next step, for the newest open version', async () => {
    const published = {
      ...VERSION_DRAFT,
      state: 'PUBLISHED',
      draftId: undefined,
      draftRevision: undefined,
      publishedAt: NOW,
    };
    const inReview = {
      ...published,
      versionId: uid('pv', '01JPV2'),
      semver: '1.1.0',
      state: 'IN_REVIEW',
      publishedAt: undefined,
    };
    const { container } = await mountShell(
      path,
      detailRoutes({
        getProcedure: okResponse({ ...PROCEDURE, latestPublishedSemver: '1.0.0' }),
        listProcedureVersions: versionsOf(inReview, published),
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="next-step"]')).not.toBeNull();
    });
    expect(main(container).querySelector('h1')?.textContent).toBe(PROCEDURE.name);
    expect(
      main(container).querySelector('[data-testid="procedure-header"]')?.textContent,
    ).toContain('Version 1.0.0');
    const next = find(main(container), '[data-testid="next-step"]');
    expect(next.textContent).toContain('Review version 1.1.0');
    expect(main(container).querySelectorAll('[data-testid="next-step"]')).toHaveLength(1);
    expect(buttonNamed(main(container), 'Publish version')).toBeUndefined();
    expect(main(container).querySelector('[data-testid="version-in-use"]')).toBeNull();
    expect(
      [...main(container).querySelectorAll('[data-version]')].map((item) =>
        item.getAttribute('data-version'),
      ),
    ).toEqual(['1.1.0', '1.0.0']);
  });

  const approved = {
    ...VERSION_DRAFT,
    state: 'APPROVED',
    draftId: undefined,
    draftRevision: undefined,
  };

  it('refuses to publish for the author and shows the separation-of-duties reason', async () => {
    const { container, requests } = await mountShell(
      path,
      detailRoutes({
        listProcedureVersions: versionsOf(approved),
        publishProcedureVersion: errResponse('SOD_VIOLATION', {
          messageKey: 'pos.error.sodViolation',
        }),
      }),
    );
    await waitFor(() => {
      expect(buttonNamed(main(container), 'Publish version')).toBeDefined();
    });
    expect(main(container).textContent).toContain(
      'The person who authored a version cannot publish it.',
    );
    await click(buttonNamed(main(container), 'Publish version'));
    // The confirm step sends nothing until the user confirms.
    expect(named(requests, 'publishProcedureVersion')).toHaveLength(0);
    await click(buttonNamed(main(container), 'Publish'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="pos-error-state"]')).not.toBeNull();
    });
    // The panel names the rule, not a generic "not allowed"; the code waits behind a disclosure.
    const panel = find(main(container), '[data-testid="pos-error-state"]');
    expect(panel.querySelector('h3, h4, h5')?.textContent).toBe('Someone else must publish this');
    expect(panel.textContent).toContain(
      'You worked on this version. Separation of duties needs a different person to publish it.',
    );
    expect(panel.textContent).not.toContain('Separation-of-duties rules do not allow you');
    expect(find(panel, 'details').textContent).toContain('SOD_VIOLATION');
    expect(find(panel, 'details').textContent).toContain('cor_01JSERVER');
    expect(bodyOf(named(requests, 'publishProcedureVersion')[0])?.payload).toEqual({
      versionId: VERSION_ID,
      candidateHash: HASH,
    });
  });

  it('words a publish refused at the permission check as the same separate duty', async () => {
    const { container } = await mountShell(
      path,
      detailRoutes({
        listProcedureVersions: versionsOf(approved),
        publishProcedureVersion: errResponse('FORBIDDEN', { messageKey: 'pos.error.forbidden' }),
      }),
    );
    await waitFor(() => {
      expect(buttonNamed(main(container), 'Publish version')).toBeDefined();
    });
    await click(buttonNamed(main(container), 'Publish version'));
    await click(buttonNamed(main(container), 'Publish'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="pos-error-state"]')).not.toBeNull();
    });
    const panel = find(main(container), '[data-testid="pos-error-state"]');
    expect(panel.querySelector('h3, h4, h5')?.textContent).toBe('Someone else must publish this');
    expect(panel.textContent).toContain('Publishing is a separate duty from writing.');
    expect(panel.textContent).not.toContain('You do not have access to this area');
  });

  it('publishes an approved version for a different person and shows the immutable hash', async () => {
    const published = {
      ...approved,
      state: 'PUBLISHED',
      artifactHash: `sha256:${'b'.repeat(64)}`,
      publishedAt: NOW,
    };
    const { container } = await mountShell(
      path,
      detailRoutes({
        listProcedureVersions: (call: number) => versionsOf(call === 1 ? approved : published),
        publishProcedureVersion: okResponse({
          versionId: VERSION_ID,
          state: 'PUBLISHED',
          artifactHash: published.artifactHash,
          signatureStatus: 'UNSIGNED_NO_KEY',
          effectiveFrom: NOW,
          publishedAt: NOW,
          gateResults: [],
        }),
      }),
    );
    await waitFor(() => {
      expect(buttonNamed(main(container), 'Publish version')).toBeDefined();
    });
    await click(buttonNamed(main(container), 'Publish version'));
    await click(buttonNamed(main(container), 'Publish'));
    await waitFor(() => {
      expect(find(main(container), '[data-testid="artifact-hash"]').textContent).toBe(
        published.artifactHash,
      );
    });
    expect(buttonNamed(main(container), 'Publish version')).toBeUndefined();
  });

  it('shows the error state when the procedure is not found', async () => {
    const { container } = await mountShell(
      path,
      baseRoutes({ getProcedure: errResponse('NOT_FOUND') }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-pos-region="NOT_AVAILABLE"]')).not.toBeNull();
    });
  });

  it('shows the empty versions state', async () => {
    const { container } = await mountShell(
      path,
      detailRoutes({ listProcedureVersions: versionsOf() }),
    );
    await waitFor(() => {
      expect(main(container).textContent).toContain('This procedure has no versions yet.');
    });
  });
});

describe('Version comparison (Tier 1b, S06 semantic diff through S09)', () => {
  const V10 = {
    ...VERSION_DRAFT,
    state: 'SUPERSEDED',
    draftId: undefined,
    draftRevision: undefined,
    publishedAt: NOW,
  };
  const V11 = {
    ...V10,
    versionId: uid('pv', '01JPV2'),
    semver: '1.1.0',
    state: 'PUBLISHED',
  };
  const change = (id: string, diffClass: string, material: boolean, extra = {}) => ({
    id,
    class: diffClass,
    material,
    detail: `Detail of ${id}`,
    subject: { kind: 'node', id },
    path: `/nodes/${id}`,
    before: null,
    after: null,
    materialityReason: 'changes execution semantics',
    provenance: { from: [], to: ['id:SQ-3.3'] },
    ...extra,
  });
  const side = (releaseVersion: string) => ({
    key: 'supplier.qualification',
    releaseVersion,
    irHash: HASH,
    semanticHash: HASH,
  });
  const DIFF = okResponse({
    from: side('1.0.0'),
    to: side('1.1.0'),
    identical: false,
    material: true,
    changes: [
      change('inspectFirstArticle', 'NODE_ADDED', true),
      change('evidenceFai', 'EVIDENCE_CHANGED', true, {
        provenance: { from: ['id:SQ-3.1'], to: ['id:SQ-3.1', 'id:SQ-3.3'] },
      }),
      change('startLabel', 'DISPLAY_ONLY', false),
    ],
    nodeMapping: [],
    counts: { NODE_ADDED: 1, EVIDENCE_CHANGED: 1, DISPLAY_ONLY: 1 },
  });

  it('groups the material changes by class with their source clauses', async () => {
    const { container, requests } = await mountShell(
      path,
      detailRoutes({
        listProcedureVersions: versionsOf(V11, V10),
        getProcedureVersionDiff: DIFF,
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="diff-summary"]')).not.toBeNull();
    });
    expect(bodyOf(named(requests, 'getProcedureVersionDiff')[0])?.params).toEqual({
      procedureId: PROCEDURE_ID,
      fromVersionId: V10.versionId,
      toVersionId: V11.versionId,
    });
    expect(main(container).querySelector('[data-testid="diff-summary"]')?.textContent).toContain(
      '2 material changes',
    );
    const added = find(main(container), '[data-class-group="NODE_ADDED"]');
    expect(added.textContent).toContain('Step added');
    expect(added.textContent).toContain('Detail of inspectFirstArticle');
    // Clauses read as people know them: the explicit ID, without the `id:` anchor prefix.
    expect(find(added, '[data-testid="clauses-after"]').textContent).toBe('SQ-3.3');
    expect(find(added, '[data-testid="clauses-before"]').textContent).toBe('none');
    const evidence = find(main(container), '[data-class-group="EVIDENCE_CHANGED"]');
    expect(find(evidence, '[data-testid="clauses-before"]').textContent).toBe('SQ-3.1');
    // A wording-only change is kept apart from the material ones.
    const rest = find(main(container), '[data-testid="diff-non-material"]');
    expect(rest.querySelector('[data-class-group="DISPLAY_ONLY"]')).not.toBeNull();
    expect(
      [...main(container).querySelectorAll('[data-class-group]')].map((g) =>
        g.getAttribute('data-class-group'),
      ),
    ).toEqual(['NODE_ADDED', 'EVIDENCE_CHANGED', 'DISPLAY_ONLY']);
  });

  it('names list items, keeps bare change codes in the lozenge and hides untraced clause lines', async () => {
    const untraced = { provenance: { from: [], to: [] } };
    const codes = okResponse({
      from: side('1.0.0'),
      to: side('1.1.0'),
      identical: false,
      material: true,
      nodeMapping: [],
      changes: [
        change('0', 'EVIDENCE_CHANGED', true, {
          ...untraced,
          subject: { kind: 'evidence', id: '0' },
          detail: 'ADDED',
        }),
        change('t18', 'CONDITION_CHANGED', true, {
          ...untraced,
          subject: { kind: 'transition', id: 't18' },
          detail: 'MODIFIED',
        }),
        change('dep', 'DEPENDENCY_CHANGED', true, {
          ...untraced,
          subject: { kind: 'dependency', id: 'procedureos.manufacturing.supplier-quality@1.1.0' },
          detail: 'ADDED',
        }),
        change('contract', 'DEPENDENCY_CHANGED', true, {
          ...untraced,
          subject: {
            kind: 'dependency',
            id: 'inspectFirstArticle:evidence:firstArticleInspection@1.1.0',
          },
          detail: 'ADDED',
        }),
        change('edge', 'CONDITION_CHANGED', true, {
          ...untraced,
          subject: { kind: 'edge', id: 't38' },
          detail: 'ADDED',
        }),
        change('changeResponsePolicy', 'EFFECTIVITY_CHANGED', true, {
          ...untraced,
          subject: { kind: 'effectivity', id: 'changeResponsePolicy' },
          detail: 'CHANGE_RESPONSE_POLICY',
        }),
      ],
      counts: {
        EVIDENCE_CHANGED: 1,
        CONDITION_CHANGED: 2,
        DEPENDENCY_CHANGED: 2,
        EFFECTIVITY_CHANGED: 1,
      },
    });
    const { container } = await mountShell(
      path,
      detailRoutes({
        listProcedureVersions: versionsOf(V11, V10),
        getProcedureVersionDiff: codes,
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="diff-summary"]')).not.toBeNull();
    });
    const evidence = find(main(container), '[data-class-group="EVIDENCE_CHANGED"]');
    expect(evidence.textContent).toContain('Evidence 1');
    expect(evidence.textContent).toContain('Added');
    expect(find(main(container), '[data-class-group="CONDITION_CHANGED"]').textContent).toContain(
      'Transition T18',
    );
    expect(find(main(container), '[data-class-group="CONDITION_CHANGED"]').textContent).toContain(
      'Transition T38',
    );
    expect(find(main(container), '[data-class-group="DEPENDENCY_CHANGED"]').textContent).toContain(
      'Supplier quality 1.1.0',
    );
    expect(find(main(container), '[data-class-group="DEPENDENCY_CHANGED"]').textContent).toContain(
      'First article inspection 1.1.0',
    );
    const effectivity = find(main(container), '[data-class-group="EFFECTIVITY_CHANGED"]');
    expect(effectivity.textContent).toContain('Change response policy');
    expect(effectivity.textContent).not.toContain('CHANGE_RESPONSE_POLICY');
    expect(main(container).querySelector('.pos-diff__detail')).toBeNull();
    expect(main(container).querySelector('[data-testid="clauses-before"]')).toBeNull();
  });

  it('asks for a second published version when there is only one', async () => {
    const { container, requests } = await mountShell(
      path,
      detailRoutes({ listProcedureVersions: versionsOf(V11) }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="version-diff"]')).not.toBeNull();
    });
    expect(main(container).textContent).toContain('Publish a second version');
    expect(named(requests, 'getProcedureVersionDiff')).toHaveLength(0);
  });

  it('shows the not-available state when the diff is not served', async () => {
    const { container } = await mountShell(
      path,
      detailRoutes({
        listProcedureVersions: versionsOf(V11, V10),
        getProcedureVersionDiff: errResponse('NOT_FOUND'),
      }),
    );
    await waitFor(() => {
      expect(
        main(container).querySelector('[data-testid="version-diff"] [data-pos-region]'),
      ).not.toBeNull();
    });
  });

  it('creates the procedure and a draft from pasted text, compiles it and offers the submit (beat 3)', async () => {
    const { container, requests } = await mountShell(
      '/procedures',
      baseRoutes({
        listProcedures: page([]),
        createProcedure: okResponse({ procedureId: PROCEDURE_ID, key: PROCEDURE.key, revision: 1 }),
        createProcedureDraft: okResponse({ draftId: DRAFT_ID, revision: 1 }),
        validateProcedure: VALIDATE_RESULT,
        getCompilationResult: CLEAN,
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="draft-workbench"]')).not.toBeNull();
    });
    await setFieldValue(findField(container, 'input[name="procedureName"]'), 'Scoped supplier');
    await setFieldValue(
      findField(container, 'textarea[name="procedureText"]'),
      `key: ${PROCEDURE.key}\nsteps: []`,
    );
    expect(findField(container, 'input[name="procedureKey"]').value).toBe(PROCEDURE.key);
    await click(buttonNamed(container, 'Check draft'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="draft-submit-form"]')).not.toBeNull();
    });
    expect(bodyOf(named(requests, 'createProcedureDraft')[0])?.payload).toEqual({
      procedureId: PROCEDURE_ID,
      origin: 'MANUAL',
      yamlText: `key: ${PROCEDURE.key}\nsteps: []`,
    });
    expect(bodyOf(named(requests, 'validateProcedure')[0])?.payload).toEqual({
      draftId: DRAFT_ID,
      expectedDraftRevision: 1,
    });
  });

  it('shows the errors with their fixes and no submit while the draft does not compile', async () => {
    const { container } = await mountShell(
      '/procedures',
      baseRoutes({
        listProcedures: page([]),
        createProcedure: okResponse({ procedureId: PROCEDURE_ID, key: PROCEDURE.key, revision: 1 }),
        createProcedureDraft: okResponse({ draftId: DRAFT_ID, revision: 1 }),
        validateProcedure: okResponse({
          ...SUMMARY_BASE,
          compilationId: FIXED_ID,
          status: 'FAILED',
          counts: { error: 1, warning: 0, info: 0, hint: 0 },
          diagnosticsTotal: 1,
        }),
        getCompilationResult: FAILED,
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="draft-workbench"]')).not.toBeNull();
    });
    await setFieldValue(findField(container, 'input[name="procedureName"]'), 'Scoped supplier');
    await setFieldValue(
      findField(container, 'textarea[name="procedureText"]'),
      `key: ${PROCEDURE.key}\nsteps: []`,
    );
    await click(buttonNamed(container, 'Check draft'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="draft-has-errors"]')).not.toBeNull();
    });
    const problems = find(main(container), '[data-testid="diagnostics-problems"]');
    expect(problems.textContent).toContain('no outcome that ends the run safely');
    expect(problems.textContent).toContain('Route the unknown outcome to CONTEXT_REVIEW.');
    expect(main(container).querySelector('[data-testid="draft-submit-form"]')).toBeNull();
    // The boundary notice is said once on the screen.
    expect(
      main(container).textContent.split('does not decide whether the procedure is right'),
    ).toHaveLength(2);
  });

  it('saves the corrected text into the same draft when it is checked again', async () => {
    const { container, requests } = await mountShell(
      '/procedures',
      baseRoutes({
        listProcedures: page([PROCEDURE]),
        createProcedureDraft: okResponse({ draftId: DRAFT_ID, revision: 1 }),
        saveProcedureDraft: okResponse({
          draftId: DRAFT_ID,
          revision: 2,
          documentHash: HASH,
          savedAt: NOW,
        }),
        validateProcedure: VALIDATE_RESULT,
        getCompilationResult: CLEAN,
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="draft-workbench"]')).not.toBeNull();
    });
    await setFieldValue(findField(container, 'input[name="procedureName"]'), 'Scoped supplier');
    const text = findField(container, 'textarea[name="procedureText"]');
    await setFieldValue(text, `key: ${PROCEDURE.key}\nsteps: []`);
    await click(buttonNamed(container, 'Check draft'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="draft-submit-form"]')).not.toBeNull();
    });
    await setFieldValue(text, `key: ${PROCEDURE.key}\nname: Corrected`);
    await click(buttonNamed(container, 'Check draft'));
    await waitFor(() => {
      expect(named(requests, 'validateProcedure')).toHaveLength(2);
    });
    expect(named(requests, 'createProcedureDraft')).toHaveLength(1);
    expect(bodyOf(named(requests, 'saveProcedureDraft')[0])).toMatchObject({
      payload: {
        draftId: DRAFT_ID,
        saveKind: 'EXPLICIT',
        yamlText: `key: ${PROCEDURE.key}\nname: Corrected`,
      },
      expected: [{ aggregate: 'procedure_draft', id: DRAFT_ID, revision: 1 }],
    });
    expect(bodyOf(named(requests, 'validateProcedure')[1])?.payload).toEqual({
      draftId: DRAFT_ID,
      expectedDraftRevision: 2,
    });
  });

  it('adds the draft to the procedure the key already names instead of creating it again', async () => {
    const { container, requests } = await mountShell(
      '/procedures',
      baseRoutes({
        listProcedures: page([PROCEDURE]),
        createProcedureDraft: okResponse({ draftId: DRAFT_ID, revision: 1 }),
        validateProcedure: VALIDATE_RESULT,
        getCompilationResult: CLEAN,
      }),
    );
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="draft-workbench"]')).not.toBeNull();
    });
    await setFieldValue(findField(container, 'input[name="procedureName"]'), 'Scoped supplier');
    await setFieldValue(
      findField(container, 'textarea[name="procedureText"]'),
      `key: ${PROCEDURE.key}\nsteps: []`,
    );
    await click(buttonNamed(container, 'Check draft'));
    await waitFor(() => {
      expect(main(container).querySelector('[data-testid="draft-submit-form"]')).not.toBeNull();
    });
    expect(named(requests, 'createProcedure')).toHaveLength(0);
    expect(bodyOf(named(requests, 'createProcedureDraft')[0])?.payload).toMatchObject({
      procedureId: PROCEDURE_ID,
    });
  });
});
