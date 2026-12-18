import { useId } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type {
  ExecutionView,
  ExplainedFact,
  ExplanationChain,
  ExplanationNotice,
  PermissionFilteredExplanation,
} from '@procedureos/contracts';
import { EmptyState, FreshnessIndicator, StatusBadge } from '@procedureos/ui-kit';
import { Msg } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { Link } from '../../app/routing/Router.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { PosTime } from '../../app/ui/PosTime.js';
import { SEP } from '../../app/ui/Sep.js';

/*
 * The decision trace (T17-021, S05 `getDecisionExplanation`): which facts were read from where,
 * how fresh they are and how completely the sources were covered, the rule that used them (with
 * its clause and page version), the obligation it activated, and the route chosen. An unknown
 * fact is shown as unknown, never as a value, and the route for an unresolved scope is
 * CONTEXT_REVIEW (never a low-risk outcome). A viewer without source access gets only the action
 * the obligation needs (ACTION_ONLY); the workspace says so once, in its side panel, not here.
 * Rendered inside the workspace's "Full decision trace" disclosure.
 */

const NOTICE_LABELS: Readonly<Record<ExplanationNotice, MessageId>> = {
  SOURCES_LIMITED_TO_VIEWER_ACCESS: 'pos.execution.trace.notice.limited',
  VERIFIED_AT_WITH_TOLERANCE: 'pos.execution.trace.notice.tolerance',
  VISIBILITY_CHECK_UNAVAILABLE: 'pos.execution.trace.notice.visibility',
  RETENTION_EXPIRED: 'pos.execution.trace.notice.retention',
  DIRECT_SOURCE_FALLBACK: 'pos.execution.trace.notice.direct',
  SANDBOX_DATA: 'pos.execution.trace.notice.sandbox',
  SYNTHETIC_DATA: 'pos.execution.trace.notice.synthetic',
};

const FACT_STATE_LABELS = {
  known: 'pos.execution.trace.state.known',
  unknown: 'pos.execution.trace.state.unknown',
  stale: 'pos.execution.trace.state.stale',
  conflict: 'pos.execution.trace.state.conflict',
} as const satisfies Record<ExplainedFact['state'], MessageId>;

function factValue(fact: ExplainedFact): React.ReactNode {
  if (fact.state !== 'known' || fact.value === null)
    return <Msg id="pos.execution.trace.noValue" />;
  return typeof fact.value === 'string' ? fact.value : JSON.stringify(fact.value);
}

function FactRow({ fact }: { fact: ExplainedFact }): React.JSX.Element {
  return (
    <tr data-fact={fact.path} data-state={fact.state}>
      <th scope="row">
        <code className="pos-code">{fact.path}</code>
      </th>
      <td>{factValue(fact)}</td>
      <td>
        <Msg id={FACT_STATE_LABELS[fact.state]} />
      </td>
      <td>
        {fact.sources.map((source) => (
          <div key={source.objectKey}>
            <code className="pos-code">{source.displayKey ?? source.objectKey}</code>
            {source.title === undefined ? null : <> {source.title}</>}
            {source.version === null ? null : (
              <>
                {SEP}
                <Msg id="pos.execution.trace.sourceVersion" values={{ version: source.version }} />
              </>
            )}
            {SEP}
            <Msg id="pos.execution.trace.checked" /> <PosTime instant={source.checkedAt} />
          </div>
        ))}
      </td>
      <td>
        {fact.coverage.map((entry) => (
          <div key={entry.sourceKey}>
            <StatusBadge domain="coverage" value={entry.coverage} size="small" />{' '}
            <code className="pos-code">{entry.sourceKey}</code>
          </div>
        ))}
      </td>
    </tr>
  );
}

