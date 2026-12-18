import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { formatInstant } from '@procedureos/contracts';
import type {
  ExecutionView,
  QualificationDisposition,
  RecordQualificationDecisionResult,
} from '@procedureos/contracts';
import { Msg, useT } from '../../app/i18n/Msg.js';
import { CommandFeedback } from '../../app/state/OutcomeUnknown.js';
import { useCommand } from '../../app/state/useCommand.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { Field } from '../../app/ui/Field.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { useAccountName } from '../../app/ui/useAccountName.js';
import { runPeople } from '../executions/RunRail.js';
import { qualificationReasonMessageId } from './reasons.js';
import '../evidence/choice.css';
import './qualification.css';

/*
 * The control owner's "record qualification decision" action (T17-028 thin, S13
 * `recordQualificationDecision`). The form sends what the user chose and the revisions they looked
 * at; whether the decision is allowed is the server's. An `OBLIGATION_UNSATISFIED` refusal names
 * the open obligations (field errors `obligations.<key>`) in a panel with the correlation ID: the
 * attempt is also in the audit trail (SEQ-07). The form keeps its input after every refusal.
 */

const DECIDABLE = ['QUALIFIED', 'QUALIFIED_WITH_RESTRICTIONS'] as const;
type Decidable = (typeof DECIDABLE)[number];

const isDecidable = (value: QualificationDisposition): value is Decidable =>
  (DECIDABLE as readonly string[]).includes(value);

export const MIN_RATIONALE_LENGTH = 10;

/** The procedure's ongoing-condition obligation a restricted decision links a follow-up case to. */
export const FOLLOW_UP_OBLIGATION_KEY = 'effectivenessFollowUp';

type FollowUpCase = { readonly capaLinkId: `cap_${string}` } | { readonly jiraIssueId: string };

/** A CAPA link ID (`cap_…`) or a numeric Jira issue ID; anything else (a key like CAPA-88) is not. */
export function parseFollowUpCase(value: string): FollowUpCase | undefined {
  const text = value.trim();
  if (/^cap_[0-9A-Za-z]+$/.test(text)) return { capaLinkId: text as `cap_${string}` };
  if (/^\d{1,20}$/.test(text)) return { jiraIssueId: text };
  return undefined;
}

/** The keys of the obligations a refusal names, from its `obligations.<key>` field errors. */
export function missingObligations(
  fieldErrors: readonly { readonly path: string }[],
): readonly string[] {
  const keys = fieldErrors
    .filter((error) => error.path.startsWith('obligations.'))
    .map((error) => error.path.slice('obligations.'.length));
  return [...new Set(keys)];
}

function PersonOption({ accountId }: { accountId: string }): React.JSX.Element {
  const name = useAccountName(accountId);
  return <option value={accountId}>{name}</option>;
}

function OwnerName({ accountId }: { accountId: string }): React.JSX.Element {
  return <>{useAccountName(accountId)}</>;
}

const SOMEONE_ELSE = '__someone_else__';

