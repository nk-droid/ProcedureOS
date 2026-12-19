import { useState } from 'react';
import type { FormEvent } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type { PrefixedId } from '@procedureos/contracts';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { useRouter } from '../../app/routing/Router.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Field } from '../../app/ui/Field.js';
import './procedures.css';

/** A saved draft: what a submission names, at the revision the author checked. */
export type Draft = {
  readonly procedureId: PrefixedId<'prc'>;
  readonly draftId: PrefixedId<'drf'>;
  readonly revision: number;
};

/** Submits a draft that compiles for review, then opens the procedure where it is reviewed. */
export function SubmitDraft({
  draft,
  version = '1.0.0',
}: {
  draft: Draft;
  /** The version number proposed to the author. */
  version?: string;
}): React.JSX.Element {
  const t = useT();
  const { navigate } = useRouter();
  const [semver, setSemver] = useState(version);
  const [notes, setNotes] = useState('');
  const submit = useCommand('submitProcedureForReview', {
    onSuccess: () => {
      navigate(buildDeepLink('procedure', { procedureId: draft.procedureId }));
    },
  });
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (notes.trim() === '' || semver.trim() === '' || submit.submitting) return;
    submit.submit({
      payload: {
        draftId: draft.draftId,
        semver: semver.trim(),
        releaseNotes: notes,
        effectivity: { effectiveFrom: { mode: 'AT_PUBLICATION' } },
        applicability: { kind: 'ALL_SCOPES' },
      },
      expected: [{ aggregate: 'procedure_draft', id: draft.draftId, revision: draft.revision }],
    });
  };
  return (
    <form
      className="pos-workbench__submit"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.procedures.draft.submit.form')}
      data-testid="draft-submit-form"
    >
      <p role="status" className="pos-workbench__ready">
        <Msg id="pos.procedures.draft.ready" />
      </p>
      <div className="pos-workbench__row pos-workbench__row--submit">
        <Field label="pos.procedures.submit.semver">
          {(ids) => (
            <input
              {...ids}
              className="pos-input"
              name="semver"
              autoComplete="off"
              value={semver}
              onChange={(event) => {
                setSemver(event.target.value);
              }}
            />
          )}
        </Field>
        <Field label="pos.procedures.submit.notes">
          {(ids) => (
            <textarea
              {...ids}
              className="pos-input"
              name="releaseNotes"
              rows={2}
              value={notes}
              onChange={(event) => {
                setNotes(event.target.value);
              }}
            />
          )}
        </Field>
      </div>
      <CommandFeedback command={submit} headingLevel={4} />
      <div className="pos-workbench__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={notes.trim() === '' || submit.submitting || undefined}
        >
          <Msg id="pos.procedures.submit.action" />
        </button>
      </div>
    </form>
  );
}
