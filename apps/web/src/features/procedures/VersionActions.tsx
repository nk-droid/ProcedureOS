import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import type { PrefixedId } from '@procedureos/contracts';
import type { ProcedureVersionItem } from '../../app/bridge/proposedQueries.js';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Field } from '../../app/ui/Field.js';

/*
 * What can be done to a version in its state (T17-017 thin): check a draft (`validateProcedure`),
 * submit it for review, record a review, publish an approved version. The buttons follow the
 * version's state only; whether the caller may act, and whether separation of duties allows it
 * (the author cannot publish their own version), is decided by the server and its reason is shown
 * as it came (S17-DR-019).
 */

type OutcomeChoice = 'APPROVE' | 'REQUEST_CHANGES' | 'REJECT';

function CheckDraft({
  version,
  onChecked,
}: {
  version: ProcedureVersionItem;
  onChecked: (compilationId: PrefixedId<'cmp'>) => void;
}): React.JSX.Element | null {
  const check = useCommand('validateProcedure', {
    onSuccess: (ok) => {
      if (ok !== undefined) onChecked(ok.result.compilationId);
    },
  });
  if (version.draftId === undefined || version.draftRevision === undefined) return null;
  const { draftId, draftRevision } = version;
  return (
    <div className="pos-version-action">
      <button
        type="button"
        className="pos-button"
        aria-disabled={check.submitting || undefined}
        onClick={() => {
          check.submit({ payload: { draftId, expectedDraftRevision: draftRevision } });
        }}
      >
        <Msg id={check.submitting ? 'pos.procedures.check.checking' : 'pos.procedures.check'} />
      </button>
      <CommandFeedback command={check} headingLevel={5} />
    </div>
  );
}

function SubmitForReview({ version }: { version: ProcedureVersionItem }): React.JSX.Element | null {
  const t = useT();
  const [semver, setSemver] = useState(version.semver);
  const [notes, setNotes] = useState('');
  const [done, setDone] = useState(false);
  const submit = useCommand('submitProcedureForReview', {
    onSuccess: () => {
      setDone(true);
    },
  });
  if (version.draftId === undefined) return null;
  const draftId = version.draftId;
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (notes.trim() === '' || submit.submitting) return;
    setDone(false);
    submit.submit({
      payload: {
        draftId,
        semver,
        releaseNotes: notes,
        effectivity: { effectiveFrom: { mode: 'AT_PUBLICATION' } },
        applicability: { kind: 'ALL_SCOPES' },
      },
      ...(version.draftRevision === undefined
        ? {}
        : {
            expected: [
              { aggregate: 'procedure_draft', id: draftId, revision: version.draftRevision },
            ],
          }),
    });
  };
  return (
    <form
      className="pos-form pos-version-action"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.procedures.submit.title', { version: version.semver })}
    >
      <Field label="pos.procedures.submit.semver">
        {(ids) => (
          <input
            {...ids}
            className="pos-input"
            name="semver"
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
            rows={3}
            value={notes}
            onChange={(event) => {
              setNotes(event.target.value);
            }}
          />
        )}
      </Field>
      <CommandFeedback command={submit} headingLevel={5} />
      <div className="pos-form__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={notes.trim() === '' || submit.submitting || undefined}
        >
          <Msg id="pos.procedures.submit.action" />
        </button>
        <p role="status" className="pos-form__status">
          {done ? <Msg id="pos.procedures.submit.done" /> : null}
        </p>
      </div>
    </form>
  );
}

