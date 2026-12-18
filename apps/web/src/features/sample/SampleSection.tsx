import { useId } from 'react';
import { mapErrorToUiState } from '../../app/bridge/errors.js';
import { Msg } from '../../app/i18n/Msg.js';
import { useSampleState } from '../../app/sample/useSample.js';
import { SampleChecklist } from './SampleChecklist.js';
import { useSampleFlow } from './useSampleFlow.js';
import type { SampleFlow } from './useSampleFlow.js';
import './sample.css';

/*
 * The sample workspace on Overview (judge path A1 and A3). In the live workspace it is the "Try it
 * with sample data" card, large while the workspace has no procedures and a slim row otherwise.
 * In the sample workspace it is the guided checklist. A load or reset in progress shows its
 * progress in either mode, since a reset steps back to live while it runs.
 */
export function SampleSection({ liveIsEmpty }: { liveIsEmpty: boolean }): React.JSX.Element | null {
  const { mode, gone } = useSampleState();
  const flow = useSampleFlow();
  if (flow.loading) return <LoadingCard />;
  if (flow.reset.confirming) return <ResetConfirm flow={flow} />;
  if (mode === 'sample') return <SampleChecklist flow={flow} />;
  return <EntryCard flow={flow} prominent={liveIsEmpty} gone={gone} />;
}

function LoadingCard(): React.JSX.Element {
  const headingId = useId();
  return (
    <section
      className="pos-home__card pos-sample-card"
      aria-labelledby={headingId}
      aria-busy="true"
      role="status"
    >
      <h2 id={headingId} className="pos-home__card-title">
        <Msg id="pos.sample.entry.loading" />
      </h2>
      <p className="pos-sample-card__body">
        <Msg id="pos.sample.entry.loadingHint" />
      </p>
      <div className="pos-sample-progress" aria-hidden="true">
        <span className="pos-sample-progress__bar" />
      </div>
    </section>
  );
}

function ResetConfirm({ flow }: { flow: SampleFlow }): React.JSX.Element {
  const headingId = useId();
  return (
    <section className="pos-home__card pos-sample-card" aria-labelledby={headingId}>
      <div className="pos-confirm" role="group" aria-labelledby={headingId}>
        <p id={headingId} className="pos-confirm__question">
          <Msg id="pos.sample.reset.question" />
        </p>
        <p>
          <Msg id="pos.sample.reset.consequence" />
        </p>
        <div className="pos-form__actions">
          <button
            type="button"
            className="pos-button pos-button--primary"
            onClick={flow.confirmReset}
          >
            <Msg id="pos.sample.reset.confirm" />
          </button>
          <button
            type="button"
            className="pos-button pos-button--subtle"
            onClick={() => {
              flow.reset.cancel();
            }}
          >
            <Msg id="pos.sample.reset.cancel" />
          </button>
        </div>
      </div>
    </section>
  );
}

function EntryCard({
  flow,
  prominent,
  gone,
}: {
  flow: SampleFlow;
  prominent: boolean;
  gone: boolean;
}): React.JSX.Element {
  const headingId = useId();
  const ready = flow.workspace.data?.result.status === 'READY';
  const error = flow.load.error ?? flow.reset.error;
  const view = error === undefined ? undefined : mapErrorToUiState(error, { operation: 'command' });
  const classes = `pos-home__card pos-sample-card${prominent ? ' pos-sample-card--prominent' : ''}`;
  return (
    <section className={classes} aria-labelledby={headingId} data-testid="sample-entry">
      <div className="pos-sample-card__text">
        <h2 id={headingId} className="pos-home__card-title">
          <Msg id="pos.sample.entry.title" />
        </h2>
        <p className="pos-sample-card__body">
          <Msg id={prominent ? 'pos.sample.entry.body' : 'pos.sample.entry.bodyCompact'} />
        </p>
        {gone ? (
          <p className="pos-sample-card__note" role="status">
            <Msg id="pos.sample.entry.gone" />
          </p>
        ) : null}
        {flow.failed ? (
          <p className="pos-sample-card__note" role="alert">
            <Msg id="pos.sample.entry.failed" />
            {view === undefined ? null : (
              <>
                {' '}
                <Msg id={view.messageId} />
              </>
            )}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        className={`pos-button${prominent ? ' pos-button--primary' : ''}`}
        onClick={() => {
          if (ready) {
            flow.enter();
          } else {
            flow.load.submit({ payload: {} });
          }
        }}
      >
        <Msg id={ready ? 'pos.sample.entry.open' : 'pos.sample.entry.load'} />
      </button>
    </section>
  );
}
