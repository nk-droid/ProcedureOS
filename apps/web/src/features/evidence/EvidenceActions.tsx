import { useState } from 'react';
import type { ExecutionView, PrefixedId, RequiredEvidenceItem } from '@procedureos/contracts';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import type { StateTone } from '../../app/ui/Lozenge.js';
import { evidenceOf } from '../executions/checklist.js';
import type { StepTurns } from '../executions/checklist.js';
import { useStepTurns } from '../executions/useStepTurns.js';
import { CheckResults } from './CheckResults.js';
import { EvidenceAssessmentForm } from './EvidenceAssessmentForm.js';
import { EvidenceSubmitForm } from './EvidenceSubmitForm.js';
import './choice.css';
import './evidence.css';
import { gateState } from './evidenceModel.js';
import type { GateState } from './evidenceModel.js';

/*
 * The evidence tab's action area (T12-032 thin), below the required-evidence summary. Per active
 * obligation: its gate state (missing, submitted and awaiting review, satisfied), the checks of
 * what was submitted, and the actions the server says the caller may take: submit (again, when
 * the last evidence was not accepted), or assess. A submission form shows only on an active step
 * that is the caller's; evidence an approval records needs no form. Nothing here computes a gate
 * or an acceptance.
 */

const STATE_LABELS: Readonly<Record<GateState, MessageId>> = {
  SATISFIED: 'pos.evidence.state.satisfied',
  EVIDENCE_MISSING: 'pos.evidence.state.missing',
  EVIDENCE_NOT_ACCEPTED: 'pos.evidence.state.pending',
};

const STATE_TONES: Readonly<Record<GateState, StateTone>> = {
  SATISFIED: 'done',
  EVIDENCE_MISSING: 'turn',
  EVIDENCE_NOT_ACCEPTED: 'waiting',
};

/** Where the evidence of an obligation stands for the viewer before anything is submitted. */
type Place = 'mine' | 'checking' | 'other' | 'later' | 'approval';

const PLACE_NOTES: Readonly<Record<Exclude<Place, 'mine'>, MessageId>> = {
  checking: 'pos.evidence.place.checking',
  other: 'pos.evidence.place.other',
  later: 'pos.evidence.place.later',
  approval: 'pos.evidence.place.approval',
};

function placeOf(item: RequiredEvidenceItem, run: ExecutionView, turns: StepTurns): Place {
  // The approval writes this record itself; nobody submits it.
  if (item.contract.acceptedTypes.includes('APPROVAL_RECORD')) return 'approval';
  // An older answer names no step: the form then offers the run's collecting steps.
  if (item.stepIds === undefined || item.stepIds.length === 0) return 'mine';
  const step = run.activeSteps.find((s) => evidenceOf([item], s.stepId) !== undefined);
  if (step === undefined || step.state === 'LOCKED') return 'later';
  const kind = turns.get(step.stepId)?.kind;
  return kind === 'other' || kind === 'checking' ? kind : 'mine';
}