function RecordReview({ version }: { version: ProcedureVersionItem }): React.JSX.Element {
  const t = useT();
  const [outcome, setOutcome] = useState<OutcomeChoice>('APPROVE');
  const [rationale, setRationale] = useState('');
  const [done, setDone] = useState<OutcomeChoice | null>(null);
  const outcomeId = useId();
  const review = useCommand('recordProcedureReview', {
    onSuccess: () => {
      setDone(outcome);
    },
  });
  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (review.submitting) return;
    setDone(null);
    review.submit({
      payload: {
        versionId: version.versionId,
        candidateHash: version.candidateHash,
        outcome,
        ...(rationale.trim() === '' ? {} : { rationale }),
      },
    });
  };
  return (
    <form
      className="pos-form pos-version-action"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.procedures.review.title', { version: version.semver })}
    >
      <div className="pos-field">
        <label className="pos-field__label" htmlFor={outcomeId}>
          <Msg id="pos.procedures.review.outcome" />
        </label>
        <select
          id={outcomeId}
          className="pos-input"
          name="outcome"
          value={outcome}
          onChange={(event) => {
            setOutcome(event.target.value as OutcomeChoice);
          }}
        >
          <option value="APPROVE">{t('pos.procedures.review.approve')}</option>
          <option value="REQUEST_CHANGES">{t('pos.procedures.review.requestChanges')}</option>
          <option value="REJECT">{t('pos.procedures.review.reject')}</option>
        </select>
      </div>
      <Field label="pos.procedures.review.rationale">
        {(ids) => (
          <textarea
            {...ids}
            className="pos-input"
            name="rationale"
            rows={2}
            value={rationale}
            onChange={(event) => {
              setRationale(event.target.value);
            }}
          />
        )}
      </Field>
      <CommandFeedback command={review} headingLevel={5} />
      <div className="pos-form__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={review.submitting || undefined}
        >
          <Msg id="pos.procedures.review.action" />
        </button>
        <p role="status" className="pos-form__status">
          {done === null ? null : <Msg id="pos.procedures.review.done" />}
        </p>
      </div>
    </form>
  );
}

function Publish({ version }: { version: ProcedureVersionItem }): React.JSX.Element {
  const t = useT();
  const publish = useCommand('publishProcedureVersion', { confirm: true });
  const pending = publish.confirming || publish.submitting;
  return (
    <div className="pos-version-action">
      <p className="pos-field__hint">
        <Msg id="pos.procedures.publish.sod" />
      </p>
      {pending ? (
        <div
          className="pos-confirm"
          role="group"
          aria-label={t('pos.procedures.publish.label', { version: version.semver })}
        >
          <p className="pos-confirm__question">
            <Msg id="pos.procedures.publish.question" values={{ version: version.semver }} />
          </p>
          <div className="pos-form__actions">
            <button
              type="button"
              className="pos-button pos-button--primary"
              aria-disabled={publish.submitting || undefined}
              onClick={() => {
                publish.confirm();
              }}
            >
              <Msg
                id={
                  publish.submitting
                    ? 'pos.procedures.publish.publishing'
                    : 'pos.procedures.publish.confirm'
                }
              />
            </button>
            <button
              type="button"
              className="pos-button pos-button--subtle"
              onClick={() => {
                publish.cancel();
              }}
            >
              <Msg id="pos.procedures.cancel" />
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="pos-button pos-button--primary"
          onClick={() => {
            publish.submit({
              payload: { versionId: version.versionId, candidateHash: version.candidateHash },
            });
          }}
        >
          <Msg id="pos.procedures.publish.action" />
        </button>
      )}
      <CommandFeedback command={publish} headingLevel={5} />
      <p role="status" className="pos-form__status">
        {publish.phase === 'SUCCEEDED' ? (
          <Msg id="pos.procedures.publish.done" values={{ version: version.semver }} />
        ) : null}
      </p>
    </div>
  );
}

export function VersionActions({
  version,
  onChecked,
}: {
  version: ProcedureVersionItem;
  onChecked: (compilationId: PrefixedId<'cmp'>) => void;
}): React.JSX.Element | null {
  switch (version.state) {
    case 'DRAFT':
      return (
        <>
          <CheckDraft version={version} onChecked={onChecked} />
          <SubmitForReview version={version} />
        </>
      );
    case 'IN_REVIEW':
      return <RecordReview version={version} />;
    case 'APPROVED':
      return <Publish version={version} />;
    case 'PUBLISHED':
    case 'SUPERSEDED':
    case 'SUSPENDED':
    case 'RETIRED':
      return null;
  }
}
