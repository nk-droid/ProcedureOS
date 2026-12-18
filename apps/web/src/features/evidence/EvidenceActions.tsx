import { useState } from 'react';
import type { ExecutionView, PrefixedId, RequiredEvidenceItem } from '@procedureos/contracts';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { usePosQuery } from '../../app/query/usePosQuery.js';
import { TechnicalDetails } from '../../app/ui/Disclosure.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import type { StateTone } from '../../app/ui/Lozenge.js';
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
 * what was submitted, and the actions the server says the caller may take: submit, or assess.
 * Nothing here computes a gate or an acceptance.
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

function Item({
  item,
  run,
  obligationRevision,
  onRefresh,
  refreshing,
}: {
  item: RequiredEvidenceItem;
  run: ExecutionView;
  obligationRevision: number;
  onRefresh: () => void;
  refreshing: boolean;
}): React.JSX.Element {
  const state = gateState(item);
  const { nextAction } = item;
  // The viewer's turn opens the card; any other obligation is one line until it is asked for.
  const mine =
    nextAction.permitted && (nextAction.kind === 'SUBMIT' || nextAction.kind === 'ASSESS');
  const [open, setOpen] = useState(mine);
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
          <Msg
            id={
              nextAction.kind === 'SUBMIT'
                ? 'pos.execution.row.addEvidence'
                : 'pos.evidence.row.details'
            }
          />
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
      {nextAction.kind === 'SUBMIT' && nextAction.permitted ? (
        <EvidenceSubmitForm
          item={item}
          run={run}
          obligationRevision={obligationRevision}
          onRefresh={onRefresh}
          refreshing={refreshing}
        />
      ) : null}
      {(nextAction.kind === 'SUBMIT' || nextAction.kind === 'ASSESS') && !nextAction.permitted ? (
        <p className="pos-field__hint" data-testid="evidence-not-permitted">
          <Msg
            id="pos.evidence.notPermitted"
            values={{ role: nextAction.roleKey ?? item.contract.reviewerRole?.roleKey ?? '' }}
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
          />
        ))}
      </ul>
    </div>
  );
}