function Item({
  item,
  run,
  obligationRevision,
  onRefresh,
  refreshing,
  place,
}: {
  item: RequiredEvidenceItem;
  run: ExecutionView;
  obligationRevision: number;
  onRefresh: () => void;
  refreshing: boolean;
  place: Place;
}): React.JSX.Element {
  const humanize = useHumanize();
  const state = gateState(item);
  const { nextAction } = item;
  const submits = nextAction.kind === 'SUBMIT' || nextAction.kind === 'REPLACE';
  const submitting = submits && nextAction.permitted && place === 'mine';
  // The viewer's turn opens the card; any other obligation is one line until it is asked for.
  const mine = submitting || (nextAction.kind === 'ASSESS' && nextAction.permitted);
  // It also opens when it becomes their turn later, and then stays open to show the result.
  const [open, setOpen] = useState(mine);
  if (mine && !open) setOpen(true);
  const stateLozenge = (
    <p className="pos-evidence-row__state" data-testid="evidence-state" data-state={state}>
      <Lozenge tone={STATE_TONES[state]}>
        <Msg id={STATE_LABELS[state]} />
      </Lozenge>
    </p>
  );
  if (!open) {
    return (
      <li
        className="pos-card pos-evidence-row"
        data-testid="evidence-action"
        data-obligation={item.obligationKey}
        data-collapsed="true"
      >
        <h4 className="pos-source__title pos-evidence-row__title">{item.contract.title}</h4>
        {stateLozenge}
        <button
          type="button"
          className="pos-button"
          onClick={() => {
            setOpen(true);
          }}
        >
          <Msg id={submitting ? 'pos.execution.row.addEvidence' : 'pos.evidence.row.details'} />
        </button>
      </li>
    );
  }
  return (
    <li className="pos-card" data-testid="evidence-action" data-obligation={item.obligationKey}>
      <div className="pos-evidence-card__head">
        <h4 className="pos-source__title">{item.contract.title}</h4>
        {stateLozenge}
      </div>
      {item.current.map((evidence) => {
        const assessing =
          nextAction.kind === 'ASSESS' && nextAction.permitted && evidence.acceptance === 'PENDING';
        const summary = (
          <>
            <h5 className="pos-section__title">
              <Msg id="pos.evidence.version" values={{ version: evidence.versionNo }} />
            </h5>
            <CheckResults
              checks={evidence.checks}
              method={evidence.method}
              acceptance={evidence.acceptance}
            />
          </>
        );
        return (
          <div key={evidence.evidenceId} data-evidence={evidence.evidenceId}>
            {assessing ? (
              <div className="pos-evidence-assess__split">
                <EvidenceAssessmentForm
                  evidence={evidence}
                  obligationId={item.obligationId}
                  run={run}
                  obligationRevision={obligationRevision}
                  onRefresh={onRefresh}
                  refreshing={refreshing}
                />
                <aside className="pos-aside" data-testid="evidence-under-review">
                  <h5 className="pos-eyebrow pos-aside__title">
                    <Msg id="pos.evidence.assess.summary" />
                  </h5>
                  {summary}
                </aside>
              </div>
            ) : (
              summary
            )}
          </div>
        );
      })}
      {nextAction.kind === 'REPLACE' ? (
        <p className="pos-field__hint" data-testid="evidence-replace">
          <Msg id="pos.evidence.replace" />
        </p>
      ) : null}
      {submitting ? (
        <EvidenceSubmitForm
          item={item}
          run={run}
          obligationRevision={obligationRevision}
          onRefresh={onRefresh}
          refreshing={refreshing}
        />
      ) : null}
      {submits && place !== 'mine' ? (
        <p className="pos-field__hint" data-testid="evidence-place">
          <Msg id={PLACE_NOTES[place]} />
        </p>
      ) : null}
      {nextAction.kind === 'ASSESS' && !nextAction.permitted ? (
        <p className="pos-field__hint" data-testid="evidence-not-permitted">
          <Msg
            id="pos.evidence.notPermitted"
            values={{
              role: humanize(nextAction.roleKey ?? item.contract.reviewerRole?.roleKey ?? ''),
            }}
          />
        </p>
      ) : null}
      {nextAction.kind === 'WAIT_FOR_REVIEW' ? (
        <p className="pos-field__hint">
          <Msg id="pos.evidence.waitForReview" />
        </p>
      ) : null}
      {/* Codes last: the card reads title, status, then what to do. */}
      {item.gate.reasonCodes.length === 0 ? null : (
        <TechnicalDetails>
          {item.gate.reasonCodes.map((code) => (
            <code key={code} className="pos-code">
              {code}{' '}
            </code>
          ))}
        </TechnicalDetails>
      )}
    </li>
  );
}

export function EvidenceActions({ runId }: { runId: PrefixedId<'run'> }): React.JSX.Element | null {
  const evidence = usePosQuery('getRequiredEvidence', { runId });
  const run = usePosQuery('getExecution', { runId });
  const view = run.data?.result;
  const required = evidence.data?.result;
  const turns = useStepTurns(view);
  if (view === undefined || required === undefined) return null;
  const items = required.required.filter((item) => item.nextAction.kind !== 'NONE');
  if (items.length === 0) return null;
  const refresh = (): void => {
    void evidence.refetch();
    void run.refetch();
  };
  return (
    <div data-testid="evidence-actions">
      <ul className="pos-list">
        {items.map((item) => (
          <Item
            key={item.obligationId}
            item={item}
            run={view}
            obligationRevision={required.obligationRevision}
            onRefresh={refresh}
            refreshing={evidence.isFetching || run.isFetching}
            place={placeOf(item, view, turns)}
          />
        ))}
      </ul>
    </div>
  );
}