export function DecisionForm({
  run,
  stepId,
  onRecorded,
}: {
  run: ExecutionView;
  stepId: ExecutionView['activeSteps'][number]['stepId'];
  onRecorded: (record: RecordQualificationDecisionResult) => void;
}): React.JSX.Element {
  const t = useT();
  const humanize = useHumanize();
  const timeline = usePosQuery('getExecutionTimeline', {
    runId: run.runId,
    includeRejected: true,
  });
  const people = runPeople(timeline.data?.result.entries ?? []);
  const [otherOwner, setOtherOwner] = useState(false);
  const summaryId = useId();
  const permitted = (run.currentDecision?.permittedDispositions ?? []).filter(isDecidable);
  const options: readonly Decidable[] = permitted.length > 0 ? permitted : DECIDABLE;
  const [disposition, setDisposition] = useState<Decidable | undefined>(
    options.length === 1 ? options[0] : undefined,
  );
  const [validUntil, setValidUntil] = useState('');
  const [inspectionPlan, setInspectionPlan] = useState('');
  const [qualityOwner, setQualityOwner] = useState('');
  const [followUp, setFollowUp] = useState('');
  const [rationale, setRationale] = useState('');
  const decide = useCommand('recordQualificationDecision', {
    confirm: true,
    onSuccess: (ok) => {
      if (ok !== undefined) onRecorded(ok.result);
    },
  });
  // The server derives the scope version from the run's context snapshot; a pinned one is checked.
  const scopeVersionId = run.scope?.scopeVersionId;
  const followUpCase = parseFollowUpCase(followUp);
  const followUpInvalid = followUp.trim() !== '' && followUpCase === undefined;
  const incomplete =
    disposition === undefined || rationale.trim().length < MIN_RATIONALE_LENGTH || followUpInvalid;

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (incomplete || decide.submitting || decide.confirming) return;
    const inputs = {
      ...(qualityOwner.trim() === '' ? {} : { namedQualityOwnerAccountId: qualityOwner.trim() }),
      ...(inspectionPlan.trim() === ''
        ? {}
        : { receivingInspectionPlanRef: inspectionPlan.trim() }),
    };
    decide.submit({
      payload: {
        runId: run.runId,
        stepId,
        ...(scopeVersionId === undefined ? {} : { scopeVersionId }),
        expectedDecisionRevision: run.revisions.decision,
        expectedObligationRevision: run.revisions.obligation,
        requestedDisposition: disposition,
        ...(validUntil === ''
          ? {}
          : { requestedValidUntil: formatInstant(new Date(`${validUntil}T23:59:59.000Z`)) }),
        ...(Object.keys(inputs).length === 0 ? {} : { restrictionInputs: inputs }),
        ...(followUpCase === undefined
          ? {}
          : {
              conditionFollowUps: [{ obligationKey: FOLLOW_UP_OBLIGATION_KEY, ...followUpCase }],
            }),
        rationale,
      },
    });
  };

  const locked = decide.confirming || decide.submitting;
  const scopeText = Object.values(run.scopeDimensions ?? {}).join(' · ');
  const missing =
    decide.phase === 'REJECTED' && decide.error?.code === 'OBLIGATION_UNSATISFIED'
      ? missingObligations(decide.error.fieldErrors)
      : undefined;
  const reasons =
    decide.phase === 'REJECTED' && decide.error !== undefined && missing === undefined
      ? decide.error.fieldErrors
          .filter((error) => error.code.startsWith('CUSTOM:'))
          .map((error) => error.code.slice('CUSTOM:'.length))
      : [];

  return (
    <form
      className="pos-form pos-wideform"
      noValidate
      onSubmit={onSubmit}
      aria-label={t('pos.qualdecision.form')}
      data-testid="qualification-form"
    >
      <div className="pos-split">
        <div className="pos-split__main">
          <fieldset className="pos-field" disabled={locked}>
            <legend className="pos-field__label">
              <Msg id="pos.qualdecision.disposition" />
            </legend>
            <div className="pos-choice-group">
              {options.map((value) => (
                <label key={value} className="pos-choice">
                  <input
                    type="radio"
                    name="disposition"
                    value={value}
                    checked={disposition === value}
                    onChange={() => {
                      setDisposition(value);
                    }}
                  />
                  <Msg
                    id={
                      value === 'QUALIFIED'
                        ? 'pos.qualdecision.disposition.qualified'
                        : 'pos.qualdecision.disposition.qualifiedWithRestrictions'
                    }
                  />
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="pos-form__group pos-fieldgrid" disabled={locked}>
            <Field label="pos.qualdecision.validUntilInput" hint="pos.qualdecision.validUntilHint">
              {(ids) => (
                <input
                  {...ids}
                  className="pos-input"
                  type="date"
                  name="validUntil"
                  value={validUntil}
                  onChange={(event) => {
                    setValidUntil(event.target.value);
                  }}
                />
              )}
            </Field>
            <Field label="pos.qualdecision.inspectionPlan">
              {(ids) => (
                <input
                  {...ids}
                  className="pos-input"
                  name="receivingInspectionPlanRef"
                  value={inspectionPlan}
                  onChange={(event) => {
                    setInspectionPlan(event.target.value);
                  }}
                />
              )}
            </Field>
            {people.length > 0 ? (
              <Field label="pos.qualdecision.qualityOwner">
                {(ids) => (
                  <select
                    {...ids}
                    className="pos-input"
                    name="qualityOwnerChoice"
                    value={otherOwner ? SOMEONE_ELSE : qualityOwner}
                    onChange={(event) => {
                      const value = event.target.value;
                      setOtherOwner(value === SOMEONE_ELSE);
                      setQualityOwner(value === SOMEONE_ELSE ? '' : value);
                    }}
                  >
                    <option value="">{t('pos.qualdecision.qualityOwner.none')}</option>
                    {people.map((accountId) => (
                      <PersonOption key={accountId} accountId={accountId} />
                    ))}
                    <option value={SOMEONE_ELSE}>{t('pos.qualdecision.qualityOwner.other')}</option>
                  </select>
                )}
              </Field>
            ) : null}
            {people.length === 0 || otherOwner ? (
              <Field
                label="pos.qualdecision.qualityOwnerOther"
                hint="pos.qualdecision.qualityOwnerHint"
              >
                {(ids) => (
                  <input
                    {...ids}
                    className="pos-input"
                    name="namedQualityOwnerAccountId"
                    value={qualityOwner}
                    onChange={(event) => {
                      setQualityOwner(event.target.value);
                    }}
                  />
                )}
              </Field>
            ) : null}
            <div className="pos-fieldgrid__wide">
              <Field label="pos.qualdecision.followUp" hint="pos.qualdecision.followUpHint">
                {(ids) => (
                  <input
                    {...ids}
                    className="pos-input"
                    name="followUpCase"
                    value={followUp}
                    aria-invalid={followUpInvalid || undefined}
                    onChange={(event) => {
                      setFollowUp(event.target.value);
                    }}
                  />
                )}
              </Field>
              {followUpInvalid ? (
                <p role="alert" className="pos-field__hint" data-testid="follow-up-invalid">
                  <Msg id="pos.qualdecision.followUpInvalid" />
                </p>
              ) : null}
            </div>
            <div className="pos-fieldgrid__wide">
              <Field label="pos.qualdecision.rationale" hint="pos.qualdecision.rationaleHint">
                {(ids) => (
                  <textarea
                    {...ids}
                    className="pos-input"
                    name="rationale"
                    rows={4}
                    value={rationale}
                    onChange={(event) => {
                      setRationale(event.target.value);
                    }}
                  />
                )}
              </Field>
            </div>
          </fieldset>
          {decide.confirming && disposition !== undefined ? (
            <div
              role="group"
              aria-label={t('pos.qualdecision.confirm.label')}
              data-testid="qualification-confirm"
            >
              <p>
                <Msg
                  id={
                    disposition === 'QUALIFIED'
                      ? 'pos.qualdecision.confirm.qualified'
                      : 'pos.qualdecision.confirm.restricted'
                  }
                />
              </p>
              <button
                type="button"
                className="pos-button pos-button--primary"
                onClick={() => {
                  decide.confirm();
                }}
              >
                <Msg id="pos.qualdecision.confirm.action" />
              </button>{' '}
              <button
                type="button"
                className="pos-button"
                onClick={() => {
                  decide.cancel();
                }}
              >
                <Msg id="pos.approvals.confirm.back" />
              </button>
            </div>
          ) : (
            <div className="pos-form__actions">
              <button
                type="submit"
                className="pos-button pos-button--primary"
                aria-disabled={incomplete || decide.submitting || undefined}
              >
                <Msg
                  id={
                    decide.submitting
                      ? 'pos.approvals.dialog.submitting'
                      : 'pos.qualdecision.record'
                  }
                />
              </button>
            </div>
          )}
          {missing === undefined ? (
            <CommandFeedback command={decide} headingLevel={5} />
          ) : (
            <div
              id={summaryId}
              className="pos-refusal"
              role="alert"
              data-testid="qualification-rejection"
              data-error-code="OBLIGATION_UNSATISFIED"
            >
              <h5 className="pos-refusal__title">
                <Msg id="pos.qualdecision.rejected.title" />
              </h5>
              <p>
                <Msg id="pos.qualdecision.rejected.count" values={{ count: missing.length }} />
              </p>
              {missing.length === 0 ? null : (
                <ul className="pos-refusal__list" data-testid="missing-obligations">
                  {missing.map((key) => (
                    <li key={key} data-obligation={key}>
                      {humanize(key)}
                    </li>
                  ))}
                </ul>
              )}
              {decide.view?.correlationId === undefined ? null : (
                <TechnicalDetails>
                  <code className="pos-code">{decide.view.correlationId}</code>
                </TechnicalDetails>
              )}
            </div>
          )}
          {reasons.length === 0 ? null : (
            <ul className="pos-list" data-testid="qualification-reasons">
              {reasons.map((reason) => {
                const wording = qualificationReasonMessageId(reason);
                return (
                  <li key={reason}>
                    <Msg id="pos.approvals.reason" />{' '}
                    {wording === undefined ? (
                      <code className="pos-code">{reason}</code>
                    ) : (
                      <Msg id={wording} />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <aside
          className="pos-aside"
          data-testid="qualification-summary"
          aria-label={t('pos.qualdecision.summary.title')}
        >
          <h5 className="pos-eyebrow pos-aside__title">
            <Msg id="pos.qualdecision.summary.title" />
          </h5>
          <dl className="pos-aside__facts">
            <dt>
              <Msg id="pos.qualdecision.summary.outcome" />
            </dt>
            <dd>
              {disposition === undefined ? (
                <Msg id="pos.qualdecision.summary.notChosen" />
              ) : (
                <strong>
                  <Msg
                    id={
                      disposition === 'QUALIFIED'
                        ? 'pos.qualdecision.disposition.qualified'
                        : 'pos.qualdecision.disposition.qualifiedWithRestrictions'
                    }
                  />
                </strong>
              )}
            </dd>
            {scopeText === '' ? null : (
              <>
                <dt>
                  <Msg id="pos.qualdecision.summary.scope" />
                </dt>
                <dd>{scopeText}</dd>
              </>
            )}
            <dt>
              <Msg id="pos.qualdecision.summary.validity" />
            </dt>
            <dd>
              {validUntil === '' ? (
                <Msg id="pos.qualdecision.summary.validityPolicy" />
              ) : (
                validUntil
              )}
            </dd>
            {disposition !== 'QUALIFIED_WITH_RESTRICTIONS' ? null : (
              <>
                <dt>
                  <Msg id="pos.qualdecision.restrictions" />
                </dt>
                <dd>
                  <ul className="pos-aside__list" data-testid="summary-restrictions">
                    <li>
                      <Msg id="pos.qualdecision.kind.permittedUse" />
                    </li>
                    {inspectionPlan.trim() === '' ? null : (
                      <li>
                        <Msg id="pos.qualdecision.kind.receivingInspectionRequired" />{' '}
                        <span className="pos-aside__detail">{inspectionPlan.trim()}</span>
                      </li>
                    )}
                    {qualityOwner.trim() === '' ? null : (
                      <li>
                        <Msg id="pos.qualdecision.kind.namedQualityOwner" />{' '}
                        <span className="pos-aside__detail">
                          <OwnerName accountId={qualityOwner.trim()} />
                        </span>
                      </li>
                    )}
                    {followUpCase === undefined ? null : (
                      <li>
                        <Msg id="pos.qualdecision.kind.effectivenessFollowUp" />
                      </li>
                    )}
                  </ul>
                </dd>
              </>
            )}
          </dl>
          <p className="pos-aside__note">
            <Msg id="pos.qualdecision.summary.note" />
          </p>
        </aside>
      </div>
    </form>
  );
}
