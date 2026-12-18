import { useId, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { PrefixedId } from '@procedureos/contracts';
import type { ProcedureVersionItem } from '../../app/bridge/proposedQueries.js';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { Field } from '../../app/ui/Field.js';
import { ProgressSegments } from '../../app/ui/Progress.js';
import './procedures.css';

/*
 * The one thing to do next with a version (T17-017 thin), shown as a card in the detail rail:
 * check a draft (`validateProcedure`) and submit it for review, record a review, or publish an
 * approved version. The card follows the version's state only; whether the caller may act, and
 * whether separation of duties allows it (the author cannot publish their own version), is decided
 * by the server and its reason is shown as it came (S17-DR-019).
 */

type OutcomeChoice = 'APPROVE' | 'REQUEST_CHANGES' | 'REJECT';

const OUTCOMES: readonly (readonly [OutcomeChoice, MessageId])[] = [
  ['APPROVE', 'pos.procedures.review.approve'],
  ['REQUEST_CHANGES', 'pos.procedures.review.requestChanges'],
  ['REJECT', 'pos.procedures.review.reject'],
];

/** The states a version can still move on from; the newest such version gets the card. */
export const ACTIONABLE: ReadonlySet<ProcedureVersionItem['state']> = new Set([
  'DRAFT',
  'IN_REVIEW',
  'APPROVED',
]);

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
    <div className="pos-next__check">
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
      <CommandFeedback command={check} headingLevel={3} />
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
      className="pos-next__form"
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
      <CommandFeedback command={submit} headingLevel={3} />
      <div className="pos-next__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={notes.trim() === '' || submit.submitting || undefined}
        >
          <Msg id="pos.procedures.submit.action" />
        </button>
      </div>
      <p role="status" className="pos-next__status">
        {done ? <Msg id="pos.procedures.submit.done" /> : null}
      </p>
    </form>
  );
}

function OutcomeChoices({
  value,
  onChange,
}: {
  value: OutcomeChoice;
  onChange: (value: OutcomeChoice) => void;
}): React.JSX.Element {
  const t = useT();
  const name = useId();
  return (
    <fieldset className="pos-outcome">
      <legend className="pos-field__label">
        <Msg id="pos.procedures.review.outcome" />
      </legend>
      <div className="pos-outcome__options">
        {OUTCOMES.map(([outcome, label]) => (
          <label key={outcome} className="pos-outcome__option" data-outcome={outcome}>
            <input
              className="pos-outcome__input"
              type="radio"
              name={`outcome-${name}`}
              value={outcome}
              checked={value === outcome}
              onChange={() => {
                onChange(outcome);
              }}
            />
            <span className="pos-outcome__mark" aria-hidden="true" />
            {t(label)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function RecordReview({ version }: { version: ProcedureVersionItem }): React.JSX.Element {
  const t = useT();
  const [outcome, setOutcome] = useState<OutcomeChoice>('APPROVE');
  const [rationale, setRationale] = useState('');
  const [done, setDone] = useState<OutcomeChoice | null>(null);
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
  const approvals = version.approvals;
  return (
    <form
      className="pos-next__form"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.procedures.review.title', { version: version.semver })}
    >
      {approvals === undefined ? null : (
        <p className="pos-next__progress">
          <ProgressSegments
            segments={Array.from({ length: approvals.required }, (_, index) =>
              index < approvals.counted ? 'done' : 'todo',
            )}
          />
          <Msg
            id="pos.procedures.approvals"
            values={{ counted: approvals.counted, required: approvals.required }}
          />
        </p>
      )}
      <OutcomeChoices value={outcome} onChange={setOutcome} />
      <Field label="pos.procedures.review.rationale">
        {(ids) => (
          <textarea
            {...ids}
            className="pos-input"
            name="rationale"
            rows={3}
            value={rationale}
            onChange={(event) => {
              setRationale(event.target.value);
            }}
          />
        )}
      </Field>
      <CommandFeedback command={review} headingLevel={3} />
      <div className="pos-next__actions">
        <button
          type="submit"
          className="pos-button pos-button--primary"
          aria-disabled={review.submitting || undefined}
        >
          <Msg id="pos.procedures.review.action" />
        </button>
      </div>
      <p role="status" className="pos-next__status">
        {done === null ? null : <Msg id="pos.procedures.review.done" />}
      </p>
    </form>
  );
}

function Publish({ version }: { version: ProcedureVersionItem }): React.JSX.Element {
  const t = useT();
  const publish = useCommand('publishProcedureVersion', { confirm: true });
  const pending = publish.confirming || publish.submitting;
  return (
    <div>
      <p className="pos-next__hint">
        <Msg id="pos.procedures.publish.sod" />
      </p>
      {pending ? (
        <div
          className="pos-next__confirm"
          role="group"
          aria-label={t('pos.procedures.publish.label', { version: version.semver })}
        >
          <p className="pos-confirm__question">
            <Msg id="pos.procedures.publish.question" values={{ version: version.semver }} />
          </p>
          <div className="pos-next__actions">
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
        <div className="pos-next__actions">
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
        </div>
      )}
      <CommandFeedback command={publish} headingLevel={3} />
      <p role="status" className="pos-next__status">
        {publish.phase === 'SUCCEEDED' ? (
          <Msg id="pos.procedures.publish.done" values={{ version: version.semver }} />
        ) : null}
      </p>
    </div>
  );
}

function NextCard({ title, children }: { title: string; children: ReactNode }): React.JSX.Element {
  const headingId = useId();
  return (
    <section className="pos-pcard" aria-labelledby={headingId} data-testid="next-step">
      <p className="pos-eyebrow pos-pcard__eyebrow">
        <Msg id="pos.procedures.next" />
      </p>
      <h2 id={headingId} className="pos-pcard__title pos-next__title">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** The card for the version's next step; nothing once it is published or retired. */
export function VersionActions({
  version,
  onChecked,
}: {
  version: ProcedureVersionItem;
  onChecked: (compilationId: PrefixedId<'cmp'>) => void;
}): React.JSX.Element | null {
  const t = useT();
  const values = { version: version.semver };
  switch (version.state) {
    case 'DRAFT':
      return (
        <NextCard title={t('pos.procedures.submit.title', values)}>
          <CheckDraft version={version} onChecked={onChecked} />
          <SubmitForReview version={version} />
        </NextCard>
      );
    case 'IN_REVIEW':
      return (
        <NextCard title={t('pos.procedures.review.title', values)}>
          <RecordReview version={version} />
        </NextCard>
      );
    case 'APPROVED':
      return (
        <NextCard title={t('pos.procedures.publish.label', values)}>
          <Publish version={version} />
        </NextCard>
      );
    case 'PUBLISHED':
    case 'SUPERSEDED':
    case 'SUSPENDED':
    case 'RETIRED':
      return null;
  }
}