function Chain({ chain }: { chain: ExplanationChain }): React.JSX.Element {
  const headingId = useId();
  const humanize = useHumanize();
  const clause = chain.rule.clauseRef;
  return (
    <li
      className="pos-card"
      aria-labelledby={headingId}
      data-obligation={chain.obligation.requiredActionKey}
    >
      <h4 id={headingId} className="pos-source__title">
        <Msg
          id="pos.execution.trace.obligation"
          values={{ action: humanize(chain.obligation.requiredActionKey) }}
        />
      </h4>
      <dl className="pos-dl">
        <dt>
          <Msg id="pos.execution.trace.status" />
        </dt>
        <dd>{humanize(chain.obligation.status)}</dd>
        <dt>
          <Msg id="pos.execution.trace.role" />
        </dt>
        <dd>{humanize(chain.obligation.responsibleRole)}</dd>
        <dt>
          <Msg id="pos.execution.trace.rule" />
        </dt>
        <dd>
          <code className="pos-code">{chain.rule.ruleId}</code> {chain.rule.ruleVersion}
        </dd>
        {clause === undefined ? null : (
          <>
            <dt>
              <Msg id="pos.execution.trace.clause" />
            </dt>
            <dd>
              <Link to={buildDeepLink('source', { sourceId: clause.sourceId })}>
                <code className="pos-code">{clause.anchor}</code>
              </Link>{' '}
              <Msg
                id="pos.execution.trace.sourceVersion"
                values={{ version: clause.sourceVersion }}
              />
            </dd>
          </>
        )}
      </dl>
      {chain.disclosureLevel === 'ACTION_ONLY' ? null : (
        <>
          <table className="pos-table">
            <thead>
              <tr>
                <th scope="col">
                  <Msg id="pos.execution.trace.col.fact" />
                </th>
                <th scope="col">
                  <Msg id="pos.execution.trace.col.value" />
                </th>
                <th scope="col">
                  <Msg id="pos.execution.trace.col.state" />
                </th>
                <th scope="col">
                  <Msg id="pos.execution.trace.col.source" />
                </th>
                <th scope="col">
                  <Msg id="pos.execution.trace.col.coverage" />
                </th>
              </tr>
            </thead>
            <tbody>
              {chain.facts.map((fact) => (
                <FactRow key={fact.path} fact={fact} />
              ))}
            </tbody>
          </table>
          {chain.exclusions.length === 0 ? null : (
            <ul className="pos-list">
              {chain.exclusions.map((exclusion) => (
                <li key={exclusion.objectKey} data-excluded={exclusion.objectKey}>
                  <Msg
                    id="pos.execution.trace.excluded"
                    values={{
                      key: exclusion.displayKey ?? exclusion.objectKey,
                      reasons: exclusion.reasons.join(', '),
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </li>
  );
}

export function DecisionTracePanel({
  run,
  explanation,
}: {
  run: ExecutionView;
  explanation: PermissionFilteredExplanation | undefined;
}): React.JSX.Element {
  const headingId = useId();
  const humanize = useHumanize();
  const decision = run.currentDecision;
  const checkpoint = run.lastCheckpoint;
  // The access limit is said once, in the workspace's side panel.
  const notices = (explanation?.notices ?? []).filter(
    (notice) => notice !== 'SOURCES_LIMITED_TO_VIEWER_ACCESS',
  );
  return (
    <section className="pos-section" aria-labelledby={headingId} data-testid="decision-trace">
      <h3 id={headingId} className="pos-visually-hidden">
        <Msg id="pos.execution.trace.title" />
      </h3>
      {decision === undefined ? (
        <EmptyState
          headingLevel={4}
          title={<Msg id="pos.execution.trace.none.title" />}
          description={<Msg id="pos.execution.trace.none" />}
        />
      ) : (
        <>
          <p data-testid="trace-route">
            <Msg id="pos.execution.trace.route" />{' '}
            <strong data-route={decision.route}>{humanize(decision.route)}</strong>{' '}
            <Msg id="pos.execution.trace.evaluated" />{' '}
            <PosTime instant={decision.evaluatedAt} showZone />
          </p>
          {decision.route === 'CONTEXT_REVIEW' ? (
            <p role="note" data-testid="context-review">
              <Msg id="pos.execution.trace.contextReview" />
            </p>
          ) : null}
          {decision.matchedRuleIds.length === 0 ? null : (
            <p>
              <Msg id="pos.execution.trace.matched" />{' '}
              {decision.matchedRuleIds.map((id, index) => (
                <span key={id}>
                  {index > 0 ? ', ' : null}
                  <code className="pos-code">{id}</code>
                </span>
              ))}
            </p>
          )}
          {checkpoint === undefined ? null : (
            <div className="pos-trace-quality" data-testid="trace-freshness">
              <FreshnessIndicator
                checkedAt={checkpoint.checkedAt}
                state={checkpoint.freshnessOk ? 'FRESH' : 'STALE'}
                {...(checkpoint.toleranceSeconds === undefined
                  ? {}
                  : { toleranceSeconds: checkpoint.toleranceSeconds })}
              />{' '}
              <span data-testid="trace-coverage">
                <Msg
                  id={
                    checkpoint.coverageOk
                      ? 'pos.execution.trace.coverageOk'
                      : 'pos.execution.trace.coverageGap'
                  }
                />
              </span>
            </div>
          )}
        </>
      )}
      {explanation === undefined ? null : (
        <>
          {notices.length === 0 ? null : (
            <ul className="pos-list">
              {notices.map((notice) => (
                <li key={notice} className="pos-field__hint">
                  <Msg id={NOTICE_LABELS[notice]} />
                </li>
              ))}
            </ul>
          )}
          {explanation.chains.length === 0 ? null : (
            <ol className="pos-list">
              {explanation.chains.map((chain) => (
                <Chain key={chain.obligation.obligationId} chain={chain} />
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
