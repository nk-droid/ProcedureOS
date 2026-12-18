import { useId } from 'react';
import { buildDeepLink } from '@procedureos/contracts';
import type {
  ExecutionTimelineEntry,
  ExecutionView,
  PermissionFilteredExplanation,
} from '@procedureos/contracts';
import { FreshnessIndicator } from '@procedureos/ui-kit';
import { Msg, useT } from '../../app/i18n/Msg.js';
import type { MessageId } from '../../app/i18n/messages.js';
import { Link } from '../../app/routing/Router.js';
import { useHumanize } from '../../app/ui/humanize.js';
import { Lozenge } from '../../app/ui/Lozenge.js';
import { PersonChip } from '../../app/ui/Person.js';
import { SEP } from '../../app/ui/Sep.js';

/*
 * The run's right rail: why the run took its route, as a short chain from the Jira finding to the
 * SOP clause to the route; the people who have acted on the run; and, once, the note that a
 * viewer without source access sees what each step needs but not the records behind it.
 */

type ChainLink = { readonly key: string; readonly tag: MessageId; readonly text: React.ReactNode };

/** Jira finding → SOP clause → route, each once, from the explanation's chains. */
function chainLinks(
  route: string,
  explanation: PermissionFilteredExplanation | undefined,
  humanize: (key: string) => string,
): ChainLink[] {
  const chains = explanation?.chains ?? [];
  const sources = new Map<string, ChainLink>();
  const clauses = new Map<string, ChainLink>();
  for (const chain of chains) {
    for (const fact of chain.facts) {
      for (const source of fact.sources) {
        if (sources.has(source.objectKey)) continue;
        sources.set(source.objectKey, {
          key: source.objectKey,
          tag: source.objectKey.startsWith('jira:')
            ? 'pos.execution.why.tag.jira'
            : 'pos.execution.why.tag.data',
          text: (
            <>
              <strong>{source.displayKey ?? humanize(source.objectKey)}</strong>
              {source.title === undefined ? null : (
                <>
                  {SEP}
                  {source.title}
                </>
              )}
            </>
          ),
        });
      }
    }
    const clause = chain.rule.clauseRef;
    const ruleKey = chain.rule.ruleId;
    if (!clauses.has(ruleKey)) {
      clauses.set(ruleKey, {
        key: `rule:${ruleKey}`,
        tag: 'pos.execution.why.tag.sop',
        text:
          clause === undefined ? (
            humanize(ruleKey)
          ) : (
            <>
              <Link to={buildDeepLink('source', { sourceId: clause.sourceId })}>
                <Msg
                  id="pos.execution.why.clause"
                  values={{ clause: clause.anchor.replace(/^id:/, '') }}
                />
              </Link>{' '}
              {humanize(ruleKey)}
            </>
          ),
      });
    }
  }
  const added = [...new Set(chains.map((chain) => humanize(chain.obligation.requiredActionKey)))];
  const routeLink: ChainLink = {
    key: 'route',
    tag: 'pos.execution.why.tag.run',
    text:
      added.length === 0 ? (
        <Msg id="pos.execution.why.routeOnly" values={{ route: humanize(route) }} />
      ) : (
        <Msg
          id="pos.execution.why.route"
          values={{ route: humanize(route), steps: added.join(', ') }}
        />
      ),
  };
  return [...sources.values(), ...clauses.values(), routeLink];
}

export function WhyThisRoute({
  run,
  explanation,
}: {
  run: ExecutionView;
  explanation: PermissionFilteredExplanation | undefined;
}): React.JSX.Element | null {
  const headingId = useId();
  const t = useT();
  const humanize = useHumanize();
  const decision = run.currentDecision;
  if (decision === undefined) return null;
  const checkpoint = run.lastCheckpoint;
  const links = chainLinks(decision.route, explanation, humanize);
  return (
    <section className="pos-card" aria-labelledby={headingId} data-testid="why-route">
      <div className="pos-pagehead__title pos-card__title">
        <h2 id={headingId} className="pos-section__title">
          <Msg id="pos.execution.why.title" />
        </h2>
        <span data-testid="header-route" data-route={decision.route}>
          <Lozenge tone={decision.route === 'CONTEXT_REVIEW' ? 'turn' : 'neutral'}>
            {humanize(decision.route)}
          </Lozenge>
        </span>
      </div>
      <ol className="pos-chain">
        {links.map((link) => (
          <li key={link.key} className="pos-chain__link">
            <span className="pos-chain__rail" aria-hidden="true">
              <span className="pos-chain__tag">{t(link.tag)}</span>
              <span className="pos-chain__line" />
            </span>
            <span className="pos-chain__text">{link.text}</span>
          </li>
        ))}
      </ol>
      {checkpoint === undefined ? null : (
        <div className="pos-card__foot">
          <FreshnessIndicator
            checkedAt={checkpoint.checkedAt}
            state={checkpoint.freshnessOk ? 'FRESH' : 'STALE'}
            {...(checkpoint.toleranceSeconds === undefined
              ? {}
              : { toleranceSeconds: checkpoint.toleranceSeconds })}
          />
        </div>
      )}
    </section>
  );
}

/** Who started the run: the actor of its first state change. */
export function runStarter(entries: readonly ExecutionTimelineEntry[]): string | undefined {
  const started =
    entries.find((entry) => entry.eventType === 'ExecutionStarted') ??
    entries.find((entry) => entry.kind === 'STATE_CHANGE');
  return started?.actor?.type === 'USER' ? started.actor.ref : undefined;
}

/** The people who acted on the run (refused attempts excluded), the starter first. */
export function runPeople(entries: readonly ExecutionTimelineEntry[]): string[] {
  const starter = runStarter(entries);
  const people = entries
    .filter((entry) => entry.kind !== 'REJECTED_ATTEMPT' && entry.actor?.type === 'USER')
    .map((entry) => entry.actor?.ref ?? '');
  return [...new Set([...(starter === undefined ? [] : [starter]), ...people])].filter(
    (ref) => ref !== '',
  );
}

export function RunPeople({
  entries,
}: {
  entries: readonly ExecutionTimelineEntry[] | undefined;
}): React.JSX.Element | null {
  const headingId = useId();
  if (entries === undefined) return null;
  const people = runPeople(entries);
  if (people.length === 0) return null;
  const starter = runStarter(entries);
  return (
    <section className="pos-card" aria-labelledby={headingId} data-testid="run-people">
      <h2 id={headingId} className="pos-card__title">
        <Msg id="pos.execution.people.title" />
      </h2>
      <ul className="pos-people">
        {people.map((accountId) => (
          <li key={accountId}>
            <PersonChip
              accountId={accountId}
              {...(accountId === starter
                ? { detail: <Msg id="pos.execution.people.starter" /> }
                : {})}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Said once for the run: a viewer limited to the action sees no source records. */
export function AccessNote({
  explanation,
}: {
  explanation: PermissionFilteredExplanation | undefined;
}): React.JSX.Element | null {
  if (explanation === undefined) return null;
  const limited =
    explanation.notices.includes('SOURCES_LIMITED_TO_VIEWER_ACCESS') ||
    explanation.chains.some((chain) => chain.disclosureLevel === 'ACTION_ONLY');
  if (!limited) return null;
  return (
    <p className="pos-help" data-testid="access-note">
      <Msg id="pos.execution.accessNote" />
    </p>
  );
}
