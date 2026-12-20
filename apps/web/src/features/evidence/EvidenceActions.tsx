import { useState } from 'react';
import type { ExecutionView, PrefixedId, RequiredEvidenceItem } from '@procedureos/contracts';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import type { StateTone } from '../../app/ui/Lozenge.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { evidenceOf, recordedByApproval } from '../executions/checklist.js';
import type { StepTurns } from '../executions/checklist.js';
import { useStepTurns } from '../executions/useStepTurns.js';
import { CheckResults } from './CheckResults.js';
import { EvidenceAssessmentForm } from './EvidenceAssessmentForm.js';
import { EvidenceOnFile } from './EvidenceOnFile.js';
import { EvidenceSubmitForm } from './EvidenceSubmitForm.js';
import './choice.css';
import './evidence.css';
import { gateState } from './evidenceModel.js';
import type { GateState } from './evidenceModel.js';
import { SubmittedContent } from './SubmittedContent.js';

/*
 * The evidence tab's list (T12-032 thin): one card per requirement, the viewer's own first and
 * open, the others in the order of the procedure, one line each until asked for. A card has what
 * was submitted, the server's checks of it, and the actions the server says the caller may take:
 * submit (again, when the last evidence was not accepted), or assess. A submission form shows only
 * on an active step that is the caller's. Evidence an approval records needs no form and no card.
 * Below, the evidence of steps already done. Nothing here computes a gate or an acceptance.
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
type Place = 'mine' | 'checking' | 'other' | 'later';

const PLACE_NOTES: Readonly<Record<Exclude<Place, 'mine'>, MessageId>> = {
  checking: 'pos.evidence.place.checking',
  other: 'pos.evidence.place.other',
  later: 'pos.evidence.place.later',
};

function placeOf(item: RequiredEvidenceItem, run: ExecutionView, turns: StepTurns): Place {
  // An older answer names no step: the form then offers the run's collecting steps.
  if (item.stepIds === undefined || item.stepIds.length === 0) return 'mine';
  const step = run.activeSteps.find((s) => evidenceOf([item], s.stepId) !== undefined);
  if (step === undefined || step.state === 'LOCKED') return 'later';
  const kind = turns.get(step.stepId)?.kind;
  return kind === 'other' || kind === 'checking' ? kind : 'mine';
}

const submits = ({ nextAction }: RequiredEvidenceItem): boolean =>
  nextAction.kind === 'SUBMIT' || nextAction.kind === 'REPLACE';

/** The viewer may submit this evidence, or assess what was submitted. */
const isTurn = (item: RequiredEvidenceItem, place: Place): boolean =>
  item.nextAction.permitted &&
  (item.nextAction.kind === 'ASSESS' || (submits(item) && place === 'mine'));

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
  // The viewer's turn opens the card; any other obligation is one line until it is asked for.
  const mine = isTurn(item, place);
  const submitting = mine && submits(item);
  // It also opens when it becomes their turn later, and then stays open to show the result.
  const [open, setOpen] = useState(mine);
  if (mine && !open) setOpen(true);
  // Evidence of a step that has not opened yet is not missing.
  const later = place === 'later' && state === 'EVIDENCE_MISSING';
  const stateLozenge = (
    <p className="pos-evidence-row__state" data-testid="evidence-state" data-state={state}>
      <Lozenge tone={later ? 'neutral' : STATE_TONES[state]}>
        <Msg id={later ? 'pos.ui.state.neutral' : STATE_LABELS[state]} />
      </Lozenge>
    </p>
  );
  const role = item.contract.reviewerRole?.roleKey;
  const reviewer =
    role === undefined ? null : (
      <span className="pos-evidence-row__reviewer">
        <Msg id="pos.execution.evidence.reviewer" values={{ role: humanize(role) }} />
      </span>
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
        {reviewer}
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
        {reviewer}
      </div>
      {item.current.map((evidence) => {
        const assessing =
          nextAction.kind === 'ASSESS' && nextAction.permitted && evidence.acceptance === 'PENDING';
        const checks = (
          <CheckResults
            checks={evidence.checks}
            method={evidence.method}
            acceptance={evidence.acceptance}
          />
        );
        return (
          <div key={evidence.evidenceId} data-evidence={evidence.evidenceId}>
            <h5 className="pos-section__title">
              <Msg id="pos.evidence.content.title" values={{ version: evidence.versionNo }} />
            </h5>
            <SubmittedContent evidenceId={evidence.evidenceId} fields={item.contract.fields} />
            {evidence.freshnessValidUntil === undefined ? null : (
              <p className="pos-field__hint">
                <Msg id="pos.evidence.content.validUntil" />{' '}
                <PosTime instant={evidence.freshnessValidUntil} />
              </p>
            )}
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
                  {checks}
                </aside>
              </div>
            ) : (
              checks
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
      {submits(item) && place !== 'mine' ? (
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
  const humanize = useHumanize();
  const evidence = usePosQuery('getRequiredEvidence', { runId });
  const run = usePosQuery('getExecution', { runId });
  const obligations = usePosQuery('getExecutionObligations', { runId });
  const view = run.data?.result;
  const required = evidence.data?.result;
  const turns = useStepTurns(view);
  if (view === undefined || required === undefined) return null;
  const order = (obligations.data?.result.items ?? []).map((o) => o.obligationId);
  const items = required.required
    .filter((item) => !recordedByApproval(item))
    .map((item) => ({ item, place: placeOf(item, view, turns) }))
    .toSorted(
      (a, b) =>
        Number(isTurn(b.item, b.place)) - Number(isTurn(a.item, a.place)) ||
        order.indexOf(a.item.obligationId) - order.indexOf(b.item.obligationId),
    );
  const approvals = required.required.filter(recordedByApproval);
  const refresh = (): void => {
    void evidence.refetch();
    void run.refetch();
  };
  return (
    <>
      {items.length === 0 ? null : (
        <ul className="pos-list" data-testid="evidence-actions">
          {items.map(({ item, place }) => (
            <Item
              key={item.obligationId}
              item={item}
              run={view}
              obligationRevision={required.obligationRevision}
              onRefresh={refresh}
              refreshing={evidence.isFetching || run.isFetching}
              place={place}
            />
          ))}
        </ul>
      )}
      {approvals.length === 0 ? null : (
        <p className="pos-field__hint" data-testid="evidence-approvals">
          <Msg
            id="pos.evidence.approvals"
            values={{
              count: approvals.length,
              names: approvals.map((item) => humanize(item.obligationKey)).join(', '),
            }}
          />
        </p>
      )}
      <EvidenceOnFile
        runId={runId}
        shown={items.flatMap(({ item }) => item.current.map((e) => e.evidenceId))}
      />
    </>
  );
}
